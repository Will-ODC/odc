# Poll Agent HTTP API

Base URL in local dev: `http://localhost:8081` (proxied from
`apps/poll-agent-web` at `/api`).

In anonymous mode, voters receive an HttpOnly `poll_voter_id` cookie on session
creation or first endorsement. Token/cost usage is tracked server-side only (`Q-004`).

When a vote is recorded, the session transcript is replaced with a single
assistant message (`Q-015`). It says `Saved: <labels>.` and adds `Your chat
messages were cleared for privacy.` if the transcript contained a user message.

Storage (`Q-042`): with `POLL_AGENT_DATABASE_URL` set, polls, options, ballots,
comments and endorsements persist in PostgreSQL `poll_agent_*` tables, created
on boot if missing and seeded with the demo polls when empty. `DATABASE_URL` is
deliberately ignored so the server never writes into Pulse's database. Unset,
the server uses the in-memory store. Chat sessions are always in memory and end
on restart. Unexpected server errors return `500 {"error":"Internal server
error"}` without internal detail.

Both stores keep the creator's voter ID privately as `createdBy`
(`poll_agent_polls.created_by TEXT NULL` in PostgreSQL). Startup adds the column
to existing databases. Seeded and legacy polls have no creator (`NULL`).
Pulse deployments create polls through `POST /api/polls` (see Signed-in
creation).

## Pulse sign-in (ADR-0056)

`POLL_AGENT_AUTH_MODE` accepts `anonymous` (the development and test default)
or `pulse`. Production requires an explicit mode. Anonymous mode leaves all
four auth routes unregistered (404). Pulse mode ignores `poll_voter_id` and uses
`pulse:<accountRef>` for session ownership, votes, comment authorship and
endorsements. Anonymous comments still show “Anonymous” publicly. Legacy votes
and comments remain in tallies and feeds without transferring to a signed-in
account.

In Pulse mode, a missing, invalid or expired session returns
**401** `{ "error": "sign_in_required" }` on these writes:

- `POST /api/polls/:pollId/sessions` and `POST /api/polls/:pollId/options`
- `POST /api/sessions/:sessionId/messages`, `/select`, `/confirm` and `/ballot`
- `POST /api/polls/:pollId/comments` and `POST /api/polls/:pollId/comments/:commentId/endorse`
- `POST /api/mcp` when calling `add_option`

A signed-in caller accessing another voter's session receives 403. Poll lists,
results, cards, comments, MCP read tools and `POST /api/embed/token` remain
public. Signed-out reads issue no cookies, return an empty list of endorsed
comment IDs and report `ballot: null` from `GET /api/polls/:pollId/my-vote`.
The embed endpoint still manages its independent cookie.

Pulse mode requires all five settings at startup:

- `POLL_AGENT_SESSION_SECRET` signs both cookies with separate HMAC-SHA256
  labels. Use a dedicated random secret, separate from `POLL_AGENT_COOKIE_SECRET`.
  There is no fallback to an embed key, API key or generated secret.
- `PULSE_WEB_ORIGIN` is the browser-facing Pulse origin.
- `PULSE_API_ORIGIN` is the server-facing Pulse origin (possibly private).
- `PULSE_CONNECT_POLL_AGENT_SECRET` is the bearer secret shared with Pulse.
- `POLL_AGENT_CALLBACK_URL` must match Pulse's setting exactly, e.g.
  `http://127.0.0.1:5174/api/auth/pulse/callback` in development. Its origin
  is the required `Origin` for both POSTs (missing or different returns 403).
  Production requires HTTPS for the callback and Pulse web origin.

Both cookies are host-only, HttpOnly, SameSite=Lax, Path=/ and Secure with
the `__Host-` prefix. Local HTTP development omits Secure and the prefix.
The server verifies signatures and expiry. All auth responses use
`Cache-Control: no-store`.

### `POST /api/auth/pulse/start`

Accepts `{ "returnTo"?: string }`. Only local paths beginning with a single
slash, without a leading `/\`, control characters or more than 512 characters,
are accepted. Anything else defaults to `/`. Sets `__Host-poll_agent_connect`
with a random state and the path for ten minutes. Returns 200
`{ "url": "<PULSE_WEB_ORIGIN>/connect/poll-agent?state=…" }` for top-level
navigation. More than 20 starts per client IP per minute returns 429.

### `GET /api/auth/pulse/callback?code=…&state=…`

Clears the connect cookie and checks its state before sending the code and
state to Pulse's `POST /api/connect/redeem` with a five-second timeout.
Success sets `__Host-poll_agent_session` for 14 days and redirects with 303
to the saved path. Any failure redirects with 303 to `/?signIn=failed`.
Exclude callback query strings and cookies from proxy logs.

### `GET /api/auth/me`

Returns 200 `{ "signedIn": boolean }`. The account reference stays out of the
response body.

### `POST /api/auth/sign-out`

Clears the Poll Agent session cookie and returns 204 with no body. Pulse
and LL-Lamb embed sessions are independent. Signing out of Pulse does not
invalidate an existing Poll Agent session.

The web client checks `/api/auth/me` before opening a voting session. A 404
selects anonymous mode. Other lookup failures allow browsing with a retry.
Guests can read questions, options and comments. The card and chat show tallies
only after voting (Q-003). The results API stays public. Signing in returns to
`/?poll=<id>` when the poll is still listed. A failed callback shows a retry
notice. Signing out or receiving `401 sign_in_required` drops private edits
and restores read-only browsing. The web client consumes the temporary
`#connected` return fragment and uses a random storage event on login and
logout to refresh other tabs. Auth requests time out after ten seconds.

### Signed-in creation (Q-047)

Only Pulse deployments register these JSON POSTs (anonymous deployments return
404). Send the Poll Agent `Origin` and session cookie. Responses are private
and `Cache-Control: no-store`. These operations never start a voting session.
Keep the idea and draft only in the current tab's component state and discard
them on reload, sign-out or session change.

- `POST /api/poll-drafts/session` with `{ nonce }` (fresh UUID per editor)
  returns 200 `{ proof }` bound to that nonce and the current sign-in. Recheck
  with the same nonce when the tab regains focus. Send both fields on the
  following requests. The proof alone cannot authenticate a request.
- `POST /api/poll-drafts` accepts `{ nonce, proof, idea, distinctFrom? }`
  (`idea` 5–300 characters). Returns 200 `{ draft }` without persistence.
  Disclose processing before submission. Only the idea is sent to the
  configured OpenAI-compatible model (`POLL_AGENT_API_KEY`,
  `POLL_AGENT_BASE_URL` and `POLL_AGENT_MODEL`). Without a key, a local
  template supplies a starting question. No provider calls on editing or
  preview. Provider, timeout, size or schema failure returns 503
  `{ "error": "draft_unavailable" }` with no silent fallback.
- `POST /api/polls` takes `{ nonce, proof, requestId, draft, confirmed: true,
distinctFrom? }`. Send only after explicit confirmation and screening
  disclosure. The server screens the final title, question and answers with the
  same moderation service as comments. Refusal returns 422
  `{ "error": "poll_rejected" }`; unavailable screening fails closed with 503
  `{ "error": "screening_unavailable" }`. Success immediately publishes a
  community poll and returns 200 `{ id }`. Reuse the same random UUID
  `requestId` on retry with unchanged content. A changed draft under the same
  creator and `requestId` returns 409 `{ "error": "request_reused" }`.
- A draft contains `title` (1–80 characters), `prompt` (5–300), `labels`
  (2–6 distinct answers of 1–80 characters, excluding `Other` / `Unsure`) and
  `method` (`single`, `approval`, `ranked`, or `score` from 1–5). The server
  derives the private `createdBy` (`pulse:<accountRef>`), generates opaque poll
  IDs, and appends the exclusive `Other / Unsure` option (`Q-009`).
- Before generation and atomically at publication, the server compares the
  question with the latest 100 polls by creation time. A 409 with
  `{ "error": "duplicate" | "similar", "match": { "id", "prompt" } }` blocks
  normalized exact matches (`duplicate`, cannot be overridden). For similar
  wording (`similar`), open the existing poll or clarify the difference and
  explicitly acknowledge the match ID in `distinctFrom`. A newer unacknowledged
  similar match requires another check.
- Invalid input returns 400 (`invalid_poll`), missing sign-in 401
  (`sign_in_required`), invalid `Origin` 403 (`invalid_origin`), changed
  sessions 409 (`session_changed`), bodies over 8 KiB 413, and non-JSON
  content types 415. Generation and publication each allow ten requests per
  account per minute per process (429 `rate_limited`).

## Live endpoints

### `GET /api/health`

Liveness check for `@odc/poll-agent`.

- **200 OK:** `{ "status": "ok", "service": "poll-agent" }`

### `GET /api/polls`

Lists available polls with `method`, optional `methodParams`, `totalVotes`, and
trending themes ranked by popularity (`Q-002`, `Q-037`, ADR-0021).

- **200 OK:** `{ "polls": [{ "id", "title", "prompt", "category": "community" | "site" | "governance", "method", "methodParams"?, "optionCount", "totalVotes", "themes": [{ "optionId", "label", "summary", "rank" }] }] }`

Supported `method` values (stored as `(optionId, value)` integer pairs per ADR-0021):
`single`, `approval`, `ranked`, `score`.

### `GET /api/polls/:pollId/cards`

Returns up to two relevant articles in order of relevance, an optional reference
link, and one short line of copy for each card slot. `copy.hello` stays the
same across polls for a given voter. The reveal, thanks,
and next lines are selected per voter and poll. Requests without a voter ID
share a welcome across polls and leave the cookie unset.

Use `copy.reveal` only after a single or approval ballot whose pick is
something other than `other` ("Other / Unsure"). Fill `{option}` with the
label of the voter's single choice or first selected approval option. Fill
`{share}` with the matching option's `counts[].share` from the results.
That value is a fraction from 0 to 1: multiply by 100 and round to a whole
percentage, such as `40%`.

Use `copy.thanks` after ranked or score ballots and after an `other` ballot.
This line has no placeholders.

All responses set `Cache-Control: no-store`.

- **200 OK:** `{ "pollId": string, "articles": [{ "id": string, "title": string, "source": string, "readTime": string, "summary": string, "body": string, "url"?: string }], "reference": { "label": string, "url": string, "note": string } | null, "copy": { "hello": string, "reveal": string, "thanks": string, "next": string } }`. Returns `articles: []` or `reference: null` when that content is unavailable.
- **404 Not Found:** `{ "error": "Poll not found" }`.

### `POST /api/polls/:pollId/options`

Adds an arbitrary new option to a poll (`{ "label": string (2–80 chars), "description"?: string }`).
Deduplicates case-insensitively by normalized label.

- **201 Created:** New option added (`{ "option", "created": true, "themes" }`).
- **200 OK:** Matching option already existed (`{ "option", "created": false, "themes" }`).
- **400 Bad Request:** Invalid label.
- **404 Not Found:** Unknown `pollId`.

### `POST /api/sessions/:sessionId/select`

Directly selects an existing trending option (`{ "optionId": string }`).
Before voting, opens `"confirming"` without consuming a chat turn. Once the
session is `"recorded"`, immediately switches the voter's recorded vote and
returns updated `results` and `themes` (`Q-012`).

- **200 OK:** `{ "session": { ... }, "results": { ... } | null, "themes"?: [...] }`
- **400 Bad Request:** Missing or unknown `optionId` for this poll.
- **403 Forbidden:** Caller does not own the session.
- **404 Not Found:** Unknown `sessionId`.
- **409 Conflict:** Another request is updating the session.

### `POST /api/embed/token`

Mints (and caches for up to 24h per `(embedSessionId, allowedOrigin)` with a
5-minute refresh buffer) an LL-Lamb Bridge embed token (`config.mode: "bridge"`),
validating `Origin` against `POLL_AGENT_ALLOWED_ORIGINS` (defaults to
`http://127.0.0.1:5174`, `http://localhost:5174`). Embed identity uses an
independent HMAC-signed `HttpOnly` `poll_embed_session` cookie (keyed from
`POLL_AGENT_COOKIE_SECRET`, or derived from `ON_STEP_API_KEY`, or random
per-process) without reading or modifying `poll_voter_id`. A plain
`POST /api/embed/token` reuses a valid `poll_embed_session` or issues a fresh
signed one when absent, empty, or invalid (such as after secret rotation). Pass
optional query parameter `?refresh=1` (or `?refresh=true`) to invalidate the
cached Bridge token for `(embedSessionId, allowedOrigin)` and mint a fresh one
(for example, after an early-revoked token); `?refresh=1|true` requires a valid
`poll_embed_session` cookie and returns `403` before checking whether embed is
enabled if missing, empty, or invalid. Defaults to pinning `carbon`
(`allowed_models: ["carbon"]`, `ui.model_picker: false`); override via
`ON_STEP_EMBED_MODEL` or set `ON_STEP_EMBED_MODEL=none` to unpin. Returns
`{ "enabled": false }` when `ON_STEP_API_KEY` is unset.

- **200 OK:** `{ "enabled": false }` or `{ "enabled": true, "embedToken", "appOrigin", "expiresAt", "mode": "bridge" }`
- **403 Forbidden:** Untrusted `Origin` header (checked first), or `?refresh=1|true` without a valid HMAC-signed `poll_embed_session` cookie.
- **429 Too Many Requests:** Force-refresh rate limit exceeded (five force-refresh mint attempts per embed session per five minutes across all origins; failed attempts count toward the quota).
- **502 Bad Gateway:** Upstream LL-Lamb child/token mint failure. A request without a valid `poll_embed_session` still gets a fresh one in `Set-Cookie`, so a retry keeps the same embed session.

### `GET /api/media/:fileId`

Server-side proxy for LL-Lamb `generated_file` media attachments so
`ON_STEP_API_KEY` never reaches browsers. Adds `X-Content-Type-Options: nosniff`
and `Content-Security-Policy: default-src 'none'; sandbox`.

- **200 OK:** Raw media bytes with upstream `Content-Type`.
- **400 Bad Request:** Invalid `fileId`.
- **404 Not Found:** Media proxy unconfigured or upstream file not found.
- **502 Bad Gateway:** Upstream media fetch error.

### `POST /api/polls/:pollId/sessions`

Starts a new conversational poll session with a static opening prompt (0 LLM
tokens). Only anonymous mode assigns `poll_voter_id` when the voter is new and the poll exists.

- **201 Created:** `{ "session": { ... } }`
- **404 Not Found:** Unknown `pollId`.

### `GET /api/sessions/:sessionId`

Returns current session state, messages, and active proposal.

- **200 OK:** `{ "session": { ... } }`
- **403 Forbidden:** Caller does not own the session.
- **404 Not Found:** Unknown `sessionId`.

### `POST /api/sessions/:sessionId/messages`

Submits a free-form voter message (`{ "content": string }`, 1–1000 chars).
Enforces state, concurrency, and turn caps server-side, calls the configured
LLM adapter without mutating state on failure, and validates any proposed
`optionId` against the poll's defined options.

- **200 OK:** `{ "session": { ... } }`
- **400 Bad Request:** Empty or over-length (> 1000 chars) content.
- **403 Forbidden:** Caller does not own the session.
- **404 Not Found:** Unknown `sessionId`.
- **409 Conflict:** Session vote is already recorded or another request is updating the session.
- **429 Too Many Requests:** Session turn cap (`maxTurns`) reached.
- **502 Bad Gateway:** Upstream LLM error (session state and turn count unchanged).

### `POST /api/sessions/:sessionId/confirm`

Confirms or revises a pending category proposal (`{ "action": "confirm" | "revise" }`).
On `"confirm"`, records one vote per `(pollId, voterId)` (replacing any prior
vote from the same voter), discards raw chat text (`Q-015`), and returns live
poll results.

- **200 OK:** `{ "session": { ... }, "results": { ... } | null }`
- **400 Bad Request:** Invalid `action`.
- **403 Forbidden:** Caller does not own the session.
- **404 Not Found:** Unknown `sessionId`.
- **409 Conflict:** No pending proposal in `"confirming"` state or another request is updating the session.

### `POST /api/sessions/:sessionId/ballot`

Records a voter-confirmed ballot as ADR-0021 `(optionId, value)` integer pairs
(`{ "pairs": [{ "optionId": string, "value": integer }] }`). Validated against
the poll's `method` and `methodParams` (`single`, `approval`, `ranked`, `score`).
Replaces any prior ballot from the same voter and discards raw chat text (`Q-015`).
An `other` ("Other / Unsure") ballot contains exactly one pair. Its value is
`1` for single, approval, and ranked polls, or the poll's `minScore` for score
polls (default `1`).

- **200 OK:** `{ "session": { ... }, "results": { ... }, "themes": [...] }`
- **400 Bad Request:** Invalid pairs for the poll's voting method or unknown `optionId`. A mixed `other` ballot returns `{ "error": "Other / Unsure can't be combined with other answers." }`.
- **403 Forbidden:** Caller does not own the session.
- **404 Not Found:** Unknown `sessionId` or `pollId`.
- **409 Conflict:** Another request is updating the session.

### `GET /api/polls/:pollId/my-vote`

Returns the calling voter's recorded `(optionId, value)` ballot for this poll
using the current voter identity (never exposes other voters' ballots).

- **200 OK:** `{ "pollId", "method", "ballot": [{ "optionId", "value" }] | null }`
- **404 Not Found:** Unknown `pollId`.

### `GET /api/polls/:pollId/results`

Returns categorized vote tallies and method-specific results without voter IDs or
transcripts. Ranked polls include IRV `rounds` and `winnerOptionId` in
`methodResults`. Score polls include
`minScore` and `maxScore` in `methodResults` and report `average` and
`distribution` on each scored option in `counts`. The `other` row contains
only `optionId`, `label`, and `count` and is listed last in theme rankings.

- **200 OK:** `{ "results": { "pollId", "method", "methodParams"?, "totalVotes", "counts": [{ "optionId", "label", "count", "share"?, "average"?, "distribution"? }], "methodResults"?: { ... } } }`
- **404 Not Found:** Unknown `pollId`.

### `GET /api/polls/:pollId/comments`

Returns moderated community comments for a poll with customizable ordering to
avoid echo chambers (`sort=balanced|trending|random`, default `balanced`).
`balanced` interleaves perspectives across distinct options and mixes in a
random pick so no viewpoint is cut off.

- **200 OK:** `{ "pollId", "sort", "framing", "comments": [{ "id", "pollId", "optionId", "authorLabel", "anonymous", "content", "endorsements", "createdAt" }], "endorsedCommentIds": string[] }` (`Cache-Control: no-store`)
- **400 Bad Request:** Invalid `sort` parameter.
- **404 Not Found:** Unknown `pollId`.

### `POST /api/polls/:pollId/comments`

Submits a user comment (`{ "content": string (3–600 chars), "optionId"?: string, "anonymous"?: boolean, "authorLabel"?: string (1–40 chars) }`).
Runs server-side safety moderation (abuse, harassment, violence/harm, illegal
threats) before storing, treating comment text strictly as untrusted data.

- **201 Created:** `{ "comment": { ... } }`
- **400 Bad Request:** Invalid body or unknown `optionId` on this poll.
- **404 Not Found:** Unknown `pollId`.
- **422 Unprocessable Entity:** `{ "error", "category" }` when blocked by moderation.
- **503 Service Unavailable:** `{ "error" }` when moderation cannot run. The comment is not stored.

### `POST /api/polls/:pollId/comments/:commentId/endorse`

Toggles a voter's upvote/endorsement on a comment (one per voter).

- **200 OK:** `{ "comment": { ... }, "endorsed": boolean }`
- **404 Not Found:** Unknown `pollId` or `commentId`.

### `POST /api/mcp`

Streamable HTTP MCP endpoint (JSON-RPC 2.0, per ADR-0036) exposing Poll Agent's
read and option-discovery tools to LL-Lamb or external MCP clients:
`initialize`, `notifications/initialized`, `tools/list`, and `tools/call`
(`list_polls`, `get_poll`, `get_results`, `get_comments`, `add_option`). Rejects untrusted
`Origin` headers with `403` when `Origin` is present, enforces strict object
schemas, and returns operational failures as MCP tool results with `isError: true`.

- **200 OK:** JSON-RPC 2.0 response (`result` or `error`).
- **202 Accepted:** Notification acknowledged (e.g. `notifications/initialized`).
- **401 Unauthorized:** In Pulse mode, signed-out `add_option` calls receive HTTP `{ "error": "sign_in_required" }` outside the JSON-RPC envelope.
- **403 Forbidden:** Untrusted `Origin` header.
