# Security audit: Pulse password sign-in (ADR-0052 build step 8)

- **Date:** 2026-12-15
- **Ticket:** #902
- **Tree examined:** `origin/master` at `ae45883`
- **Auditor:** odc-security-auditor, fresh context (it did not design or build this work)
- **Scope:** ADR-0052 steps 3–7: #761, #764, #765, #777, #781, #810 (server)
  and #790, #820 (web). Migration 021.
- **Standard applied:** Pulse is charter-exempt (`apps/pulse/CLAUDE.md`). It is
  judged as a product web app that handles passwords. The ODC ballot and
  ledger checklist applies only where Pulse's own privacy rules (anonymous
  votes, private inbox) meet the password work.

## Verdict

**REQUEST CHANGES** for `PULSE_PASSWORD_SIGN_IN=on` in production.

Switch-on itself is not blocked by code; S1 is a runbook fix tracked in #906, and the operator preconditions in DEPLOY.md still apply.

These are the operator preconditions from `apps/pulse/DEPLOY.md`. This audit
cannot do them:

1. Measure hash and verify time on the Railway API service and record it
   (DEPLOY.md "Password hash timing" says this is required and still pending).
2. Verify `onlinedemocracy.org` in Resend. Until then, sign-up and the
   fallback link reach only the operator's own address.
3. Confirm Railway's backup encryption and retention against DEPLOY.md
   "Passwords in the database and its backups".

There is one [SHOULD] (S1, a gap in the DEPLOY.md runbook, #906) and three
[NIT]s (N1–N3, #907). The nits are not conditions of the switch.

## Findings

### [SHOULD] S1 — A database leak has no operator-side containment step (#906)

`apps/pulse/DEPLOY.md:177-180`. The leak runbook says "tell people to change
their password" and "rotate `PULSE_SESSION_SECRET`". Rotating the secret ends
every session and resets the throttle. It does nothing to the leaked hashes.
Anyone who does not change their password stays exposed.

**Failure scenario.** A backup leaks. An attacker cracks the weaker hashes
offline: the minimum is 8 characters and the cost is about 32 MiB per guess.
The operator rotates the secret and mails everyone. Some people never act.
Weeks later the attacker signs in to their accounts with the cracked
passwords. The per-address throttle allows the one correct try that this
needs.

**Fix (docs only).** Add an operator step that invalidates every password at
once: `delete from voter_password;` and
`update pending_claim set pending_password_hash = null, pending_password_binding = null where pending_password_hash is not null;`.
Run it in one transaction. Or delete the pending sign-up rows outright.
Every account still signs in through the emailed link and can choose a new
password with "Forgot your password, or never set one?" (decision 8). So
this step locks nobody out. Add a matching line to the incident notice.

### [NIT] N1 — The per-IP limiter counts requests before the Origin check (#907)

`apps/pulse/src/http/server.ts:589-597` (`onRequest: [noStore, rateLimit, sameOrigin]`),
and the same order in `apps/pulse/src/http/account-password.ts:131` and
`:211`. A cross-site "simple" POST needs no preflight: a form, or
`text/plain`. Such a request uses up the victim IP's allowance and only then
gets 403 `origin_not_allowed`.

**Failure scenario.** A hostile page that a person (or a whole NAT, such as a
campus) has open fires 20 hidden form POSTs at `/api/sign-in/password`. For
15 minutes everyone behind that address gets 429 `too_many_requests` on
password sign-in. No address throttle is touched, because the body is never
read. The fallback link keeps working.

**Fix.** Put `sameOrigin` before the limiter on these routes. The cost is
small and the harm is small.

### [NIT] N2 — A sign-in holds a hash slot through its database round trips (#907)

`apps/pulse/src/http/server.ts:635-675`. `withSlot` covers `byCredential`,
`getPasswordWithGeneration`, the owner lookup, `clearOnSuccess` and the
rehash write, as well as the hash. The extra hash for a rehash is on purpose.
The database calls are not needed for it.

**Failure scenario.** PostgreSQL slows down, for example from pool
saturation or a lock queue. The two slots fill with requests that are waiting
on the database, not hashing. The queue of 16 fills, and honest sign-ins and
sign-ups get 503 `busy` sooner than CPU load would explain. This affects
capacity only. Equal work and correctness still hold.

**Fix (optional).** Do the lookup before `withSlot`, keeping the lookup and
the hash read in the one `getPasswordWithGeneration` call. Hold the slot only
for verify and rehash. Recheck the equal-work timing test after the change.

### [NIT] N3 — The visible password field does not turn off autocorrect (#907)

`apps/pulse-web/src/components/PasswordField.tsx:47-51`. When "Show" is
pressed, the input becomes `type="text"`. It sets `autoCapitalize="none"` and
`spellCheck={false}` but not `autoCorrect="off"`.

**Failure scenario.** iOS Safari's predictive text and autocorrect can then
change what is typed and learn the visible password into the keyboard
dictionary. The person may set a password other than the one they meant to.

**Fix.** Add `autoCorrect="off"`. React passes it through for Safari.

### [PRE-EXISTING] P1 — Signing in confirms whatever ballot cookie the browser holds

`apps/pulse/src/http/server.ts:689`, the password route, calls
`confirmBrowserVotes`, as link redeem already does at `:757`. On a shared
machine, an anonymous voter who never signs in also never signs out, so the
sign-out route never clears their 30-day ballot cookie. The next person to
sign in there gets that earlier voter's ballots confirmed under their own
account.

This is how ADR-0052 decision 6 says it should work, and it was already true
for link redeem. Password sign-in makes signing in on a shared machine easier,
because no mailbox is needed. So the exposure grows. This audit does not ask
for a change. It belongs with the vote-privacy work (ADR-0040, ADR-0046)
rather than the password switch.

## Checklist results

For each question: **clean** means it was checked and no issue was found,
**finding** points to a finding above, and **accepted** means a risk the ADR
already accepts on the record.

| Question                                               | Result                                   | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------ | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hash choice                                            | clean                                    | scrypt from `node:crypto`, N=2^15 r=8 p=3, 16-byte salt, 32-byte key, PHC string with canonical base64 re-encode check (`password.ts:338-382`); `timingSafeEqual` on the derived key (`:645`). Argon2id deferral to Node 24 is reasoned in ADR-0052                                                                                                                                                                        |
| Cost floor and ceiling                                 | clean                                    | `SCRYPT_FLOOR` = current; module refuses to load unless floor ≤ current ≤ ceiling (`password.ts:293-298`); verify of a below-floor, above-ceiling or malformed hash runs the dummy and answers false (`:632-646`); production hasher always uses `SCRYPT_FLOOR` (`:576-584`)                                                                                                                                               |
| Rehash compare-and-swap                                | clean                                    | `update ... where voter_id = $1 and hash = $2`, `set_at` untouched (`pg-store.ts:331-341`); rehash does not advance the generation                                                                                                                                                                                                                                                                                         |
| Timing and enumeration: sign-in                        | clean; ADR-0052 audit note N2 (accepted) | One 401 body, one header shape and no cookie on unknown, wrong password, link-only, awaiting confirmation and owner. Probe medians on the real cost: 117–123 ms, ratio 1.02                                                                                                                                                                                                                                                |
| Enumeration: sign-up                                   | clean                                    | Same status, body and signup cookie for existing and new addresses; one hash and one lookup on both paths (`claim.ts:225-250`); only the email wording differs (decision 11)                                                                                                                                                                                                                                               |
| Enumeration: reset                                     | clean                                    | `intent: "reset"` answers alike for account, no account and owner; the owner gets the ordinary link wording                                                                                                                                                                                                                                                                                                                |
| Per-address throttle                                   | clean (lockout accepted, O4)             | Counted before hashing in one atomic upsert keyed on `HMAC(HKDF(secret), comparableAddress)`; case and whitespace variants share it; unknown addresses pause identically; fallback still sends while paused. Anyone can pause any address's password sign-in (5 per 15 min, 20 per day): accepted, the link is the way in                                                                                                  |
| Per-IP limits                                          | clean, see N1                            | 20/15 min sign-in (probe: the 21st is 429), 10/h sign-up, set and remove (unit tests)                                                                                                                                                                                                                                                                                                                                      |
| Two-slot gate and busy refusals                        | clean (global DoS accepted in ADR)       | Single gate shared by sign-in, sign-up and set (`server.ts:574`, `account-password.ts:177`); reached only after the IP limit, the address throttle or the sign-up cap; a busy sign-in refunds its attempt (`server.ts:672`); a busy sign-up discards its reserved claim (`claim.ts:246-248`). Capacity note: N2                                                                                                            |
| Oversized input                                        | clean                                    | 900 KB password: ordinary 401 in about 119 ms (dummy hash, no NFKC); 422 `too_long` on sign-up                                                                                                                                                                                                                                                                                                                             |
| Session generation on set, change, remove and reset    | clean                                    | `replacePassword` and `removePassword` lock the voter, compare the session's generation, write and advance in one transaction (`pg-store.ts:284-329`); confirm-for-existing advances through `upsertPassword` in the confirm transaction. Probe: the other session and this session's old cookie die; the re-issued cookie keeps its issue time and expiry; after a reset link plus a set, a stale "attacker" session dies |
| Sign-in races a change                                 | clean                                    | Hash and generation read in one query (`pg-store.ts:236-254`); the cookie is signed with that generation                                                                                                                                                                                                                                                                                                                   |
| Recent sign-in for set and remove                      | clean                                    | 10 minutes, 60 s skew allowance (`recent-sign-in.ts`); probe: a correctly signed cookie issued 11 minutes ago gets 403 `reauth_required` on both                                                                                                                                                                                                                                                                           |
| Owner (decision 12)                                    | clean                                    | Set is 403 `owner_no_password`; owner sign-up confirms as `"owner"` and stores nothing; owner password sign-in is the single 401 after a real hash; removal has no owner check                                                                                                                                                                                                                                             |
| Switch off (decision 13)                               | clean                                    | Sign-up, sign-in and set are 404; remove and `hasPassword` are served; providers says `false`; pending sign-up claims redeem as ordinary links with the password discarded (`claim.ts:410`, `server.ts:408`)                                                                                                                                                                                                               |
| Confirm link: single use, expiry, device binding       | clean                                    | Spent by an atomic delete into the replay marker (`pg-store.ts` `spendClaim`); reuse is 410; refused after 15 min; another cookie or no cookie is 409 and the claim stays live; binding is SHA-256 of a 32-byte `__Host-` cookie, compared in constant time before spending (`claim.ts:519-528`)                                                                                                                           |
| Reset link                                             | clean                                    | It is the ordinary link (256-bit token, 15 min, single use, cap 3), deliberately not device-bound; `then=password` grants nothing                                                                                                                                                                                                                                                                                          |
| Password never in logs, errors, responses or analytics | clean                                    | Outcome-only log lines; `SERVED_LOGGER` logs path only; custom error handler answers 4xx without logging and `logFault` keeps class and code only. Probe: about 460 served log lines scanned for the canary passwords, `$scrypt$` and every probe address: none. Malformed JSON holding the password is a plain 400 that echoes nothing. No analytics in pulse-web                                                         |
| DB and backup exposure                                 | see S1                                   | `voter_password` (address to scrypt hash, through `voter_credential`), `pending_claim.pending_password_hash` for up to 15 minutes, binding = SHA-256 of a random cookie, `used_claim` hash-only, throttle rows keyed HMAC without an address. Documented in DEPLOY.md; containment gap S1                                                                                                                                  |
| CSRF and Origin on new POSTs                           | clean, see N1                            | Probe: `/api/sign-up`, `/api/sign-in/password`, `/api/me/password`, `/api/me/password/remove` and `/api/sign-in/redeem` all refuse a foreign or missing Origin with no state change; JSON-only `preParsing` on the body routes                                                                                                                                                                                             |
| Web: autocomplete                                      | clean, see N3                            | `username` on email, `current-password` on sign-in, `new-password` on sign-up and set; hidden `username` field beside the new password                                                                                                                                                                                                                                                                                     |
| Web: password in URL or state persistence              | clean                                    | Forms `preventDefault` first; the password lives in React state only; `localStorage` holds a return path, never a credential; URL hints (`then=`, `choose=password`) are not secret; CSP `frame-ancestors 'none'` (`apps/pulse-web/security-headers.conf`)                                                                                                                                                                 |
| ODC checklist: ballot and identity joined              | finding P1 (pre-existing)                | No query joins votes to passwords; P1 is the existing confirm-on-sign-in rule                                                                                                                                                                                                                                                                                                                                              |
| ODC checklist: signatures, event rows, ledger          | not applicable                           | Pulse is charter-exempt; `voter_password` is a mutable account table by design (ADR-0052 decision 10)                                                                                                                                                                                                                                                                                                                      |

## What was run

- `pnpm install --frozen-lockfile`, `pnpm --filter @odc/pulse build`.
- **The whole `@odc/pulse` suite against PostgreSQL 16**: a disposable
  cluster on port 55673, `PULSE_REQUIRE_DATABASE=1`. Result: 1339 tests,
  1339 pass, 0 skipped. That includes the password, throttle-store, claim-store,
  timing, logging and migration suites. The cluster was stopped and deleted
  afterwards.
- `pnpm --filter @odc/pulse-web test`: 102 files, all passing.
- **The retained probe**, `docs/security/attacks/password-2026-12-15/`.
  It drives the production wiring (`buildServer` in `apps/pulse/src/main.ts`)
  against PostgreSQL at the real scrypt cost, with a capturing mailer, and
  scans the served log. All checks pass. To re-run:

  ```sh
  pnpm install --frozen-lockfile && pnpm --filter @odc/pulse build
  PULSE_AUDIT_DISPOSABLE_DB=1 PULSE_DATABASE_URL=postgres://...disposable... \
    docs/security/attacks/password-2026-12-15/run.sh
  ```

  The probe ran on Node 24.7 (local), while the image runs Node 22. The
  scrypt path is the same OpenSSL call on both. Absolute timings are local,
  not Railway.

## What was not checked

- **Railway**: hash timing, CPU and memory limits, replica count (the per-IP
  limits are per instance), backup encryption and retention. These are the
  operator's checks in DEPLOY.md.
- **Resend**: domain verification and real delivery. Mail was captured in
  process.
- **Real browsers**: password-manager behaviour, iOS keyboard behaviour (N3
  is from reading the code) and in-app mail browsers. No browser was driven.
- **Statistical timing under load and over the network**: medians were taken
  in process from 9 samples per path. An attacker with many samples might
  find differences of a few database round trips. They are microseconds next
  to a hash of about 110–360 ms, and this audit judges them not exploitable.
- **The in-memory stores** were not probed separately. Production wires only
  the PostgreSQL stores (`createPostgresStores`). The in-memory ones are
  covered by the conformance tests.
- **The 100,000-line common-password list**: its checksum is checked at load.
  Its contents were not reviewed.
- **ADR-0051 Connect and Disconnect**, and `detach` routes. No route detaches
  yet. `detach` dropping the password is store-tested only.
- **Dependency advisories** (`@fastify/rate-limit`, `pg`) were not scanned.

## Entry for memory/OPEN-QUESTIONS.md

None. S1 and the nits need no design work: S1 is a DEPLOY.md runbook
addition (#906) and N1–N3 are small code changes (#907). P1 is already the documented
rule. If it is reopened, it belongs to the vote-privacy questions, not this
audit.
