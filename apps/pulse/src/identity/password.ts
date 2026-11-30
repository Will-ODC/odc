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

export type PasswordRule =
  "too_short" | "too_long" | "too_common" | "is_address";

/** The one plain line each refusal says (decision 4). */
export const PASSWORD_RULE_MESSAGES: Readonly<Record<PasswordRule, string>> = {
  too_short: `Use at least ${MIN_PASSWORD_LENGTH} characters.`,
  // Not worded in ADR-0052; it names only the limit.
  too_long: `Use at most ${MAX_PASSWORD_LENGTH} characters.`,
  too_common: "That password is too common. Choose another.",
  is_address: "Do not use your email address as your password.",
};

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
  const normalized = normalizePassword(password);
  const length = [...normalized].length;
  if (length < MIN_PASSWORD_LENGTH) return refuse("too_short");
  if (length > MAX_PASSWORD_LENGTH) return refuse("too_long");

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
/** Twice the 32 MiB a hash at the current cost needs. */
export const SCRYPT_MAXMEM = 64 * 1024 * 1024;

/**
 * Verified against when there is no real hash to verify (decision 3: equal
 * work), so an unknown address costs the same hash as a wrong password. Its
 * password was random and thrown away: nothing verifies against it, and it is
 * not a secret. It must carry the current parameters; a test pins that.
 */
export const DUMMY_HASH =
  "$scrypt$ln=15,r=8,p=3$e2O9D32tii55lxTUGouW/w$TKN6MkjfXVSByJSQnSfKgOnrVO9IQ3HRI/MS84yB7OQ";

/** A stored hash this build cannot read: corrupt, or another algorithm. */
export class UnsupportedPasswordHashError extends Error {
  constructor() {
    // Never quote the stored string: it is a hash of someone's password.
    super("stored password hash is not a supported scrypt hash");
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
    scryptCallback(input, salt, keyLength, options, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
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
  /** NFKC, a fresh salt, the current cost; through the gate. */
  hash(password: string): Promise<string>;
  /**
   * Whether `password` matches `stored`, compared in constant time. With
   * `stored` null (no account, or no password) it verifies against the dummy
   * hash and answers false, so every refusal costs one hash. Through the
   * gate; throws `HashGateFullError` when it is full and
   * `UnsupportedPasswordHashError` for a hash this build cannot read.
   */
  verify(password: string, stored: string | null): Promise<boolean>;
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

  // Only a test passes other parameters; it gets a dummy made with them.
  let dummy: Promise<ParsedHash> | undefined;
  const dummyHash = (): Promise<ParsedHash> => {
    dummy ??= sameParams(params, SCRYPT_PARAMS)
      ? Promise.resolve(parseHash(DUMMY_HASH) as ParsedHash)
      : (async () => {
          const salt = randomBytes(SALT_BYTES);
          const key = await derive(
            randomBytes(32).toString("base64"),
            salt,
            params,
            KEY_BYTES,
          );
          return { params, salt, key };
        })();
    return dummy;
  };

  return {
    hash(password) {
      return gate.run(async () => {
        const salt = randomBytes(SALT_BYTES);
        const key = await derive(password, salt, params, KEY_BYTES);
        return encodeHash(params, salt, key);
      });
    },

    verify(password, stored) {
      let real: ParsedHash | undefined;
      if (stored !== null) {
        real = parseHash(stored);
        if (real === undefined) {
          return Promise.reject(new UnsupportedPasswordHashError());
        }
      }
      return gate.run(async () => {
        const target = real ?? (await dummyHash());
        const key = await derive(
          password,
          target.salt,
          target.params,
          target.key.length,
        );
        return timingSafeEqual(key, target.key) && real !== undefined;
      });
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
