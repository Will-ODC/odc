/**
 * Storage for identity. Interfaces first, in-memory implementations second; the
 * Postgres versions replace the classes and leave the claim flow untouched.
 */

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
  /** Change the opt-in. The one field about a voter that is theirs to change. */
  setProofEmails(id: string, optIn: boolean): Promise<Voter | undefined>;
  /** Atomically revoke every session in the current generation. */
  advanceSessionGeneration(id: string): Promise<Voter | undefined>;
}

export interface ClaimStore {
  put(claim: PendingClaim): Promise<void>;
  byTokenHash(tokenHash: string): Promise<PendingClaim | undefined>;
  /** Hash-only replay marker: no address or other claim data is retained. */
  wasUsed(tokenHash: string): Promise<boolean>;
  /**
   * Spend an unexpired link: delete its pending row and retain only its hash.
   * Returns false if expired, already spent, or missing. Checking, deleting
   * and remembering the hash are atomic: two clicks cannot both spend it.
   */
  markUsed(tokenHash: string, usedAt: Date): Promise<boolean>;
  /** Outstanding, unexpired links for one subject — used to throttle requests. */
  liveFor(
    kind: CredentialKind,
    subject: string,
    now: Date,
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

/** The address a credential gives its voter: only an `email` one gives one. */
export function emailOf(credential: Credential): string | null {
  return credential.kind === "email" ? credential.value : null;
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
    const id = this.#holder.get(credentialKey(kind, value));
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
  ): Promise<Voter> {
    const list = firstCredentials(credentials);
    return this.exclusive(async () => {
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
      return this.#read(voter.id) as Voter;
    });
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
      const key = credentialKey(kind, value);
      if (this.#holder.get(key) !== voterId)
        throw new CredentialNotHeldError(kind);
      const held = this.#held.get(voterId) ?? [];
      if (held.length <= 1) throw new LastCredentialError(kind);
      this.#held.set(
        voterId,
        held.filter((c) => !(c.kind === kind && c.value === value)),
      );
      this.#holder.delete(key);
      this.#recompute(voterId);
      return this.#read(voterId);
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
        sessionGeneration: (voter.sessionGeneration ?? 0) + 1,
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

  async put(claim: PendingClaim): Promise<void> {
    // A sign-in-link write sweeps expired rows for every address. The same
    // application clock that dates this link defines the expiry boundary.
    for (const [hash, pending] of this.#claims)
      if (pending.expiresAt <= claim.createdAt) this.#claims.delete(hash);
    this.#claims.set(claim.tokenHash, claim);
  }

  async byTokenHash(tokenHash: string): Promise<PendingClaim | undefined> {
    return this.#claims.get(tokenHash);
  }

  async wasUsed(tokenHash: string): Promise<boolean> {
    return this.#used.has(tokenHash);
  }

  async markUsed(tokenHash: string, usedAt: Date): Promise<boolean> {
    const claim = this.#claims.get(tokenHash);
    if (!claim || claim.usedAt !== undefined || claim.expiresAt <= usedAt)
      return false;
    this.#claims.delete(tokenHash);
    this.#used.set(tokenHash, usedAt);
    return true;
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
  ): Promise<readonly PendingClaim[]> {
    return [...this.#claims.values()].filter(
      (c) =>
        c.kind === kind &&
        c.subject === subject &&
        c.usedAt === undefined &&
        c.expiresAt > now,
    );
  }
}
