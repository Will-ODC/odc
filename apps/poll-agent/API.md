# Poll Agent HTTP API

Base URL in local dev: `http://localhost:8081` (proxied from
`apps/poll-agent-web` at `/api`).

## Live endpoints

### `GET /api/health`

Liveness check for `@odc/poll-agent`.

- **200 OK:** `{ "status": "ok", "service": "poll-agent" }`

## Planned endpoints (PR 2)

- `GET /api/polls` — list available polls
- `POST /api/polls/:pollId/sessions` — start a conversational poll session
- `POST /api/sessions/:sessionId/messages` — send a free-form voter message and
  receive the agent's reply and optional categorization proposal
- `POST /api/sessions/:sessionId/confirm` — confirm or revise the proposed
  category and record the vote
- `GET /api/polls/:pollId/results` — categorized tally for a poll
