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
- **What the operator owns** — approving merges of the PRs listed in "Merging", audits, deploys, spending, a charter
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
see "What a lead never does" in `leads.md`) → the owner fixes → review again until approved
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
2026-11-07). A PR touching one of these paths also needs **the operator's
approval of that merge** (operator, 2026-12-14; before, the operator merged
them): report it ready with its head sha. For Claude, the merge-guard hook
turns the merge command into a permission prompt naming the PR and its files,
and the operator's answer there is the approval. Codex and Antigravity get no
prompt: they merge only on the operator's approval of that PR and sha in the
conversation. `contracts/` and the verifiers left this list (2026-12-14);
`contracts-guard`, `odc-architect` and verifier isolation still guard them.

- `docs/charter.md`;
- the merge and review rules: the `odc-orchestration`, `odc-pipeline` and
  `lead` skills, the `odc-reviewer`, `odc-ui-reviewer` and `odc-navigator`
  agents, and root `CLAUDE.md` and `REVIEW.md`;
- CI and guards: `.github/`, `lefthook.yml`, `.claude/settings.json`,
  `.claude/hooks/` and the `odc-verifier-builder` agent.

Check it with one command, which prints nothing when the orchestrator may merge
without asking:
`gh pr diff <N> --name-only | grep -E '^(docs/charter\.md$|\.claude/skills/(odc-(orchestration|pipeline)|lead)/|\.claude/agents/odc-(ui-reviewer|reviewer|navigator)\.md$|CLAUDE\.md$|REVIEW\.md$|\.github/|lefthook\.yml$|\.claude/(settings\.json$|hooks/|agents/odc-verifier-builder\.md$))'`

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

GitHub enforces none of this (`protect-master` requires only green checks and an
up-to-date branch); the rule above is the gate.

**The same gate whoever orchestrates** (operator, 2026-11-08). When Codex is
the orchestrator it may merge too, on the same list and the same gate. It meets
the `odc-reviewer` requirement with an independent reviewer: a separate, fresh
Codex process that did not write or orchestrate the change. To start one:

1. Make a review worktree at the PR head and run
   `pnpm install --frozen-lockfile` in it (the Codex sandbox has no network).
   For a PR that touches either verifier, make the worktree sparse exactly as
   "Review every PR you recommend" in `leads.md` describes; never give the reviewer a full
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
--once`, see "Wrap up at 90% usage" in `handoff.md`), Antigravity either runs a fresh
`codex exec` reviewer by exactly the Codex-orchestrator steps above, or leaves the PR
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

### Delegates and hand-off

Read the sibling file you need before acting: [codex.md](codex.md) to delegate
to Codex, [antigravity.md](antigravity.md) to delegate to Antigravity, and
[handoff.md](handoff.md) to wrap up at 90% usage (check usage at each checkpoint
of a long run) and hand off to Codex or Antigravity as the next orchestrator.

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
Codex as the next orchestrator" in `handoff.md`).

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
at 90% usage" in `handoff.md`) shows the live 5-hour and weekly quota left for Claude, Codex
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
  can also run `odc-ui-reviewer` with browser access under "Merging". See
  `codex.md`.
- **Antigravity** (Gemini, `agy`). Orchestrating a session opened in
  Antigravity; real-browser UI checks and the `odc-ui-reviewer` role through
  its built-in browser subagent in an Antigravity session (not headless
  `agy -p --sandbox`); visual mockups (`odc-design`); quick
  diagnosis of a live page. See `antigravity.md`.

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
| Taking over as orchestrator when Claude usage runs out         | **Codex** / Antigravity (most quota)   | (hand-off — see `handoff.md`)    |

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

## Leads

Lead sessions (one level between the orchestrator and the implementers) are
in [leads.md](leads.md). Read it before offering, starting or acting as a lead.

## After the fan-out

You own reconciliation. Read every report; resolve contradictions between them
yourself rather than forwarding them; run `pnpm -s format:check` over the merged
result; and record what landed per `memory/INDEX.md` — **at merge time on
master**, never on the feature branch.
