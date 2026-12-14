# ADR-0052: Pulse signs in with an email and a password

- **Status:** accepted (operator decisions O1–O5 and O1a, 2026-11-30);
  amended 2026-12-05 for the password security audit of 2026-11-30 (S1, S2,
  S4, S6, S7 and note N2, built in #764 and #765); wording follow-up
  2026-12-05 matching that code (N2's cost per refusal, decision 4's fold
  order, S6's refund in decisions 6 and 14, decision 9's fixed windows), no
  decision changed; amended 2026-12-05 (#777): confirmation no longer clears
  the signup cookie, with a matching 4b test in decision 14; wording
  follow-up 2026-12-09 (step 4d, carried from the #777 review): the
  existing-account email names "the device and browser you signed up on"
  (decision 5) and the removal notice gives advice that fits a removal
  (decision 7), no decision changed; wording follow-up 2026-12-13 (step 7,
  carried from the #820 review): decision 1's 409 `email_required` text
  matches the server since #810, "This account has no email address, so it
  cannot have a password." instead of "Add an email address first.", because
  there is no way to add an email address yet; no decision changed
- **Date:** 2026-11-30
- **Phase:** 0 (pulse workstream, charter-exempt; no ticket, a planned step)
- **Builds on:** ADR-0051 (credential kinds, levels, recent sign-in, Disconnect,
  notices) and its step 2 groundwork, merged in #757 (`0045745`)
- **Amends:** ADR-0051 decision 6's recent-sign-in rule (a password sign-in is
  a completed sign-in) and its build order (this work goes first)

## Context

The operator (2026-11-29) asked for better Pulse sign-in, in this order:
"email + password sign-up" first ("before google, unless it is in flight
already"), then Google, then adding an email while signed in, then Facebook.
Google is not in flight: ADR-0051 is accepted and only its step 2 (storage,
no routes) has merged (#757). On 2026-11-30 the operator answered O1–O5 and
O1a below and wanted to be sure an account can be created directly on the
app; it can (decision 4).

Before this ADR Pulse has no passwords (auth audit 2026-11-15: "No Pulse user
password is accepted, stored, hashed or compared"). Every sign-in is an
emailed link (ADR-0030), opened with a "Continue as" click (#681), giving a
session `__Host-pulse_session` with an issue time and a revocable generation
(ADR-0031). Identity is a credential, `voter_credential (kind, value) ->
voter_id` (ADR-0033); ADR-0051 adds the kinds `google` and `facebook`, the
levels `none < link < email < provider`, `VoterStore.attach`/`detach`,
`credentials()`, `LastCredentialError` and `CredentialNotHeldError` (all
merged in #757), a 10-minute recent-sign-in rule for Connect, Disconnect and
adding an email, and best-effort notices to the account's addresses. The
owner is the account holding the `PULSE_OWNER_EMAIL` `email` credential
(ADR-0037).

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
- `test/migrations.test.ts` allows only the column defaults `'[]'::jsonb`,
  `'{}'::jsonb`, `1` and `false`, and requires `timestamptz(3)`.

## Decision

1. **A password is not a credential; it is a secret on the account.** It does
   not go in `voter_credential`: that table's key `(kind, value)` says "this
   value identifies one voter", and a password identifies no one. Its hash
   would also flow out through `credentials()` and `params` into everything
   that reads credentials, including ADR-0051's `connected` list. So:
   - New table `voter_password` (decision 10), one row per voter at most.
   - A password is used **only with an address the account holds as an
     `email` credential**: password sign-in finds the account by that address
     (decision 2), then checks that account's password.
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
     `email_required`, "This account has no email address, so it cannot have
     a password."

   **How this builds on #757.** Password work uses, and does not duplicate:
   `byCredential` for the lookup; `credentials()` to decide `email_required`
   and whom notices go to; `detach` (extended to drop the password row when
   the last `email` goes, in both stores, with conformance tests);
   `LastCredentialError` unchanged. It adds no `CredentialKind` and does not
   touch `CredentialNotHeldError` (removing a password that is not set is a
   no-op answering 200, decision 7).

2. **One function decides when two addresses are the same.** A single
   `comparableAddress(address)` in `src/identity/` is the only place that
   turns an address into the form compared: today `parseEmail`'s normalized
   value; when ADR-0051 step 4 lands, its Gmail canonical form (dots and
   `+tag` removed, `googlemail.com` read as `gmail.com`), changed in that one
   function. The password sign-in lookup, sign-up's existing-account check
   and the throttle key (decision 9) all go through it, so `a.b@gmail.com`
   and `ab+x@gmail.com` can never each get their own five tries while
   reaching one account. A test pins that the lookup and the throttle use the
   same function.

3. **Hashing: scrypt from `node:crypto`, encoded with its parameters.**
   - Parameters: `N = 2^15`, `r = 8`, `p = 3`, a 16-byte random salt, a 32-byte
     key, and a `maxmem` that covers the ceiling below (more than the 64 MiB
     the ceiling needs). This is one of OWASP's equivalent scrypt settings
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
   - **Rehash is a compare-and-swap** (audit S2, built in #765).
     `rehashPassword(voterId, verifiedHash, newHash)` replaces the row only
     if it still holds the hash just verified, and keeps `set_at` (a rehash
     is not a change). A password set, changed or removed between the read
     and the rehash wins: the rehash answers false and writes nothing.
   - **Only supported costs are verified** (amendment from the step 3 review,
     2026-11-30; floor from audit S1, built in #764). A stored hash whose cost
     is below a floor fixed in code (`SCRYPT_FLOOR`, today equal to the
     current parameters), or above a ceiling fixed in code (at most `ln=16`,
     `r=8`, `p=3`: twice the current cost, 64 MiB), or that does not parse,
     is unsupported and never verified: verify runs the dummy hash instead
     and answers false, so the sign-in answers as a wrong password would,
     after equal work. So a forged row or an old weak hash cannot make
     guessing cheap, and an oversized one cannot hold the hash gate.
     Production always uses `SCRYPT_FLOOR` (only tests may pass a lower
     one), and the module refuses to load unless the floor, the current cost
     and the ceiling are in order, `floor <= current <= ceiling`, in each of
     `ln`, `r` and `p`. So **raising the current
     parameters leaves the floor where it is**: older hashes keep verifying
     and are due a rehash, instead of every holder getting "wrong password".
     Raising the floor, once no hash below it is left, is its own change.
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
     memory. **Only a request that has already passed the per-IP limit and,
     for sign-in, the per-address throttle (and, for sign-up, its own
     outstanding sign-up cap, decision 5) reaches the gate**, so one client
     cannot fill it from one address or against one account.
   - **Equal work on every refusal.** When the address has no account, or the
     account has no password, password sign-in verifies against a fixed dummy
     hash with the current parameters. When the account is the owner's
     (decision 12), it verifies the real hash and then refuses. Every 401
     therefore costs exactly one hash, though not always the same time.
     _Audit N2 (accepted):_ equal work is approximate across costs. Verify
     runs one hash: at the current cost when it runs the dummy, at the stored
     cost when it runs a supported real hash, so a real hash at another
     supported cost costs its own. After the current cost is raised, hashes
     left at the old cost take less time than the dummy, so for a while
     timing can tell such an account from an unknown address. It is
     short-lived: each such hash is replaced at the current cost on its next
     sign-in.

4. **Password rules (NIST SP 800-63B; minimum decided by the operator, O2).**
   - Normalized to NFKC before hashing and checking; never trimmed.
   - Length counted in code points after normalization: **at least 8**, at
     most 256. No composition rules (no "one digit, one symbol"), no forced
     rotation, every printable character and space allowed.
   - _Amendment from the step 3 review, 2026-11-30:_
     - **Too long:** more than 256 code points after NFKC is refused, "Use at
       most 256 characters."
     - **Not allowed:** text that is not well formed (a lone surrogate) or
       holds a control character (`\p{Cc}`, such as a tab or a line break) is
       refused with one code, `invalid_character`: "Use letters, numbers,
       symbols or spaces only." Control characters are not printable, so
       every printable character and space is still allowed.
     - **Input cap before normalising:** input longer than 1,024 UTF-8 bytes
       (enough for 256 code points of any script) is refused before NFKC
       runs, so an oversized body costs no normalisation. Hashing refuses it
       as too long; verification runs the dummy hash and answers false, so
       the work stays equal (decision 3).
   - Refused: any password on a bundled list of the 100,000 most common
     breached passwords (from a public list with a compatible licence, cited
     in the PR), compared case-insensitively. No network check: no new
     outbound host, and nothing about the password leaves the server. With an
     8-character floor this list and the guessing limits (decision 9) carry
     the weight that a longer minimum would.
   - **Context words are refused when contained, not only when equal**
     (audit S4, NIST SP 800-63B rev 4 §3.1.1.2; built in #764). Refused,
     `is_address`: a password containing the account's whole address, or its
     local part when that is at least 4 code points (a shorter one, such as
     "kim", would refuse too many unrelated passwords). Refused,
     `has_site_name`: a password containing `pulse`, `onlinedemocracy` or
     `online democracy`, inside longer words too ("impulse"). Matching only,
     never hashing, uses a folded form: NFKC (so a no-break space is a
     space), then lower case, then remove `Default_Ignorable_Code_Point`
     characters (zero-width spaces and joiners, soft hyphens), then NFKC
     again (lowering can undo a composition), so "ＰＵＬＳＥ", "pulſe" and "pul" +
     U+200B + "se" all contain "pulse".
   - The refusal says which rule failed, in one plain line: "Use at least 8
     characters.", "That password is too common. Choose another.", "Do not
     include your email address, or the part before the @, in your
     password.", "Do not include the site's name (Pulse or Online Democracy)
     in your password.", "Use at most 256 characters.", "Use letters,
     numbers, symbols or spaces only." The client shows the minimum before
     the person types.

5. **Sign-up: one form, email and password together; the password starts
   working when the emailed confirm link is opened in the same browser**
   (O1, option 2, and O1a).
   - `POST /api/sign-up { email, password, proofEmailsOptIn?, community? }`,
     Origin-checked, `no-store`, JSON only. Order: per-IP limit (decision 9);
     validate the body; check the password rules (422 with the rule message);
     resolve the community exactly as `POST /api/sign-in` does (422
     `choose_community`); the **sign-up cap** (below; 429
     `link_already_sent`); then the hash gate, the hash, the pending claim and the confirm email.
     Nothing before the gate costs a hash. Its other answers are
     `POST /api/sign-in`'s (`sent`, `invalid_email`, `unknown_community`,
     `send_failed`); `sent` says "Check your email on this device to confirm
     your account."
   - **Sign-up claims have their own cap, separate from the link cap.** At
     most 3 sign-up claims (pending claims holding a password) may be live
     per address, counted on their own. The existing cap of 3 outstanding
     links per address, which serves `POST /api/sign-in` and the fallback
     (decision 8), now counts **only claims without a pending password**.
     The reason: a sign-up claim confirms only in the browser that made it
     (below), so to anyone else it is not a usable link, and if it filled the
     link cap an attacker could plant three sign-ups for a victim's address
     and leave the fallback answering `link_already_sent` with no working
     link on its way. A claim on the link cap is always an ordinary link
     mailed to that address that works on any device, so a full link cap
     still means the address's holder has a working link. A full sign-up
     cap blocks only new sign-ups for that address for up to 15 minutes; the
     address's holder can still get in with the fallback link and choose a
     password there (decision 8). `ClaimStore.liveFor` takes which cap it
     counts, in both stores, kept in step (live caution). Writing a claim
     goes only through `ClaimStore.putIfBelowCap(claim, maxLive)`, which
     counts the claim's own cap and writes in one atomic step (built in
     #765): the store interface has no uncapped claim write, so no request
     path can skip either cap.
   - **No account exists until the link is confirmed.** Until then a password
     sign-in for that address is the ordinary 401 (decision 6), and votes cast
     in the meantime are this browser's anonymous ballots, confirmed on
     confirmation as today (ADR-0040, ADR-0046). An unconfirmed address
     cannot vote as an account, because there is none.
   - **The pending password is bound to the claim and to the browser that
     filled in the form**, so nobody can plant a password on someone else's
     address:
     - Sign-up sets a `__Host-pulse_signup` cookie (HttpOnly, Secure,
       SameSite=Lax, Path=/, max-age the link's 15-minute life) holding 32
       random bytes. The pending claim stores the password's scrypt hash and
       the SHA-256 of that cookie value (decision 10). The password itself is
       never stored, mailed or put in the link.
   - **The link confirms only in that browser (O1a, operator 2026-11-30).**
     Both `GET /api/sign-in/redeem` (which reports, and spends nothing) and
     `POST /api/sign-in/redeem` (the "Continue as" click, #681) compare the
     request's signup cookie with the claim's binding, by SHA-256 in constant
     time, **before** `markUsed`. A pending claim with no password (an
     ordinary or fallback link) is redeemed exactly as today:
     - **Match:** the click confirms. A new account is created with its
       `email` credential and the pending hash as its password, in one
       transaction; the session is issued; this browser's ballots are
       confirmed. The person lands signed in with a working password and no
       further screen. The confirmation response does not set or clear the
       signup cookie; the cookie is left to expire at its original deadline,
       at most 15 minutes after sign-up (amended 2026-12-05, #777).
     - **No match** (another device or browser, cleared cookies, or a later
       sign-up in this browser replaced the cookie): 409
       `open_on_signup_device`, "Open this link on the device and browser you
       signed up on. If you did not sign up for Pulse, ignore the email."
       Nothing is signed in and **the claim is not spent**: it stays usable
       from the right browser until it expires, 15 minutes after sign-up.
       After that the person signs up again, or uses the fallback link
       (decision 8). The GET says the same before the click, so the page
       shows the message instead of "Continue as".
     - A planted claim (an attacker's sign-up for a victim's address) can
       therefore never confirm: the attacker's cookie lives only in the
       attacker's browser and the link only in the victim's mailbox.
     - The pending hash goes with the pending row: `markUsed` deletes the row
       and the hash-only replay marker (migrations 010/012) never copies it;
       expired claims are swept with it.
     - **Why confirmation leaves the signup cookie alone** (#777). An earlier
       confirmation's response can reach the browser after a newer sign-up's
       response; clearing the cookie then would erase the newer binding, and
       the server cannot know which cookie the browser holds, so no clear is
       safe. Invalidation happens on the server instead: the confirmation
       transaction spends the claim and its binding goes with it, so the
       leftover cookie matches nothing. The cookie then expires on its own,
       at most 15 minutes after sign-up.
   - **An address that already has an account**: the form still answers
     "Check your email", and the email says "You already have a Pulse
     account. Open this link on the device and browser you signed up on to
     sign in and set the password you just chose." Confirmed in the same browser, the password is saved as
     a change (decision 7: generation advanced keeping this session's issue
     time, notice sent). Opened elsewhere it is refused as above.
   - **The owner's address**: confirmed in the same browser, the person is
     signed in and the pending password is discarded; redeem's answer carries
     `password: "owner"` and the client says "The owner account signs in with
     an emailed link." (decision 12). Otherwise redeem's answer carries
     `password: "saved"` whenever the claim held one.

6. **Password sign-in.** `POST /api/sign-in/password { email, password }`,
   Origin-checked like every sign-in write, `no-store`, JSON only.
   - Order: per-IP limit; parse the address (400 `invalid_email` as today);
     the per-address throttle on its comparable form (decision 9; 429 when
     paused, **no hash run**); the hash gate; look up the account and its
     password; verify the real or the dummy hash (decision 3).
   - **The hash and the session generation are read together** (audit S2,
     store built in #765). `getPasswordWithGeneration(voterId)` returns the
     hash and the voter's current `session_generation` in one read, before
     verifying, and a success signs the session cookie with that generation.
     So a password change or "sign out everywhere" that commits while the
     hash runs advances the generation past the one read, and the cookie
     issued is already revoked; the sign-in cannot outlive the change.
   - **A busy refusal does not use up the allowance** (audit S6, store built
     in #765). The throttle's `recordAttempt` admits an attempt by returning
     a `PasswordReservation`; when the hash gate then refuses with 503
     `busy`, the route calls `refund(address, reservation)`, which gives that
     one attempt back. A reservation is single-use: it refunds at most once,
     only on the store that issued it, and only on the same row (its
     `row_id`), so it can never reach a row that was cleared or replaced.
     On that row each counter is taken down by one only if that counter's
     window still matches the reservation's: the short count if the short
     window start is the same, the daily count if the day start is the same.
     So a reservation from the current short window lowers the short count
     and lifts a short pause even if a later attempt set it, and one from an
     older short window changes no short count or pause but still lowers the
     daily count (and so can lift the 24-hour pause) while the day window
     matches. A refund never adds to a count, and a pause stays only while
     its limit of unrefunded attempts (5 in the short window, 20 in the day
     window) is counted, so a refund never lifts a pause earned by attempts
     that were hashed.
   - Success: clear the address's throttle row, rehash if due, confirm this
     browser's ballots exactly as `POST /api/sign-in/redeem` does, issue the
     session cookie with the current generation and a fresh issue time, answer
     `{ status: "signed_in", voter, firstTime: false }`.
   - Every failure that depends on the account is one answer: 401
     `invalid_credentials`, "That email and password do not match. If you
     have just created an account, confirm it from the email we sent first."
     That covers an unknown address, an address awaiting confirmation, an
     account with no password, a wrong password and the owner account
     (decision 12), each after one hash.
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
     message per decision 4.
   - `POST /api/me/password/remove` removes it: Origin-checked, session and
     recent sign-in required, 200 whether or not one was set. **It has no
     owner check**, so an owner account holding a stale password can always
     remove it.
   - The current password is **not** asked for. The recent-sign-in rule is
     what protects these routes, as it protects Connect and Disconnect; asking
     for the current password as well would protect only a session stolen in
     its first 10 minutes, which can already Connect a provider (ADR-0051), and
     it would make the fallback a separate token type.
   - Each set, change or removal, including a change saved by sign-up's
     confirmation for an existing account (decision 5), **advances the
     session generation** in the same transaction as the write, so every
     other session ends; the current session is re-issued under the new
     generation **keeping its original issue time and expiry** (ADR-0051's
     Disconnect rule), so changing a password cannot freshen a session. A
     first password saved when a new account is confirmed advances nothing:
     there is no other session.
   - Each change to an existing account sends a notice ("A password was set /
     changed on your Pulse account. If this was not you, sign in with an
     emailed link from the sign-in page and remove it."; for a removal, "A
     password was removed from your Pulse account. If this was not you, sign
     in with an emailed link from the sign-in page, then sign out, which signs
     you out on every device.") to every
     `email` credential the account holds, after commit, best effort, faults
     through `logFault` as class and code only. A brand-new account gets no
     notice; its confirm email was the notice.
   - `GET /api/me` gains `hasPassword: boolean`. Never the hash, never when it
     was set.

8. **The sign-in page leads with email and password; the emailed link is a
   fallback** (O5). The page's form is email, password, "Sign in"; beside it,
   "Create an account" (decision 5). Confirming the email is a required step
   of sign-up, not a separate choice. A small "Forgot your password, or never
   set one?" asks for the address and sends the ordinary sign-in link with
   `intent: "reset"` on `POST /api/sign-in` (anything else 400). The intent
   picks the email's wording ("Use this link to sign in and choose a
   password") and makes the server's `linkFor` add a non-secret
   `then=password` hint, so after the "Continue as" click on any device the
   client lands on "Choose a password", which the fresh session satisfies
   (decision 7). This link is today's link, not a sign-up confirmation, so it
   works on any device. Nothing is stored for the hint and it grants nothing.
   It reuses the link's 256-bit token, 15-minute life, single use, the cap of
   3 outstanding links per address (which sign-up claims do not count
   toward, decision 5) and the per-IP limit, all audited
   (2026-11-15). The plain "Email me a link" choice leaves the page;
   `POST /api/sign-in` itself stays served (existing clients and tests use
   it). **Sign-up and the fallback both depend on Resend delivering to any
   address, so on verifying `onlinedemocracy.org` in Resend**; until then
   they reach only the operator's own address. `DEPLOY.md` says so.

9. **Guessing limits.** The per-address pause is O4's option 1, chosen by the
   operator; its numbers (5 tries in 15 minutes, 20 in 24 hours) are the
   orchestrator's default (2026-11-30), not an operator decision, and may be
   tuned without an ADR amendment.
   - **Per address, shared across instances** (in Postgres, decision 10),
     keyed on `comparableAddress` (decision 2): every password sign-in
     attempt is counted **before** hashing, in one atomic upsert; a success
     clears the row. After 5 attempts in 15 minutes without a success,
     password sign-in for that address is paused for 15 minutes; after 20 in
     24 hours, until the 24 hours pass. **Both windows are fixed, not
     rolling**: each starts at the first attempt counted in it and resets
     when its length has passed (the next attempt then starts a new one). So up
     to 9 attempts can land within about 15 minutes (1 at a short window's
     start, 3 just before its reset, 5 just after), nearly twice the short
     limit. That is the design, and acceptable: the daily cap still bounds
     total guesses to 20 per day window whatever the short window does, and a
     fixed window needs one row and one atomic upsert, where a rolling one would need to keep
     each attempt's time. Refusal is 429 `too_many_attempts`,
     "Too many tries. Use 'Forgot your password?' to get an emailed link, or
     try again later." **No email is sent** about the pause. The key is the
     address, **whether or not an account holds it**, so the pause is no
     oracle. It pauses only password sign-in, and **the pause cannot lock
     anyone out of their account**, because the fallback link stays
     reachable: it hashes nothing, so the pause and the hash gate never
     touch it; sign-up claims, the only links that refuse on another
     device, do not count toward its cap (decision 5); and anything that
     does fill its cap is a working link already in the holder's mailbox.
     Three planted sign-ups plus five wrong passwords leave the fallback
     sending a link (a 4b test).
   - The row key is `HMAC-SHA256(key, comparableAddress(address))`, so the
     table holds no address. The key is derived from `PULSE_SESSION_SECRET`
     with HKDF-SHA256, info `pulse/password-throttle/v1`, 32 bytes (audit
     S7, built in #765), never the session secret itself or a plain HMAC of
     it. Rotating the secret resets the counters, which is harmless.
     Rows older than 24 hours are deleted opportunistically on write. When
     ADR-0051 step 4 changes `comparableAddress`, existing rows simply stop
     matching and age out.
   - **Per IP**, in memory per instance (the existing limiter), checked first:
     20 attempts per 15 minutes on `POST /api/sign-in/password`; 10 per hour on
     `POST /api/sign-up` (it hashes and sends mail) and on the set and remove
     routes. The live caution applies: N replicas, N times the allowance.

10. **Migration 021** (the next free number; check `apps/pulse/migrations/` and
    open branches before taking it, live caution). Forward-only, no defaults,
    `timestamptz(3)`:

    ```
    voter_password     voter_id text primary key references voter(id),
                       hash text not null, set_at timestamptz(3) not null
    password_throttle  address_key text primary key,
                       row_id uuid not null,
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

    Which cap a pending claim counts toward (decision 5) is read from
    whether `pending_password_hash` is null; no further column.
    `password_throttle.row_id` (#765, audit S6) names
    one life of a row, so a refund cannot reach a row that was cleared and
    begun again; an index on `day_started_at` serves the sweep.
    `voter_password` is replaced by upsert on change and deleted on removal;
    it is not an event table. Both stores (in-memory and Postgres) gain the
    password, pending-password and throttle methods behind the existing
    interfaces, with conformance tests; the Postgres throttle has a
    concurrency test holding a lock from a separate connection (live caution:
    `Promise.all` alone can pass by chance).

11. **Account enumeration.** No route answers differently for an address with
    or without an account: sign-up and the fallback always say "Check your
    email" (and sign-up always hashes); password sign-in has one 401 and one
    hash on every path; the throttle keys on the address. The email itself
    differs (an existing account's sign-up email says so), because only the
    mailbox's holder reads it. The existing `link_already_sent` 429 reveals an
    outstanding link, not an account (audit 2026-11-15, accepted).

12. **The owner account signs in with the emailed link only, for now** (O3).
    Common practice is no forced rotation and a second factor for admin
    accounts, and Pulse has no second factor; the owner check reads the
    `PULSE_OWNER_EMAIL` credential, so a password session there could grant
    posting rights. So: `POST /api/me/password` refuses with 403
    `owner_no_password` ("The owner account signs in with an emailed link.");
    a sign-up for the owner's address discards the pending password at
    confirmation (decision 5); an account that becomes the owner while holding
    a password (the variable changed) cannot sign in with it (decision 6's
    single 401, after hashing, logged `refused:owner`) and removes it from
    Account, since removal has no owner check (decision 7). For the owner, the
    fallback link on the sign-in page is the way in. A password plus a second
    step may come later, in its own ADR. #680 (owner re-sign-in) is unchanged.

13. **Off until switched on.** `PULSE_PASSWORD_SIGN_IN=on` enables
    `POST /api/sign-up`, `POST /api/sign-in/password` and
    `POST /api/me/password`; otherwise they answer 404. With it off:
    - `POST /api/me/password/remove` and `hasPassword` on `/api/me` **stay
      on**, so a password set while it was on can always be removed;
    - `intent: "reset"` is accepted and sends the ordinary sign-in link
      without the `then=password` hint, so a client that sends it still works;
    - a pending claim that holds a password is redeemed as an ordinary link
      (no binding check, password discarded): it was mailed to the mailbox,
      so it proves what any link proves.

    ADR-0051's `GET /api/sign-in/providers` is built here first, answering
    `{ password: boolean }` so the client knows whether to show the password
    form or today's link page; ADR-0051 step 4 adds Google to the same route
    rather than a second one. Declared in turbo `env`. Production turns it on
    after the security audit (build step 8).

14. **Tests the server steps owe** (no real mail; fake clock), beyond each
    route's ordinary answers, each in the step that adds its route:
    - _Store (4a):_ conformance for password, pending password and throttle
      on both stores; throttle concurrency against Postgres; `detach` of the
      last `email` drops the password; the lookup and the throttle key go
      through `comparableAddress` (case variants share one counter today);
      a refund counts once; it never reaches a missing or replaced row; one
      from an older short window leaves the current short pause but lowers
      the daily count while the day window matches; rehash is a
      compare-and-swap keeping `set_at`; the claim cap holds under a lock
      from a separate connection, for link and sign-up claims.
    - _Sign-up and confirm (4b):_ a confirm link opened without the signup
      cookie, or with another one, answers 409 `open_on_signup_device` on GET
      and POST and **leaves the claim live**; the same link then confirms from
      the signing-up browser; it no longer confirms after 15 minutes; a second
      sign-up in one browser makes the first link refuse there; an earlier
      confirmation's response arriving after a newer sign-up's response
      leaves the newer signup cookie in place, so the newer link still
      confirms in that browser (#777); a planted
      claim never signs anyone in; the replay marker holds no password hash;
      the owner's address is signed in with the password discarded; **three
      planted sign-ups for an address plus five wrong passwords, and the
      fallback still sends a link** (sign-up claims never count toward the
      link cap, and ordinary links never count toward the sign-up cap, on
      both stores); an
      existing account's password is changed, other sessions end, this
      session's issue time is kept and a notice is sent; nothing before the
      gate hashes.
    - _Sign-in (4c):_ unconfirmed address is the ordinary 401; the throttle
      at 5 and 20, keyed the same for unknown addresses, refusing before
      hashing; the gate's 503, reached only after the limits, refunding its
      attempt; every 401 path (unknown, no password, wrong, owner) runs
      exactly one hash; rehash on sign-in; a generation advanced while the
      hash runs leaves the issued cookie revoked; no password, hash or
      address in any log line.
    - _Set, change, remove, fallback (4d):_ recent sign-in enforced; setting
      does not freshen a session; the owner cannot set but can remove; remove
      works with the switch off; `intent: "reset"` with the switch on and off.

## Operator decisions (answered 2026-11-30)

Kept as the record.

- **O1. When does a new account's password start working?** Decided: option
  2, one form with email and password together; the password starts working
  once the emailed confirm link is confirmed (decision 5). Not chosen: confirm
  first and choose the password on the next screen; the password works at
  once, confirmed later.
- **O1a. A confirm link opened on another device or browser.** Decided by the
  operator (2026-11-30), replacing this ADR's earlier "signed in, password
  thrown away" rule: the link completes a password sign-up only on the device
  and browser that signed up; elsewhere it does not confirm and says to open
  it there (decision 5).
- **O2. Minimum password length.** Decided: 8 characters, common and breached
  passwords still refused (decision 4). Not chosen: 12; 15.
- **O3. May the owner account use a password?** Decided: no, the emailed link
  only for now; admin accounts need a second factor, which Pulse lacks, and a
  password plus a second step may come later (decision 12). Not chosen: yes
  with a 15-character minimum; yes like everyone.
- **O4. After too many wrong passwords for one address.** Decided: option 1,
  pause password sign-in for that address, the link still works, no email
  (decision 9). The numbers are the orchestrator's default, not the
  operator's. Not chosen: the pause plus an email; no per-address pause.
- **O5. What the sign-in page leads with.** Decided: email and password;
  confirming the email is a required step of sign-up, not an equal choice;
  the emailed link stays only as a small "Forgot your password, or never set
  one?" fallback (decision 8). Not chosen: password and link as equal
  choices; the link first.

**Left open by the answers** (for the mockup, not blocking the server):
whether "Choose a password" after a fallback link offers "Not now" (the build
assumes it does, so a link-only person is never trapped), and the exact
wording of the fallback line and of the "open it on the device you signed up
on" page.

## Build order (each its own small PR, under `odc-pipeline`'s size target)

1. This ADR (answers recorded).
2. ADR-0051 step 2. **Done:** merged in #757 (`0045745`).
3. Server, no storage and no routes: `src/identity/password.ts` (scrypt hash,
   PHC encoding, verify, needs-rehash, NFKC rules, the common-password list,
   hash gate, dummy hash) and `comparableAddress`. The 100,000-line list is a
   data file, reviewed by its source and checksum rather than line by line.
4. Server, one PR each, each with its tests from decision 14 and its own
   `API.md` section (planned routes stay under API.md's planned heading
   until the switch is on in production):
   - **4a.** Migration 021 and both stores (password, pending password on the
     claim, throttle), `liveFor` counting the link cap and the sign-up cap
     apart, `detach` dropping the password with the last `email`.
     No routes.
   - **4b.** `POST /api/sign-up`, the signup cookie and binding, GET and POST
     redeem's same-browser check and `open_on_signup_device`, confirmation
     creating the account with its password (or changing an existing one),
     the owner discard, `PULSE_PASSWORD_SIGN_IN`,
     `GET /api/sign-in/providers`. `DEPLOY.md`: the switch and the Resend
     dependency.
   - **4c.** `POST /api/sign-in/password` with the throttle, the gate order
     and equal work. `DEPLOY.md`: the measured hash time.
   - **4d.** `POST /api/me/password`, `POST /api/me/password/remove`, the
     shared 10-minute recent-sign-in check (ADR-0051 step 5 reuses it),
     generation advance keeping issue time, notices, `hasPassword`,
     `intent: "reset"` with the `then=password` hint. `DEPLOY.md`: backup
     care.
5. Mockup: the sign-in page (email and password, "Create an account", the
   small fallback line), "Check your email on this device", "Open this link
   on the device you signed up on", "Choose a password", Account's password
   row (odc-design), for the operator.
6. Web: sign-in and sign-up screens; UI review.
7. Web: the fallback, "Choose a password" and Account's password row, and the
   copy changes below; UI review.
8. Security audit (`odc-security-auditor`) of steps 3–7, then production on,
   once `onlinedemocracy.org` is verified in Resend (sign-up and the fallback
   need it).
9. Resume ADR-0051 at its step 3.

## Consequences

- People create an account on the app in one form and confirm it once by
  email; after that they sign in with email and password and no trip to their
  inbox. The emailed link survives only as the fallback, which is what makes
  the per-address pause safe and lets link-only accounts move to a password.
- **Someone who signs up on a laptop and opens the email on their phone
  cannot confirm there.** They must open it on the laptop within 15 minutes,
  or sign up again. In-app mail browsers (a mail app's own web view) count as
  another browser. This is the operator's trade (O1a) for a confirm link that
  can never be used by anyone but the person who filled in the form.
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
  32 MiB per attempt. **Accepted risk:** an attacker spread across many IP
  addresses and many target addresses passes every limit and can keep the
  hash gate full, so honest password sign-ins and sign-ups get 503 `busy`
  while it lasts. Memory and the thread pool stay bounded, and the fallback
  link, which hashes nothing, keeps working. A shared limiter or a challenge
  is the remedy if it happens.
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
  stronger. There are no passwords."), the new routes, redeem's
  `open_on_signup_device` and `password` field, `hasPassword` (steps 4b–4d).
- **`apps/pulse/src/identity/claim.ts`** docstring "There is no password,
  because there is nothing here worth protecting with one" (step 4b).
- **`apps/pulse-web/src/screens/SignIn.tsx`** copy "There is no password to…"
  and the page's layout (step 6), and `/trust` if it says sign-in is email
  only (step 7).
- **`apps/pulse/DEPLOY.md`**: `PULSE_PASSWORD_SIGN_IN`, the measured hash
  time, the Resend dependency for sign-up and the fallback, backup care
  (steps 4b–4d).
- **`apps/pulse/README.md`**, **`apps/pulse/CLAUDE.md`** ("email magic-link
  identity" pillar, `src/identity/` layout) (step 4b).
- **`memory/pulse.md`**: "no passwords exist" (twice) and the build order; at
  merge, on master.
- **`docs/audits/pulse-auth-2026-11-15.md`**: a dated record, not edited; its
  "no passwords" finding is superseded by the step 8 audit.

## Charter check

**Pulse is charter-exempt** (`apps/pulse/CLAUDE.md`). The two boundaries that
survive: no reads or writes into `services/`, `contracts/` or `tools/`
(honoured: Pulse's own tables and code only), and no copy claiming more than
is built (ADR-0039; honoured: the copy that says "there is no password"
changes in the same steps that add one, and every password account has a
confirmed email, so "confirmed by email" stays true).
