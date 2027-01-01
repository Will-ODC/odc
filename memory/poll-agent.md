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

Snapshot against master `6283ad66`. Check live heads before resuming.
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
- **Poll lists (Q-042).** #943 (`6283ad66`) shares the public summary between
  `GET /api/polls` and MCP `list_polls`. PostgreSQL reads polls, options and
  vote aggregates in three queries in one read-only repeatable-read snapshot.
  In memory, the list copies the options so a concurrent addition cannot
  change the count after themes have been ranked. Preserve first-choice
  rankings for ranked polls. Only full results need the runoff rounds.
- **Storage checks.** #944 (`10b95173`) gives Poll Agent a dedicated PostgreSQL
  service in CI. For a local database run, set `POLL_AGENT_TEST_DATABASE_URL`
  to a disposable database and `POLL_AGENT_REQUIRE_DATABASE=1`, then run
  `pnpm exec turbo run test --filter=@odc/poll-agent --force`. Without either
  setting, local runs skip the real database case.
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
- **Chat suggestions (#840, #936, #939).** The chat only fills things in. A
  suggested vote, answer or comment waits for the voter's tap, and Dismiss
  brings back what was there before. Every `propose_` tool needs the `pollId`
  of the poll on screen. A suggestion is refused when it names another poll,
  breaks the poll's limits (`parseVoteProposal`), or arrives while something
  is being saved. The embedded chat reads the outcome from `latestSuggestion`
  in the page context. The built-in fallback chat is not told the outcome.
- **Cards (#937).** Rating scales are one tab stop with arrow
  keys. On phones the tick or rank sits on the tile's corner. After a save,
  focus moves only if the voter has not moved on.
- **Open: #940 (ticket #837).** Ranked results step through the counting
  rounds (`RankedRounds.tsx`) and rating results show how many people gave
  each score (`ScoreSpread.tsx`), both styled in `results.css`. It needs small
  wording and chart fixes, then fresh code and UI reviews.
- **Not pushed: the "All done!" card (ticket #834).** Local branch
  `poll-agent-web/all-done-card`, stacked on #940.
- **Next design: playful polls (operator, 2026-12-23).** The operator found the
  rating poll a poor attempt at gamified polling and chose a combined version
  of two prototypes, rating poll first. The character is to be the LL-Lamb
  lamb, once its creator agrees. The plan and both prototypes are on the local
  branch `docs/poll-agent-playful-polls`, in
  `docs/plans/poll-agent-playful-polls.md`. Read its decision section first.

## Pending code follow-ups & operator notes

- **Open follow-ups & operator notes:**
  - After a failed save, a voter who has scrolled down to the comments sees no
    sign of it, because the error shows in the poll card. Screen readers do
    announce it (#937 UI review).
  - Four older web checks can fail on a slow machine because they look before
    the page has updated: one in `Account.test.tsx` and three in `App.test.tsx`.
    The unpushed #834 branch makes some older tests wait.
  - Editing `docs/mockups/` makes CI run every package's tests (about seven
    minutes, not ninety seconds), so an unrelated flake can block the PR.
  - `~/.poll-agent.env` is saved locally and auto-loaded by `dev-stack.sh` for live LL-Lamb runs.
  - Observed upstream LL-Lamb iframe conflict when stale cookies exist: `Token exchange failed: Your sign-in changed before the request finished`.
- **Operator decisions** are in [the question log](poll-agent-questions.md).
  See Q-017/Q-041/Q-045 for sign-in and creation, Q-042 for storage,
  Q-046 for navigation and Q-047 for streamlined creation. Keep Q-027,
  Q-037, Q-038, Q-030 and Q-023 open pending confirmation to prune them.

## Next Steps (Handoff)

1. Finish and merge #940, then push, review and merge the "All done!" card.
2. Playful polls: get the operator's word on the lamb artwork, redo the PR list
   for the combined version, then build the rating poll.
3. Operator decisions: `Q-048` (how proposed solutions build on the expandable
   `ArticleCard`), `Q-049` (whether to keep voting days for a day streak), and
   whether to hide popularity order and results on the server before a vote.
4. Check with the live LL-Lamb agent that it sends `pollId` and handles a
   refused or dismissed suggestion well. A plain chat worked on the live service
   on 2026-12-23. Suggestions were only tested with a stand-in chat.
5. Live demo on `http://127.0.0.1:5174/` (API `8081`). It runs in `mock-llm`
   out of the box, or with `ON_STEP_API_KEY` for live LL-Lamb.
6. Run `/poll` on the open questions in `memory/poll-agent-questions.md`,
   including the five candidates for pruning.
7. Close epic `#833` once #837 and #834 land and `Q-049` is answered.
