# Pulse — Build State

Read after `memory/INDEX.md`. Pulse covers `apps/pulse`, `apps/pulse-web` and
`tests/pulse-integration`. Start with `apps/pulse/CLAUDE.md` for app rules,
`apps/pulse/API.md` for served behavior and `docs/plans/pulse.md` for the
relevant ticket. See `memory/pulse-development.md` for development votes,
trust and reporting. Social confirmation is unbuilt.

## Charter exemption — do not "fix" this

**Pulse is exempt from `docs/charter.md`** by operator decision
(`apps/pulse/CLAUDE.md`). It has no keypairs, no signatures, no hash chain and no
verifier. Votes are a plain, **mutable** record. Do not flag this as a violation,
and do not import charter machinery into `apps/**`. Two boundaries still hold
absolutely:

- **No reads or writes into `services/` or `contracts/`.** Pulse votes will reach
  the core ledger only through the ledger's public HTTP API;
  there will be no separate pulse chain (operator, 2026-10-12).
- **Never claim more than is built (ADR-0039).** Pulse may explain how votes are
  counted (the old "counting is never the subject" rule is dropped), but no copy
  may say or imply pulse votes are on a hash chain or ledger before they are.

Repo discipline still applies: tests ship with the change, there is one small
branch per change, named for its ticket (`pulse/<issue>-<short>`, #310), and
the same CI runs.

## Where it stands

**Top priority is sign-in.** The operator’s order is email and password,
Google, adding an email while signed in, then Facebook. ADR-0052 is built
through the audit. Password sign-in is **off in production**. See the gates
below. ADR-0051 resumes at step 3 after passwords. Credential stores landed
in #757. Core work continues alongside Pulse.

- **Backend refactor.** Preserve the API, product behavior, session and
  anonymous-ballot boundaries. Vote-choice integrity (#852), private inbox
  isolation (#856), public ballot pairing (#871) and shared PostgreSQL setup
  (#873) landed. After the password audit gate, consolidate vote confirmation
  and session setup across email-link and password completion before adding
  providers. Share account-generation checks only where semantics match.
  Revisit picture storage dependencies and parity with the next owner kind.
- **Public votes.** ADR-0048 step 4a (#714) is live. Step 4b (#739 API,
  #740 web) merged after 4a went live. Creation is still pending deployment.
  See #909 for follow-ups. The poll fixes privacy at creation. Anonymous
  polls show no voter details. Public voting requires sign-in and displays
  the current profile name or “Verified voter”. Hiding a profile does not
  remove the public vote. Recheck the account before changing or removing
  a public vote on an open poll. Dev example is `?poll=public-vote-demo`.
- **Parallel work.** #536 (Conversation) and #537 (VoteCard) have a separate
  owner. #500 shipped in #763. Check open branches before numbering a
  migration. Poll Agent connect (#922, `a8230bee`) landed migration 024,
  connect endpoints, and `/connect/poll-agent` (ADR-0056, Q-045).
- **Pictures.** The shared field, uploads and management for polls and
  contributions, thumbnails and excerpts (#427) are built. ADR-0049 covers
  one picture per main-page item, including future topics (#541, reuse #700).
  Under ADR-0050 the letter tile appears only in lists. See #586 below.

## Production deploy 2026-12-15

Last operator report for Railway, live since November 29. API and web ran
`ae458838`, migrations through 023, auto-deploy off on both. Email links
worked. Before deploying, compare the actual target and migrations against
[DEPLOY.md](../apps/pulse/DEPLOY.md). For #739/#740 alone, deploy API then
web using Deploy Latest Commit without removal. Neither PR adds a migration.

- **Password switch.** Leave `PULSE_PASSWORD_SIGN_IN` unset pending Railway
  hash and verify timings, sizing the two-slot gate, Resend verification
  and confirmation of backup encryption and retention. The [audit](../docs/security/password-audit-2026-12-15.md)
  (#908) returned REQUEST CHANGES for S1 only. #911 addressed #906 in the
  runbook. No new audit verdict is implied. Nits are #907. #903 concerns
  Account copy while off. The owner signs in by emailed link only.
- **Migration safety.** The operator skipped preflight and backup for the
  disposable data on December 15. With real data, run the README 022 and
  DEPLOY.md 023 counts-only preflights, stop on mismatches, back up, rehearse
  and schedule a window. 022 locks three voting tables. 023 blocks reads
  and writes on `vote` and `public_vote`. Keep 022 on application rollback.
  Align the README window guidance with ADR-0054 at the next runbook edit.
- **Pilot.** Pre-pilot code fixes landed. Before inviting anyone, configure
  `onlinedemocracy.org` DNS, verify SPF/DKIM in Resend (test sender limits
  mail to the operator), and check HSTS, proxy hops and client rate limits
  on the public hostname. Test a near-limit upload under ordinary load on
  the 512 MiB allocation. A 40 MP interlaced PNG peaked at 376 MiB (#778).
- **Broad launch.** Reporting, review and the automatic-hide threshold
  remain prerequisites. Publish starting questions for `/questions` and
  address comments (#297). The explainer (#339) comes later. After pilot
  track ballot revocation #678, atomic link limit #679 and idle timeout
  and owner reauthentication #680.

## Implementation checkpoints

- **Identity.** Email links require a click naming the account. Recover a
  lost response through `/api/me` with GET-only retry. Sign-out and “Forget
  my votes here” clear the ballot cookie. Sign-up confirms on the original
  browser. Password mutations advance generation transactionally and reissue
  the current session at its original issue time. Reuse the 10-minute
  recent-sign-in check for ADR-0051 step 5. Remove remains available with
  the switch off. See ADR-0052 for throttle, recovery and owner rules.
- **Voting and storage.** One standing signed-in answer per poll. Newer
  answers move to the signing-in browser. Public ballots require paired
  `public_vote` rows at commit (023, ADR-0055). Keep anonymous ballots
  unlinked. Build before testing and avoid concurrent rebuilds that clear
  compiled tests. Keep the shared voter store and production clocks wired
  in `postgres-stores.ts`. Spreading the creation getter too early in
  `main.ts` would move the owner check ahead of sweeps (#873).
- **Contributions.** Check organizer ownership before inbox reads. Keep
  private messages out of public reads and saves. Lock account before
  contribution. Writes reject account changes. Picture removal binds to
  the displayed upload. On 409 reload before allowing removal again.
- **MCP.** Public `get_poll`, `get_results` and `get_public_votes` work at
  `/api/mcp` through nginx, outside the 5173 Vite proxy. Keep the public
  origin and host aligned and strip `X-Pulse-Internal`. ADR-0036 voting
  from AI apps is proposed only.

## Follow-ups

- #538 CSS and tokens, #534 remaining screen buttons and focus rings
  (375 px nav and invalid checkboxes), #597 threads, #598 form fields,
  #499 dark mode including `--red-wash`, #707 navigation without reload.
  The operator owns adding `pulse-images` to the protect-master ruleset.
- Path to action #331–#333 is unbuilt. `proofEmailsOptIn` currently goes
  nowhere. P8 slice 2 and P9–P11 remain. Related polls (ADR-0025) are
  planned and block P10’s declinable gate. Moderator access is pending.
  #729 payouts require an ADR covering chain, currency, custody, refunds
  and legal position. #425 is on hold.
- **When revisiting sign-in or voting**, check #820 panel spacing,
  stale “Signed in” announcements and reset during removal, #791 results
  icon alignment and phone target, #752 retry focus, #749 account-change
  padding, and #922 UI nits (align `/connect/poll-agent` heading and
  empty-state message; pre-existing `.btn--quiet` height below `--touch`).
  ADR-0051 wording needs tie-break and amendment references.
- **When revisiting pictures**, check #717 background focus and EXIF,
  #720 reselection after 401, error styling and iOS file input, #728
  malformed image errors, organizer wording, route-specific messages,
  signed-out test and retry fingerprint, #734 test split, #743 API tile
  wording and #749 question conflict coverage. Operator closes #700.
- **Tests and docs.** #723 startup stderr markers and session-test comment,
  #725 assert no Set-Cookie on cast, #873 clock and voter-store wiring
  tests, #710 document the Vite proxy limitation. For original review
  details use `git show 22b14bd1:memory/pulse.md`. For subsequent changes
  use `git log -- apps/pulse apps/pulse-web`.

## Issue owners (reuse these, do not duplicate)

- #457 readable community paths (proposed `/c/<community-name>`, old links
  kept); #458 one linked thread on community creation, suspension, banning,
  restoration and dissolution; #440 multiple verified memberships. URL work and
  lifecycle deliberation authorize no enforcement or deletion.
- #425 related/closed-question onward navigation, including former #186 (its
  closed-first-question/no-saved-ballot regression is retained, not fixed) and
  #464. A simple slice only after its semantics are agreed.
- #427 previews and thumbnails; #397 posts and the mixed feed (P3, the
  operator's 2026-09-06 "home screen that browses all polls and batches of
  related polls, story-style"; ADR-0022's route back to a question); #291 MCP
  discovery in the existing adapter; #297/#423 discussion; #424
  opinion-diversity prototype; #332 action progress and evidence; #331 side
  columns; #336 suggestions in the conversation; #314 browser-extension idea.
- Reporting: #233 shared submission, duplicates and limits; #234 review; #235
  user, #236 poll, #237 private-message reports; public-comment reports belong
  to #297 on #233's foundation. Policy prerequisites are in
  `memory/pulse-development.md`.
- Poll-creation refinements are an open operator request still to be scoped;
  reuse the built flow.

## Open decisions (operator)

Settled 2026-11-30 (operator): a community's default picture SHOULD show on an
item's own page ("yes, like Reddit"); ADR-0050 says an item page shows no
picture, so **#586 needs an ADR-0050 amendment before it is built**. Rich-text
contribution descriptions: "not for now, might layer" later (no ticket). The
#732 picture-removal confirm stays normal and muted, not red.

- **Cross-device vote history:** let a signed-in account see its own votes
  from every device (server computes the ADR-0040 code per poll)? Reverses
  ADR-0040's "accepted limit" wording; owner-only versus public was asked and
  not answered. Separate from #685, whose rules are settled.
- **Continuation (#425):** operator direction 2026-11-15: Next and Previous
  move through Suggested votes (detail on the issue). Still open: do answered
  questions keep My votes Previous/Next, what Next does on a phone (no rail),
  and the end of the list. Older open points: define relevance and explicit story/thread order,
  precedence with answer-selected Next and related alternatives, source-feed
  scope/order, Previous/history behavior, pagination and end-of-feed fallback.
  Preserve saved answers, discard another question's unsent choices, block
  navigation while casting and never cast automatically. Later algorithmic
  feed ordering needs its own accepted policy and implementation scope
  (clarified 2026-10-23).
- **Community lifecycle (#458):** governing/protected rules, creation and
  moderation authority, eligible voters, decision thresholds, appeals,
  state semantics and retention remain open (`memory/pulse-development.md`);
  no lifecycle rule is adopted.
- **Pulse/core compatibility (#398, deferred 2026-10-20):** which
  responsibilities stay with Pulse; how eligibility and identity cross the API
  boundary; how mutable recasts and approval choices map to core's v1 ballot
  rules; what the UI says during batched publication; how rollout preserves
  existing polls. Needs an accepted integration ADR before tickets.
- **#539 step 2:** one session provider.
- **P2: should a later community pick move a returning voter?** Today it does
  not (ADR-0030 writes community once). `claim.test.ts` pins the current answer.
- **2026-11-25: ADR-0048 has drifted.** Decision 8's reserved-name rule
  describes whitespace collapsing only, but `API.md` and the code use NFKC
  normalization and ignore marks, punctuation and blank filler characters.
  Needs an architect update to the ADR.
- **Contribution create without an Idempotency-Key or `accountId`** returns a
  misleading "20% savings" error. Whether to file a bug is the operator's call;
  none is filed.
- `polls` is the only plural table, inherited from ADR-0021. Renaming it needs a
  new migration, never an edit to `001`. No decision has been taken.
- `diff-size.sh` says the 400-line WARN "still fires for pulse", but it excludes
  `apps/pulse/**` entirely and reports 0. Whether the comment or the exclusion is
  wrong is still a decision. **Count pulse diffs by hand.**

## Standing decisions — one line each, read the ADR before touching

- **ADR-0020:** Postgres, chosen for the high-traffic, many-process goal; do not
  re-derive the case.
- **ADR-0021:** votes are `(choice, value)` pairs and `method` is text, so a new
  vote type is never a migration. `poll_choice.id` is stable, `position` is
  display-only. Timestamps come from the app, no `DEFAULT now()`.
- **ADR-0022:** one press casts, bought with **reversibility** ("Change my
  answer", gated on `poll.open`). Never extend it to anything final; pillar 3
  commitments still confirm. Never let a double-tap cast twice.
- **ADR-0023:** no `is_entry_point`; a domain may serve several communities and
  the person picks.
- **ADR-0024:** questions are crowdsourced and navigation is computed. Posting
  requires sign-in. Anonymous polls allow signed-out voting (ADR-0048). Duplicates warn rather than
  refuse; removal hides, never deletes; auto-hide after enough flags (count
  unchosen).
- **ADR-0027:** Resend, no SDK. `MailSendError` is a retryable 503,
  `MailRejectedError` stays 500. `ConsoleMailer` in `pnpm dev` is deliberate.
- **ADR-0028:** two processes, **one origin**, nginx forwards `/api`. Splitting
  origins means `SameSite=None` and hand-built cross-site protection. Never make
  `dev-server.ts` production-capable.
- **ADR-0030:** anyone signs in; community is `null` when no domain matches. The
  allowlist only labels; no anti-abuse replaces it, by decision.
- **ADR-0033:** identity is a credential (accepted 2026-10-10; upgrade path
  open).
- **ADR-0035 / ADR-0044:** the vote page is a conversation; voting under the
  question on desktop, a bottom sheet on phones; Next stays with results.
- **ADR-0037:** closes after seven days unless the poster picks later;
  suggestions off (#336); five publications per rolling hour per account; Owner
  and narrow grants; community or General posting (General is never an
  account's community); anonymous by default, naming optional.
- **ADR-0039:** pulse may explain counting, on `/trust`, never claiming more than
  is built.
- **ADR-0040 / ADR-0046:** confirmed votes store a keyed code only. "Most recent"
  means most recently cast; signing in does not confirm votes on closed polls.
  Rotating `PULSE_CONFIRMATION_KEY` makes earlier confirmations unrecognisable.
- **ADR-0047:** pictures in neutral storage; purging a poll tombstones its
  creation replay row (amends ADR-0037 for purged polls only; its broad-posting
  launch gate is unchanged).
- **Product:** a closed poll is a lasting record, shown greyed out; closed
  results are shown to non-voters; a suggestion matching a choice answers
  `on_ballot`; a re-cast is an upsert (`voting/pg-store.ts`), so any "stamped
  once" rule describes the standing answer.

## Live cautions — do not reintroduce

**Migrations and storage**

- A `Promise.all` concurrency test can serialize by chance and pass with the
  guard removed. Hold a conflicting lock from a separate connection, confirm
  the queue with `pg_blocking_pids`, then release; mutation-check the lock mode.
- Both identity stores keep `discard(tokenHash)` and
  `liveFor(kind, subject, now)` (#213/#215); keep them in step.
- Migrations are forward-only and checksummed. Never edit an applied file, even
  to fix a number in a comment (migration 004 says ADR-0032; it means
  ADR-0033). **Drain old API instances before applying 004, 006 or 007**
  (README "Upgrading").
- Check `apps/pulse/migrations/` before numbering, since open branches may
  claim the next number.
- Migration 022 enforces same-poll vote choices in PostgreSQL. Keep all
  stores scoped to the vote’s poll when resolving choice positions.
- Env vars are `PULSE_DATABASE_URL` and `PULSE_REQUIRE_DATABASE`, **never
  `DATABASE_URL` or `CI`** (they aim at the wrong database and misread
  `CI=false`). turbo 2 strips undeclared env vars, so declare them under the
  task's `env`, and put the must-not-skip guard inside the test. A green tick is
  not evidence a test ran: `gh run view <id> --log | grep -c '# SKIP'`.
- Do not map host port 5432. A local Postgres wins the race, and the error looks
  like a credentials bug.
- `@fastify/rate-limit` uses an in-memory store, so N instances means N times
  the limit — the first thing that breaks on scale-out.

**Serving and secrets**

- **A sign-in token in a log is a sign-in token given away.** Redeem carries it
  in the query string. `SERVED_LOGGER` and nginx `pulse_no_query` strip it, and
  #184 keeps it out of referrers. Check any new log line that includes a URL.
  Never save sign-in tokens in memory.
- `trustProxy` is a hop count, never `true`: `PULSE_TRUSTED_PROXY_HOPS`
  (default 1, allowed 1-4, 0 refused).
- `.dockerignore` patterns need `**/`.
- Compose interpolates the whole file before profiles filter it, so a `${VAR:?}`
  on a profiled service breaks `up db`.
- The client image builds with source-only `tsconfig.build.json`; browser tests
  stay in the app and real-HTTP cross-app suites live in
  `tests/pulse-integration/` (ADR-0041). Import boundaries are enforced by lint
  (ADR-0042); `pnpm test:boundaries` runs the focused suite.
- The root `just up` starts nothing, by design; `just pulse-up` is pulse's.
  `pnpm dev` invents a session secret and confirmation key each run (a restart
  signs everyone out; deliberate) and console mail prints sign-in links.
  `src/main.ts` refuses to start without `PULSE_CONFIRMATION_KEY` (32+ chars,
  not equal to the session secret).
- **Dependencies (#608):** the root `pnpm.overrides` are exact pins, not
  floors. Still open on purpose: minimatch (moderate, needs a major) and
  fastify 5.12.6 (low).

**Client**

- **Poll context allows bidi and zero-width characters** (#607). Keep excerpt rendering safe
  when changing #427.
- **Never index `results.choices` by `yourChoice`.** Match on
  `ChoiceResult.index` (ADR-0021).
- **Every way of casting must check `poll.open`** (through `locked` plus
  `disabled`). A new gesture or ballot type that forgets it reopens what
  ADR-0022 prevents.
- A tap is `pointerdown`, `pointerup`, then `click`, so test the whole sequence.
  NEXT follows `poll.next`, not whether the preview loaded.
- State that was safe only because a component remounted breaks when something
  resets it in place, so audit every ref. Passive `useEffect` gaps hid real bugs
  behind flaky tests on 2026-11-14.
- `findByRole("status")` resolves on "Sending…". Wait on the settled words
  instead, and wait for focus, as #211 does.
- `[hidden]` loses to an author `display`, and jsdom cannot see it. Check
  selector specificity when a class "does nothing".
- **Ask of every guard: which test goes red if I hardcode this?** This file has
  recorded "tests that could not fail" four times.
- To screen-check a closed poll, use a throwaway proxy that rewrites
  `"open":true`. Do not edit the seed. The README's demo details drift, so check
  `dev-server.ts` and `API.md`.
- Mockups are `docs/mockups/pulse-screens/` ("Civic Glass"; `odc-design`
  decides); the #482 restyle follows `docs/mockups/pulse-light-v1.html`.
  `hub-feed-v*.html` is **not** the reference.

**Git and process**

- Use `origin/master...HEAD` (three dots) to see what a branch changes. A
  two-dot `D` usually means the branch is stale, so rebase.
- Stacked-PR rules live in `.claude/skills/odc-pipeline`. Do not copy them here.
- Two agents in one worktree will destroy each other's work. Use
  `isolation: "worktree"`.
- Fresh-context review has returned REQUEST CHANGES on almost every pulse PR,
  with findings the author could not see. Budget for it.
