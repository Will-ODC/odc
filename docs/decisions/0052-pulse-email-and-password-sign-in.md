# ADR-0052: Pulse signs in with an email and a password

- **Status:** accepted (operator decisions O1–O5, 2026-11-30)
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
no routes) is pushed as WIP. On 2026-11-30 the operator answered O1–O5 below
and wanted to be sure an account can be created directly on the app; it can
(decision 4).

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
  receive a sign-up confirmation or a fallback link.** A confirmed password
  needs no mail to use.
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
   - New table `voter_password` (decision 10), one row per voter at most.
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
   (removing a password that is not set is a no-op answering 200, decision 7).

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
     memory. Sign-up, sign-in and setting a password all pass through it.
   - **Equal work for unknown addresses.** When the address has no account, or
     the account has no password, password sign-in still verifies against a
     fixed dummy hash with the current parameters, so the answer takes the
     same time.

3. **Password rules (NIST SP 800-63B; minimum decided by the operator, O2).**
   - Normalized to NFKC before hashing and checking; never trimmed.
   - Length counted in code points after normalization: **at least 8**, at
     most 256. No composition rules (no "one digit, one symbol"), no forced
     rotation, every printable character and space allowed.
   - Refused: any password on a bundled list of the 100,000 most common
     breached passwords (from a public list with a compatible licence, cited
     in the PR), compared case-insensitively; the account's own address or its
     local part. No network check: no new outbound host, and nothing about the
     password leaves the server. With an 8-character floor this list and the
     guessing limits (decision 9) carry the weight that a longer minimum would.
   - The refusal says which rule failed, in one plain line: "Use at least 8
     characters.", "That password is too common. Choose another.", "Do not use
     your email address as your password." The client shows the minimum
     before the person types.

4. **Sign-up: one form, email and password together; the password starts
   working when the emailed confirm link is clicked** (O1, option 2).
   - `POST /api/sign-up { email, password, proofEmailsOptIn?, community? }`,
     Origin-checked, `no-store`, JSON only, per-IP limit (decision 9). Order:
     validate the body; check the password rules (422 with the rule message);
     resolve the community exactly as `POST /api/sign-in` does (422
     `choose_community` answers **before** any hash, so the picker costs no
     scrypt); take the hash gate; hash the password; write the pending claim
     and send the confirm email. Its other answers are `POST /api/sign-in`'s
     (`sent`, `invalid_email`, `unknown_community`, `link_already_sent`,
     `send_failed`); `sent` says "Check your email to confirm your account."
   - **No account exists until the link is clicked.** Until then a password
     sign-in for that address is the ordinary 401 (decision 6), and votes cast
     in the meantime are this browser's anonymous ballots, confirmed on
     redeem as today (ADR-0040, ADR-0046). An unconfirmed address cannot vote
     as an account, because there is none.
   - **Guard against planting a password on someone else's address.** Without
     one, an attacker could sign up with a victim's address and a password of
     their choosing; a victim who clicked the "confirm" email would hand the
     attacker a lasting way in. The pending password is therefore held
     server-side, bound to the claim **and** to the browser that filled in the
     form:
     - Sign-up sets a `__Host-pulse_signup` cookie (HttpOnly, Secure,
       SameSite=Lax, Path=/, max-age the link's 15-minute life) holding 32
       random bytes. The pending claim stores the password's scrypt hash and
       the SHA-256 of that cookie value (decision 10). The password itself is
       never stored, mailed or put in the link.
     - On the "Continue as" click (#681), `POST /api/sign-in/redeem` saves the
       pending hash as the account's password **only if** the request carries
       the signup cookie and its SHA-256 matches the claim's (compared in
       constant time), and the account is not the owner's (decision 12).
       Otherwise the person is signed in as today and the pending hash is
       discarded. The cookie is cleared on every redeem.
     - The attacker's cookie lives only in the attacker's browser, and the
       link lives only in the victim's mailbox, so the attacker can never
       present both. A victim who opens such a link gets "Continue as" naming
       their own address, and the attacker's password is thrown away.
     - A second sign-up in the same browser replaces the cookie, so only the
       latest form's password can take effect; an earlier link still signs in.
     - The pending hash goes with the pending row: `markUsed` deletes the row
       and the hash-only replay marker (migrations 010/012) never copies it;
       expired claims are swept with it.
   - Redeem's answer gains `password`, present only when the claim carried
     one: `"saved"`, `"other_browser"` (link opened elsewhere; the client says
     "Your password was not saved because you opened the link in a different
     browser or device. Choose one now." and shows "Choose a password", which
     the fresh session satisfies, decision 7) or `"owner"` (decision 12). Only
     the mailbox's holder reaches this answer, so it reveals nothing to anyone
     else.
   - **An address that already has an account**: the form still answers
     "Check your email", and the email says "You already have a Pulse
     account. This link signs you in and sets the password you just chose."
     Clicked in the same browser, the password is saved as a change (decision
     7: generation advanced keeping this session's issue time, notice sent).
     Proving the mailbox in the browser that chose the password is the same
     proof the fallback link gives.
   - The person who confirms in the same browser lands signed in, with a
     working password, without another screen.

5. **The sign-in page leads with email and password** (O5). Its form is
   email, password, "Sign in"; beside it, "Create an account" (decision 4).
   Confirming the email is a required step of sign-up, not a separate choice.
   The emailed link stays **only as a fallback**: a small "Forgot your
   password, or never set one?" asks for the address and sends the ordinary
   sign-in link (decision 8), so existing link-only accounts can get in and
   set a password. The plain "Email me a link" choice leaves the page.
   `POST /api/sign-in` itself stays served (existing clients and tests use
   it); the web client just stops offering it as an equal path.

6. **Password sign-in.** `POST /api/sign-in/password { email, password }`,
   Origin-checked like every sign-in write, `no-store`, JSON only, its own
   per-IP rate limit (decision 9).
   - Order: parse the address (400 `invalid_email` as today); take the
     per-address throttle (decision 9; 429 when paused, **no hash run**);
     take the hash gate; look up the account and its password; verify (or
     verify the dummy).
   - Success: clear the address's throttle row, rehash if due, confirm this
     browser's ballots exactly as `POST /api/sign-in/redeem` does, issue the
     session cookie with the current generation and a fresh issue time, answer
     `{ status: "signed_in", voter, firstTime: false }`.
   - Every failure that depends on the account is one answer: 401
     `invalid_credentials`, "That email and password do not match. If you
     have just created an account, confirm it from the email we sent first."
     That covers an unknown address, an address awaiting confirmation, an
     account with no password, a wrong password and the owner account
     (decision 12).
   - Logged as one line with the outcome code (`signed_in`,
     `refused:invalid`, `refused:throttled`, `refused:busy`, `refused:owner`),
     never the address, password, hash or account id. Bodies of
     `/api/sign-in/password`, `/api/sign-up` and `/api/me/password` are never
     logged, and a test asserts a password never reaches a log line.
   - **A password sign-in is a completed sign-in** for ADR-0051's recent-sign-in
     rule: it may produce a newer issue time, alongside link redeem and the
     provider callback. Nothing else may.

7. **Setting, changing and removing a password while signed in.**
   - `POST /api/me/password { password }` sets or replaces it. Origin-checked,
     session required, **recent sign-in required** (issued in the last 10
     minutes, ADR-0051; else 403 `reauth_required`), 409 `email_required` per
     decision 1, 403 `owner_no_password` per decision 12, 422 with the rule
     message per decision 3.
   - `POST /api/me/password/remove` removes it (same checks; 200 whether or
     not one was set).
   - The current password is **not** asked for. The recent-sign-in rule is
     what protects these routes, as it protects Connect and Disconnect; asking
     for the current password as well would protect only a session stolen in
     its first 10 minutes, which can already Connect a provider (ADR-0051), and
     it would make the fallback a separate token type.
   - Each set, change or removal, including a change saved by sign-up's
     redeem (decision 4), **advances the session generation** in the same
     transaction as the write, so every other session ends; the current
     session is re-issued under the new generation **keeping its original
     issue time and expiry** (ADR-0051's Disconnect rule), so changing a
     password cannot freshen a session. A first password saved at a new
     account's confirmation advances nothing: there is no other session.
   - Each change to an existing account sends a notice ("A password was set /
     changed / removed on your Pulse account. If this was not you, sign in
     with an emailed link from the sign-in page and remove it.") to every
     `email` credential the account holds, after commit, best effort, faults
     through `logFault` as class and code only. A brand-new account gets no
     notice; its confirm email was the notice.
   - `GET /api/me` gains `hasPassword: boolean`. Never the hash, never when it
     was set.

8. **Forgotten password, or no password yet: the fallback link.** There is no
   separate reset token. `POST /api/sign-in` gains an optional
   `intent: "reset"` (anything else 400), which picks the email's wording
   ("Use this link to sign in and choose a password") and makes the server's
   `linkFor` add a non-secret `then=password` hint to the link URL, so the
   client lands on "Choose a password" after the "Continue as" click on any
   device. Nothing is stored for the hint and it grants nothing. The fresh
   session satisfies decision 7. This reuses the link's 256-bit token,
   15-minute life, single use, the cap of 3 outstanding links per address and
   the per-IP limit, all audited (2026-11-15). **The fallback and sign-up both
   depend on Resend delivering to any address, so on verifying
   `onlinedemocracy.org` in Resend**; until then they reach only the
   operator's own address. `DEPLOY.md` says so.

9. **Guessing limits** (O4, option 1).
   - **Per address, shared across instances** (in Postgres, decision 10):
     every password sign-in attempt is counted **before** hashing, in one
     atomic upsert; a success clears the row. After 5 attempts in 15 minutes
     without a success, password sign-in for that address is paused for 15
     minutes; after 20 in 24 hours, until the 24 hours pass. Refusal is 429
     `too_many_attempts`, "Too many tries. Use 'Forgot your password?' to get
     an emailed link, or try again later." **No email is sent** about the
     pause. The key is the address, **whether or not an account holds it**,
     so the pause is no oracle. It pauses only password sign-in: the fallback
     link always works, so the pause cannot lock anyone out of their account.
   - The row key is `HMAC-SHA256(key, canonical address)` under a key derived
     from `PULSE_SESSION_SECRET` with its own label, so the table holds no
     address. Rotating the secret resets the counters, which is harmless.
     Rows older than 24 hours are deleted opportunistically on write.
   - **Per IP**, in memory per instance (the existing limiter): 20 attempts
     per 15 minutes on `POST /api/sign-in/password`; 10 per hour on
     `POST /api/sign-up` (it hashes and sends mail) and on the set and remove
     routes. The live caution applies: N replicas, N times the allowance.

10. **Migration 021** (the next free number; check `apps/pulse/migrations/` and
    open branches before taking it, live caution). Forward-only, no defaults,
    `timestamptz(3)`:

    ```
    voter_password     voter_id text primary key references voter(id),
                       hash text not null, set_at timestamptz(3) not null
    password_throttle  address_key text primary key,
                       attempts integer not null,
                       window_started_at timestamptz(3) not null,
                       day_attempts integer not null,
                       day_started_at timestamptz(3) not null,
                       blocked_until timestamptz(3)
    pending_claim      + pending_password_hash text      (nullable)
                       + pending_password_binding text   (nullable, SHA-256
                         of the signup cookie); a check that both are null
                         or both are set
    ```

    `voter_password` is replaced by upsert on change and deleted on removal;
    it is not an event table. Both stores (in-memory and Postgres) gain the
    password, pending-password and throttle methods behind the existing
    interfaces, with conformance tests; the Postgres throttle has a
    concurrency test holding a lock from a separate connection (live caution:
    `Promise.all` alone can pass by chance).

11. **Account enumeration.** No route answers differently for an address with
    or without an account: sign-up and the fallback always say "Check your
    email" (and sign-up always hashes); password sign-in has one 401 and equal
    hashing work; the throttle keys on the address. The email itself differs
    (an existing account's sign-up email says so), because only the mailbox's
    holder reads it. The existing `link_already_sent` 429 reveals an
    outstanding link, not an account (audit 2026-11-15, accepted).

12. **The owner account signs in with the emailed link only, for now** (O3).
    Common practice is no forced rotation and a second factor for admin
    accounts, and Pulse has no second factor; the owner check reads the
    `PULSE_OWNER_EMAIL` credential, so a password session there could grant
    posting rights. So: `POST /api/me/password` refuses with 403
    `owner_no_password` ("The owner account signs in with an emailed link.");
    a sign-up for the owner's address discards the pending password at
    redeem (`password: "owner"`, same sentence); and an account that becomes
    the owner while holding a password (the variable changed) cannot sign in
    with it (decision 6's single 401, logged `refused:owner`) and removes it
    from Account. For the owner, the fallback link on the sign-in page is the
    way in. A password plus a second step may come later, in its own ADR.
    #680 (owner re-sign-in) is unchanged.

13. **Off until switched on.** `PULSE_PASSWORD_SIGN_IN=on` enables
    `/api/sign-up`, `/api/sign-in/password` and the set routes; otherwise they
    answer 404, and redeem ignores any pending password. ADR-0051's
    `GET /api/sign-in/providers` is built here first, answering
    `{ password: boolean }` so the client knows whether to show the password
    form or today's link page; ADR-0051 step 4 adds Google to the same route
    rather than a second one. Declared in turbo `env`. Production turns it on
    after the security audit (build step 7).

14. **Tests the server steps owe** (no real mail; fake clock), beyond each
    route's ordinary answers: a password planted by sign-up for someone
    else's address and redeemed in a browser without the signup cookie is
    discarded and does not sign in; a wrong or stale signup cookie is
    refused; a second sign-up in one browser leaves only the latest password
    effective; the replay marker holds no password hash; password sign-in
    before confirmation is the ordinary 401; sign-up for an existing account
    in the same browser changes the password, ends other sessions, keeps this
    session's issue time and sends a notice; the owner rules; the throttle at
    5 and 20, keyed the same for unknown addresses, refusing before hashing;
    the hash gate's 503; the unknown-address path runs the dummy hash; rehash
    on sign-in; setting a password does not freshen a session; no password,
    hash or address in any log line.

## Operator decisions (answered 2026-11-30)

Kept as the record.

- **O1. When does a new account's password start working?** Decided: option
  2, one form with email and password together; the password starts working
  once the emailed confirm link is clicked, in that browser (decision 4). Not
  chosen: confirm first and choose the password on the next screen; the
  password works at once, confirmed later.
- **O2. Minimum password length.** Decided: 8 characters, common and breached
  passwords still refused (decision 3). Not chosen: 12; 15.
- **O3. May the owner account use a password?** Decided: no, the emailed link
  only for now; admin accounts need a second factor, which Pulse lacks, and a
  password plus a second step may come later (decision 12). Not chosen: yes
  with a 15-character minimum; yes like everyone.
- **O4. After too many wrong passwords for one address.** Decided: option 1,
  pause password sign-in for that address (15 minutes after 5 in 15 minutes,
  a day after 20), the link still works, no email (decision 9). Not chosen:
  the pause plus an email; no per-address pause.
- **O5. What the sign-in page leads with.** Decided: email and password;
  confirming the email is a required step of sign-up, not an equal choice;
  the emailed link stays only as a small "Forgot your password, or never set
  one?" fallback (decisions 5 and 8). Not chosen: password and link as equal
  choices; the link first.

**Left open by the answers** (for the step 5 mockup, not blocking the
server): whether "Choose a password" after a fallback link offers "Not now"
(the build assumes it does, so a link-only person is never trapped), and the
exact wording of the fallback line.

## Build order (each its own small PR)

1. This ADR (answers recorded).
2. ADR-0051 step 2 as pushed in `2836d77`: finish its full `@odc/pulse` run,
   its `docs/plans/pulse.md` note, review, merge. No password code.
3. Server, no routes: `src/identity/password.ts` (scrypt hash, PHC encoding,
   verify, needs-rehash, NFKC rules, bundled common-password list, hash gate,
   dummy hash), migration 021, store methods on both stores (password,
   pending password on the claim, throttle) with conformance tests, `detach`
   dropping the password with the last `email`.
4. Server routes: `POST /api/sign-up` with the signup cookie and binding,
   redeem saving or discarding the pending password (`password` in its
   answer), `POST /api/sign-in/password`, `POST /api/me/password`,
   `POST /api/me/password/remove`, the throttle, `hasPassword` on `/api/me`,
   the shared 10-minute recent-sign-in check (ADR-0051 step 5 reuses it),
   generation advance keeping issue time, notices, `intent: "reset"` with the
   `then=password` hint, the owner rules, `PULSE_PASSWORD_SIGN_IN`,
   `GET /api/sign-in/providers`; the decision 14 tests; `API.md`,
   `DEPLOY.md`. If review finds this too big for one PR, split sign-up and
   redeem (4a) from sign-in, set and remove (4b).
5. Mockup: the sign-in page (email and password, "Create an account", the
   small fallback line), "Check your email to confirm", "Choose a password"
   (after the fallback, or after `other_browser`), Account's password row
   (odc-design), for the operator.
6. Web: those screens and the copy changes below; UI review.
7. Security audit (`odc-security-auditor`) of steps 3–6, then production on,
   once `onlinedemocracy.org` is verified in Resend (sign-up and the fallback
   need it).
8. Resume ADR-0051 at its step 3.

## Consequences

- People create an account on the app in one form and confirm it once by
  email; after that they sign in with email and password and no trip to their
  inbox. The emailed link survives only as the fallback, which is what makes
  the per-address pause safe and lets link-only accounts move to a password.
- A confirm link opened on another device signs the person in but does not
  save the password; they choose it again there. That is the price of the
  guard against planted passwords.
- Sign-up needs mail, so before Resend's domain is verified only the operator
  can create an account; the operator chose this over unconfirmed accounts.
- An account is only as strong as the weaker of its password and its
  mailbox. An 8-character minimum is below NIST's 15 for a password used on
  its own; the breached-password list, the guessing limits and notices bound
  that, and nothing removes it. An attacker with the password can add their
  own email (ADR-0051 step 8) and Disconnect the victim's; each step is
  announced to the victim's address.
- The owner keeps using the emailed link, so the owner's mailbox stays the
  only key to owner rights until a second factor exists.
- scrypt at these settings costs about a third of a second of one core and
  32 MiB per attempt; the hash gate and per-IP limits cap the load, and a
  burst beyond the gate is refused, not queued without bound.
- No migration is needed to strengthen the hash or move to Argon2id later.
- Pulse now holds secrets worth stealing: a database copy gives slow-hashed
  passwords that people may reuse elsewhere, and pending hashes for 15
  minutes. Backups need the same care as the secrets (`DEPLOY.md`).

### Documents reconciled

Edited in this PR:

- **ADR-0051**: a short "see ADR-0052" under its build order, for the
  recent-sign-in rule and the order. Its text is otherwise not edited (a
  dated record).
- **`docs/plans/pulse.md`** P8: one line saying a password is an account
  secret outside `voter_credential` (ADR-0052).

Owed by later PRs (the brief limits this one to the ADR):

- **ADR-0051** decision 6: "No route other than a completed sign-in (link
  redeem or provider callback)" now includes password sign-in. Not edited.
- **`apps/pulse/API.md`** line 73 ("Identity is an email address and nothing
  stronger. There are no passwords."), the new routes, redeem's `password`
  field, `hasPassword` (step 4).
- **`apps/pulse/src/identity/claim.ts`** docstring "There is no password,
  because there is nothing here worth protecting with one" (step 4).
- **`apps/pulse-web/src/screens/SignIn.tsx`** copy "There is no password to…"
  and the page's layout (step 6), and `/trust` if it says sign-in is email
  only.
- **`apps/pulse/DEPLOY.md`**: `PULSE_PASSWORD_SIGN_IN`, the measured hash
  time, the Resend dependency for sign-up and the fallback, backup care
  (step 4).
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
changes in the same steps that add one, and every password account has a
confirmed email, so "confirmed by email" stays true).
