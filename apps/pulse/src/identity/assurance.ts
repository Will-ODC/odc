/**
 * How sure pulse is about who a voter is — the levels of sign-in decided
 * 2026-09-12 (docs/plans/pulse.md, P8 decision 1; ADR-0033), with `provider`
 * added above `email` by the operator on 2026-11-29 (ADR-0051, D8).
 *
 * **Stored as words, ordered here.** The database holds `voter.assurance` as
 * plain text and knows nothing of the order, exactly as `polls.method` holds a
 * vote method (ADR-0021). So a later level — the "twitter check" style
 * verification the operator expects above `provider` — is added to this list
 * in the right place: a code change, never a migration.
 *
 *   * `none`     — nobody vouches for this voter at all (an anonymous voter).
 *   * `link`     — they arrived through a public link; nothing proves who they are.
 *   * `email`    — they clicked a link mailed to an address, so they hold it.
 *   * `provider` — they signed in with Google or Facebook (ADR-0051).
 *
 * Nothing gates on the level today (ADR-0051 decision 4). A future gate must
 * weigh that `provider` ranks above `email` by the operator's choice, though a
 * Facebook-only account proves less to pulse than its own emailed link.
 */
export const ASSURANCE_LEVELS = ["none", "link", "email", "provider"] as const;

export type Assurance = (typeof ASSURANCE_LEVELS)[number];

/**
 * The kinds of credential a voter can hold — a `voter_credential.kind`.
 *
 *   * `email`    — value is the normalized address.
 *   * `google`   — value is the ID token's `sub`, never the address.
 *   * `facebook` — value is the app-scoped `user_id`, never an address.
 *
 * A provider credential stores the provider's stable subject id as given and
 * nothing else from the provider: no token, name or photo (ADR-0051 decisions
 * 2, 4 and 8). `voter_credential.kind` is plain text, so a new kind is added
 * here, with the level it confers below, and needs no migration.
 */
export const CREDENTIAL_KINDS = ["email", "google", "facebook"] as const;

export type CredentialKind = (typeof CREDENTIAL_KINDS)[number];

/**
 * The level each kind confers. ADR-0033 decision 3 said a kind *is* its level
 * word; ADR-0051 decision 4 amends that to this table, so two providers can
 * share one rung.
 */
const CONFERS: Readonly<Record<CredentialKind, Assurance>> = {
  email: "email",
  google: "provider",
  facebook: "provider",
};

export function isAssurance(word: string): word is Assurance {
  return (ASSURANCE_LEVELS as readonly string[]).includes(word);
}

export function isCredentialKind(word: string): word is CredentialKind {
  return (CREDENTIAL_KINDS as readonly string[]).includes(word);
}

/**
 * Read a stored level back. A word this build does not know is refused rather
 * than guessed at: reading it as `none` would quietly demote someone, and as
 * anything higher would quietly promote them.
 */
export function parseAssurance(word: string): Assurance {
  if (!isAssurance(word)) {
    throw new Error(`unknown assurance level: ${JSON.stringify(word)}`);
  }
  return word;
}

/**
 * Read a stored credential kind back, or check one before it is written. A
 * kind this build does not know is refused, never guessed at: it might confer
 * a level this build cannot rank.
 */
export function parseCredentialKind(word: string): CredentialKind {
  if (!isCredentialKind(word)) {
    throw new Error(`unknown credential kind: ${JSON.stringify(word)}`);
  }
  return word;
}

/** Negative, zero or positive as `a` is below, level with, or above `b`. */
export function compareAssurance(a: Assurance, b: Assurance): number {
  return ASSURANCE_LEVELS.indexOf(a) - ASSURANCE_LEVELS.indexOf(b);
}

/** Whether `level` meets `required` — the check a gated poll will make. */
export function meetsAssurance(level: Assurance, required: Assurance): boolean {
  return compareAssurance(level, required) >= 0;
}

/** The level a credential of this kind confers. */
export function assuranceOf(kind: CredentialKind): Assurance {
  return CONFERS[kind];
}

/**
 * A voter's level: the highest that any credential they hold confers
 * (ADR-0051 decision 4), recomputed by the voter store whenever one is added
 * or removed. `none` for a voter holding none.
 */
export function assuranceOfAll(kinds: Iterable<CredentialKind>): Assurance {
  let highest: Assurance = "none";
  for (const kind of kinds) {
    const level = assuranceOf(kind);
    if (compareAssurance(level, highest) > 0) highest = level;
  }
  return highest;
}
