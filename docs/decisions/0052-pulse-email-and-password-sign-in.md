# ADR-0052: Pulse signs in with an email and a password

- **Status:** proposed (operator decisions O1–O5 below are open)
- **Date:** 2026-11-30
- **Phase:** 0 (pulse workstream, charter-exempt; no ticket, a planned step)
- **Builds on:** ADR-0051 (credential kinds, levels, recent sign-in, Disconnect,
  notices) and its step 2 groundwork, WIP commit `2836d77` on branch
  `pulse/547-credential-kinds`
- **Amends:** ADR-0051 decision 6's recent-sign-in rule (a password sign-in is
  a completed sign-in) and its build order (this work goes first)

## Context

The operator (2026-11-29) asked for better Pulse sign-in, in this order:
"email + password sign-up" first ("before google, unless it is in flight
already"), then Google, then adding an email while signed in, then Facebook.
Google is not in flight: ADR-0051 is accepted and only its step 2 (storage,
no routes) is pushed as WIP.

Today Pulse has no passwords (auth audit 2026-11-15: "No Pulse user password
is accepted, stored, hashed or compared"). Every sign-in is an emailed link
(ADR-0030), opened with a "Continue as" click (#681), giving a session
`__Host-pulse_session` with an issue time and a revocable generation
(ADR-0031). Identity is a credential, `voter_credential (kind, value) ->
voter_id` (ADR-0033); ADR-0051 adds the kinds `google` and `facebook`, the
levels `none < link < email < provider`, `VoterStore.attach`/`detach`,
`credentials()`, `LastCredentialError` and `CredentialNotHeldError`, a
10-minute recent-sign-in rule for Connect, Disconnect and adding an email,
and best-effort notices to the account's addresses. The owner is the account
holding the `PULSE_OWNER_EMAIL` `email` credential (ADR-0037).

Facts that shape this ADR:

- The API image is `node:22.22-alpine` (`apps/pulse/Dockerfile`). Node 22 has
  `crypto.scrypt` but no built-in Argon2 (`crypto.argon2` arrived in Node 24).
- Mail goes through Resend with the test sender until `onlinedemocracy.org` is
  verified (`memory/pulse.md`). The test sender delivers only to the Resend
  account's own address, so until verification **no one but the operator can
  receive a sign-up confirmation, an emailed link or a reset.** A password,
  once set, needs no mail to use.
- Rate limits are in memory, per instance (live caution); the pilot runs one
  API replica.
- `test/migrations.test.ts` allows only the column defaults `'{}'::jsonb` and
  `1`, and requires `timestamptz(3)`.

## Decision

1. **A password is not a credential; it is a secret on the account.** It does
   not go in `voter_credential`: that table's key `(kind, value)` says "this
   value identifies one voter", and a password identifies no one. Its hash
   would also flow out through `credentials()` and `params` into everything
   that reads credentials, including ADR-0051's `connected` list. So:
   - New table `voter_password` (decision 9), one row per voter at most.
   - A password is used **only with an address the account holds as an
     `email` credential**: password sign-in looks the account up with
     `byCredential("email", address)` (ADR-0051 decision 5's Gmail canonical
     comparison applies once that step lands; until then the normalized
     address, exactly as link sign-in does today), then checks that account's
     password.
   - It **confers no level.** `CREDENTIAL_KINDS`, `CONFERS` and
     `assuranceOfAll` in `assurance.ts` are unchanged; the account's level is
     still the highest its credentials confer, so a password account is
     `email`. The session does not record how it was made.
   - It **does not count as a way in** for `LastCredentialError`: it is
     useless without an `email` credential. When `detach` removes an account's
     last `email` credential (the account still holds Google or Facebook, or
     ADR-0051 would refuse), the password row is deleted **in the same
     transaction**, and the Disconnect notice says the password was removed.
   - An account with no `email` credential (Facebook-only, or Google on a
     non-authoritative address, ADR-0051 D7) cannot set a password: 409
     `email_required`, "Add an email address first."

   **How this builds on `2836d77`.** That commit is finished and merged as
   ADR-0051 step 2, unchanged in scope, before any password code (build step
   2). Password work then uses, and does not duplicate: `byCredential` for the
   lookup; `credentials()` to decide `email_required` and whom notices go to;
   `detach` (extended to drop the password row when the last `email` goes, in
   both stores, with conformance tests); `LastCredentialError` unchanged. It
   adds no `CredentialKind` and does not touch `CredentialNotHeldError`
   (removing a password that is not set is a no-op answering 200, decision 6).

2. **Hashing: scrypt from `node:crypto`, encoded with its parameters.**
   - Parameters: `N = 2^15`, `r = 8`, `p = 3`, a 16-byte random salt, a 32-byte
     key, `maxmem` 64 MiB. This is one of OWASP's equivalent scrypt settings
     (32 MiB per hash). Measured at about 360 ms per hash on a 4-core
     development container; the implementer measures it on Railway in the PR
     and records the figure in `DEPLOY.md`. Lowering it needs an ADR
     amendment.
   - Stored as a PHC-style string,
     `$scrypt$ln=15,r=8,p=3$<salt base64>$<key base64>`, so the parameters
     travel with the hash. Verification uses `timingSafeEqual` on the derived
     key. On a successful sign-in, a hash whose parameters or algorithm differ
     from the current ones is replaced (rehash on sign-in); a rehash does not
     advance the session generation.
   - **Why not Argon2id**, OWASP's first choice: Node 22 has none built in, and
     the libraries (`argon2` via node-gyp prebuilds, `@node-rs/argon2` via
     napi) add a native dependency on musl Alpine to the most sensitive code
     path. scrypt is memory-hard, in OpenSSL, and on OWASP's list. When the
     runtime reaches Node 24 or later, a switch to `crypto.argon2` (Argon2id,
     19 MiB, t=2, p=1) is a new prefix in the encoded string plus rehash on
     sign-in: no migration.
   - **A gate on concurrent hashes.** At most 2 hashes run at once in a
     process, queue at most 16, and beyond that the route answers 503 `busy`
     ("Too many people are signing in. Try again in a moment.") without
     hashing. scrypt runs on libuv's 4-thread pool, which DNS lookups for mail
     and other I/O share; an unbounded burst would stall them and exhaust
     memory.
   - **Equal work for unknown addresses.** When the address has no account, or
     the account has no password, the route still verifies against a fixed
     dummy hash with the current parameters, so the answer takes the same
     time.

3. **Password rules (NIST SP 800-63B).**
   - Normalized to NFKC before hashing and checking; never trimmed.
   - Length counted in code points after normalization: a minimum **set by
     the operator (O2)**, a maximum of 256. No composition rules (no "one
     digit, one symbol"), no expiry, every printable character and space
     allowed.
   - Refused: any password on a bundled list of the 10,000 most common
     passwords (from a public list with a compatible licence, cited in the PR),
     compared case-insensitively; the account's own address or its local part.
     No network check: no new outbound host, and nothing about the password
     leaves the server.
   - The refusal says which rule failed, in one plain line: "Use at least N
     characters.", "That password is too common. Choose another.", "Do not use
     your email address as your password." The client shows the minimum
     before the person types.

4. **Sign-up. The email is confirmed before a password exists** (O1
   recommended option; this section is written for it). Sign-up is today's
   open link sign-up (ADR-0030) followed by one more screen:
   - "Create an account" takes an address and sends the ordinary sign-in link
     through `POST /api/sign-in`. The answer is "Check your email" whether or
     not the address has an account (decision 7).
   - The link opens with today's "Continue as" click (#681); redeem signs the
     person in, confirms this browser's ballots (ADR-0040, ADR-0046), and the
     client goes on to "Choose a password". Setting it is
     `POST /api/me/password` (decision 6), which the fresh session satisfies.
   - `POST /api/sign-in` gains an optional `intent`, `"sign_up"` or
     `"reset"` (anything else 400), which picks the email's wording and makes
     the server's `linkFor` add a non-secret `then=password` hint to the link
     URL, so the client lands on "Choose a password" after the click on any
     device. Nothing is stored for it (no new column) and the hint grants
     nothing.
   - **The password is never carried by the link or stored with a pending
     claim.** If it were, anyone could request a sign-up for a victim's
     address with a password of the attacker's choosing; a victim who clicked
     the "confirm" email would hand the attacker a lasting way into their
     account. Setting the password in the browser that holds the confirmed
     session closes that.
   - A person can skip the password screen; the account works by link as
     today, and Account offers "Set a password" later.

5. **Password sign-in.** `POST /api/sign-in/password { email, password }`,
   Origin-checked like every sign-in write, `no-store`, JSON only, its own
   per-IP rate limit (decision 8).
   - Order: parse the address (400 `invalid_email` as today); take the
     per-address throttle (decision 8; 429 when blocked, **no hash run**);
     take the hash gate; look up the account and its password; verify (or
     verify the dummy).
   - Success: clear the address's throttle row, rehash if due, refuse an owner
     account per O3, confirm this browser's ballots exactly as
     `POST /api/sign-in/redeem` does, issue the session cookie with the current
     generation and a fresh issue time, answer
     `{ status: "signed_in", voter, firstTime: false }`.
   - Every failure that depends on the account is one answer: 401
     `invalid_credentials`, "That email and password do not match. You can
     also sign in with an emailed link." That covers an unknown address, an
     account with no password, a wrong password and (under O3 option 1) the
     owner account.
   - Logged as one line with the outcome code (`signed_in`,
     `refused:invalid`, `refused:throttled`, `refused:busy`, `refused:owner`),
     never the address, password, hash or account id. The body is never
     logged; the route is added to whatever redaction covers sign-in bodies,
     and a test asserts a password never reaches a log line.
   - **A password sign-in is a completed sign-in** for ADR-0051's recent-sign-in
     rule: it may produce a newer issue time, alongside link redeem and the
     provider callback. Nothing else may.

6. **Setting, changing and removing a password.**
   - `POST /api/me/password { password }` sets or replaces it. Origin-checked,
     session required, **recent sign-in required** (issued in the last 10
     minutes, ADR-0051; else 403 `reauth_required`), 409 `email_required` per
     decision 1, 422 with the rule message per decision 3.
   - `POST /api/me/password/remove` removes it (same checks; 200 whether or
     not one was set).
   - The current password is **not** asked for. The recent-sign-in rule is
     what protects these routes, as it protects Connect and Disconnect; asking
     for the current password as well would protect only a session stolen in
     its first 10 minutes, which can already Connect a provider (ADR-0051), and
     it would make reset a separate token type.
   - Each set, change or removal **advances the session generation** in the
     same transaction as the write, so every other session ends; the current
     session is re-issued under the new generation **keeping its original
     issue time and expiry** (ADR-0051's Disconnect rule), so changing a
     password cannot freshen a session.
   - Each sends a notice ("A password was set / changed / removed on your
     Pulse account. If this was not you, sign in with an emailed link and
     remove it.") to every `email` credential the account holds, after
     commit, best effort, faults through `logFault` as class and code only.
   - `GET /api/me` gains `hasPassword: boolean`. Never the hash, never when it
     was set.

7. **Forgotten password: sign in with an emailed link, then choose a new
   one.** There is no separate reset token. "Forgot your password?" sends the
   ordinary sign-in link with the `then=password` hint and reset wording
   ("Use this link to sign in and choose a new password"). The click is
   today's redeem with "Continue as"; the fresh session satisfies decision 6.
   This reuses the link's 256-bit token, 15-minute life, single use, the cap
   of 3 outstanding links per address and the per-IP limit, all audited
   (2026-11-15). **Reset depends on Resend delivering to any address, so on
   verifying `onlinedemocracy.org` in Resend**; until then it reaches only the
   operator's own address. `DEPLOY.md` says so.

8. **Guessing limits.**
   - **Per address, shared across instances** (in Postgres, decision 9): every
     attempt is counted **before** hashing, in one atomic upsert; a success
     clears the row. After 5 attempts in 15 minutes without a success,
     password sign-in for that address is refused for 15 minutes; after 20 in
     24 hours, until the 24 hours pass. Refusal is 429 `too_many_attempts`,
     "Too many tries. Sign in with an emailed link, or try again later." The
     key is the address, **whether or not an account holds it**, so the pause
     is no oracle. It pauses only password sign-in: the emailed link always
     works, so the pause cannot lock anyone out of their account.
   - The row key is `HMAC-SHA256(key, canonical address)` under a key derived
     from `PULSE_SESSION_SECRET` with its own label, so the table holds no
     address. Rotating the secret resets the counters, which is harmless.
     Rows older than 24 hours are deleted opportunistically on write.
   - **Per IP**, in memory per instance (the existing limiter): 20 password
     attempts per 15 minutes on `POST /api/sign-in/password`; 10 per hour on
     the set and remove routes. The live caution applies: N replicas, N times
     the allowance.
   - What happens after the pause, and whether the account holder is told, is
     O4.

9. **Migration 021** (the next free number; check `apps/pulse/migrations/` and
   open branches before taking it, live caution). Forward-only, no defaults,
   `timestamptz(3)`:
   - `voter_password (voter_id text primary key references voter(id),
hash text not null, set_at timestamptz(3) not null)`. Replaced by upsert
     on change, deleted on removal. Not an event table.
   - `password_throttle (address_key text primary key, attempts integer not
null, window_started_at timestamptz(3) not null, day_attempts integer not
null, day_started_at timestamptz(3) not null, blocked_until
timestamptz(3))`.
   - Both stores (in-memory and Postgres) gain the password and throttle
     methods behind the existing interfaces, with conformance tests; the
     Postgres throttle has a concurrency test holding a lock from a separate
     connection (live caution: `Promise.all` alone can pass by chance).

10. **Account enumeration.** No route answers differently for an address with
    or without an account: sign-up and "Forgot" always say "Check your
    email"; password sign-in has one 401 and equal hashing work; the throttle
    keys on the address. The email itself may differ (an existing account's
    sign-up email says "You already have a Pulse account; this link signs you
    in"), because only the mailbox's holder reads it. The existing
    `link_already_sent` 429 reveals an outstanding link, not an account
    (audit 2026-11-15, accepted).

11. **The owner account.** The owner check reads the `PULSE_OWNER_EMAIL`
    credential, so a password session on that account is the owner, able to
    grant posting rights. Whether the owner may use a password is O3. Under the
    recommended option, `POST /api/me/password` refuses with 403
    `owner_no_password` ("The owner account signs in with an emailed link.");
    an owner account that already has a password (for example after the
    variable changes) cannot sign in with it (decision 5's single 401, logged
    `refused:owner`), and the owner removes it from Account. #680 (owner
    re-sign-in) is unchanged.

12. **Off until switched on.** `PULSE_PASSWORD_SIGN_IN=on` enables the sign-in
    and set routes; otherwise they answer 404. ADR-0051's
    `GET /api/sign-in/providers` is built here first, answering
    `{ password: boolean }` so the client knows whether to show the password
    form; ADR-0051 step 4 adds Google to the same route rather than a second
    one. Declared in turbo `env`. Production turns it on after the security
    audit (build step 7).

## Operator decisions needed

Each has 2–3 options, recommended first. Nothing above settles them; the
decisions name the default the build assumes.

- **O1. When does a new account's password start working?**
  1. Only after the emailed link is clicked; the person chooses the password
     on the next screen (no account exists unconfirmed, nobody can plant a
     password on your address, every vote stays "confirmed by email").
  2. One form, email and password together; the password is held for that
     browser and starts working only when the link is clicked there (one
     screen, but more to build and the link must open in the same browser).
  3. The password works at once and the email is confirmed later; until then
     the account's votes count as unconfirmed (works before Resend is
     verified, but anyone can claim any address unconfirmed and it needs new
     "unconfirmed" copy and design).
- **O2. Minimum password length shown to people.**
  1. 12 characters, no other rules, common passwords refused.
  2. 15 characters (NIST's 2025 floor for a password used on its own).
  3. 8 characters (familiar, and the weakest).
- **O3. May the owner account use a password?**
  1. No; the owner signs in with the emailed link (or Google later), because a
     guessed owner password could grant posting rights.
  2. Yes, with a 15-character minimum for that account.
  3. Yes, under the same rules as everyone.
- **O4. After too many wrong passwords for one address.**
  1. Pause password sign-in for that address (15 minutes after 5 tries, a day
     after 20); the emailed link keeps working; no email is sent.
  2. The same pause, and email the account holder that someone is guessing.
  3. No pause per address; only the per-device limit.
- **O5. What the sign-in page leads with.**
  1. One email box, then "Sign in with password" or "Email me a link" as two
     equal choices (settled in the step 5 mockup).
  2. Password first, with "Email me a link instead" beneath.
  3. The link first, as today, with "Use a password" beneath.

## Build order (each its own small PR)

1. This ADR, and the operator's answers to O1–O5.
2. ADR-0051 step 2 as pushed in `2836d77`: finish its full `@odc/pulse` run,
   its `docs/plans/pulse.md` note, review, merge. No password code.
3. Server, no routes: `src/identity/password.ts` (scrypt hash, PHC encoding,
   verify, needs-rehash, NFKC rules, bundled common-password list, hash gate,
   dummy hash), migration 021, store methods on both stores with conformance
   tests, `detach` dropping the password with the last `email`.
4. Server routes: `POST /api/sign-in/password`, `POST /api/me/password`,
   `POST /api/me/password/remove`, the throttle, `hasPassword` on `/api/me`,
   the shared 10-minute recent-sign-in check (ADR-0051 step 5 reuses it),
   generation advance keeping issue time, notices, the `then=password` hint
   and reset wording, `PULSE_PASSWORD_SIGN_IN`, `GET /api/sign-in/providers`,
   owner rule (O3); `API.md`,
   `DEPLOY.md`. Tests with a fake clock; a test that no password reaches a
   log.
5. Mockup: sign-in with password, "Create an account", "Choose a password",
   "Forgot your password?", Account's password row (odc-design), for the
   operator (O5).
6. Web: those screens, the copy changes below; UI review.
7. Security audit (`odc-security-auditor`) of steps 3–6, then production on,
   once `onlinedemocracy.org` is verified in Resend (sign-up and reset need
   it).
8. Resume ADR-0051 at its step 3.

## Consequences

- People can sign in with one form and no trip to their inbox, except to sign
  up and to reset. The emailed link stays and always works, which is what
  makes the per-address pause safe.
- An account is only as strong as the weaker of its password and its
  mailbox. A reused or guessed password is a new way in that did not exist;
  notices, the guessing limits, the common-password list and O3 bound it, and
  nothing removes it. An attacker with the password can add their own email
  (ADR-0051 step 8) and Disconnect the victim's; each step is announced to
  the victim's address.
- With O1 option 1, sign-up still needs mail, so before Resend's domain is
  verified only the operator can create a password account. If the operator
  wants passwords to work before that, O1 option 3 is the only one that does,
  with its costs.
- scrypt at these settings costs about a third of a second of one core and
  32 MiB per attempt; the hash gate and per-IP limit cap the load, and a
  burst beyond the gate is refused, not queued without bound.
- No migration is needed to strengthen the hash or move to Argon2id later.
- Pulse now holds secrets worth stealing: a database copy gives slow-hashed
  passwords that people may reuse elsewhere. Backups need the same care as
  the secrets (`DEPLOY.md`).

### Documents reconciled

Edited in this PR:

- **ADR-0051**: a one-line "see ADR-0052" under its build order, for the
  recent-sign-in rule and the order. Its text is otherwise not edited (a
  dated record).
- **`docs/plans/pulse.md`** P8: one line saying a password is an account
  secret outside `voter_credential` (ADR-0052).

Owed by later PRs (the brief limits this one to the ADR):

- **ADR-0051** decision 6: "No route other than a completed sign-in (link
  redeem or provider callback)" now includes password sign-in. Not edited.
- **`apps/pulse/API.md`** line 73 ("Identity is an email address and nothing
  stronger. There are no passwords."), the new routes, `hasPassword` (step 4).
- **`apps/pulse/src/identity/claim.ts`** docstring "There is no password,
  because there is nothing here worth protecting with one" (step 4).
- **`apps/pulse-web/src/screens/SignIn.tsx`** copy "There is no password to…"
  (step 6), and `/trust` if it says sign-in is email only.
- **`apps/pulse/DEPLOY.md`**: `PULSE_PASSWORD_SIGN_IN`, the measured hash
  time, the Resend dependency for sign-up and reset, backup care (step 4).
- **`apps/pulse/README.md`**, **`apps/pulse/CLAUDE.md`** ("email magic-link
  identity" pillar, `src/identity/` layout) (step 4).
- **`memory/pulse.md`**: "no passwords exist" (twice) and the build order; at
  merge, on master.
- **`docs/audits/pulse-auth-2026-11-15.md`**: a dated record, not edited; its
  "no passwords" finding is superseded by the step 7 audit.

## Charter check

**Pulse is charter-exempt** (`apps/pulse/CLAUDE.md`). The two boundaries that
survive: no reads or writes into `services/`, `contracts/` or `tools/`
(honoured: Pulse's own tables and code only), and no copy claiming more than
is built (ADR-0039; honoured: the copy that says "there is no password"
changes in the same steps that add one, and a password sign-in confirms votes
only on accounts whose email was confirmed under O1 option 1).
