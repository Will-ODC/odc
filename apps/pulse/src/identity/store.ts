/**
 * Storage for identity. Interfaces first, in-memory implementations second; the
 * Postgres versions replace the classes and leave the claim flow untouched.
 */

import { createHmac, hkdfSync, randomUUID } from "node:crypto";
import {
  comparableAddress,
  InvalidEmailError,
  type EmailAddress,
} from "./email.js";
import {
  assuranceOfAll,
  parseCredentialKind,
  type Assurance,
  type CredentialKind,
} from "./assurance.js";

/** A person who claimed an identity. `id` is what the voting core counts. */
export interface Voter {
  id: string;
  /**
   * The address of the voter's `email` credential, or `null` for a voter who
   * holds none. Since P8 (ADR-0033) the address is not the voter's key but a
   * credential they hold, read back here so `/api/me` keeps its shape.
   *
   * With several, the earliest proved (ties by value). Null for a voter whose
   * credentials are all providers (ADR-0051 D7: a Google or Facebook account
   * with no verified address), and the room for a public-link or anonymous
   * voter (P10) with no credential at all.
   */
  email: string | null;
  /**
   * The community their address's domain matched when they first signed in,
   * or `null` when it matched none (ADR-0030). Null, never an empty string or
   * a placeholder: having no community is an ordinary state, not a missing
   * value, and it reads back from every store exactly as it was written.
   */
  community: string | null;
  /** How sure pulse is of who they are (`./assurance.ts`). */
  assurance: Assurance;
  claimedAt: Date;
  /** Opt-in, asked at registration. Nothing is sent when false. */
  proofEmailsOptIn: boolean;
  /** Legacy column retained in the forward-only schema; no longer authorizes sessions. */
  sessionsValidFrom?: Date;
  /** Monotonic revocation counter. Zero for voters created before migration. */
  sessionGeneration?: number;
}

/** A voter as it is written: its address comes from its credential instead. */
export type NewVoter = Omit<Voter, "email">;

/**
 * Something a voter has proved — today, that they hold an address. One
 * `(kind, value)` belongs to at most one voter: that is what assigns one address
 * to one voter, without proving that each person holds only one address.
 */
export interface Credential {
  kind: CredentialKind;
  /**
   * For `email`, the normalized address. For `google` and `facebook`, the
   * provider's stable subject id as given, never the address (ADR-0051).
   */
  value: string;
  /** When it was proved. Supplied by the caller, like every pulse timestamp. */
  verifiedAt: Date;
  /**
   * What a later kind needs to remember — who vouched, say. `{}` for a
   * provider credential, `{"via":"google"}` for an address Google proved
   * (ADR-0051 decisions 4 and 5). Never a token, name or photo.
   */
  params?: Readonly<Record<string, unknown>>;
}

/**
 * An outstanding magic link.
 *
 * The token itself is never stored — only its SHA-256. Someone reading the
 * table therefore cannot sign in as anyone; they would need the raw token,
 * which exists only in the email that was sent.
 */
export interface PendingClaim {
  tokenHash: string;
  /** The kind of credential this link proves when it is clicked. */
  kind: CredentialKind;
  /** What it proves: for `email`, the normalized address it was sent to. */
  subject: string;
  /** Decided when the link is asked for; `null` for no community (ADR-0030). */
  community: string | null;
  proofEmailsOptIn: boolean;
  createdAt: Date;
  expiresAt: Date;
  /** Legacy rows only: upgraded into a hash-only spent-link marker. */
  usedAt?: Date;
  /** The password hash and SHA-256 of the signup cookie travel together. */
  pendingPassword?: { hash: string; binding: string };
}

/** An empty hash reserves a sign-up slot using the existing password pair.
 * It is never returned from a claim lookup or eligible to spend. */
export const RESERVED_SIGNUP_HASH = "";

export interface SignupConfirmation {
  voter: Voter;
  firstTime: boolean;
  password: "saved" | "owner";
  noticeAddresses: readonly string[];
  /** For the notice: whether the existing account already held a password. */
  passwordChange?: "set" | "changed";
}

/**
 * What came of setting, changing or removing a password while signed in
 * (ADR-0052 decision 7). A write is made only while the voter's session
 * generation is still the one the request's session carries; it advances the
 * generation in the same transaction, so every other session ends. A
 * successful write also returns the email recipients for the notice.
 */
export type PasswordWrite =
  | {
      status: "set" | "changed" | "removed";
      generation: number;
      noticeAddresses: readonly string[];
    }
  /** Removal with no password held: nothing written, nothing advanced. */
  | { status: "unchanged" }
  /** The account holds no `email` credential (ADR-0052 decision 1). */
  | { status: "email_required" }
  /** The voter is gone, or its generation moved: this session is revoked. */
  | { status: "signed_out" };

export function signupEmailAddresses(
  credentials: readonly Credential[],
): string[] {
  return credentials
    .filter(({ kind }) => kind === "email")
    .map(({ value }) => value);
}

export function signupOwner(
  addresses: readonly string[],
  ownerEmail?: string,
): boolean {
  if (ownerEmail === undefined) return false;
  const owner = comparableAddress(ownerEmail);
  return addresses.some((address) => comparableAddress(address) === owner);
}

export type ClaimCap = "link" | "signup";

export function claimCap(claim: PendingClaim): ClaimCap {
  return claim.pendingPassword === undefined ? "link" : "signup";
}

export interface VoterPassword {
  hash: string;
  setAt: Date;
}

export function assertPasswordHasEmail(
  password: VoterPassword | undefined,
  credentials: readonly Credential[],
): void {
  if (
    password &&
    !credentials.some((credential) => credential.kind === "email")
  )
    throw new Error("a password requires an email credential");
}

export function checkedSessionGeneration(generation: number): number {
  if (!Number.isSafeInteger(generation) || generation < 0)
    throw new Error("invalid voter session generation");
  return generation;
}

export interface VoterPasswordSnapshot extends VoterPassword {
  sessionGeneration: number;
}

export interface PasswordReservation {
  rowId: string;
  windowStartedAt: Date;
  dayStartedAt: Date;
}

export type PasswordAttempt =
  | { allowed: true; reservation: PasswordReservation }
  | { allowed: false; blockedUntil: Date };

export interface PasswordThrottleStore {
  /** Reserve an attempt before hashing. Paused requests cannot extend a pause. */
  recordAttempt(address: EmailAddress, now: Date): Promise<PasswordAttempt>;
  /** Refund an admitted reservation once on the store that issued it. */
  refund(
    address: EmailAddress,
    reservation: PasswordReservation,
  ): Promise<void>;
  clearOnSuccess(address: EmailAddress, now: Date): Promise<void>;
}

export const PASSWORD_WINDOW_MS = 15 * 60_000;
export const PASSWORD_DAY_MS = 24 * 60 * 60_000;
export const PASSWORD_WINDOW_LIMIT = 5;
export const PASSWORD_DAY_LIMIT = 20;

export function derivePasswordThrottleKey(sessionSecret: string): Buffer {
  return Buffer.from(
    hkdfSync("sha256", sessionSecret, "", "pulse/password-throttle/v1", 32),
  );
}

export function passwordThrottleKey(sessionSecret: string) {
  const key = derivePasswordThrottleKey(sessionSecret);
  return (address: EmailAddress): string =>
    createHmac("sha256", key).update(comparableAddress(address)).digest("hex");
}

/**
 * Thrown by `VoterStore.create` and `attach` when a credential already belongs
 * to another voter. Named, because two first sign-ins for one address can race
 * — two links clicked at once — and the one that loses recovers by reading the
 * winner's voter. On `attach` it is ADR-0051's D3: anything another account
 * holds is refused, and accounts never merge.
 */
export class CredentialTakenError extends Error {
  constructor(kind: CredentialKind) {
    super(`a voter already holds this ${kind} credential`);
    this.name = "CredentialTakenError";
  }
}

/**
 * Thrown by `VoterStore.detach` for the voter's only credential: removing it
 * would leave an account nothing can sign in as (ADR-0051 decision 6; the
 * route will answer 409 `last_credential`).
 */
export class LastCredentialError extends Error {
  constructor(kind: CredentialKind) {
    super(`this ${kind} credential is the voter's last`);
    this.name = "LastCredentialError";
  }
}

/**
 * Thrown by `VoterStore.detach` when the voter does not hold the credential:
 * nobody does, or another voter does. Nothing is removed either way, and the
 * message never says which.
 */
export class CredentialNotHeldError extends Error {
  constructor(kind: CredentialKind) {
    super(`the voter does not hold this ${kind} credential`);
    this.name = "CredentialNotHeldError";
  }
}

export interface VoterStore {
  /** The voter holding this credential, if anyone does. */
  byCredential(kind: CredentialKind, value: string): Promise<Voter | undefined>;
  byId(id: string): Promise<Voter | undefined>;
  /**
   * Every credential a voter holds, earliest proved first (ties by kind, then
   * value, in byte order), `params` always present. Empty for an unknown
   * voter. A stored kind this build does not know is refused.
   */
  credentials(voterId: string): Promise<readonly Credential[]>;
  /**
   * Write a voter and its first credentials — one, or several at once (a
   * Google sign-in that also proves an address, ADR-0051) — all or none.
   * Throws `CredentialTakenError` when any of them already belongs to a
   * voter, and then no voter and no credential has been written. At least one
   * credential is required, of a kind this build knows, and no pair twice.
   *
   * `voter.assurance` is not stored as given: the stored level is the highest
   * the credentials confer (`assuranceOfAll`), as the address comes from the
   * credential and not from the voter.
   */
  create(
    voter: NewVoter,
    credentials: Credential | readonly Credential[],
    password?: VoterPassword,
  ): Promise<Voter>;
  /**
   * Add a credential to an existing voter and recompute its assurance, in one
   * transaction. Throws `CredentialTakenError` when another voter holds it
   * (D3: refused, never moved, never merged). Attaching one the voter already
   * holds changes nothing and is not an error. Undefined for an unknown voter.
   */
  attach(voterId: string, credential: Credential): Promise<Voter | undefined>;
  /**
   * Remove one of the voter's credentials and recompute its assurance, in one
   * transaction. Throws `LastCredentialError` for its only one and
   * `CredentialNotHeldError` when the voter does not hold it. Undefined for an
   * unknown voter.
   */
  detach(
    voterId: string,
    kind: CredentialKind,
    value: string,
  ): Promise<Voter | undefined>;
  getPassword(voterId: string): Promise<VoterPassword | undefined>;
  /**
   * Read before verifying and use this generation when issuing the session.
   * A null ID runs the same lookup and matches no account.
   */
  getPasswordWithGeneration(
    voterId: string | null,
  ): Promise<VoterPasswordSnapshot | undefined>;
  /** Save the password and advance the generation atomically. Undefined without a held email. */
  upsertPassword(
    voterId: string,
    password: VoterPassword,
  ): Promise<number | undefined>;
  rehashPassword(
    voterId: string,
    verifiedHash: string,
    newHash: string,
  ): Promise<boolean>;
  deletePassword(voterId: string): Promise<void>;
  /**
   * Set or replace the password of a signed-in voter whose session carries
   * `expectedGeneration`, advancing the generation in the same transaction.
   * Serialized with attach, detach and sign-out on the voter's row.
   */
  replacePassword(
    voterId: string,
    password: VoterPassword,
    expectedGeneration: number,
  ): Promise<PasswordWrite>;
  /**
   * Remove the password under the same generation check, advancing the
   * generation in the same transaction. `unchanged` when none is held.
   */
  removePassword(
    voterId: string,
    expectedGeneration: number,
  ): Promise<PasswordWrite>;
  /** Change the opt-in. The one field about a voter that is theirs to change. */
  setProofEmails(id: string, optIn: boolean): Promise<Voter | undefined>;
  /** Atomically revoke every session in the current generation. */
  advanceSessionGeneration(id: string): Promise<Voter | undefined>;
}

export interface ClaimStore {
  /** Check the claim's cap and write atomically. False means the cap was full. */
  putIfBelowCap(claim: PendingClaim, maxLive: number): Promise<boolean>;
  reserveSignup(
    claim: PendingClaim,
    binding: string,
    maxLive: number,
  ): Promise<boolean>;
  /** Publish a reserved claim only if the reservation is still live. */
  commitSignupHash(
    tokenHash: string,
    hash: string,
    now: Date,
  ): Promise<boolean>;
  /** Spend the ready claim and apply its account changes together. */
  confirmSignup(
    claim: PendingClaim,
    account: NewVoter,
    password: VoterPassword,
    ownerEmail?: string,
  ): Promise<SignupConfirmation | undefined>;
  byTokenHash(tokenHash: string): Promise<PendingClaim | undefined>;
  /** Hash-only replay marker: no address or other claim data is retained. */
  wasUsed(tokenHash: string): Promise<boolean>;
  /**
   * Spend an unexpired link: delete its pending row and retain only its hash.
   * Returns false if expired, already spent, or missing. Checking, deleting
   * and remembering the hash are atomic: two clicks cannot both spend it.
   */
  markUsed(tokenHash: string, usedAt: Date): Promise<boolean>;
  /** Ready, unexpired claims in one cap. The default returns ordinary links. */
  liveFor(
    kind: CredentialKind,
    subject: string,
    now: Date,
    cap?: ClaimCap,
  ): Promise<readonly PendingClaim[]>;
  /**
   * Forget a link nobody can ever hold: its email was refused by the provider,
   * so it never left pulse. It stops counting against the address's live-link
   * cap (P4a). A spent-link hash marker is left alone, so a second click still
   * hears "already used"; an unknown hash changes nothing.
   */
  discard(tokenHash: string): Promise<void>;
  /**
   * Remove expired pending links and replay markers at or before the supplied
   * cutoff. Legacy markers with no timestamp are dated `now` first, so an
   * upgrade preserves them for a complete retention window.
   */
  purgeExpired(now: Date, usedBefore: Date): Promise<void>;
}

/**
 * The address a voter with these credentials shows: the earliest-proved
 * `email` one, ties by value, so the answer never depends on row order. The
 * Postgres store's `EMAIL_OF_VOTER` reads in the same order.
 */
export function emailOfAll(credentials: readonly Credential[]): string | null {
  const emails = credentials.filter((c) => c.kind === "email");
  emails.sort(
    (a, b) =>
      a.verifiedAt.getTime() - b.verifiedAt.getTime() ||
      compareBytes(a.value, b.value),
  );
  return emails[0]?.value ?? null;
}

/**
 * The checks `create` makes before it writes anything, shared so both stores
 * refuse the same input the same way: at least one credential, each of a kind
 * this build knows, and no pair twice.
 */
export function firstCredentials(
  credentials: Credential | readonly Credential[],
): readonly Credential[] {
  const list: readonly Credential[] = isCredentialList(credentials)
    ? credentials
    : [credentials];
  if (list.length === 0) {
    throw new Error("a voter is created with at least one credential");
  }
  const seen = new Set<string>();
  for (const credential of list) {
    parseCredentialKind(credential.kind);
    const key = credentialKey(credential.kind, credential.value);
    if (seen.has(key)) {
      throw new Error(`the same ${credential.kind} credential was given twice`);
    }
    seen.add(key);
  }
  return list;
}

function isCredentialList(
  credentials: Credential | readonly Credential[],
): credentials is readonly Credential[] {
  return Array.isArray(credentials);
}

/** A credential as every store hands it back: a copy, `params` always present. */
export function storedCredential(credential: Credential): Credential {
  return {
    kind: credential.kind,
    value: credential.value,
    verifiedAt: new Date(credential.verifiedAt.getTime()),
    params: structuredClone({ ...(credential.params ?? {}) }),
  };
}

/** Earliest proved first, then by kind, then by value: `credentials()` order. */
export function credentialOrder(a: Credential, b: Credential): number {
  return (
    a.verifiedAt.getTime() - b.verifiedAt.getTime() ||
    compareBytes(a.kind, b.kind) ||
    compareBytes(a.value, b.value)
  );
}

/**
 * Byte order, as Postgres sorts under `collate "C"`, never the locale's, so
 * both stores break every tie the same way.
 */
function compareBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

export class InMemoryVoterStore implements VoterStore {
  readonly #passwords = new Map<string, VoterPassword>();
  readonly #byId = new Map<string, NewVoter>();
  /** `kind`, `value` -> voter id: the uniqueness `voter_credential` keys on. */
  readonly #holder = new Map<string, string>();
  /** voter id -> the credentials they hold. */
  readonly #held = new Map<string, Credential[]>();

  #pending: Promise<unknown> = Promise.resolve();

  /** In-process transaction boundary shared with authoring and sign-out.
   * Work may read this store, but must not call a mutation or nest exclusive(). */
  exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#pending.then(work);
    this.#pending = result.catch(() => undefined);
    return result;
  }

  async byCredential(
    kind: CredentialKind,
    value: string,
  ): Promise<Voter | undefined> {
    const id = this.#holder.get(
      credentialKey(kind, credentialLookupValue(kind, value)),
    );
    return id === undefined ? undefined : this.#read(id);
  }

  async byId(id: string): Promise<Voter | undefined> {
    return this.#read(id);
  }

  async credentials(voterId: string): Promise<readonly Credential[]> {
    return (this.#held.get(voterId) ?? [])
      .map(storedCredential)
      .sort(credentialOrder);
  }

  async create(
    voter: NewVoter,
    credentials: Credential | readonly Credential[],
    password?: VoterPassword,
  ): Promise<Voter> {
    return this.exclusive(async () =>
      this.#create(voter, credentials, password),
    );
  }

  #create(
    voter: NewVoter,
    credentials: Credential | readonly Credential[],
    password?: VoterPassword,
  ): Voter {
    const list = firstCredentials(credentials);
    assertPasswordHasEmail(password, list);
    // Every check before any write, so a refusal leaves nothing behind.
    for (const credential of list) {
      if (this.#holder.has(credentialKey(credential.kind, credential.value)))
        throw new CredentialTakenError(credential.kind);
    }
    // The id is the voter everywhere else: a second voter under it would
    // leave the first address signing in as someone else.
    if (this.#byId.has(voter.id)) {
      throw new Error(`a voter already has the id ${voter.id}`);
    }
    const initialPassword = password && structuredClone(password);
    // The stated level is not stored: it comes from the credentials, as
    // the address does (`#read` replaces any stale one handed in).
    this.#byId.set(voter.id, {
      ...voter,
      assurance: assuranceOfAll(list.map((c) => c.kind)),
    });
    this.#held.set(voter.id, list.map(storedCredential));
    for (const credential of list)
      this.#holder.set(
        credentialKey(credential.kind, credential.value),
        voter.id,
      );
    if (initialPassword) this.#passwords.set(voter.id, initialPassword);
    return this.#read(voter.id) as Voter;
  }

  /** Called by the claim store under exclusive(), with no await between the
   * claim check, account mutation and spend. */
  applySignup(
    claim: PendingClaim,
    account: NewVoter,
    password: VoterPassword,
    ownerEmail?: string,
  ): SignupConfirmation {
    const holder = this.#holder.get(credentialKey(claim.kind, claim.subject));
    const existing = holder === undefined ? undefined : this.#read(holder);
    if (!existing) {
      const owner = signupOwner([claim.subject], ownerEmail);
      const voter = this.#create(
        account,
        {
          kind: claim.kind,
          value: claim.subject,
          verifiedAt: account.claimedAt,
        },
        owner ? undefined : password,
      );
      return {
        voter,
        firstTime: true,
        password: owner ? "owner" : "saved",
        noticeAddresses: [],
      };
    }

    const addresses = signupEmailAddresses(
      [...(this.#held.get(existing.id) ?? [])].sort(credentialOrder),
    );
    const owner = signupOwner(addresses, ownerEmail);
    const optedIn = {
      ...existing,
      proofEmailsOptIn: existing.proofEmailsOptIn || claim.proofEmailsOptIn,
    };
    const replaced = this.#passwords.has(existing.id);
    const voter = owner ? optedIn : this.#savePassword(optedIn, password);
    if (owner) this.#byId.set(voter.id, voter);
    return {
      voter,
      firstTime: false,
      password: owner ? "owner" : "saved",
      noticeAddresses: owner ? [] : addresses,
      ...(!owner && { passwordChange: replaced ? "changed" : "set" }),
    };
  }

  async attach(
    voterId: string,
    credential: Credential,
  ): Promise<Voter | undefined> {
    parseCredentialKind(credential.kind);
    return this.exclusive(async () => {
      if (!this.#byId.has(voterId)) return undefined;
      const held = this.#held.get(voterId);
      const key = credentialKey(credential.kind, credential.value);
      const holder = this.#holder.get(key);
      if (holder !== undefined && holder !== voterId)
        throw new CredentialTakenError(credential.kind);
      if (holder === undefined) {
        this.#holder.set(key, voterId);
        this.#held.set(voterId, [
          ...(held ?? []),
          storedCredential(credential),
        ]);
        this.#recompute(voterId);
      }
      return this.#read(voterId);
    });
  }

  async detach(
    voterId: string,
    kind: CredentialKind,
    value: string,
  ): Promise<Voter | undefined> {
    return this.exclusive(async () => {
      if (!this.#byId.has(voterId)) return undefined;
      // Normalised as `byCredential` is, so any spelling it finds detaches.
      const stored = credentialLookupValue(kind, value);
      const key = credentialKey(kind, stored);
      if (this.#holder.get(key) !== voterId)
        throw new CredentialNotHeldError(kind);
      const held = this.#held.get(voterId) ?? [];
      if (held.length <= 1) throw new LastCredentialError(kind);
      const remaining = held.filter(
        (c) => !(c.kind === kind && c.value === stored),
      );
      this.#held.set(voterId, remaining);
      if (kind === "email" && emailOfAll(remaining) === null)
        this.#passwords.delete(voterId);
      this.#holder.delete(key);
      this.#recompute(voterId);
      return this.#read(voterId);
    });
  }

  async getPassword(voterId: string): Promise<VoterPassword | undefined> {
    const password = this.#passwords.get(voterId);
    return password && structuredClone(password);
  }

  async getPasswordWithGeneration(
    voterId: string | null,
  ): Promise<VoterPasswordSnapshot | undefined> {
    if (voterId === null) return undefined;
    const password = this.#passwords.get(voterId);
    const voter = this.#byId.get(voterId);
    if (!password || !voter) return undefined;
    return {
      ...structuredClone(password),
      sessionGeneration: voter.sessionGeneration ?? 0,
    };
  }

  async upsertPassword(
    voterId: string,
    password: VoterPassword,
  ): Promise<number | undefined> {
    return this.exclusive(async () => {
      const voter = this.#read(voterId);
      if (voter?.email == null) return undefined;
      return this.#savePassword(voter, password).sessionGeneration;
    });
  }

  #savePassword(voter: Voter, password: VoterPassword) {
    // Stage all fallible work before updating either record.
    const sessionGeneration = checkedSessionGeneration(
      (voter.sessionGeneration ?? 0) + 1,
    );
    const updated = { ...voter, sessionGeneration };
    this.#passwords.set(voter.id, structuredClone(password));
    this.#byId.set(voter.id, updated);
    return updated;
  }

  async deletePassword(voterId: string): Promise<void> {
    await this.exclusive(async () => {
      this.#passwords.delete(voterId);
    });
  }

  async replacePassword(
    voterId: string,
    password: VoterPassword,
    expectedGeneration: number,
  ): Promise<PasswordWrite> {
    return this.exclusive(async () => {
      const voter = this.#read(voterId);
      if ((voter?.sessionGeneration ?? 0) !== expectedGeneration || !voter)
        return { status: "signed_out" };
      if (voter.email === null) return { status: "email_required" };
      const noticeAddresses = signupEmailAddresses(
        await this.credentials(voterId),
      );
      const replaced = this.#passwords.has(voterId);
      const saved = this.#savePassword(voter, password);
      return {
        status: replaced ? "changed" : "set",
        generation: saved.sessionGeneration,
        noticeAddresses,
      };
    });
  }

  async removePassword(
    voterId: string,
    expectedGeneration: number,
  ): Promise<PasswordWrite> {
    return this.exclusive(async () => {
      const voter = this.#byId.get(voterId);
      if ((voter?.sessionGeneration ?? 0) !== expectedGeneration || !voter)
        return { status: "signed_out" };
      if (!this.#passwords.has(voterId)) return { status: "unchanged" };
      const noticeAddresses = signupEmailAddresses(
        await this.credentials(voterId),
      );
      // Stage the fallible step before changing either record.
      const generation = checkedSessionGeneration(
        (voter.sessionGeneration ?? 0) + 1,
      );
      this.#passwords.delete(voterId);
      this.#byId.set(voterId, { ...voter, sessionGeneration: generation });
      return { status: "removed", generation, noticeAddresses };
    });
  }

  async rehashPassword(
    voterId: string,
    verifiedHash: string,
    newHash: string,
  ): Promise<boolean> {
    return this.exclusive(async () => {
      const current = this.#passwords.get(voterId);
      if (!current || current.hash !== verifiedHash) return false;
      this.#passwords.set(voterId, { ...current, hash: newHash });
      return true;
    });
  }

  async setProofEmails(id: string, optIn: boolean): Promise<Voter | undefined> {
    return this.exclusive(async () => {
      const voter = this.#byId.get(id);
      if (!voter) return undefined;
      this.#byId.set(id, { ...voter, proofEmailsOptIn: optIn });
      return this.#read(id);
    });
  }

  async advanceSessionGeneration(id: string): Promise<Voter | undefined> {
    return this.exclusive(async () => {
      const voter = this.#byId.get(id);
      if (!voter) return undefined;
      this.#byId.set(id, {
        ...voter,
        sessionGeneration: checkedSessionGeneration(
          (voter.sessionGeneration ?? 0) + 1,
        ),
      });
      return this.#read(id);
    });
  }

  /** The level is the highest any held credential confers (ADR-0051). */
  #recompute(id: string): void {
    const voter = this.#byId.get(id);
    if (!voter) return;
    const kinds = (this.#held.get(id) ?? []).map((c) => c.kind);
    this.#byId.set(id, { ...voter, assurance: assuranceOfAll(kinds) });
  }

  #read(id: string): Voter | undefined {
    const row = this.#byId.get(id);
    return row
      ? { ...row, email: emailOfAll(this.#held.get(id) ?? []) }
      : undefined;
  }
}

/** Older callers can supply opaque credential values. Preserve exact lookup for those. */
export function credentialLookupValue(
  kind: CredentialKind,
  value: string,
): string {
  if (kind !== "email") return value;
  try {
    return comparableAddress(value);
  } catch (error) {
    if (error instanceof InvalidEmailError) return value;
    throw error;
  }
}

/** JSON of the pair, so no choice of value can collide with another pair. */
function credentialKey(kind: CredentialKind, value: string): string {
  return JSON.stringify([kind, value]);
}

/** The voter a store hands back: the row, with the address its credential gave. */
export function voterWith(voter: NewVoter, email: string | null): Voter {
  return { ...voter, email };
}

export class InMemoryClaimStore implements ClaimStore {
  readonly #claims = new Map<string, PendingClaim>();
  readonly #used = new Map<string, Date>();

  constructor(private readonly voters?: InMemoryVoterStore) {}

  reserveSignup(
    claim: PendingClaim,
    binding: string,
    maxLive: number,
  ): Promise<boolean> {
    return this.putIfBelowCap(
      {
        ...claim,
        pendingPassword: { hash: RESERVED_SIGNUP_HASH, binding },
      },
      maxLive,
    );
  }

  async commitSignupHash(
    tokenHash: string,
    hash: string,
    now: Date,
  ): Promise<boolean> {
    if (hash === RESERVED_SIGNUP_HASH) throw new Error("empty signup hash");
    const claim = this.#claims.get(tokenHash);
    if (
      !claim ||
      claim.pendingPassword?.hash !== RESERVED_SIGNUP_HASH ||
      claim.usedAt !== undefined ||
      claim.expiresAt <= now
    )
      return false;
    claim.pendingPassword.hash = hash;
    return true;
  }

  async confirmSignup(
    claim: PendingClaim,
    account: NewVoter,
    password: VoterPassword,
    ownerEmail?: string,
  ): Promise<SignupConfirmation | undefined> {
    const voters = this.voters;
    if (!voters) throw new Error("signup requires a paired voter store");
    return voters.exclusive(async () => {
      const pending = this.#spendable(claim.tokenHash, account.claimedAt);
      if (!pending?.pendingPassword) return undefined;
      const confirmed = voters.applySignup(
        pending,
        account,
        password,
        ownerEmail,
      );
      this.#spend(pending.tokenHash, account.claimedAt);
      return confirmed;
    });
  }

  async putIfBelowCap(claim: PendingClaim, maxLive: number): Promise<boolean> {
    claim = structuredClone(claim);
    if (claim.kind === "email")
      claim.subject = comparableAddress(claim.subject);
    if (
      this.#liveFor(claim.kind, claim.subject, claim.createdAt, claimCap(claim))
        .length >= maxLive
    )
      return false;
    // A sign-in-link write sweeps expired rows for every address. The same
    // application clock that dates this link defines the expiry boundary.
    for (const [hash, pending] of this.#claims)
      if (pending.expiresAt <= claim.createdAt) this.#claims.delete(hash);
    this.#claims.set(claim.tokenHash, claim);
    return true;
  }

  async byTokenHash(tokenHash: string): Promise<PendingClaim | undefined> {
    const claim = this.#claims.get(tokenHash);
    return claim && claim.pendingPassword?.hash !== RESERVED_SIGNUP_HASH
      ? structuredClone(claim)
      : undefined;
  }

  async wasUsed(tokenHash: string): Promise<boolean> {
    return this.#used.has(tokenHash);
  }

  async markUsed(tokenHash: string, usedAt: Date): Promise<boolean> {
    if (!this.#spendable(tokenHash, usedAt)) return false;
    this.#spend(tokenHash, usedAt);
    return true;
  }

  #spendable(tokenHash: string, usedAt: Date): PendingClaim | undefined {
    const claim = this.#claims.get(tokenHash);
    if (
      claim &&
      claim.pendingPassword?.hash !== RESERVED_SIGNUP_HASH &&
      claim.usedAt === undefined &&
      claim.expiresAt > usedAt
    )
      return claim;
    return undefined;
  }

  #spend(tokenHash: string, usedAt: Date): void {
    this.#claims.delete(tokenHash);
    this.#used.set(tokenHash, usedAt);
  }

  async purgeExpired(now: Date, usedBefore: Date): Promise<void> {
    for (const [hash, claim] of this.#claims) {
      if (claim.expiresAt <= now) this.#claims.delete(hash);
    }
    for (const [hash, usedAt] of this.#used) {
      if (usedAt <= usedBefore) this.#used.delete(hash);
    }
  }

  async discard(tokenHash: string): Promise<void> {
    if (this.#claims.get(tokenHash)?.usedAt === undefined) {
      this.#claims.delete(tokenHash);
    }
  }

  async liveFor(
    kind: CredentialKind,
    subject: string,
    now: Date,
    cap: ClaimCap = "link",
  ): Promise<readonly PendingClaim[]> {
    return this.#liveFor(kind, subject, now, cap)
      .filter((claim) => claim.pendingPassword?.hash !== RESERVED_SIGNUP_HASH)
      .map((claim) => structuredClone(claim));
  }

  #liveFor(kind: CredentialKind, subject: string, now: Date, cap: ClaimCap) {
    const comparable = kind === "email" ? comparableAddress(subject) : subject;
    return [...this.#claims.values()].filter(
      (c) =>
        c.kind === kind &&
        c.subject === comparable &&
        claimCap(c) === cap &&
        c.usedAt === undefined &&
        c.expiresAt > now,
    );
  }
}

interface ThrottleRow {
  rowId: string;
  attempts: number;
  windowStartedAt: number;
  dayAttempts: number;
  dayStartedAt: number;
  blockedUntil: number;
}

export class InMemoryPasswordThrottleStore implements PasswordThrottleStore {
  readonly #rows = new Map<string, ThrottleRow>();
  readonly #refundable = new WeakMap<PasswordReservation, string>();
  readonly #key: ReturnType<typeof passwordThrottleKey>;

  constructor(sessionSecret: string) {
    this.#key = passwordThrottleKey(sessionSecret);
  }

  async recordAttempt(
    address: EmailAddress,
    at: Date,
  ): Promise<PasswordAttempt> {
    const key = this.#key(address);
    const now = at.getTime();
    this.#sweep(now);
    const row = this.#rows.get(key) ?? {
      rowId: randomUUID(),
      attempts: 0,
      windowStartedAt: now,
      dayAttempts: 0,
      dayStartedAt: now,
      blockedUntil: -Infinity,
    };
    const blockedUntil = Math.max(
      row.blockedUntil,
      row.dayAttempts >= PASSWORD_DAY_LIMIT
        ? row.dayStartedAt + PASSWORD_DAY_MS
        : -Infinity,
    );
    if (blockedUntil > now)
      return { allowed: false, blockedUntil: new Date(blockedUntil) };
    if (row.windowStartedAt <= now - PASSWORD_WINDOW_MS) {
      row.windowStartedAt = now;
      row.attempts = 0;
    }
    if (row.dayStartedAt <= now - PASSWORD_DAY_MS) {
      row.dayStartedAt = now;
      row.dayAttempts = 0;
    }
    row.attempts++;
    row.dayAttempts++;
    row.blockedUntil =
      row.attempts >= PASSWORD_WINDOW_LIMIT
        ? now + PASSWORD_WINDOW_MS
        : -Infinity;
    this.#rows.set(key, row);
    const reservation = {
      rowId: row.rowId,
      windowStartedAt: new Date(row.windowStartedAt),
      dayStartedAt: new Date(row.dayStartedAt),
    };
    this.#refundable.set(reservation, key);
    return { allowed: true, reservation };
  }

  async refund(
    address: EmailAddress,
    reservation: PasswordReservation,
  ): Promise<void> {
    const key = this.#key(address);
    if (this.#refundable.get(reservation) !== key) return;
    this.#refundable.delete(reservation);
    const row = this.#rows.get(key);
    if (!row || row.rowId !== reservation.rowId) return;
    if (row.dayStartedAt === reservation.dayStartedAt.getTime())
      row.dayAttempts = Math.max(0, row.dayAttempts - 1);
    if (row.windowStartedAt === reservation.windowStartedAt.getTime()) {
      row.attempts = Math.max(0, row.attempts - 1);
      if (row.attempts < PASSWORD_WINDOW_LIMIT) row.blockedUntil = -Infinity;
    }
  }

  async clearOnSuccess(address: EmailAddress, at: Date): Promise<void> {
    this.#rows.delete(this.#key(address));
    this.#sweep(at.getTime());
  }

  #sweep(now: number): void {
    for (const [key, row] of this.#rows) {
      if (
        row.dayStartedAt < now - PASSWORD_DAY_MS &&
        row.windowStartedAt <= now - PASSWORD_WINDOW_MS &&
        row.blockedUntil <= now
      )
        this.#rows.delete(key);
    }
  }
}
