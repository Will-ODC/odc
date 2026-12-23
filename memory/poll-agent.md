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
- **Design backlog** — [open questions and decisions](poll-agent-questions.md).

## Live LL-Lamb Env Vars (server-side only, never exposed to browsers)

- `ON_STEP_API_KEY` — LL-Lamb API key (`X-API-Key` header against `ON_STEP_BASE_URL`, default `https://ll.lambapi.com`).
- `ON_STEP_EMBED_MODEL` — pinned model for Bridge embeds (defaults to `"carbon"` with `ui.model_picker: false`; set to `"none"` to unpin).
- `ON_STEP_AGENT_ID` — enables Agent Execute SSE streaming + `generated_file` inline media proxy (`/api/media/:fileId`).
- `ON_STEP_WEBHOOK_ID` — enables Webhook Agent execution mode.
- `ON_STEP_APP_ORIGIN` — LL-Lamb web origin for Embed Chat Bridge SDK `1.7.0` (default `https://ll-lamb.com`).
- `ON_STEP_CHILD_ALLOWANCE` — initial child allowance in USD for Bridge embed accounts (default `1.0`).
- Without `ON_STEP_API_KEY`, the server runs `$0` deterministic `MockLlmAdapter` and built-in chat seamlessly.

## Branch & PR Status

Snapshot against master `cd164ed9`. Check live heads before resuming.
History is in `git log -- apps/poll-agent apps/poll-agent-web`. For the
earlier per-PR handoff see `git show 22b14bd1:memory/poll-agent.md`.

- **Sign-in.** ADR-0056 (#918, Q-045) uses a one-time-code exchange over
  HTTP and is complete end-to-end: #919 added signed connect and session
  cookies, auth routes and strict production validation of
  `POLL_AGENT_AUTH_MODE`; #920 records nullable `created_by` in both stores;
  #922 (`a8230bee`) landed Pulse connect endpoints, migration
  `024_connect_codes.sql` and `/connect/poll-agent`; #927 (`42760e85`)
  landed Poll Agent web sign-in and poll return (with `embedEnabled`
  preventing guest blank Ask AI drawer flashes and Q-003 pre-vote tally
  privacy preserved). In `pulse` mode all HTTP writes and MCP `add_option`
  require a voter. Reads and `/api/embed/token` stay public. Keep embed
  identity separate from caller authentication.
- **Poll creation.** Q-047 landed in three PRs: #928 (`43e583fc`) added
  signed-in creation endpoints (`POST /api/poll-drafts/session`,
  `POST /api/poll-drafts`, `POST /api/polls`) gated to Pulse mode (`404` in
  anonymous mode), normalized exact-duplicate blocking and similar-match
  clarification across the latest 100 polls, fail-closed safety screening
  (`503` unavailable / `422` refusal), atomic idempotent publishing
  (`requestId`), and PostgreSQL support; #929 (`3887ac33`) added
  `PollPreview.tsx` (keyboard + drag-and-drop interactive previews for all
  four voting formats with exclusive “Other / Unsure” and zero vote
  requests) and creation API helpers; #930 (`db242d11`) added
  `CreatePoll.tsx` and LeftNav/Home entry points (AI and screening
  disclosures, tab-only React drafts cleared on reload, sign-out, `401`,
  `409 session_changed` or tab-focus proof mismatch, and explicit
  confirmation before immediate publication; verified in a two-account
  real-browser E2E).
- **Storage.** Async `PollStore` supports memory and PostgreSQL (#886/#888).
  Set `POLL_AGENT_DATABASE_URL` to enable PostgreSQL in dev. Preserve
  advisory-locked empty seeding, repeatable-read tallies and transaction
  locks. Sessions remain process-local. All four backend refactors landed
  (#910, #912, #913, #914), separating caller identity, session registry,
  turn transitions and comment routes.
- **Voting and comments.** Pick-one votes cast on tap. Approval, ranked
  IRV and score require confirmation. Preserve saved answers on retries,
  navigation locks during saves and the exclusive “Other / Unsure” option.
  Comments are inline with endorsements, relative timestamps and
  word-boundary collapse (#882, #905).
- **Web and AI.** The collapsible left rail and AI sidebar share the page
  (#885, #891, #892). Desktop AI docks from 1100 px. Keep the persistent
  iframe, origin-scoped token handling, bounded refresh and retry, and
  per-poll `delivery.v1` acknowledgment before marking a kickoff complete.
  A summary appears immediately. The eight-second timeout offers Retry
  without disabling native voting (#889). Long topic titles need hover
  and desktop toggles differ vertically by half a pixel.
- **Refactor plan complete.** The web steps landed as `useEmbedToken.ts`
  (#917), `parseVoteProposal.ts` (#932), `ballotEditor.ts` (#933) and
  `path-cards.css` (#934, `cd164ed9`). `parseVoteProposal` checks the chat
  agent's `propose_vote` arguments. `ballotEditor` owns the poll card's
  taps, saving, error and limit-note state, and `PollCard.tsx` keeps focus
  and the save call. `main.tsx` loads `path-cards.css` right after `styles.css`.

## Pending code follow-ups & operator notes

- **Open follow-ups & operator notes:**
  - Real PostgreSQL smoke run passed at `#928` (`43e583fc`) on temporary Docker PostgreSQL 16.14 and 17.11 (17 `pg-store` tests including a live `pg_blocking_pids()` lock-barrier concurrency test + 132 backend tests, 0 skips, 0 leftover schemas).
  - Verify 48 px cropped top-bar Tab focus in the live demo.
  - Minor doc nits in `apps/poll-agent/API.md`: note 502 `Set-Cookie` behavior on `POST /api/embed/token` and the 503 moderation-unavailable response on `POST /api/polls/:pollId/comments` (pre-existing).
  - Minor UI polish nits from PR `#930` browser review: heuristic 60-char draft title truncation can land mid-word (editable), and clicking LeftNav `Home` while on the create screen leaves create open (`Cancel`/`Discard` exits).
  - PR `#917` (`5efa289c`, Refactor Plan Wave 1 Web PR 2 `useEmbedToken.ts`) merged after fresh Claude Opus delta review and real-browser UI review (noted pre-existing sticky comment composer overlap at 1440×900 when partially scrolled).
  - Bugs seen in the #932–#934 reviews, all older than those PRs, not fixed:
    - `propose_vote` returns `ok: true` for a score outside the poll's range (the card fills in nothing) and for more picks than `maxSelections` (the extras are dropped).
    - The “2 of 2 picked” limit note survives a save and shows again after “Change my vote”.
    - On score polls, adding an answer drops focus to the page body, and the rating faces are radios without arrow keys.
    - A saved “Other / Unsure” tile looks like a pending chat suggestion apart from its tick.
    - Long text: the site-roadmap tick sits 9 px outside its tile at 375 px, a long answer squeezes the folded row's title from 761 px up, and a long unbroken word in an article title scrolls the page sideways at 375 px.
    - “+ Add an answer” has no disabled look while a vote saves.
  - Test gaps from #933: a second rating from existing taps in `ballotEditor.test.ts`, and a card test for refocus after a failed Pick one save.
  - `~/.poll-agent.env` is saved locally and auto-loaded by `dev-stack.sh` for live LL-Lamb runs.
  - Observed upstream LL-Lamb iframe conflict when stale cookies exist: `Token exchange failed: Your sign-in changed before the request finished`.
- **Operator decisions** are in [the question log](poll-agent-questions.md).
  See Q-017/Q-041/Q-045 for sign-in and creation, Q-042 for storage,
  Q-046 for navigation and Q-047 for streamlined creation. Keep Q-027,
  Q-037, Q-038, Q-030 and Q-023 open pending confirmation to prune them.

## Next Steps (Handoff)

1. Fix the chat-suggestion and limit-note bugs listed above, then the keyboard and long-text ones.
2. Use `Q-048` to decide how proposed solutions and projects build on the expandable `ArticleCard`.
3. Live demo on `http://127.0.0.1:5174/` (API `8081`) — runs in `mock-llm` out of the box or with `ON_STEP_API_KEY` for live LL-Lamb.
4. Ticket hygiene: rewrite `#833`, `#834`, `#837`–`#840`; close `#836` and `#841` if covered by `#858`/`#859` + `docs/mockups/poll-agent-path.html`.
5. Run `/poll` on the open questions in `memory/poll-agent-questions.md`, including the five candidates for pruning.
