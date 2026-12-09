# Poll Agent — Workstream Memory

**Charter-exempt.** Like Pulse, `apps/poll-agent` and `apps/poll-agent-web` are
an experimental product workstream under `apps/` and are not governed by
`docs/charter.md`. Standard ODC engineering discipline (`odc-testing`,
`odc-pipeline`, `odc-code-review`, `odc-ui`, import boundaries, and memory
updates) still applies in full.

## Goal

Ship a locally demoable MVP of an agentic conversational poll interface where
voters respond in free-form chat, a lightweight LLM interprets and categorizes
their response into a defined poll option, and the voter explicitly confirms
before the categorized vote is recorded.

## Architecture (started fresh under `apps/`)

- **`apps/poll-agent`** — Node + TypeScript + Fastify + Zod backend.
  Storage-agnostic poll/session/vote domain, server-side state machine
  (`conversing` → `confirming` → `recorded`), strict server-side invariants
  (valid option IDs, turn/token caps, one vote per session), pluggable LLM
  adapter (deterministic local mock for `$0` dev/tests + real lightweight-model
  provider via env vars), and per-session token/cost tracking.
- **`apps/poll-agent-web`** — React 19 + Vite + Vitest streaming chat UI
  modeled on an agentic chat conversation: message thread, input bar, inline
  category-confirmation card, poll switcher, live tally panel, and token/cost
  meter.
- **Design backlog:** [`memory/poll-agent-questions.md`](./poll-agent-questions.md)
  — deduped open design questions answered via `/poll`.

## Current status

- **PR 1 (in progress):** Workstream scaffolding, `/poll` skill, and initial
  deduped design-question backlog.
- **PR 2 (next):** Core domain, state machine, mock + real LLM adapter, HTTP
  API, `API.md`, and unit/API tests (`apps/poll-agent`).
- **PR 3 (queued):** Demoable chat UI + inline confirmation card + tally panel
  (`apps/poll-agent-web`).
- **PR 4 (queued):** One-command local dev runner with seeded polls + real
  provider smoke config for operator demo.

## Pending code updates from `/poll` decisions

_None yet._
