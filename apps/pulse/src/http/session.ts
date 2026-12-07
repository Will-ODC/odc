import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The signed-in cookie.
 *
 * The cookie carries the voter id, generation, issue time, expiry, and an HMAC
 * under a server secret. No session table is needed, but the voter row provides
 * the current generation:
 *
 * - `exp` is checked on every request, so a stolen cookie is useless after it
 *   passes. A `Set-Cookie` max-age would not do this: that is a request to the
 *   browser, not something the server enforces.
 * - A session carries a per-voter generation. Sign-out atomically increments
 *   that generation in shared storage, so clock skew cannot revive a cookie.
 * Legacy cookies remain readable for ballot identities, but cannot authorize
 * a voter session because they carry no generation.
 *
 * Select the names together: __Host- cookies require Secure.
 */
export function cookieNames(secureCookies: boolean) {
  const prefix = secureCookies ? "__Host-" : "";
  return {
    session: `${prefix}pulse_session`,
    ballot: `${prefix}pulse_ballot`,
    signup: `${prefix}pulse_signup`,
  };
}

/** 30 days. Long enough that voting in a later story need not mean another email. */
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

/**
 * The shortest secret the cookie signer accepts. 32 characters is the floor,
 * not the advice: generate one with `openssl rand -base64 48`.
 */
export const MIN_SESSION_SECRET_LENGTH = 32;

/** What a valid cookie proves. */
export interface SessionClaims {
  voterId: string;
  /** Missing only for old-format cookies and ballot identities. */
  generation?: number;
  issuedAt: Date;
  expiresAt: Date;
}

export class SessionSigner {
  readonly #secret: string;
  readonly #ttlSeconds: number;
  readonly #clock: () => Date;

  constructor(
    secret: string,
    options: { ttlSeconds?: number; clock?: () => Date } = {},
  ) {
    if (secret.length < MIN_SESSION_SECRET_LENGTH) {
      throw new Error(
        `session secret must be at least ${MIN_SESSION_SECRET_LENGTH} characters`,
      );
    }
    this.#secret = secret;
    this.#ttlSeconds = options.ttlSeconds ?? SESSION_TTL_SECONDS;
    this.#clock = options.clock ?? (() => new Date());
  }

  /** Session cookies include generation; ballot cookies retain their format. */
  sign(
    voterId: string,
    generation?: number,
    lifetime?: Pick<SessionClaims, "issuedAt" | "expiresAt">,
  ): string {
    if (
      generation !== undefined &&
      (!Number.isSafeInteger(generation) || generation < 0)
    ) {
      throw new Error("session generation must be a nonnegative safe integer");
    }
    const iat = lifetime?.issuedAt.getTime() ?? this.#clock().getTime();
    const exp = lifetime?.expiresAt.getTime() ?? iat + this.#ttlSeconds * 1000;
    const payload =
      generation === undefined
        ? `${voterId}.${iat}.${exp}`
        : `v1.${voterId}.${generation}.${iat}.${exp}`;
    return `${payload}.${this.#mac(payload)}`;
  }

  /** What a cookie proves, or undefined if it proves nothing or has expired. */
  verify(cookie: string | undefined): SessionClaims | undefined {
    if (!cookie) return undefined;

    // Split from the right: dotted voter ids stay intact.
    const lastDot = cookie.lastIndexOf(".");
    const payload = cookie.slice(0, lastDot);
    if (!this.#macMatches(payload, cookie.slice(lastDot + 1))) return undefined;

    // No shape check on the split itself. A cookie whose payload is missing a
    // field cannot carry a matching MAC unless it came from here, and the field
    // checks below reject whatever such a split produces — an absent field
    // reads back as an empty voter id or a non-integer timestamp. A shape guard
    // here would be a branch no input could reach, which is a branch no test
    // could hold in place.
    const expDot = payload.lastIndexOf(".");
    const iatDot = payload.lastIndexOf(".", expDot - 1);

    const hasGeneration = payload.startsWith("v1.");
    const generationDot = hasGeneration
      ? payload.lastIndexOf(".", iatDot - 1)
      : -1;
    const voterId = hasGeneration
      ? payload.slice(3, generationDot)
      : payload.slice(0, iatDot);
    // Digits only: Number("") is 0, so an empty field would otherwise read
    // back as the epoch.
    const int = (field: string) => (/^\d+$/.test(field) ? Number(field) : NaN);
    const generation = hasGeneration
      ? int(payload.slice(generationDot + 1, iatDot))
      : undefined;
    const iat = int(payload.slice(iatDot + 1, expDot));
    const exp = int(payload.slice(expDot + 1));
    if (
      voterId === "" ||
      !Number.isSafeInteger(iat) ||
      !Number.isSafeInteger(exp) ||
      (hasGeneration &&
        (generation === undefined ||
          !Number.isSafeInteger(generation) ||
          generation < 0))
    ) {
      return undefined;
    }

    const now = this.#clock().getTime();
    if (exp <= now) return undefined;

    return {
      voterId,
      ...(hasGeneration ? { generation: generation! } : {}),
      issuedAt: new Date(iat),
      expiresAt: new Date(exp),
    };
  }

  /** Seconds until a freshly signed cookie expires, for the cookie's max-age. */
  get ttlSeconds(): number {
    return this.#ttlSeconds;
  }

  #macMatches(payload: string, presented: string): boolean {
    const a = Buffer.from(presented, "utf8");
    const b = Buffer.from(this.#mac(payload), "utf8");
    // Equal-length check first: timingSafeEqual throws on a length mismatch.
    return a.length === b.length && timingSafeEqual(a, b);
  }

  #mac(payload: string): string {
    return createHmac("sha256", this.#secret)
      .update(payload, "utf8")
      .digest("base64url");
  }
}
