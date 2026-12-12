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
- **Design backlog:** [`memory/poll-agent-questions.md`](./poll-agent-questions.md) — **30 open**, **14 decided** (`Q-001`–`Q-005`, `Q-007`, `Q-009`, `Q-010`, `Q-012`, `Q-021`, `Q-022`, `Q-026`, `Q-028`, `Q-039`).

## Live LL-Lamb Env Vars (server-side only, never exposed to browsers)

- `ON_STEP_API_KEY` — LL-Lamb API key (`X-API-Key` header against `ON_STEP_BASE_URL`, default `https://ll.lambapi.com`).
- `ON_STEP_EMBED_MODEL` — pinned model for Bridge embeds (defaults to `"carbon"` with `ui.model_picker: false`; set to `"none"` to unpin).
- `ON_STEP_AGENT_ID` — enables Agent Execute SSE streaming + `generated_file` inline media proxy (`/api/media/:fileId`).
- `ON_STEP_WEBHOOK_ID` — enables Webhook Agent execution mode.
- `ON_STEP_APP_ORIGIN` — LL-Lamb web origin for Embed Chat Bridge SDK `1.7.0` (default `https://ll-lamb.com`).
- `ON_STEP_CHILD_ALLOWANCE` — initial child allowance in USD for Bridge embed accounts (default `1.0`).
- Without `ON_STEP_API_KEY`, the server runs `$0` deterministic `MockLlmAdapter` and built-in chat seamlessly.

## Branch & PR Status (as of 2026-12-11)

- **Landed on `master` (all independently reviewed & 6/6 CI green):**
  - **PR #792–#799** (`poll-agent PR 1–3c`): Workstream scaffold, domain/store, Fastify HTTP API, Mock/OpenAI/LL-Lamb adapters, Embed Bridge token service, media proxy, dynamic options, vote switching, Home page, and Vitest suite.
  - **PR #800, #801, #807**: Sleek sidebar/dual-panel CSS, floating composer, mobile focus trap, ARIA states, clickable result rows, and LL-Lamb embed 422 fix.
  - **PR #814, #816, #817**: ADR-0021 pluggable voting methods (`single`, `approval`, `ranked` IRV, `score`), native side-by-side `VotePanel` + multi-method Bridge tools, and Streamable HTTP MCP endpoint (`/api/mcp`).
  - **PR #822–#827**: Moderated comments API (`balanced|trending|random`), comment endorsements, MCP `get_comments`, unified interleaved Community Feed (All, Polls, Comments, Articles), and native Vote selector popup.
  - **PR #828, #829**: Chat-first full-screen workspace, slide-over Feed drawer, stripped LL-Lamb welcome/chrome, LL-Lamb built-in `create_form` voting, civic-education chat, implicit feed blend with upvotes, and site/governance meta-polls.
  - **PR #830**: Defaults Bridge embed model to `carbon`, adds 24h server-side token cache per `(voterId, allowedOrigin)` with in-flight deduplication + 5-min refresh buffer (`API.md` updated), persists one `EmbedChatPane` iframe across poll switches (in-place `defineAgent` + `openSession`), preloads fresh sessions in simple language (`Q-007`/`Q-039`), isolates cross-poll snapshots, sanitizes prompt data with untrusted-data boundary, adds per-poll reference links (`pollReferences.ts`), and adds `EmbedChatPane.test.tsx` + backend cache edge-case tests (32 backend, 16 web tests).
  - **PR #831**: Auto-lands visitors directly on the highest-voted trending poll (with first-time simple-language ODC intro via `localStorage`, while `← All polls` keeps browsing/search), caches valid embed tokens in `sessionStorage`, keeps one persistent `<EmbedChatPane>` hidden via CSS across Home/Built-in toggles, adds a visual vote-bar snapshot strip + `Learn more ↗` reference link on every poll load, adds stale-while-revalidate results/comments caches with sequence guards, and strips `<`/`>` in `sanitizePromptData` (18 web tests).

## Pending code follow-ups & operator notes (2026-12-10 / 2026-12-11)

- **Live demo restart needed for `carbon`:** The API process started on 2026-12-10 (`PID 95524` if still running) pre-dates PR #830; restart `pnpm --filter @odc/poll-agent stack` with `ON_STEP_API_KEY` exported and clear `sessionStorage` to switch live embeds from `neon` to `carbon`.
- **Follow-up nits from PR #830 / #831 reviews:**
  - Add a force-refresh / cache-invalidation path in `LlLambEmbedService` for early-revoked tokens, and cap automatic `onAuthError` retries in `App.tsx` so a misconfigured upstream key cannot loop indefinitely.
  - Run a real-browser `odc-ui-reviewer` visual pass on the new `.poll-brief-strip` + persistent iframe layout across desktop and mobile widths.
- **2026-12-10 `/poll` decisions (`memory/poll-agent-questions.md` → Decided):**
  - `Q-005` (mobile slide-out drawer), `Q-022` (post-vote shows live tally + comments), `Q-021` (LL-Lamb error notice + retry while native vote still works), `Q-007` (neutral, concise, **as simple to understand as possible — paramount**), `Q-009` (every poll always offers "Other / Unsure"), `Q-010` (polite redirect on off-topic chat), `Q-039` (first-time visitor: AI introduces ODC, explains how it works, suggests an action such as trending votes).
  - Verify whether `.vote-panel` still collapses to 34px inside `.main-column` (add `flex-shrink: 0;` if still present in any layout) and ensure every seeded poll (`park-satisfaction`, `site-roadmap`, `app-governance`) has an `"Other / Unsure"` option (`Q-009`).
  - Pending operator answer: drop `Q-027`, `Q-037`, `Q-038`, `Q-030`, `Q-023` as superseded by the chat-first layout (keep open until confirmed).

## Next Steps (Handoff)

1. Restart `pnpm --filter @odc/poll-agent stack` from `/Users/williamchu/Desktop/odc-poll-agent` with `ON_STEP_API_KEY` exported to verify `carbon` speed and the preloaded chat + visual snapshot strip live at `http://127.0.0.1:5174/`.
2. Address the small follow-up nits (backend token force-refresh + `onAuthError` retry cap, `Q-009` `"Other / Unsure"` on all seeded polls, and a real-browser `odc-ui-reviewer` pass).
3. Run `/poll` to decide the next milestone from the 30 open questions in `memory/poll-agent-questions.md` — highest leverage: **`Q-042` (Postgres vs SQLite persistence)**, **`Q-014`/`Q-041` (poll creation)**, **`Q-017` (voter identity)**, and pruning the 5 superseded questions.
