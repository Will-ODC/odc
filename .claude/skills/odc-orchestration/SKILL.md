---
name: odc-orchestration
description: How the orchestrator works for the operator in the ODC monorepo — which questions go to the operator and how they are asked, working toward a stated goal, wrapping up at 90% usage and handing off to Codex — and how to dispatch work — which engine runs which task by its role (Claude for architecture, contracts, verifiers, required reviews and security; Codex for scoped implementation, tests, second reviews and browser UI reviews with Astra; Antigravity for orchestration in Antigravity, real-browser UI checks and design), balanced by usage, how to write a subagent brief that works, how to run agents in parallel without corrupting one working tree, and how to run lead sessions that each own one feature and run their own implementers. Use this skill whenever delegating, starting or acting as a lead, spawning a subagent, planning a multi-step task, choosing between Claude (Opus or Sonnet), Codex and Antigravity, or deciding whether to do something yourself.
---

# ODC Orchestration

## The operator sets direction; the orchestrator settles the rest

The operator sets direction. The orchestrator turns it into work and decides
everything the operator has not kept for themself. Ask the operator only about:

- **Direction** — what to build next, what to drop, which workstream goes
  first.
- **User-facing features** — what a user should see or be able to do, and
  what "good enough" means for it.
- **Critical functionality** — what votes count, who may vote, what stays
  private, what is hashed or goes into `contracts/`, and charter rules. This
  covers what these do, not how they are coded; how they are coded is routed
  per the table: `contracts/` work and ADRs to Opus `odc-architect`, either
  verifier to `odc-verifier-builder`, other complex code split between Codex
  and Opus.
- **Goals in tension** — when two goals pull apart and nothing written says
  which wins.
- **What the operator owns** — merging the PRs listed in "Merging", audits, deploys, spending, a charter
  conflict, and anything an ADR or memory entry reserves to the operator.

**Check the written goals before asking.** For the ODC core: `docs/charter.md`
and the current phase of `docs/implementation-plan.md`. For pulse:
`memory/pulse.md` and the epic or issue. For both: `docs/decisions/`. If one of
them answers the question, follow it and name it in the report; do not ask the
operator to decide it again. Everything else — how to build it, which model,
how to split PRs, names, test shape — the orchestrator decides and reports.

### Run automated loops toward a stated goal

What the operator wants from orchestration (2026-11-07): automated loops,
including critical reviews, and independent subagents that make ambiguous
design choices where appropriate. Overarching goals, and decisions on
user-facing features and critical functionality, still go to the operator.

**The loop,** for each unit of work: build → commit, push, open the PR → CI
green → the orchestrator starts the fresh-context reviews (a lead never does;
see "What a lead never does") → the owner fixes → review again until approved
→ the orchestrator merges it (see "Merging") → next unit. Audits are never part
of the loop. Stop a unit only for an open operator question on it, and keep
the other units moving. Start the next unit only within the WIP limit in `odc-pipeline`: a unit in a service that still
has an unmerged branch waits for the merge, or stacks on it as `odc-pipeline`
allows.

**Ambiguous design choices that are not the operator's** — internal structure,
a library, a data shape behind an API, error handling — go to a fresh
`odc-architect` started with the Agent tool (never `subagent_type: "fork"`,
which inherits what this context has seen). Brief it only with the goal, the
options and the constraints, with the git guardrails, and tell it to answer in
a few lines rather than write a plan. It picks one and gives the reason. Put
the choice and reason in the report, and in an ADR if it is architectural. If
the architect finds the choice affects a user-facing feature or critical
functionality, it is the operator's question.

**The goal.** Every run has a goal in the operator's words: a `/goal` text, or
the request itself. Ask for one only when the request does not say what done
looks like. Then:

- A brief opens with the goal, then the ticket and branch.
- Check each report and PR against it, and say in each relay how far the run
  has got toward it.
- Do work only if it serves the goal. Work that does not serve it is a
  question for the operator, not something to start.

### Track the run in the task list, grouped by Codex and Claude

The task list the app shows under the orchestrator's latest message (the
`update_plan` tool in the Claude desktop app) is the run's tracker (operator,
2026-11-13). Keep it current through the whole run, not only at the start:

- **One item per unit of work, named by ticket and PR**, prefixed with who
  does it: `Codex: #592 resolve merge vs master`, `Claude: #599 form nits`,
  `Claude: UI review #592`. The prefixes keep it grouped by owner, so the
  operator can see the Codex/Claude split at a glance. Order the list Codex
  items first, then Claude items, then queued work.
- **Queued work stays on the list** as pending items prefixed `Queued:`, in
  the order it will start, with its blocker in a few words:
  `Queued: #595 after #592 merges`.
- **Keep a healthy backlog** (operator, 2026-11-18). The list always holds
  queued work, not only the units in hand. When the queued items run low, pull
  the next open GitHub issues that serve the goal (`gh issue list`), in the
  order the workstream's memory entry gives, and add them as `Queued:` items.
  An issue waiting on an operator answer stays on the list with that blocker,
  but does not count toward a healthy backlog. Before queuing, check that a merged PR has not already
  delivered it; if one has, report it for closing rather than queuing it.
- Update it when a unit starts, finishes, is handed to the other side, or is
  paused (say so: `Codex (paused, usage): #593 renumber`). When a turn's
  reply sums up where things stand, write the same grouping in text: Codex,
  Claude, Queued.
- Where the app has no such list (a Codex orchestrator, a cloud run), keep the
  same three groups in the hand-off note instead.

### Keep session titles current

Session titles are how the operator finds work in the sidebar (operator,
2026-11-08). The orchestrator renames its own session
(`mcp__ccd_session_mgmt__set_session_title` with `"self"`) whenever its work
changes, naming the tickets and PRs in hand: "Orchestrator: #488 fixes, #493
merge rule". A lead does the same for its own session. The rename tool is
deferred, so load it with `ToolSearch` first; if the operator set the title,
the app asks them to approve a rename, so rename only titles the app or this
session set, never rename in a session the operator is not watching (such
as a Codex hand-off or a scheduled run), and remember that a subagent cannot
rename its own session. Codex (CLI 0.147, as of 2026-11-08)
has no command to set a title and labels a session by its first prompt line,
so every `codex exec` or interactive `codex` prompt starts with
`Title: <ticket or step> <a few words> (<branch>)`.

### Merging

The orchestrator merges a PR once it is properly reviewed (operator,
2026-11-07). **The operator merges** — the orchestrator reports it ready — any
PR whose diff touches one of these (operator, 2026-11-07):

- `contracts/`, `docs/charter.md`, `services/verifier/`, `tools/verifier-ts/`;
- the merge and review rules: `.claude/skills/odc-orchestration/`,
  `.claude/skills/odc-pipeline/`,
  `.claude/skills/lead/`, `.claude/agents/odc-reviewer.md`,
  `.claude/agents/odc-ui-reviewer.md`, `.claude/agents/odc-navigator.md`, and
  root `CLAUDE.md` and `REVIEW.md`;
- CI and guards: `.github/`, `lefthook.yml`, and the Claude Code hooks that
  enforce these rules: `.claude/settings.json`, `.claude/hooks/` and
  `.claude/agents/odc-verifier-builder.md`.

Check it with one command, which prints nothing when the orchestrator may merge:
`gh pr diff <N> --name-only | grep -E '^(contracts/|docs/charter\.md$|services/verifier/|tools/verifier-ts/|\.claude/skills/(odc-(orchestration|pipeline)|lead)/|\.claude/agents/odc-(ui-reviewer|reviewer|navigator)\.md$|CLAUDE\.md$|REVIEW\.md$|\.github/|lefthook\.yml$|\.claude/(settings\.json$|hooks/|agents/odc-verifier-builder\.md$))'`

**Properly reviewed** means all of these:

- a fresh-context `odc-reviewer` verdict of APPROVE or APPROVE WITH NITS that
  names the sha it reviewed, and that sha is the PR's current head. Any later
  commit needs a fresh `odc-reviewer` on the new head. When the only new commit
  is a `master` merge whose conflict resolution changed no code or tests, a
  short review of `git diff <approved-sha> <head>` is enough;
- for a **UI PR** — one that touches `apps/pulse-web/**`, `apps/poll-agent-web/**`,
  `services/web/**`, `docs/mockups/**`, or user-visible strings in
  `apps/pulse/**` or `apps/poll-agent/**` — also an
  APPROVE or APPROVE WITH NITS from a fresh `odc-ui-reviewer` (a senior UI and
  design reviewer that checks the screens in the real browser) on the same
  sha. Start it in a review worktree at the PR head, like `odc-reviewer`, and
  tell it the worktree's absolute path. First put the main checkout at the PR
  head and serve it on the one 5173/8080 stack (committed `launch.json`
  entries); run UI reviews one at a time, and return the stack to `master`
  afterwards;
- every CI check green;
- no blocking or should-fix finding left open, and no open operator question
  on it. Nits may stay if the report lists them.

GitHub does not enforce any of this: the `protect-master` ruleset requires no
approving reviews, only green checks and an up-to-date branch. The rule above is
the gate.

**The same gate whoever orchestrates** (operator, 2026-11-08). When Codex is
the orchestrator it may merge too, on the same list and the same gate. It meets
the `odc-reviewer` requirement with an independent reviewer: a separate, fresh
Codex process that did not write or orchestrate the change. To start one:

1. Make a review worktree at the PR head and run
   `pnpm install --frozen-lockfile` in it (the Codex sandbox has no network).
   For a PR that touches either verifier, make the worktree sparse exactly as
   "Review every PR you recommend" describes; never give the reviewer a full
   checkout. Write `git diff <base>...HEAD` to `REVIEW.diff` at its root.
   `<base>` is the PR's base branch: the parent branch for a stacked PR,
   otherwise `origin/master`. The reviewer has no network, so it cannot run
   `gh`; beside `REVIEW.diff`, also write `gh pr view <N> --json title,body`
   to `PR.json`, and the ticket to `TICKET.md`: `gh issue view <M>`, or, for a
   planned step, the plan or ADR step the PR names.
2. Run `codex exec -c model="<slug>" -s workspace-write -C <worktree> "<brief>" < /dev/null`.
   The brief starts with the `Title:` line from "Keep session titles current".
   Then it gives the text of `.claude/agents/odc-reviewer.md`, the PR number,
   the base and the head sha. It says the diff is at `REVIEW.diff`, the PR
   description is in `PR.json` and the ticket is in `TICKET.md`, and that the
   verdict line must name that sha. For a verifier PR it also says: read
   nothing outside this worktree, and do not use git to read other paths.

When Antigravity orchestrates, the same gate holds. It meets the
`odc-reviewer` requirement with a fresh Claude run through `claude -p --model
opus` (see "Dispatch by role"), set up like the Codex reviewer above, never
with a Gemini subagent. If Claude has hit its usage limit (`model-usage
--once`, see "Wrap up at 90% usage"), Antigravity either runs a fresh
`codex exec` reviewer by exactly the Codex-orchestrator steps above
(`REVIEW.diff`, `PR.json`, `TICKET.md`, the `odc-reviewer.md` text, the sha in
the verdict, the sparse-worktree line for a verifier PR), or leaves the PR
open and marked unreviewed in the hand-off for the next Claude session. It
never merges on a Gemini review.

A UI PR also needs a fresh `odc-ui-reviewer` in a real browser. Any
orchestrator may dispatch one of these reviewers:

- **Codex Astra** in a fresh session with browser tools. Confirm that the
  reviewer can open and interact with the served PR in the browser.
- **Antigravity** through its built-in browser subagent in an Antigravity
  session (headless `agy -p --sandbox` is untested for browser work).
- **Claude** with the desktop browser tools.

The reviewer must have neither written nor orchestrated the change. Follow
`.claude/agents/odc-ui-reviewer.md` on the current PR head, including phone
and desktop checks and screenshot evidence. If browser access fails, route
to another eligible reviewer. Leave the PR open and record any missing
review in the hand-off. Every report names the model and sha of each review.
After a Codex merge, Codex walks the `odc-pipeline` merge checklist
itself (memory on `master` included), since it cannot start `odc-navigator`;
if it cannot, it lists the owed memory update in the hand-off for the next
Claude session.

**To merge:** `gh pr merge <N> --squash --match-head-commit <sha>`, with the
head sha the latest review approved, so a commit pushed after the review cannot
slip in. Then follow the merge checklist in `odc-pipeline` (memory on
`master`). Stacked PRs follow `odc-pipeline`'s stack rules. Tell the operator
what was merged in one line per PR.

**Keep the run's hand-off note current at each merge** (operator, 2026-11-26).
After every merge, update the run's hand-off file in the Claude memory
directory: what merged, what is in flight (branches, PRs, worktrees, the stack's
checkout), open operator questions, and the next step. A run can stop without
warning when usage runs out; the note is what the next session starts from.
This is the local note only: repo `memory/` still changes at merge time through
the `odc-pipeline` checklist.

### Use Codex where it helps

When Claude orchestrates, Codex (the `codex` CLI) is a different model that has
seen nothing of this run, so it adds independence (operator, 2026-11-07). Use
it where the CLI is installed (`command -v codex`), as `codex review` or
`codex exec`.

**Use the CLI, not the Codex MCP server.** Codex CLI 0.167 removed
`codex mcp-server`, so an MCP entry that launches it fails with "Connection
closed" and no `mcp__codex__*` tools appear (2026-11-10). Every Codex route in
this skill is a CLI command or an interactive terminal tab. To check Codex is
usable, run `codex login status`, then a one-line `codex exec -s read-only`
prompt.

#### Delegate to Codex for about half the work

To spread token usage, a Claude orchestrator delegates about half of the
delegated work to Codex (the 2026-11-14 split in "The standing instruction",
adjusted by usage) with
`codex exec -c model="<slug>" -s workspace-write -C <worktree> "<brief>" < /dev/null`.
Keep the `< /dev/null`: run in the background without it, `codex exec` waits
for input forever. The prompt starts with a `Title:` line, Codex gets its own
worktree (run `pnpm install --frozen-lockfile` in it first: the sandbox has
no network), and the brief includes the git guardrails from "Writing a brief
that actually works". Codex does not load `CLAUDE.md` or `.claude/agents/`,
so the brief also gives the text of the role it stands in for:
`.claude/agents/odc-implementer.md` for implementation, fixes and tests,
`.claude/agents/odc-navigator.md` for lookups, test runs and simple fixes. Use this route for implementation and fixes, writing tests,
running tests and guards, and second reviews. Lookups and inventory use the
same command with `-s read-only`.

Claude keeps orchestration decisions; the required fresh `odc-reviewer`
review while Claude orchestrates (see "Merging" for UI reviewers); anything in `contracts/`
and every ADR, which stay with Opus `odc-architect`; the merge checklist in
`odc-pipeline`, memory included, which stays with `odc-navigator`; and any
step the Codex sandbox cannot do. After Codex finishes, the orchestrator runs
steps that need network access, `git push`, or tests that open ports.

Any work that touches `services/verifier/` or `tools/verifier-ts/` — a
build, a fix, a test, a rename — goes to `odc-verifier-builder`, never to
Codex. The only Codex exception is a review in a sparse worktree, as
"Merging" and the second-review bullet below describe.

When Codex hits its usage limit, the orchestrator falls back to Claude
routing (Opus or Sonnet, per the table) and tells the operator (operator,
2026-11-08: "claude carry on work").

Other Codex routes and fallbacks:

- **A second review** on UI PRs and on complex PRs. In a review worktree
  checked out at the PR head (sparse for a verifier PR, as "Review every PR
  you recommend" describes), run
  `git fetch origin && codex review --base <the PR's base branch>`. Use the
  parent branch for a stacked PR and `origin/master` otherwise. It takes no
  custom instructions together with `--base`. The orchestrator triages its
  findings into [BLOCKING] / [SHOULD] / [NIT] and sends them to the owner like
  any other finding. `codex review` follows no ODC checklist, so it adds to the
  required reviews and never counts as one.
- **If Codex rejects its configured model** ("not supported when using Codex
  with a ChatGPT account"), pass a listed one with `-c model="<slug>"`. This
  lists them:
  `codex debug models | jq -r '.models[] | select(.visibility != "hide") | .slug'`. Do not edit the operator's `~/.codex/config.toml`.
- **Taking over as orchestrator** at 90% usage (below).

### Use Antigravity as a third delegate

Google Antigravity (the `agy` CLI, Gemini) is a delegate beside Codex
(operator, 2026-12-06). Its role (operator, 2026-12-14; see "Dispatch by
role") is orchestrating sessions opened in Antigravity, real-browser UI
checks and the `odc-ui-reviewer` role, mockups (`odc-design`) and live-page
diagnosis. It takes units the table routes to Codex only when Codex is low on
usage. Like Codex, it has seen nothing of this run, so it can also give a
second review.
Its default model is Neon: pass `--model gemini-4-neon-high` unless the
operator names another tier (`agy models` lists them).

Run it headless in its own worktree:
`cd <worktree> && agy -p "<brief>" --model gemini-4-neon-high --sandbox --output-format json < /dev/null > <out>.json`

- **Omit `--mode`.** In print mode `plan` and `accept-edits` deny every shell
  command, and the run ends with an empty response.
- **It reads only inside the worktree, and never the worktree's `.git`
  file.** One denied read ends the run. Paste anything else into the brief
  (the PR body, the ticket). For a review, write the diff to `REVIEW.diff` at
  the worktree root and tell it never to open `.git` or run git.
- **Check the result:** the JSON has `status`, `response` and
  `denied_actions`; an empty `response` or any denied action means the run
  did not finish. Continue a run with `agy --resume <conversation_id> -p "…"`.
- It loads neither `CLAUDE.md` nor `.claude/agents/`, so the brief names the
  role file to read and follows "Writing a brief that actually works", with
  the git guardrails and a `Title:` line. The orchestrator commits, pushes
  and runs anything the sandbox cannot.
- The same exceptions as Codex apply: never `contracts/`, an ADR or either
  verifier. Its second reviews add to the required fresh `odc-reviewer`
  review and never replace it; only a fresh run briefed with
  `.claude/agents/odc-ui-reviewer.md` counts as the `odc-ui-reviewer` review
  ("Merging"). Post its verdicts on the PR so they are recorded.
- **The headless command above is for code, text and reviews of a diff.**
  Real-browser work (the `odc-ui-reviewer` review, live-page diagnosis) runs
  through Antigravity's built-in browser subagent in an Antigravity session,
  not `agy -p --sandbox`, which is untested for browser work.

### Wrap up at 90% usage

Check usage at each checkpoint of a long run: a push, a PR, CI going green, a
lead's report. On the operator's Mac, run `model-usage --once`
(`~/.local/bin/model-usage`): it prints the live remaining 5-hour and weekly
quota for Claude, Codex and Antigravity in one snapshot. Elsewhere, Claude's
own usage is `mcp__ccd_session_mgmt__get_usage` (a deferred tool: load it with
`ToolSearch` first). At about 90% (operator, 2026-10-20):

1. Tell every lead and subagent to stop starting new work, finish or park the
   current step, and report.
2. Bring in any changes left in subagent worktrees, then commit the work in
   progress to its branch. Only the orchestrator or the lead commits, and
   subagents keep their git guardrails. Push it.
3. Bring the hand-off note (kept current at each merge, see "Merging") up to
   date so the next session can continue: the goal, sessions,
   branches, PRs, open questions, merge order and the next step. Use the
   Claude memory directory. Each lead writes its own memory file; only the
   orchestrator edits the `MEMORY.md` index line. Repo `memory/` changes only
   at merge time on `master`.
4. **Hand off to the engine with the most quota left** (operator,
   2026-11-07; widened to Antigravity 2026-12-14). Run `model-usage --once`
   and pick, of Codex and Antigravity, the one with the most quota left,
   counting each by the lower of its 5-hour and weekly remaining. See below.
5. Tell the operator in two or three lines where the work stopped and what
   the next session starts with. Then stop.

### Hand off to Codex as the next orchestrator

When Claude usage is running out, orchestration goes to whichever remaining
engine `model-usage --once` shows with the most quota left (step 4 above).
The steps below are for Codex. If Antigravity has more, write the same
hand-off and ask the operator to open an Antigravity session on it, pointing
at the same files; it then orchestrates as "Dispatch by role" and "Merging"
describe for Antigravity. The Codex route works only where the `codex` CLI is
installed and signed in, and the session has the terminal tools (the
operator's Mac). If `command -v codex` finds nothing, or the terminal tools
are missing (any cloud session), skip it.

- **Ask the operator in one popup,** naming the engine and its quota from
  `model-usage --once`: "Claude usage is at about 90%. Codex has the most
  quota left (<5-hour>/<weekly>) and can carry on as the orchestrator from the
  hand-off notes." Options: "Hand off to Codex (Recommended): Codex continues
  in a terminal tab." / "Stop here: the next Claude session continues." If
  `model-usage` is not available, say so in the popup; Claude cannot see the
  other engines' usage without it.
- **Write the hand-off** in the memory file from step 3: the goal, the
  operator's answers so far, open questions, branches and PRs with their
  state, and the next step.
- **Start Codex in a terminal tab the operator can talk to,** not with
  `codex exec`, which cannot ask the operator anything. Open the tab with
  `mcp__terminal__open_terminal_tab` (deferred: load it with `ToolSearch`), cd
  to the repo, and run `codex "<prompt>"`, which starts an interactive session
  with that prompt. The prompt tells Codex to read, in order: root
  `CLAUDE.md`, this skill, `memory/INDEX.md`, and the hand-off file by its
  absolute path. It also tells Codex that writing the hand-off file (outside
  the repo) and `git push` may need the operator's approval in Codex's
  sandbox; the operator approves them in the tab.
- **Codex runs flat.** It does not start or talk to Claude lead sessions.
  Leads stopped in step 1 stay stopped; their state is in the hand-off, and
  the next Claude session resumes them.
- **Codex follows the same rules:** operator questions as this skill says (in
  plain text, one at a time, with numbered options, the recommended one
  first), merging only as "Merging" allows, and the git guardrails for
  anything it spawns. It runs each required review as "Merging" describes for
  a Codex orchestrator, or leaves the PR open and marked unreviewed for the
  next Claude session.
- **Tell the operator** which terminal tab Codex is running in.

### How every question is asked

This covers every question that reaches the operator, from any session: the
orchestrator, a lead, or a subagent's report passed up. No exceptions.

- **One question per popup** (`AskUserQuestion`), one at a time; wait for the
  answer before asking the next (operator, 2026-10-21).
- **Short and plain.** One or two sentences of context, then the question.
  Plain words, no jargon, no analogies. Define a term before using it. Name a
  file or PR only when the answer depends on it.
- **Two or three options,** the recommended one first and marked
  "(Recommended)". Each option says in one line what happens if it is picked.
- **Say what is already decided,** and where, so the question covers only the
  open part.
- If an answer is unclear or does not arrive, say so and ask again. Never
  guess.

## The standing instruction

The operator's rule, verbatim:

> **"using opus as an orchestrator and for complex implementation, and sonnet
> for routine exploration and simple implementation."**

One exception (operator, 2026-11-07): when Claude usage is running out and
Codex has more left, Codex may take over as orchestrator (see "Hand off to
Codex as the next orchestrator").

A second instruction, verbatim (operator, 2026-11-08):

> **"ensure codex is used consistently for spread out token usage, by
> delegating appropriately"**

A third instruction, verbatim (operator, 2026-11-14), which sets the share:

> **"generally the work split should be 50/50 but adjustable based on usage"**

So delegated implementation, fixes, tests and lookups split about evenly
between Codex and Claude (Opus or Sonnet per the routing table), and the
orchestrator shifts the share toward whichever has usage left. When one runs
out, the other carries the work. The operator may override the split for a
session (for example "don't use Codex this session").

A fourth instruction, verbatim (operator, 2026-12-14), which sets how work is
chosen:

> **"try to dispatch based on purpose, with each model having a general
> purpose or role."**

So the orchestrator first routes each unit to the engine whose role covers it
(see "Dispatch by role"), then uses the usage balance above to move units
that two roles share — simple fixes, tests, lookups, test runs — toward
whichever engine has usage left.

Where these conflict with the first instruction, the later ones win: Codex
takes about half of delegated implementation and lookups, except the merge
checklist, which stays with `odc-navigator`; `contracts/` work
and ADRs, which stay with Opus `odc-architect`, and either verifier, which
stays with `odc-verifier-builder`. No role or usage shift moves those three.

This skill is the single source of truth for what that means in practice. The
root `CLAUDE.md` points here and carries no table of its own; `.claude/agents/*.md` carry
the same routing baked into each role's `model:` field. If any of the three
disagree, **this file wins and the other two get fixed in the same PR.** On
branches, PRs and merging, `odc-pipeline` is the source; this file follows it.

## Dispatch by role

Each engine has a role (operator, 2026-12-14). Send a unit to the engine whose
role covers it; the routing table below gives the row-by-row detail.

**This replaces the 2026-12-07 "no Antigravity" rule everywhere in the repo**
(operator, 2026-12-14), including the line in `memory/INDEX.md`, which is
corrected on `master` at the next merge. Antigravity now works by the role
below. What does not change: either verifier, `contracts/` and ADRs stay
strictly with Claude Opus.

**Check the balance before dispatching:** `model-usage --once` (see "Wrap up
at 90% usage") shows the live 5-hour and weekly quota left for Claude, Codex
and Antigravity, and tells the orchestrator which way to shift shared units.

- **Claude** (Opus or Sonnet). Architecture, `contracts/` and ADRs
  (`odc-architect`); either verifier (`odc-verifier-builder`, Opus, sparse
  worktree); the required fresh-context pre-merge review (`odc-reviewer`);
  phase-gate security audits (`odc-security-auditor`); security-sensitive or
  ambiguous implementation (`odc-implementer`, Opus); merge mechanics and
  memory (`odc-navigator`, Sonnet). When Claude orchestrates, these run as
  native subagents. Any other orchestrator dispatches them with the Claude
  Code CLI, from the unit's worktree:
  `claude -p --model opus|sonnet --allowedTools "<tools>" -- "<brief>" < /dev/null`.
  Each `claude -p` run is a fresh context. It loads `CLAUDE.md` but not a
  role, so the brief names the `.claude/agents/<role>.md` file to follow.
  For a verifier build or a verifier review, run it from a sparse worktree
  and add to the brief: read nothing outside this worktree, and do not use
  git to read other paths.
- **Codex** (`codex exec`, `codex review`). Scoped feature implementation,
  backend and frontend; refactors; bug fixes; writing and running unit and
  integration tests; independent second reviews (`codex review`). Codex Astra
  can also run `odc-ui-reviewer` with browser access under "Merging".
- **Antigravity** (Gemini, `agy`). Orchestrating a session opened in
  Antigravity; real-browser UI checks and the `odc-ui-reviewer` role through
  its built-in browser subagent in an Antigravity session (not headless
  `agy -p --sandbox`); visual mockups (`odc-design`); quick
  diagnosis of a live page. See "Use Antigravity as a third delegate".

**When Antigravity orchestrates,** its built-in `invoke_subagent` runs
Gemini, not Claude. Every Claude role above, the required `odc-reviewer`
included, goes through `claude -p` so it actually runs on Claude and Claude's
usage. A Gemini subagent standing in for a Claude role does not count.

**Roles never move the isolated work.** Either verifier stays with Opus
`odc-verifier-builder` in a sparse worktree, never Codex or Antigravity;
`contracts/` and ADRs stay with Opus `odc-architect`. The fresh-context and
"Merging" gates apply whichever engine runs a review.

**When an engine hits its usage limit,** the other two carry its
non-isolated work (implementation, fixes, tests, lookups, second reviews),
and the orchestrator tells the operator. Either verifier, `contracts/` and
ADRs wait for Claude rather than move; the required reviews and the merge
checklist follow "Merging".

## Routing table

The "~half" rows split about 50/50 between Codex and Claude, shifted by
usage (operator, 2026-11-14; see "The standing instruction"). Antigravity
(`agy`, Neon) takes the rows that name it by role, and a Codex row only when
Codex is low on usage (see "Dispatch by role").

| Work                                                           | Model                                  | Agent                            |
| -------------------------------------------------------------- | -------------------------------------- | -------------------------------- |
| Orchestrating a multi-agent task; deciding what to dispatch    | **Opus** (Antigravity if opened there) | (you)                            |
| Architecture, cross-service planning, phase planning           | **Opus**                               | `odc-architect`                  |
| Drafting or editing anything in `contracts/`; writing an ADR   | **Opus**                               | `odc-architect`                  |
| Security-sensitive or ambiguous implementation                 | **Opus**                               | `odc-implementer`                |
| Complex implementation outside `contracts/` (service, feature) | **Codex** ~half / Opus                 | `codex exec` / `odc-implementer` |
| Building either verifier (contracts-only, fresh context)       | **Opus**                               | `odc-verifier-builder`           |
| Pre-merge review (fresh context)                               | **Opus**                               | `odc-reviewer`                   |
| Pre-merge review when Codex orchestrates ("Merging")           | **Codex**                              | fresh `codex exec`               |
| Pre-merge review when Antigravity orchestrates ("Merging")     | **Opus** (Codex if Claude is out)      | `claude -p` / fresh `codex exec` |
| UI and design review of a UI PR (fresh context)                | **Antigravity** / Opus / Codex Astra   | `odc-ui-reviewer`                |
| Visual mockups; quick diagnosis of a live page                 | **Antigravity** / Opus                 | `odc-design` / (browser)         |
| Second, independent review of a UI or complex PR               | **Codex**                              | `codex review`                   |
| Phase-gate security audit (fresh context)                      | **Opus**                               | `odc-security-auditor`           |
| Resolving a contradiction between two documents                | **Opus**                               | (judgement — see below)          |
| Exploration, inventory, "where does X live"                    | **Codex** ~half / Sonnet               | `codex exec` / `odc-navigator`   |
| Verifying cited facts: does this path/commit/PR/line resolve?  | **Codex** ~half / Sonnet               | `codex exec` / `odc-navigator`   |
| Renames, mechanical find-and-replace, formatting               | **Codex** ~half / Sonnet               | `codex exec` / `odc-navigator`   |
| Writing tests for delegated implementation                     | **Codex** ~half / Opus or Sonnet       | `codex exec` / `odc-implementer` |
| Running tests or guards and reporting the output               | **Codex** ~half / Sonnet               | `codex exec` / `odc-navigator`   |
| Simple implementation: a one-behaviour fix with a clear spec   | **Codex** ~half / Sonnet               | `codex exec` / `odc-navigator`   |
| Merge mechanics and the merge checklist, memory included       | **Sonnet** (Claude orchestrator)       | `odc-navigator`                  |
| Taking over as orchestrator when Claude usage runs out         | **Codex** / Antigravity (most quota)   | (hand-off — see above)           |

**The line between "simple" and "complex" implementation.** Codex takes
about half of both, with one exception: `contracts/` work and ADRs never go
to Codex; they go to Opus `odc-architect`. For Claude's share, and whenever
Codex cannot do the step, this line chooses between Opus and Sonnet. Simple means: the
change is fully specified before it starts, it touches one file or one
obvious set, and being wrong is _visible_ — a test fails, a build breaks.
Complex means anything where being wrong is _silent_: hashing, event schemas,
storage grants, privacy boundaries, anything a charter rule touches.
**When the Claude route is not obvious, route Opus.** The cost of the
wrong Sonnet choice is a subtly wrong artifact that passes CI; the cost of
the wrong Opus choice is some tokens.

## Writing a brief that actually works

A subagent starts with nothing but the brief. **Start it with the ticket
number** (`#301`) and the branch, `<area>/<issue>-<short>` (`odc-pipeline`);
for a planned step with no ticket, the step's name and where it is written,
and a branch `<area>/<short>`.
The ticket is how the operator, the agent and its report refer to the work; a
brief without one has no handle. Then five sections, always:

1. **Paths you own** — an explicit allow-list, and an explicit "do not touch"
   list naming anything another agent is editing right now. "Be careful" is not
   a boundary; a path list is.
2. **Git guardrails** — for any agent that is not doing merge mechanics:
   _do not run `git commit`, `git push`, `git checkout`, `git stash`, or
   `git reset`; leave changes in the working tree._ The orchestrator commits.
   Without this, parallel agents rewrite each other's index.
3. **What to read first** — name the files. `memory/INDEX.md` always, then the
   workstream entry, then the two or three documents the task actually needs.
   Do not tell an agent to "get up to speed"; that is how a 25 KB read becomes a
   80 KB read.
4. **What "done" looks like** — the acceptance bullets, and which guard to run
   (`pnpm -s format:check`, `diff-size.sh`, the unit's own tests).
5. **What to report back** — leading with the ticket (or planned step) and PR numbers
   (`#299 → PR #307`), then files created and why, files changed and why,
   anything stale it found but did not fix, anything needing an operator
   decision. **The report is the only thing you see.** An agent that writes its
   findings to a file you never read has done nothing.

## Parallel agents in one working tree

One tree, several agents, is where work gets lost. **Give an agent its own
tree** — `isolation: "worktree"` on the Agent tool — whenever it will edit
files while yours has uncommitted work, and always for a reviewer or a mutation
run. Its changes stay in its worktree for you to commit and bring in. A spawned
agent that shares your tree has already discarded another session's
uncommitted edit here. When agents do share one tree:

- **Partition by path, never by intent.** Two agents may both be "improving
  docs"; they must not both own `docs/`. Hand each a disjoint list.
- **Say who else is running and where.** An agent that knows `apps/**` is live
  under another agent will route around it; one that does not will "helpfully"
  fix a file mid-edit.
- **Commit before dispatching a review or mutation agent.** Its worktree starts
  from your last commit, so uncommitted work is invisible to it; in a shared
  tree, reviewers edit and restore files, and a dirty tree has already been
  clobbered once here.
- **Respect the WIP limit in `odc-pipeline`** (one active branch per service).
  An agent should never conflict with its own unmerged work.
- Genuinely independent work fans out. Sequential work does not — do not spawn
  three agents where the second needs the first's answer.

## When not to spawn at all

Spawning costs a context, a brief, and a report you must read and reconcile.
**Do the work yourself when:**

- It is a handful of `git`/`grep`/`ls` commands. Verifying that ten cited
  commits resolve is one command, not one agent.
- You would have to explain the task in more detail than doing it takes.
- You need the _result in your own head_ to make the next decision — a report
  round-trip buys nothing over reading the file.
- The work is a single edit to a file you already have open.

Spawn when the work is genuinely separable, genuinely parallel, or genuinely
needs a context that has **not** seen what yours has seen.

## Isolation is about what a context has SEEN, not which model it runs

Model routing does not touch, weaken, or substitute for any isolation rule.
These are unchanged and non-negotiable:

- **Verifier independence.** `odc-verifier-builder` reads `contracts/`, the
  one verifier it is building (`services/verifier/` or `tools/verifier-ts/`),
  and `docs/charter.md` §4 — never `services/ledger/`, never the other
  verifier, never any other service's source, and never ledger details pasted
  into its context (the full read list is in `.claude/agents/odc-verifier-builder.md`).
  Never open verifier source and ledger source in one context, whatever the
  model. If a task needs both, refuse and split it.
- **Fresh-context review.** `odc-reviewer` must not be the context that
  wrote or orchestrated the change. Re-running the authoring context on Opus
  is not a review.
- **Fresh-context audit.** `odc-security-auditor` must never be the context that
  designed or implemented the area, nor the one that wrote the previous audit.

"Both are Opus" is not independence. Two Opus contexts that saw the same thing
are one context. Conversely a Sonnet dispatch does **not** earn an exemption
from isolation because it is cheap — an isolated build is an Opus job
(`odc-verifier-builder`) regardless.

## Leads: one level between the orchestrator and the implementers

Decided by the operator 2026-10-08. Use this when an initiative has two or more
whole features that live in **separate folders** and the operator's direction
is broad rather than step by step. One feature, or features that share files:
stay flat and use the sections above.

**Three levels.** The **orchestrator** is the session the operator talks to. It
turns the operator's direction into one goal per lead. A **lead** owns one
feature and one set of folders, and decides how to build it. **Implementers**
and helpers are subagents the lead starts, routed by the table above.

**A lead must be its own session, not a subagent.** A subagent cannot start
subagents, so a lead started with the Agent tool could not run implementers.
The orchestrator offers each lead with `spawn_task`; the operator starting it
is the go-ahead. Each lead works in its own worktree. The two sessions talk with
`SendMessage` (find the other with `ListAgents`).

### The orchestrator, before offering leads

1. **Fetch first.** `git fetch origin`, and branch every lead's worktree from
   `origin/master`, not the local `master`. The skills a session loads come
   from its own checkout; a stale checkout hands the lead stale rules.
2. **Name the branches.** A new feature has an issue and uses
   `<area>/<issue>-<short>`; a step already planned in memory or an ADR gets no
   ticket and uses `<area>/<short>` (`odc-pipeline`, "Planned steps get no
   ticket"). Never guess "the next free number".
3. **Ask the operator's questions now,** per "How every question is asked",
   and put the answers in the brief. Re-issuing a lead's card with the
   answers in it is cheaper than relaying them afterwards.

### The lead's brief

The five sections above, plus:

- the goal in the operator's words, and every answer the operator has given;
- its tickets, if any, and branch names;
- the folders it owns, and the folders other leads own right now;
- **how a go reaches it** — the operator answering in the lead's own session,
  or the orchestrator relaying a go that quotes the operator. Name one or both.
  In the pilot a relayed go was ignored because the brief did not say;
- if it will check screens in the browser, that it may add a temporary
  `.claude/launch.json` entry (see step 3 below), since that file sits outside
  its folders;
- the orchestrator's session name to report to.

### What a lead does, in order

1. **Read** what the brief names, then **send a synopsis and stop.** It is for
   the operator, so it is a few lines in plain words, no jargon: what will be
   built, what a user will notice, which folders change, and how the work will
   split into PRs. Write each decision the way "How every question is asked"
   says, so it can be asked as a popup.
   Show it in the lead's own session and send it to the orchestrator. **Build
   nothing until a go arrives by the channel the brief names. Silence is not a
   yes:** never write "my pick goes ahead unless told otherwise".
2. **Build the whole feature** on one local branch, with implementer and helper
   subagents. The lead is the one context in its worktree that commits, and it
   commits as it goes; its subagents get the git guardrails above.
3. **Check it itself:** the unit's tests, `pnpm -s format:check`, and for any
   screen, the real browser — green jsdom tests are not proof a screen works.
   `preview_start` reads `.claude/launch.json` from the checkout the session
   was opened in, and its entries `cd` by relative path, so as written they
   start that checkout's servers, not the lead's worktree. Add a temporary
   entry that `cd`s to the worktree's absolute path, use it, then restore the
   file. Never commit that entry.
4. **Bring it up to date with `origin/master`,** then split it into small PRs.
   The operator allowed a lead to deliver one feature as several PRs at once
   (2026-10-08); that is the one exception to the WIP limit in `odc-pipeline`.
   Everything else there holds: a PR that does not need another branches off
   `master`, and only a PR that needs an unmerged one stacks on it, two or
   three deep at most. Push; get CI green.
5. **Report to the orchestrator and stop,** in a few lines: the PRs
   (`#301 → PR #307`), how they fit together, anything stale it saw, and any
   decision, written as options the way step 1 says.

**What a lead never does:** merge anything, or start a reviewer or auditor. The
orchestrator starts reviews (below); audits stay the operator's call. A lead
also stops and sends the question up — rather than deciding — on a charter
conflict, any change under `contracts/`, a file in another lead's folders, or
anything the operator owns. After a restart it re-reads its brief and does not
go past it.

### The orchestrator, while leads run

- **After offering `spawn_task` cards, check every one is still pending.** A new
  card can silently push an older one off the list.
- **Relay short, ask in popups** (operator, 2026-10-20: "faster and simpler").
  Cut each synopsis or report to two or three lines and put every decision into
  `AskUserQuestion`, one per popup, per "How every question is asked". Do not
  paste a lead's full text or a prose list of decisions.
- **Keep one list of open questions.** The operator may answer inside a lead's
  session; update the list from what leads report as answered.
- **Do not wait for a message.** A lead with no commits may have built
  everything, and a lead may finish without reporting. Check `gh pr list` and
  the lead's worktree.
- **Grant cross-folder edits narrowly.** They tend to appear at the end, when
  CI runs another folder's tests. Grant one only when no other lead holds those
  files, and say it is one-off.
- **After any lead restarts, re-check the open PRs for overlap.** A restarted
  lead in the pilot edited a plan file beyond what was approved.
- **Review every PR you recommend** (operator, 2026-10-20: "confirm you have been
  doing code review on all PRs?", then "do it"). Once a PR's CI is green, start
  a fresh-context `odc-reviewer` on it, routed by the table above, in its own
  review worktree with the PR's diff at the root as `REVIEW.diff`. For a PR that
  touches either verifier, the review worktree is sparse: only `contracts/`,
  that verifier, `docs/charter.md` and `.claude/`, so the reviewer never sees
  `services/ledger/`, the other verifier, or (for the TS one)
  `tools/fixtures-gen/` and `tools/rehearsal/`. For the TS verifier, run
  `pnpm install` before narrowing so `node_modules` exists, and keep
  `.github/`, because the eslint config imports `.github/scripts/`. Send each
  finding to the lead that owns the PR, and review the fix again. A PR the
  orchestrator wrote itself needs a reviewer that did not write it either.
  **This covers every PR the orchestrator will recommend for merging,** not
  only lead PRs: one from Codex or another session that lands during the run
  is reviewed the same way (operator, 2026-10-20; #399 and #403–#406 were
  reviewed only because the operator asked).
- **Re-check a PR after `master` is merged into it.** Whoever merges `master`
  in (the orchestrator, or the lead that owns the PR) runs the unit's tests,
  lint, typecheck and `pnpm -s format:check` on the merged result before
  pushing. What review the merged head then needs is set in "Merging". In the
  2026-10-20 run, merging `master` into an approved PR broke three tests from a
  PR merged an hour earlier.
- **When the leads report,** check their PRs do not collide — settle a clash
  between two leads by message — and tell the operator which PRs are ready to
  merge, in what order, with each review's verdict. Merge them per
  "Merging"; a PR in the operator's exception list waits for the operator.

Diff size: `apps/pulse*` is exempt from the `diff-size.sh` ceiling (the script
lists every exemption), so a pulse feature can arrive as large PRs.

**Where these rules came from.** The first pilot (2026-10-09): two pulse leads
shipped open sign-up and two screen bugs in about two hours. The rules on
tickets, answers in the brief, the go channel, silence, pending cards, checking
`gh pr list`, one-off edits, restarts and `launch.json` are what it taught.

## After the fan-out

You own reconciliation. Read every report; resolve contradictions between them
yourself rather than forwarding them; run `pnpm -s format:check` over the merged
result; and record what landed per `memory/INDEX.md` — **at merge time on
master**, never on the feature branch.
