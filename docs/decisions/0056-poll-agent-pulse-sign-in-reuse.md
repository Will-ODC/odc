# ADR-0056: Poll Agent signs people in through Pulse

- **Status:** proposed
- **Date:** 2026-12-15
- **Phase:** 0 (Poll Agent and Pulse workstreams, both charter-exempt; operator
  decision `Q-045`, 2026-12-14; planned step, no ticket)
- **Builds on:** ADR-0042 (import boundaries), ADR-0051 (Pulse OAuth `state`
  and `returnTo` pattern), ADR-0052 (Pulse password sign-in and session
  model), ADR-0020 (Pulse storage, the injected clock)

## Context

The operator decided that Poll Agent needs sign-in to vote, comment or create
a poll (`Q-017`), that any signed-in voter may create a poll (`Q-041`), and
that Poll Agent reuses Pulse's sign-in, email and Google, rather than building
its own (`Q-045`).

What exists today:

- **Poll Agent** identifies a browser with an anonymous random UUID in the
  `poll_voter_id` cookie, assigned on the first write. Every route reads it
  through `CallerIdentityResolver` in `apps/poll-agent/src/http-auth.ts`
  (`readVoterId`, `getOrAssignVoterId`), landed in `#910`. Votes, comments and
  endorsements are keyed by that `voter_id` (`apps/poll-agent/src/pg-store.ts`).
  The LL-Lamb embed identity is a separate HMAC-signed `poll_embed_session`
  cookie. No poll-creation route exists yet (`Q-047` plans one).
- **Pulse** signs people in by emailed link, and by password once
  `PULSE_PASSWORD_SIGN_IN` is set (ADR-0052). Google is accepted but not built
  (ADR-0051 step 4, the Google start and callback). Its session is `__Host-pulse_session`, 30 days, with a
  revocable generation. Every browser write is checked against
  `PULSE_WEB_ORIGIN` (`apps/pulse/API.md`, "Request origin"). The latest
  migration is `023`.
- **ADR-0042** forbids source imports between apps, and each app owns its
  database. Poll Agent may not import Pulse code or read Pulse tables, so
  reuse has to go over HTTP.

Options considered:

1. **Share the Pulse session cookie.** This would need one parent domain and
   the Pulse session secret inside Poll Agent, which would couple both apps'
   storage and security. Rejected.
2. **Full OpenID Connect provider in Pulse.** This works but is much more
   machinery than one first-party client needs. Deferred.
3. **One-time-code handoff.** Pulse issues a short-lived single-use code to a
   fixed Poll Agent callback, and Poll Agent's server redeems it with a shared
   secret for a pseudonymous account reference. This is the smallest design
   that keeps both databases and sessions separate. **Chosen.**

## Decision

### 1. The flow

1. **Start (Poll Agent).** The browser calls `POST /api/auth/pulse/start`
   (Origin-checked against the Poll Agent web origin, rate-limited, body
   `{ returnTo? }`). The server makes a 32-byte random `state` and sets a
   signed `__Host-poll_agent_connect` cookie (HttpOnly, Secure, SameSite=Lax,
   Path=/, HMAC under `POLL_AGENT_SESSION_SECRET` with its own label). The
   cookie's payload is `{ state, returnTo, exp }`, with `exp` ten minutes ahead
   and enforced on the server. The response is `{ url }`, where `url` is
   `PULSE_WEB_ORIGIN/connect/poll-agent?state=…`, and the client calls
   `location.assign(url)`. The start is a fetch, so no GET changes state.
2. **Authorize (Pulse web).** `/connect/poll-agent` is a pulse-web screen.
   - A signed-out visitor is sent through normal Pulse sign-in. The screen
     adds a `connect` kind to the existing return mechanism
     (`apps/pulse-web/src/flow/sign-in-return.ts`, typed `ReturnTo`), which
     stores only the `state` value and a time. Sign-in then returns to the
     screen.
   - A signed-in visitor sees one plain-language confirmation, "Continue to
     Poll Agent as <name or 'your Pulse account'>", with Continue and Cancel.
     An explicit click is required, as in the `#681` fix: the code is never
     minted on page load.
   - Continue calls `POST /api/connect/poll-agent` (Origin-checked against
     `PULSE_WEB_ORIGIN`, needs a current session, rate-limited per account,
     body `{ state }`). It mints the code (section 2) and answers
     `{ url: POLL_AGENT_CALLBACK_URL + "?code=…&state=…" }`.
   - Cancel needs no hardcoded address in pulse-web. The screen first calls
     `GET /api/connect/poll-agent`, which answers `{ enabled, cancelUrl }`.
     `cancelUrl` is the origin of `POLL_AGENT_CALLBACK_URL` with path `/`,
     read from Pulse server config. It carries no code, `state` or secret.
     When `enabled` is false the screen shows a plain "not available" state.
     Cancel is a plain link to `cancelUrl`; the connect cookie expires on its
     own.
3. **Callback (Poll Agent).** `GET /api/auth/pulse/callback?code&state` is a
   cross-site top-level GET. The server:
   - checks the connect cookie's signature and `exp`;
   - compares `state` with the cookie's value in constant time;
   - clears the connect cookie whatever the outcome;
   - redeems the code server to server (section 3);
   - sets the Poll Agent session (section 4);
   - answers 303 to the validated `returnTo`, or to `/` by default.

   Any failure answers 303 to `/?signIn=failed`. The failure is never echoed
   from the query string.

4. **Redeem (Pulse API).** `POST /api/connect/redeem` returns `{ accountRef }`
   (section 3).

### 2. Pulse: codes, migration `024`

- **Code.** 32 random bytes, base64url. Only `sha256(code)` is stored. The
  code has 256 bits of entropy, so an unsalted fast hash is enough.
- **Lifetime.** 60 seconds, single use, bound to the app (`poll-agent`).
- **Table `connect_code`** (migration `024_connect_codes.sql`):
  - `code_hash bytea PRIMARY KEY`
  - `app text NOT NULL`
  - `voter_id` referencing the Pulse voter
  - `state_hash bytea NOT NULL` (`sha256(state)`)
  - `session_generation bigint NOT NULL` (the same type as
    `voter.session_generation`, migration `003`)
  - `created_at timestamptz(3) NOT NULL`
  - `expires_at timestamptz(3) NOT NULL`

  It has no column defaults outside the set `test/migrations.test.ts`
  allows.

- **Redemption.** One atomic statement,
  `DELETE … WHERE code_hash = $1 AND app = $2 AND state_hash = $3 AND expires_at > $4 RETURNING voter_id, session_generation`.
  `$3` is `sha256(state)` from the redeem body, so a code is useless without
  the `state` it was minted for. `$4` is `deps.now()` from the app's injected
  clock, never the database's `now()`, as in
  `apps/pulse/src/identity/pg-store.ts` (ADR-0020). Minting stamps
  `created_at` and `expires_at` from the same clock.
  The code is then refused when the voter's current session generation
  differs from the stored one, so a sign-out everywhere between minting and
  redemption wins. Expired rows are purged when a code is minted.
- **Redirect targets.** Pulse redirects only to `POLL_AGENT_CALLBACK_URL`,
  exact and from config. Pulse never takes a redirect URL from the request.
  `state` is opaque to Pulse and is echoed back unchanged. Pulse checks only
  that it is base64url and at most 128 characters.
- **Off by default.** Both endpoints answer 404 `not_found` until
  `PULSE_CONNECT_POLL_AGENT_SECRET`, `PULSE_CONNECT_REF_SECRET` and
  `POLL_AGENT_CALLBACK_URL` are all set.

### 3. Server-to-server redemption and `accountRef`

- **Request.** `POST /api/connect/redeem` with
  `Authorization: Bearer <PULSE_CONNECT_POLL_AGENT_SECRET>` and body
  `{ code, state }`. The route is exempt from the browser Origin check because no
  browser calls it.
- **Secret comparison.** Pulse compares
  `sha256(presented)` with `sha256(configured)` using `timingSafeEqual`, so
  the comparison is equal-length and constant-time. A wrong or missing secret
  answers 401 before the code is touched.
- **Rate limits.** Two, so that Poll Agent's own traffic is never throttled:
  - Failed secret checks (401) are counted per remote address, so nobody can
    guess the secret.
  - Requests that pass the secret check are not put in a per-address bucket,
    because every Poll Agent sign-in comes from the same server address.
    Code guessing is already hopeless at 256 bits; a single global ceiling
    sized well above all Poll Agent sign-in traffic guards only against a
    runaway caller.
- **Response.** `200 { accountRef }` with `Cache-Control: no-store`. Every
  unknown, expired, used or revoked code gets one indistinguishable answer,
  `400 invalid_code`.
- **`accountRef`.**
  `base64url(HMAC-SHA256(PULSE_CONNECT_REF_SECRET, "odc-connect:v1:poll-agent:" + voter_id))`.
  It is stable per account and per app. A second app gets a different value
  under its own label, so the two apps cannot link accounts by comparing
  references. It reveals no email, no display name, no public profile id and
  no raw Pulse id. **The ref secret must never be rotated without a migration
  plan**, because rotation re-keys every Poll Agent account. It is a separate
  secret from the redeem secret, which can be rotated freely.
- **Poll Agent side.** Poll Agent calls `PULSE_API_ORIGIN`, which may be a
  private network address, with a 5-second timeout. It treats any non-200
  answer as a failed sign-in and never logs the code, the secret or the
  `accountRef`.

### 4. Poll Agent session and `CallerIdentityResolver`

- **Session cookie.** `__Host-poll_agent_session` (`poll_agent_session` without
  Secure in local HTTP development), HttpOnly, SameSite=Lax, Path=/. It
  carries `{ accountRef, iat, exp }`, HMAC-signed under
  `POLL_AGENT_SESSION_SECRET`, and lasts 14 days, enforced on the server. It
  is independent of the Pulse session and of `poll_embed_session`. Signing out
  of Pulse does not sign out of Poll Agent: a stateless MVP cookie accepts
  that, and the 14-day lifetime bounds it.
- **Auth routes.**
  - `GET /api/auth/me` answers `{ signedIn: boolean }` and never returns the
    `accountRef`.
  - `POST /api/auth/sign-out` (Origin-checked) clears the session cookie.
- **Resolver.** `createPulseSessionCallerIdentityResolver` implements
  `CallerIdentityResolver`:
  - `readVoterId` returns `"pulse:" + accountRef` from a valid session. The
    prefix means a signed-in id can never collide with a legacy anonymous
    UUID.
  - A new method `requireVoterId(req): string | undefined` is what gated
    routes call. When it returns `undefined`, the route answers
    `401 { error: "sign_in_required" }`.
  - `getOrAssignVoterId` stays only for anonymous mode.
  - The test-only `x-voter-id` header (`allowHeaderVoterId`) is unchanged.
- **Mode.** `POLL_AGENT_AUTH_MODE` is `pulse` or `anonymous`.
  - Local development and tests default to `anonymous`.
  - With `NODE_ENV=production`, the server runs `anonymous` only when that is
    set explicitly. Production never falls back silently.
  - With `NODE_ENV=production` and `POLL_AGENT_AUTH_MODE=pulse`, the server
    refuses to start unless all of these are set:
    - `POLL_AGENT_SESSION_SECRET`, which signs the connect and session
      cookies;
    - `PULSE_WEB_ORIGIN`, where the start sends the browser;
    - `PULSE_API_ORIGIN`, which the server calls to redeem;
    - `PULSE_CONNECT_POLL_AGENT_SECRET`, the bearer secret for redeem;
    - `POLL_AGENT_CALLBACK_URL`, the exact callback Pulse redirects to, which
      must equal the value Pulse has configured.
  - `POLL_AGENT_SESSION_SECRET` has no derived or random fallback in
    production. It is a separate secret from `POLL_AGENT_COOKIE_SECRET` (the
    embed session's) and is never derived from it.
- **`returnTo`.** Accepted only as a same-origin path: it starts with `/`, does
  not start with `//` or `/\`, contains no control characters, and is at most
  512 characters. Anything else becomes `/`.

### 5. Enforcing `Q-017` and `Q-041` (in `pulse` mode)

- **Sign-in required** (`requireVoterId`, 401 when signed out):
  - creating a poll session, chatting, confirming, selecting and casting a
    ballot (`/api/polls/:pollId/sessions`, `/api/sessions/:sessionId/*`);
  - adding an option (`/api/polls/:pollId/options` and the MCP `add_option`
    tool);
  - posting and endorsing comments;
  - every poll-creation path, whether a form route or the `Q-047` AI flow.
- **Stays public:** reading polls, results, cards and comments, and the MCP
  read tools.
- **Owner checks.** The existing 403 session-ownership checks compare against
  the signed-in voter id.
- **`Q-041`.** Any signed-in voter may create a poll. There is no role or
  level check. Store migration: `poll_agent_polls.created_by TEXT NULL` holds
  the creator's voter id and stays NULL for seeded polls.
- **Legacy anonymous data.** Votes and comments made with a `poll_voter_id`
  UUID stay in tallies and feeds. They are not claimable on sign-in, because
  clearing cookies and claiming again would let one person vote twice.
- **AI chat.** The LL-Lamb embed token (`/api/embed/token`) stays available
  without sign-in. `Q-017` covers voting, commenting and creating, not reading
  or asking the AI.

### 6. Google sign-in

Poll Agent never talks to Google. Once ADR-0051 steps 4 and 5 ship in production, a
"Continue with Google" button on Pulse's sign-in screen works inside this flow
with no Poll Agent change. The same holds for password sign-in when it is
switched on.

### 7. Delivery plan (five PRs)

| PR  | Scope                                                                                                                                                                                                                                                                                               | Review                                     |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| 0   | This ADR.                                                                                                                                                                                                                                                                                           | `odc-reviewer`                             |
| 1   | Pulse: migration `024`, `POST /api/connect/poll-agent`, `POST /api/connect/redeem`, settings, rate limits, `apps/pulse/API.md`. pulse-web: the `/connect/poll-agent` screen and the `connect` return kind. Tests cover expiry, reuse, wrong secret, wrong app, revoked generation and Origin.       | `odc-reviewer` + `odc-ui-reviewer`         |
| 2   | Poll Agent server: connect cookie, `/api/auth/pulse/start`, `/callback`, `/me`, `/sign-out`, session cookie, `createPulseSessionCallerIdentityResolver` with `requireVoterId`, `POLL_AGENT_AUTH_MODE`, and `apps/poll-agent/API.md`. Tests use a fake Pulse redeem server. No routes are gated yet. | `odc-reviewer`                             |
| 3   | Poll Agent store and gating: `created_by`, and `requireVoterId` on every write route and on MCP `add_option` (section 5), in both `InMemoryPollStore` and `PgPollStore`, with tests for 401 when signed out.                                                                                        | `odc-reviewer`                             |
| 4   | Poll Agent web: a sign-in button and signed-in state from `/api/auth/me`, a sign-in prompt in place of vote, comment and create controls when signed out, a return to the same poll after sign-in, and the `signIn=failed` notice.                                                                  | `odc-reviewer` + browser `odc-ui-reviewer` |

PR 1 and PR 2 can be built in parallel against this ADR. PR 3 depends on PR 2,
and PR 4 on PR 3. An end-to-end check on local ports (Pulse 8080/5173, Poll
Agent 8081/5174) runs before PR 4 merges.

## Consequences

- The two apps keep separate databases, sessions and secrets, and no source
  imports cross between them (ADR-0042). The only coupling is two HTTP
  endpoints and three shared settings.
- Poll Agent never learns a Pulse email, name or id. A user who wants their
  Poll Agent activity linked to their Pulse identity has no way to do it, by
  design.
- Signing out of Pulse does not end a Poll Agent session that is already open.
  Making it do so needs server-side Poll Agent sessions or a revocation
  callback, and is left for later.
- Rotating `PULSE_CONNECT_REF_SECRET` orphans every Poll Agent account's votes
  and polls. Operators must treat it as permanent.
- Poll Agent's production deploy now depends on Pulse being reachable at
  sign-in time. Reads keep working when Pulse is down.
- Existing anonymous votes stay but are frozen. A signed-in voter starts fresh.

### Documents reconciled

None changed in this PR. PR 1 updates `apps/pulse/API.md`, and PR 2 updates
`apps/poll-agent/API.md`. `memory/poll-agent.md` and
`memory/poll-agent-questions.md` (`Q-045`) are updated on master at merge time.
No other document describes Poll Agent identity.

## Charter check

None. `apps/pulse`, `apps/pulse-web`, `apps/poll-agent` and
`apps/poll-agent-web` are charter-exempt by operator decision (root
`CLAUDE.md`). Nothing here touches `services/`, `contracts/` or the ledger.
