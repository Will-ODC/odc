/**
 * Passwords for pulse (ADR-0052, build step 3): the rules a new password must
 * meet, the scrypt hash it is stored as, the check against it, and the gate
 * that bounds how many hashes run at once. No storage and no routes live here.
 *
 * A password is a secret on an account, never a credential (ADR-0052
 * decision 1). Nothing in this module logs: a password, a hash or an address
 * must never reach a log line (decision 6).
 */
import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
  type ScryptOptions,
} from "node:crypto";
import { readFileSync } from "node:fs";
import type { EmailAddress } from "./email.js";

// ---------------------------------------------------------------------------
// Rules (decision 4: NIST SP 800-63B; the minimum is the operator's, O2)
// ---------------------------------------------------------------------------

/** Fewest code points a password may have, after NFKC. */
export const MIN_PASSWORD_LENGTH = 8;
/** Most code points a password may have, after NFKC. */
export const MAX_PASSWORD_LENGTH = 256;
/**
 * Most UTF-8 bytes any input may have before NFKC runs on it (ADR-0052): room
 * for 256 code points of any script, and a bound on the work NFKC and scrypt
 * do for an input that could never be set.
 */
export const MAX_PASSWORD_INPUT_BYTES = 1024;

/** In `u` mode a well-formed pair is one code point, so this finds lone ones. */
const LONE_SURROGATE = /\p{Cs}/u;
const CONTROL = /\p{Cc}/u;

export type PasswordRule =
  "too_short" | "too_long" | "invalid_character" | "too_common" | "is_address";

/** The one plain line each refusal says (decision 4). */
export const PASSWORD_RULE_MESSAGES: Readonly<Record<PasswordRule, string>> = {
  too_short: `Use at least ${MIN_PASSWORD_LENGTH} characters.`,
  // Not worded in ADR-0052; it names only the limit.
  too_long: `Use at most ${MAX_PASSWORD_LENGTH} characters.`,
  // Placeholder until the ADR amendment words it.
  invalid_character: "Use letters, numbers, symbols or spaces only.",
  too_common: "That password is too common. Choose another.",
  is_address: "Do not use your email address as your password.",
};

/**
 * Whether the hasher will take this input at all: bounded in length before
 * NFKC, and no lone surrogate (which UTF-8 encoding would turn into U+FFFD,
 * matching another password's hash).
 */
function hashableInput(password: string): boolean {
  return (
    password.length <= MAX_PASSWORD_INPUT_BYTES &&
    Buffer.byteLength(password, "utf8") <= MAX_PASSWORD_INPUT_BYTES &&
    !LONE_SURROGATE.test(password)
  );
}

export type PasswordCheck =
  /** `password` is the NFKC form: the one to hash. */
  | { ok: true; password: string }
  | { ok: false; rule: PasswordRule; message: string };

/**
 * The single normalization every password goes through before it is counted,
 * compared or hashed: NFKC, never trimmed. So a password typed with a
 * full-width digit or a composed accent on one keyboard matches the same
 * password typed on another.
 */
export function normalizePassword(password: string): string {
  return password.normalize("NFKC");
}

/**
 * Whether `password` may be set. No composition rules and no network check:
 * the length, the common-password list and the account's own address are the
 * whole of it. `address` is the account's address, when there is one.
 */
export function checkPassword(
  password: string,
  options: { address?: EmailAddress } = {},
): PasswordCheck {
  // Before NFKC, which can grow a string many times over.
  if (
    password.length > MAX_PASSWORD_INPUT_BYTES ||
    Buffer.byteLength(password, "utf8") > MAX_PASSWORD_INPUT_BYTES
  ) {
    return refuse("too_long");
  }
  const normalized = normalizePassword(password);
  const length = [...normalized].length;
  if (length < MIN_PASSWORD_LENGTH) return refuse("too_short");
  if (length > MAX_PASSWORD_LENGTH) return refuse("too_long");
  // A lone surrogate would be hashed as U+FFFD, so two passwords would match
  // one hash; a control character is not printable (decision 4).
  if (LONE_SURROGATE.test(normalized) || CONTROL.test(normalized)) {
    return refuse("invalid_character");
  }

  const folded = normalized.toLowerCase();
  if (isCommonPassword(folded)) return refuse("too_common");

  if (options.address !== undefined) {
    const value = options.address.value.toLowerCase();
    const local = value.slice(0, value.lastIndexOf("@"));
    if (folded === value || folded === local) return refuse("is_address");
  }
  return { ok: true, password: normalized };
}

function refuse(rule: PasswordRule): PasswordCheck {
  return { ok: false, rule, message: PASSWORD_RULE_MESSAGES[rule] };
}

// ---------------------------------------------------------------------------
// The common-password list
// ---------------------------------------------------------------------------

/**
 * The 100,000 most common passwords, bundled as a data file and reviewed by
 * its source and checksum, not line by line (ADR-0052 build step 3).
 *
 * Source: SecLists (Daniel Miessler et al., MIT licence),
 *   https://raw.githubusercontent.com/danielmiessler/SecLists/master/Passwords/Common-Credentials/xato-net-10-million-passwords-100000.txt
 * fetched 2026-11-30, the top 100,000 of Mark Burnett's ten million
 * passwords (xato.net). Stored unchanged: 100,000 lines, LF endings, ASCII.
 *
 * The checksum is checked on first use, so a file changed or mangled in
 * transit (an editor, a CRLF checkout) fails loudly instead of quietly
 * shrinking the list. Replacing the list means changing this hash and the
 * source line together, in review.
 */
export const COMMON_PASSWORDS_SHA256 =
  "1472aafa2561df5e3293aee252aee3ca660c12b399a283cf808bb01b39be388b";
export const COMMON_PASSWORDS_COUNT = 100_000;

/**
 * Copied next to the compiled module by `pnpm build` (package.json), so it
 * ships in `dist/` and in the image.
 */
const COMMON_PASSWORDS_FILE = new URL(
  "./data/common-passwords.txt",
  import.meta.url,
);

let commonPasswords: ReadonlySet<string> | undefined;

/** Read, check and fold the list once, on first use. */
export function loadCommonPasswords(): ReadonlySet<string> {
  if (commonPasswords !== undefined) return commonPasswords;
  const bytes = readFileSync(COMMON_PASSWORDS_FILE);
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== COMMON_PASSWORDS_SHA256) {
    throw new Error(
      `common-password list does not match its reviewed checksum (got ${digest})`,
    );
  }
  const lines = bytes.toString("utf8").split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines.length !== COMMON_PASSWORDS_COUNT) {
    throw new Error(
      `common-password list has ${lines.length} lines, not ${COMMON_PASSWORDS_COUNT}`,
    );
  }
  commonPasswords = new Set(
    lines.map((line) => normalizePassword(line).toLowerCase()),
  );
  return commonPasswords;
}

/** Case-insensitive, on the NFKC form. */
export function isCommonPassword(password: string): boolean {
  return loadCommonPasswords().has(normalizePassword(password).toLowerCase());
}

// ---------------------------------------------------------------------------
// Hashing (decision 3)
// ---------------------------------------------------------------------------

/**
 * scrypt cost, as stored: `ln` is log2 of N. ADR-0052 decision 3: N = 2^15,
 * r = 8, p = 3 (one of OWASP's equivalent settings, 32 MiB per hash).
 * Lowering it needs an ADR amendment.
 */
export interface ScryptParams {
  readonly ln: number;
  readonly r: number;
  readonly p: number;
}

export const SCRYPT_PARAMS: ScryptParams = Object.freeze({
  ln: 15,
  r: 8,
  p: 3,
});
export const SALT_BYTES = 16;
export const KEY_BYTES = 32;
/**
 * The dearest stored cost verify will run (ADR-0052): one step of N above the
 * current cost, same r and p, 64 MiB per hash. Anything dearer is refused
 * unverified, so a stored string cannot hold a gate slot for long.
 */
export const SCRYPT_CEILING: ScryptParams = Object.freeze({
  ln: 16,
  r: 8,
  p: 3,
});
/**
 * scrypt's memory limit. 128·N·r at the ceiling is exactly 64 MiB and scrypt
 * needs a little over that, so the limit sits above it.
 */
export const SCRYPT_MAXMEM = 96 * 1024 * 1024;

/**
 * Verified against when there is no real hash to verify (decision 3: equal
 * work), so an unknown address costs the same hash as a wrong password. Its
 * password was random and thrown away: nothing verifies against it, and it is
 * not a secret. It must carry the current parameters; a test pins that.
 */
export const DUMMY_HASH =
  "$scrypt$ln=15,r=8,p=3$e2O9D32tii55lxTUGouW/w$TKN6MkjfXVSByJSQnSfKgOnrVO9IQ3HRI/MS84yB7OQ";

/** An input `hash` will not take: over the byte limit, or a lone surrogate. */
export class UnusablePasswordInputError extends Error {
  constructor() {
    // Never quote the input: it is someone's password.
    super("password input is not usable");
    this.name = "UnusablePasswordInputError";
  }
}

/**
 * scrypt refused to run at a cost: the hasher was made with an out-of-range
 * cost. Never scrypt's own error, which could carry its options.
 */
export class UnsupportedPasswordHashError extends Error {
  constructor() {
    // Never quote the stored string: it is a hash of someone's password.
    super("scrypt refused the password hash cost");
    this.name = "UnsupportedPasswordHashError";
  }
}

interface ParsedHash {
  readonly params: ScryptParams;
  readonly salt: Buffer;
  readonly key: Buffer;
}

/** Unpadded standard base64, as PHC strings use. */
const B64 = "[A-Za-z0-9+/]+";
const PHC_SCRYPT = new RegExp(
  `^\\$scrypt\\$ln=([1-9][0-9]?),r=([1-9][0-9]{0,2}),p=([1-9][0-9]{0,2})\\$(${B64})\\$(${B64})$`,
);

function toB64(bytes: Buffer): string {
  return bytes.toString("base64").replace(/=+$/, "");
}

/**
 * `$scrypt$ln=15,r=8,p=3$<salt>$<key>`, so the cost travels with the hash and
 * a later change of cost, or of algorithm, needs no migration.
 */
export function encodeHash(params: ScryptParams, salt: Buffer, key: Buffer) {
  return `$scrypt$ln=${params.ln},r=${params.r},p=${params.p}$${toB64(salt)}$${toB64(key)}`;
}

function parseHash(stored: string): ParsedHash | undefined {
  const match = PHC_SCRYPT.exec(stored);
  if (match === null) return undefined;
  const [, ln, r, p, salt, key] = match as unknown as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const parsed = {
    params: { ln: Number(ln), r: Number(r), p: Number(p) },
    salt: Buffer.from(salt, "base64"),
    key: Buffer.from(key, "base64"),
  };
  // Re-encoding must give back the same string, or the base64 was not canonical.
  if (encodeHash(parsed.params, parsed.salt, parsed.key) !== stored) {
    return undefined;
  }
  if (
    parsed.salt.length < 16 ||
    parsed.key.length < 16 ||
    parsed.key.length > 64
  ) {
    return undefined;
  }
  return parsed;
}

function sameParams(a: ScryptParams, b: ScryptParams): boolean {
  return a.ln === b.ln && a.r === b.r && a.p === b.p;
}

/**
 * Whether a stored cost may be verified against. The stored string is not
 * trusted to name its own cost: a cheaper one would check a guess quickly
 * (lowering the cost needs an ADR amendment, so no real hash is cheaper), and
 * a dearer one would hold a gate slot as long as it liked. So each of ln, r
 * and p must lie between the current cost's and `SCRYPT_CEILING`'s.
 */
function costAllowed(stored: ScryptParams, current: ScryptParams): boolean {
  return (
    stored.ln >= current.ln &&
    stored.ln <= SCRYPT_CEILING.ln &&
    stored.r >= current.r &&
    stored.r <= SCRYPT_CEILING.r &&
    stored.p >= current.p &&
    stored.p <= SCRYPT_CEILING.p
  );
}

function derive(
  password: string,
  salt: Buffer,
  params: ScryptParams,
  keyLength: number,
): Promise<Buffer> {
  const options: ScryptOptions = {
    N: 2 ** params.ln,
    r: params.r,
    p: params.p,
    maxmem: SCRYPT_MAXMEM,
  };
  const input = Buffer.from(normalizePassword(password), "utf8");
  return new Promise((resolve, reject) => {
    try {
      scryptCallback(input, salt, keyLength, options, (error, key) => {
        // Never pass scrypt's own error on: map it to one this module owns.
        if (error) reject(new UnsupportedPasswordHashError());
        else resolve(key);
      });
    } catch {
      // Out-of-range options throw synchronously (a RangeError).
      reject(new UnsupportedPasswordHashError());
    }
  });
}

// ---------------------------------------------------------------------------
// The hash gate (decision 3)
// ---------------------------------------------------------------------------

/** At most this many hashes run at once in a process. */
export const MAX_CONCURRENT_HASHES = 2;
/** At most this many wait behind them; beyond that the route answers 503. */
export const MAX_QUEUED_HASHES = 16;

/**
 * The gate was full: answer 503 `busy` without hashing (decision 3, "Too many
 * people are signing in. Try again in a moment.").
 */
export class HashGateFullError extends Error {
  constructor() {
    super("password hash gate is full");
    this.name = "HashGateFullError";
  }
}

/**
 * Bounds the hashes in flight. scrypt runs on libuv's four-thread pool, which
 * DNS lookups for mail and other I/O share; an unbounded burst would stall
 * them and exhaust memory. One process holds one gate, shared by every route
 * that hashes. Only a request that has passed the per-IP and per-address
 * limits may reach it; that ordering is the routes' job.
 */
export class HashGate {
  readonly maxConcurrent: number;
  readonly maxQueued: number;
  #active = 0;
  readonly #waiting: (() => void)[] = [];

  constructor(options: { maxConcurrent?: number; maxQueued?: number } = {}) {
    this.maxConcurrent = options.maxConcurrent ?? MAX_CONCURRENT_HASHES;
    this.maxQueued = options.maxQueued ?? MAX_QUEUED_HASHES;
    // A gate with no slot would queue work that never runs.
    if (!Number.isInteger(this.maxConcurrent) || this.maxConcurrent < 1) {
      throw new RangeError("hash gate needs at least one slot");
    }
    if (!Number.isInteger(this.maxQueued) || this.maxQueued < 0) {
      throw new RangeError("hash gate queue must be a whole number");
    }
  }

  /** Hashes running now. */
  get active(): number {
    return this.#active;
  }

  /** Hashes waiting for a slot. */
  get queued(): number {
    return this.#waiting.length;
  }

  /**
   * Run `work` when a slot is free. Refuses at once, without calling `work`,
   * when every slot is taken and the queue is full.
   */
  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.#active < this.maxConcurrent) {
      this.#active += 1;
    } else if (this.#waiting.length < this.maxQueued) {
      // The slot is handed over by `#release`, so `#active` is unchanged.
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    } else {
      throw new HashGateFullError();
    }
    try {
      return await work();
    } finally {
      this.#release();
    }
  }

  #release(): void {
    const next = this.#waiting.shift();
    if (next === undefined) this.#active -= 1;
    else next();
  }
}

// ---------------------------------------------------------------------------
// The hasher
// ---------------------------------------------------------------------------

export interface PasswordHasher {
  /**
   * NFKC, a fresh salt, the current cost; through the gate. Throws
   * `UnusablePasswordInputError` without hashing for an input over
   * `MAX_PASSWORD_INPUT_BYTES` or holding a lone surrogate.
   */
  hash(password: string): Promise<string>;
  /**
   * Whether `password` matches `stored`, compared in constant time. With
   * `stored` null (no account, or no password), a stored hash `supports`
   * refuses, or an input `hash` would refuse, it verifies against the dummy
   * hash and answers false, so every refusal costs one hash. Through the
   * gate; throws `HashGateFullError` when it is full.
   */
  verify(password: string, stored: string | null): Promise<boolean>;
  /**
   * Whether `verify` would really check against `stored`: a well-formed
   * scrypt string whose cost lies between the current one and
   * `SCRYPT_CEILING`. For a caller that must log an unreadable hash (by
   * class, never the hash) or replace it; `verify` answers false either way.
   */
  supports(stored: string): boolean;
  /**
   * After a successful verify: whether `stored` was made with another
   * algorithm or cost than the current one, and should be replaced.
   */
  needsRehash(stored: string): boolean;
}

export function createPasswordHasher(
  options: { gate?: HashGate; params?: ScryptParams } = {},
): PasswordHasher {
  const gate = options.gate ?? new HashGate();
  const params = options.params ?? SCRYPT_PARAMS;

  const readable = (stored: string): ParsedHash | undefined => {
    const parsed = parseHash(stored);
    return parsed !== undefined && costAllowed(parsed.params, params)
      ? parsed
      : undefined;
  };

  // Only a test passes other parameters; it gets a dummy made with them.
  let dummy: Promise<ParsedHash> | undefined;
  const dummyHash = (): Promise<ParsedHash> => {
    if (dummy !== undefined) return dummy;
    if (sameParams(params, SCRYPT_PARAMS)) {
      dummy = Promise.resolve(parseHash(DUMMY_HASH) as ParsedHash);
      return dummy;
    }
    const made = (async () => {
      const salt = randomBytes(SALT_BYTES);
      const key = await derive(
        randomBytes(32).toString("base64"),
        salt,
        params,
        KEY_BYTES,
      );
      return { params, salt, key };
    })();
    dummy = made;
    // A failed derive is not kept: the next call tries again.
    made.catch(() => {
      if (dummy === made) dummy = undefined;
    });
    return made;
  };

  return {
    hash(password) {
      if (!hashableInput(password)) {
        return Promise.reject(new UnusablePasswordInputError());
      }
      return gate.run(async () => {
        const salt = randomBytes(SALT_BYTES);
        const key = await derive(password, salt, params, KEY_BYTES);
        return encodeHash(params, salt, key);
      });
    },

    verify(password, stored) {
      // A stored hash this build will not run, and an input no password
      // could be, are never verified: they cost one hash against the dummy
      // and never match (equal work). `supports` tells a caller which.
      const usable = hashableInput(password);
      const real = stored !== null && usable ? readable(stored) : undefined;
      return gate.run(async () => {
        const target = real ?? (await dummyHash());
        const key = await derive(
          usable ? password : "",
          target.salt,
          target.params,
          target.key.length,
        );
        return timingSafeEqual(key, target.key) && real !== undefined;
      });
    },

    supports(stored) {
      return readable(stored) !== undefined;
    },

    needsRehash(stored) {
      const parsed = parseHash(stored);
      return (
        parsed === undefined ||
        !sameParams(parsed.params, params) ||
        parsed.salt.length !== SALT_BYTES ||
        parsed.key.length !== KEY_BYTES
      );
    },
  };
}
