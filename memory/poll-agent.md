# Poll Agent — Workstream Memory

**Charter-exempt.** Like Pulse, `apps/poll-agent` and `apps/poll-agent-web` are
an experimental product workstream under `apps/` and are not governed by
`docs/charter.md`. Standard ODC engineering discipline (`odc-testing`,
`odc-pipeline`, `odc-code-review`, `odc-ui`, import boundaries, and memory
updates) still applies in full.

## Session Recovery Quick Reference

- **Isolated worktree (ALWAYS work here so `/Users/williamchu/Desktop/odc` stays cleanly on `master` for Pulse):**
  `/Users/williamchu/Desktop/odc-poll-agent`
- **Dev ports (separate from Pulse's 8080/5173):**
  - One-command launcher: `pnpm --filter @odc/poll-agent stack` (or `./apps/poll-agent/scripts/dev-stack.sh`)
  - API: `http://127.0.0.1:8081`
  - Web UI: `http://127.0.0.1:5174/`
- **CLI paths on macOS non-login zsh:** `PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"` (`gh` is at `/opt/homebrew/bin/gh`, logged in as `Will-ODC`; `pnpm`/`node` at `/usr/local/bin`).
- **Design backlog:** [`memory/poll-agent-questions.md`](./poll-agent-questions.md) — **37 open**, **7 decided** (`Q-001`, `Q-002`, `Q-003`, `Q-004`, `Q-012`, `Q-026`, `Q-028`).

## Live LL-Lamb Env Vars (server-side only, never exposed to browsers)

- `ON_STEP_API_KEY` — LL-Lamb API key (`X-API-Key` header against `ON_STEP_BASE_URL`, default `https://ll.lambapi.com`).
- `ON_STEP_AGENT_ID` — enables Agent Execute SSE streaming + `generated_file` inline media proxy (`/api/media/:fileId`).
- `ON_STEP_WEBHOOK_ID` — enables Webhook Agent execution mode.
- `ON_STEP_APP_ORIGIN` — LL-Lamb web origin for Embed Chat Bridge SDK `1.7.0` (default `https://ll-lamb.com`).
- `ON_STEP_CHILD_ALLOWANCE` — initial child allowance in USD for Bridge embed accounts (default `1.0`).
- Without `ON_STEP_API_KEY`, the server runs `$0` deterministic `MockLlmAdapter` and built-in chat seamlessly.

## Branch & PR Status

- **Landed on `master` (all independently reviewed & 6/6 CI green):**
  - **PR #792** (`poll-agent PR 1`): Workstream scaffolding, `/poll` skill, backlog, package skeletons.
  - **PR #793** (`poll-agent PR 2a`): Storage-agnostic domain, seeded polls, Mock + OpenAI-compat LLM adapters.
  - **PR #794** (`poll-agent PR 2b`): Hardened Fastify HTTP API, cookie ownership, concurrency/502/rogue-LLM guards, and `scripts/dev-stack.sh` launcher.
  - **PR #795** (`poll-agent PR 3a`): Typed API client, token-only CSS, favicon, and web entry point.
  - **PR #796** (`poll-agent PR 2c`): Dynamic arbitrary options + dedupe, trending rank sort, 1-click vote switching, natural-language new-option detection, and `LlLambLlmAdapter` (SSE, Webhook Agents, Decisions API v1/v2).
  - **PR #797** (`poll-agent PR 3b`): Responsive MVP chat UI, Vitest suite, and `EmbedChatPane` (LL-Lamb Bridge SDK `1.7.0` + SRI, light-mode sync, side-panel framing).
  - **PR #798** (`poll-agent PR 2d`): `LlLambEmbedService` + `POST /api/embed/token` (`Origin` allowlist, per-voter child account dedupe), `GET /api/media/:fileId` proxy (`nosniff` + sandbox CSP), `/select` & `/options` HTTP routes, updated `API.md`, and 18/18 backend tests.
  - **PR #799** (`poll-agent PR 3c`): Pulse-style Home page + search, clickable trending sidebar, `+ Add new option`, 1-click vote switching from Live Results, `LL-Lamb Chat / Built-in Chat` mode switcher, 4/4 Vitest tests, and updated workstream memory + `/poll` backlog.

## Next Steps

1. Run `pnpm --filter @odc/poll-agent stack` from `master` (or `/Users/williamchu/Desktop/odc-poll-agent`) to launch the demo stack (`http://127.0.0.1:5174/`).
2. Optional live LL-Lamb verification: export `ON_STEP_API_KEY` (and `ON_STEP_AGENT_ID` or `ON_STEP_WEBHOOK_ID`) before running the stack to test live streaming, inline `generated_file` media, and the LL-Lamb Embed Chat Bridge.
3. Run `/poll` anytime to work through the remaining 37 open design questions in `memory/poll-agent-questions.md`.
