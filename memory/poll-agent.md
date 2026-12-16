# Poll Agent — Workstream Memory

**Charter-exempt.** Like Pulse, `apps/poll-agent` and `apps/poll-agent-web` are
an experimental product workstream under `apps/` and are not governed by
`docs/charter.md`. Standard ODC engineering discipline (`odc-testing`,
`odc-pipeline`, review per `odc-reviewer.md` and `REVIEW.md`, `odc-ui`, import
boundaries, and memory updates) still applies in full.

## Session Recovery Quick Reference

- **Isolated worktree (ALWAYS work here so `/Users/williamchu/Desktop/odc` stays cleanly on `master` for Pulse):**
  `/Users/williamchu/Desktop/odc-poll-agent`
- **Dev ports (separate from Pulse's 8080/5173):**
  - One-command launcher: `pnpm --filter @odc/poll-agent stack` (or `./apps/poll-agent/scripts/dev-stack.sh`)
  - API: `http://127.0.0.1:8081`
  - Web UI: `http://127.0.0.1:5174/`
- **CLI paths on macOS non-login zsh:** `PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"` (`gh` is at `/opt/homebrew/bin/gh`, logged in as `Will-ODC`; `pnpm`/`node` at `/usr/local/bin`).
- **Design backlog:** [`memory/poll-agent-questions.md`](./poll-agent-questions.md) — **27 open**, **21 decided** (`Q-001`–`Q-005`, `Q-007`, `Q-009`, `Q-010`, `Q-012`, `Q-014`, `Q-017`, `Q-021`, `Q-022`, `Q-026`, `Q-028`, `Q-039`, `Q-041`, `Q-042`, `Q-045`, `Q-046`, `Q-047`).

## Live LL-Lamb Env Vars (server-side only, never exposed to browsers)

- `ON_STEP_API_KEY` — LL-Lamb API key (`X-API-Key` header against `ON_STEP_BASE_URL`, default `https://ll.lambapi.com`).
- `ON_STEP_EMBED_MODEL` — pinned model for Bridge embeds (defaults to `"carbon"` with `ui.model_picker: false`; set to `"none"` to unpin).
- `ON_STEP_AGENT_ID` — enables Agent Execute SSE streaming + `generated_file` inline media proxy (`/api/media/:fileId`).
- `ON_STEP_WEBHOOK_ID` — enables Webhook Agent execution mode.
- `ON_STEP_APP_ORIGIN` — LL-Lamb web origin for Embed Chat Bridge SDK `1.7.0` (default `https://ll-lamb.com`).
- `ON_STEP_CHILD_ALLOWANCE` — initial child allowance in USD for Bridge embed accounts (default `1.0`).
- Without `ON_STEP_API_KEY`, the server runs `$0` deterministic `MockLlmAdapter` and built-in chat seamlessly.

## Branch & PR Status (as of 2026-12-15)

- **Landed on `master` (all independently reviewed & 6/6 CI green):**
  - **PR #792–#799** (`poll-agent PR 1–3c`): Workstream scaffold, domain/store, Fastify HTTP API, Mock/OpenAI/LL-Lamb adapters, Embed Bridge token service, media proxy, dynamic options, vote switching, Home page, and Vitest suite.
  - **PR #800, #801, #807**: Sleek sidebar/dual-panel CSS, floating composer, mobile focus trap, ARIA states, clickable result rows, and LL-Lamb embed 422 fix.
  - **PR #814, #816, #817**: ADR-0021 pluggable voting methods (`single`, `approval`, `ranked` IRV, `score`), native side-by-side `VotePanel` + multi-method Bridge tools, and Streamable HTTP MCP endpoint (`/api/mcp`).
  - **PR #822–#827**: Moderated comments API (`balanced|trending|random`), comment endorsements, MCP `get_comments`, unified interleaved Community Feed (All, Polls, Comments, Articles), and native Vote selector popup.
  - **PR #828, #829**: Chat-first full-screen workspace, slide-over Feed drawer, stripped LL-Lamb welcome/chrome, LL-Lamb built-in `create_form` voting, civic-education chat, implicit feed blend with upvotes, and site/governance meta-polls.
  - **PR #830**: Defaults Bridge embed model to `carbon`, adds 24h server-side token cache per `(voterId, allowedOrigin)` with in-flight deduplication + 5-min refresh buffer (`API.md` updated), persists one `EmbedChatPane` iframe across poll switches (in-place `defineAgent` + `openSession`), preloads fresh sessions in simple language (`Q-007`/`Q-039`), isolates cross-poll snapshots, sanitizes prompt data with untrusted-data boundary, adds per-poll reference links (`pollReferences.ts`), and adds `EmbedChatPane.test.tsx` + backend cache edge-case tests (32 backend, 16 web tests).
  - **PR #831**: Auto-lands visitors directly on the highest-voted trending poll (with first-time simple-language ODC intro via `localStorage`, while `← All polls` keeps browsing/search), caches valid embed tokens in `sessionStorage`, keeps one persistent `<EmbedChatPane>` hidden via CSS across Home/Built-in toggles, adds a visual vote-bar snapshot strip + `Learn more ↗` reference link on every poll load, adds stale-while-revalidate results/comments caches with sequence guards, and strips `<`/`>` in `sanitizePromptData` (18 web tests).
  - **PR #842** (`31d309f`, `#835`): Card content API — relevant articles, varied wording, and exclusive `Other / Unsure` on every seeded poll.
  - **PR #847** (`cbb238b`): Removed results and reference strip above chat.
  - **PR #848–#851** (`2746f62`, `a4aad26`, `b608e4a`, `46b0ddd`; `#836`/`#833`): Inline poll card with answer tiles, result bars, add-an-answer row, and removal of the unused vote popup.
  - **PR #857** (`7ce71c9`, `#833`): Saved message says chat was cleared only when the voter typed.
  - **PR #854** (`cc14ee0`, `#833`): Start chat on demand (instant-open poll card, suggested-question chips).
  - **PR #855** (`a81b509`, `#833`): One-column poll page.
  - **PR #858** (`b1955d7`, `#833`): One-tap voting on pick-one polls, `Confirm` for approval/ranked/score (`Lock it in` removed), folded rows show `Change`.
  - **PR #859** (`c61f171`, `#839`/`#833`): AI chat in a sidebar drawer (`Drawer.tsx`, docked ≥1100px / modal <1100px, Comments drawer migrated, `--embed-chrome-offset: 48px` top-bar crop).
  - **PR #861** (`5a155a8`, `#833`): Follow-up review nits from `#854`/`#858`/`#859` (wrapped neutral chips, repeat-visit prompt, unsaved pending vs saved pick distinction, saved-answer return results refresh, docked Escape focus return, mock LLM copy; 53 backend, 61 web tests).
  - **PR #864** (`ed082c3`, `#833`): Raised Vitest `testTimeout` to 15 s in `apps/poll-agent-web/vite.config.ts` to stop full-suite CI timeout flakes.
  - **PR #865** (`e217605`, `#839`/`#833`): Defaulted desktop AI drawer (`>= 1100px`) to expanded with Minimize (`sessionStorage`-persisted, no initial focus steal), added quiet `"Connecting AI assistant…"` state while `/api/embed/token` resolves, and restored automatic per-poll LL-Lamb briefing kickoff (`odc_poll_agent_preloaded_keys_v1` + 2.5 s fallback, aligned with poll card / ADR-0036; 62 web tests).
  - **PR #866** (`a26efaa`, `#839`/`#833`): Removed `"Ask AI"` from `.path-header`, added right/left edge expand tabs when minimized, added `side="left"` + directional minimize chevrons to `Drawer.tsx`, moved Comments (`#community-feed-drawer`) to a collapsible left drawer (docked open at `>= 1280px` with auto-loaded comments, modal below `1280px`; 64 web tests).
  - **PR #868** (`1870d2d`, `#839`/`#833`): Added xtrace-safe `~/.poll-agent.env` auto-load in `dev-stack.sh`, server-side Bridge token force-refresh (`POST /api/embed/token?refresh=1|true`) with Origin-first check, decoupled HMAC-SHA256 `poll_embed_session` cookie (`POLL_AGENT_COOKIE_SECRET` / `ON_STEP_API_KEY` derived, 5 attempts / 5 min per-voter quota, `Set-Cookie`-before-mint child reuse on 502), client-side 2-retry `onAuthError` cap with manual `Retry` + `Q-021` alert + `403` restart fallback, and removal of the duplicate `Comments` button from `.path-header` (55 backend, 66 web tests).
  - **PR #876** (`7df9a89`): Extracted `PollStore` interface, `http-auth.ts` helpers, and pluggable comment rankers (64 backend tests; Claude `odc-reviewer` APPROVE WITH NITS).
  - **PR #875** (`74b3d4b`, `#833`): Concise 2–3 sentence AI opening with `Q-039` guidance, direct folded-row vote editing with navigation lock & saved-ballot recovery check, IPv4 Vite proxy & GET retry (74 web tests; Claude `odc-reviewer` + Antigravity `odc-ui-reviewer` APPROVE WITH NITS).
  - **PR #879** (`b5e3a6d`, `#839`/`#833`): Forced 100% × 100% LL-Lamb iframe + SDK wrapper sizing inside `#ai-drawer`, saving-lock disabled visual states, `.fieldset-contents`, and Community feed navigation-lock test (76 web tests).
  - **PR #880** (`e14ad45`, `#860`/`#839`): Flat feed polish (removed All/Polls/Comments/Articles filter buttons, removed `Goal:` framing banner and `(screened for abuse/harm before posting)` warning), wrapped `.comment-meta` so upvote buttons stay inside `.comment-item`, pinned `.comment-form` at the bottom of the Comments drawer, and fixed `EmbedChatPane` kickoff regression when `sessionOpened` returns `created: false` without message count (78 web tests).
  - **PR #882** (`2eaadeb`, part of `#860`): Moved the Reddit-style inline comment thread directly beneath the active poll in the main column and removed the left `#community-feed-drawer` and unused `Vote on this poll` button. Folded polls sit above the active poll, and the sticky bottom composer uses `overflow: clip` (78 web tests).
  - **PR #885** (`a2ff4a6`, `Q-046`): Added a collapsible left navigation rail (`LeftNav.tsx`) with Home, Current poll, and a Polls quick-jump list that highlights the active poll. The rail stays 200 px wide when the AI drawer is closed, its toggle aligns with the Home header, and it opens as a slide-over drawer on mobile. Removed unused `feedArticles.ts` (79 web tests).
  - **PR #886** (`35b0a43`, `Q-042` part 1): Made `PollStore` async-ready with `Awaitable<T>`, added `PollValidationError` and sanitized HTTP 500 responses, and acquired the session lock via `postWithSessionLock` before calling `getSession` (66 backend tests).
  - **PR #888** (`6ded8ed`, `Q-042` part 2): Added durable PostgreSQL storage via `PgPollStore`, with `poll_agent_*` tables, advisory-locked seeding when empty, `REPEATABLE READ` tally snapshots, and row-locked transactions. In `dev-server.ts`, only `POLL_AGENT_DATABASE_URL` enables PostgreSQL storage, and the pool has a `pool.on('error')` handler. Added rollback coverage and optional live PostgreSQL tests (74 backend tests).
  - **PR #889** (`3043b01`, `#839`/`Q-021`/`Q-039`): Added an instant `PollChatSummary` card at the top of `#ai-drawer` and an alert with Retry if the embed takes more than 8 seconds to become ready. Retry resets a stalled SDK script, stays available after late errors, and the failed iframe stays hidden while the alert is active (88 web tests).
  - **PR #891** (`aa45483`, `#839`/`Q-046`): Aligned left nav and right AI sidebars as full-height siblings (`top: 0; bottom: 0`, matching 52 px top headers, zero overscroll gap above `#ai-drawer`, no duplicate hamburger, inset focus rings, 44 px mobile nav rows, white mobile drawer surface) and upgraded AI kickoff to Promise-based `delivery.v1` `send()` with `preloadedKeys`-after-ack, `keysWithHistoryRef`, `inFlightKickoffKeysRef` A→B→A dedupe & retry, hiding the redundant `PollChatSummary` once the live embed is ready (100 web tests).
  - **PR #892** (`eb96436`, `#839`/`Q-046`) aligned the panel toggles and added the active poll title above AI chat. All six checks passed on `c3bacd6`. Codex Astra approved the code and Claude Opus approved with nits in Chrome at 375, 1024, 1100 and 1440 px using the mock provider. The Home toggle stays inline below 1100 px and differs by half a pixel vertically on desktop. Long topic titles require hover to read in full.
  - **PR #910** (`c867b72`, Refactor Plan Wave 1 Backend PR 1): Extracted injectable `CallerIdentityResolver` and cookie-backed factory into `apps/poll-agent/src/http-auth.ts` and wired `server.ts`, preserving cookie timing, optional `x-voter-id`, anonymous reads, 403 ownership, and independent HMAC embed identity (78 backend tests; fresh Codex `gpt-6.3-astra` APPROVE).
  - **PR #912** (`98a19c8`, Refactor Plan Wave 2 Backend PR 3): Extracted zero-runtime-import `SessionRegistry` (`apps/poll-agent/src/session-registry.ts`) shared by `InMemoryPollStore` and `PgPollStore` with parity tests (82 backend tests; fresh Codex `gpt-6.3-astra` APPROVE).
  - **PR #913** (`0787d2b`, Refactor Plan Wave 3 Backend PR 5): Extracted deterministic live-session turn and proposal-revision transitions into `apps/poll-agent/src/session-turn.ts` with 10 direct unit tests (92 backend tests; fresh Codex `gpt-6.3-astra` APPROVE WITH NITS).
  - **PR #914** (`66fcb33`, Refactor Plan Wave 4 Backend PR 7): Extracted comment Zod schemas and `GET`/`POST`/`endorse` routes into `apps/poll-agent/src/comment-routes.ts` with explicit store, moderation, `CallerIdentityResolver`, and framing dependencies (93 backend tests; fresh Codex `gpt-6.3-astra` APPROVE).
  - **PR #905** (`f41c540`, `Closes #860`): Added relative `<time>` comment timestamps on a shared 60 s refresh interval with unmount cleanup and word-boundary long-comment collapse (`Show more` / `Show less`, `aria-expanded`, `aria-controls`; 108 web tests).
  - **PR #918** (`48dbaa8`, `Q-045` PR 0): Added ADR-0056 (`docs/decisions/0056-poll-agent-pulse-sign-in-reuse.md`) specifying the HTTP one-time-code sign-in handoff from Pulse to Poll Agent (fresh Claude Opus `odc-reviewer` APPROVE WITH NITS on `b860a62f`).
  - **PR #919** (`db4778b`, `Q-045` PR 2): Added Poll Agent signed connect/session cookies (`__Host-poll_agent_connect`, `__Host-poll_agent_session`), `/api/auth/pulse/start`, `/callback`, `/me`, `/sign-out`, `createPulseSessionCallerIdentityResolver`, `POLL_AGENT_AUTH_MODE` strict production validation, and `API.md` (115 backend tests; fresh Claude Opus `odc-reviewer` APPROVE WITH NITS on `60013e06`).
  - **PR #920** (`bd84fb7`, `Q-045` PR 3): Added `created_by` (`poll_agent_polls.created_by TEXT NULL`) in both stores and enforced `requireVoterId` (`401 sign_in_required`) on all 8 HTTP write routes + MCP `add_option` in `pulse` mode while keeping reads and `/api/embed/token` public (123 backend tests, 1 skipped live PG; fresh Claude Opus `odc-reviewer` APPROVE WITH NITS on `f7dc8720`).

## Pending code follow-ups & operator notes (2026-12-15)

- **Tracks 1–3 landed** in `#882`, `#885`, `#886`/`#888`, and `#889`.
- **Open follow-ups & operator notes:**
  - A real PostgreSQL smoke run against the Docker Compose database is still owed. Set `POLL_AGENT_TEST_DATABASE_URL` to run the live tests.
  - Verify 48 px cropped top-bar Tab focus in the live demo.
  - Minor doc nits in `apps/poll-agent/API.md`: note 502 `Set-Cookie` behavior on `POST /api/embed/token` and the 503 moderation-unavailable response on `POST /api/polls/:pollId/comments` (pre-existing).
  - PR `#917` (`a251d328`, Refactor Plan Wave 1 Web PR 2 `useEmbedToken.ts`, 115 web tests) is 6/6 CI green and code-APPROVED by fresh Claude Opus `odc-reviewer`; awaits real-browser `odc-ui-reviewer` before merge.
  - Remaining web refactor waves (`PR 4` `parseVoteProposal.ts`, `PR 6` `ballotEditor.ts`, `PR 8` `path-cards.css`) are queued behind PR `#917` merging.
  - `Q-045` remaining work per ADR-0056: PR 1 (Pulse connect endpoints + migration 024 + pulse-web `/connect/poll-agent` screen) and PR 4 (Poll Agent web sign-in UI). Both need browser `odc-ui-reviewer`.
  - `~/.poll-agent.env` is saved locally and auto-loaded by `dev-stack.sh` for live LL-Lamb runs.
  - Observed upstream LL-Lamb iframe conflict when stale cookies exist: `Token exchange failed: Your sign-in changed before the request finished`.
- **2026-12-14 `/poll` decisions (`memory/poll-agent-questions.md` → Decided):**
  - `Q-045` (reuse Pulse sign-in, email + Google), `Q-046` (later update: simple, clean left rail with Home, Current poll, and the Polls quick-jump list, landed in `#885`; revisit the "My polls" recommended feed later), `Q-047` (AI-streamlined poll creation instead of a form, with automatic deduplication against recent polls and fun Workleap-style interactive format previews such as drag-and-drop rank).
- **2026-12-13 `/poll` decisions (`memory/poll-agent-questions.md` → Decided):**
  - `Q-042` (Postgres database, minimal model: Polls, Votes, Comments + voter identity), `Q-014` (seeded demo polls + simple creation form), `Q-017` (sign-in required; Pulse reuse vs lightweight tracked in `Q-045`), `Q-041` (any signed-in voter can create polls).
- **2026-12-10 `/poll` decisions (`memory/poll-agent-questions.md` → Decided):**
  - `Q-005` (mobile slide-out drawer), `Q-022` (post-vote shows live tally + comments), `Q-021` (LL-Lamb error notice + retry while native vote still works), `Q-007` (neutral, concise, **as simple to understand as possible — paramount**), `Q-009` (every poll always offers "Other / Unsure"), `Q-010` (polite redirect on off-topic chat), `Q-039` (first-time visitor: AI introduces ODC, explains how it works, suggests an action such as trending votes).
  - Pending operator answer: drop `Q-027`, `Q-037`, `Q-038`, `Q-030`, `Q-023` as superseded by the current layout (keep open until confirmed).

## Next Steps (Handoff)

1. Run the real PostgreSQL smoke tests against Docker Compose with `POLL_AGENT_TEST_DATABASE_URL`.
2. Complete `Q-045` PR 1 (Pulse connect + migration 024) and PR 4 (Poll Agent web sign-in UI), then `Q-047` (AI-streamlined poll creation).
3. Use `Q-048` to decide how proposed solutions and projects build on the expandable `ArticleCard`.
4. Live demo on `http://127.0.0.1:5174/` (API `8081`) — runs in `mock-llm` out of the box or with `ON_STEP_API_KEY` for live LL-Lamb.
5. Ticket hygiene: rewrite `#833`, `#834`, `#837`–`#840`; close `#836` and `#841` if covered by `#858`/`#859` + `docs/mockups/poll-agent-path.html`.
6. Run `/poll` on the 27 open questions in `memory/poll-agent-questions.md`, including the five candidates for pruning.
