# Poll Agent HTTP API

Base URL in local dev: `http://localhost:8081` (proxied from
`apps/poll-agent-web` at `/api`).

Voter sessions use an HttpOnly `poll_voter_id` cookie assigned on session
creation. Token/cost usage is tracked server-side only (`Q-004`).

## Live endpoints

### `GET /api/health`

Liveness check for `@odc/poll-agent`.

- **200 OK:** `{ "status": "ok", "service": "poll-agent" }`

### `GET /api/polls`

Lists available polls with subtle category themes (`Q-002`).

- **200 OK:** `{ "polls": [{ "id", "title", "prompt", "optionCount", "themes": [{ "optionId", "label", "summary" }] }] }`

### `POST /api/polls/:pollId/sessions`

Starts a new conversational poll session with a static opening prompt (0 LLM
tokens). Assigns `poll_voter_id` cookie if absent (only when `pollId` exists).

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
- **409 Conflict:** Session vote is already recorded or another message is in flight.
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
- **409 Conflict:** No pending proposal in `"confirming"` state or a message is in flight.

### `GET /api/polls/:pollId/results`

Returns categorized vote counts and total votes (no voter IDs or transcripts).

- **200 OK:** `{ "results": { "pollId", "totalVotes", "counts": [{ "optionId", "label", "count" }] } }`
- **404 Not Found:** Unknown `pollId`.
