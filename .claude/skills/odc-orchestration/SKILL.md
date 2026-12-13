---
name: odc-orchestration
description: >-
  How the orchestrator works for the operator in the ODC monorepo — which questions go to the operator and how they are asked, working toward a stated goal, wrapping up at 90% usage and handing off to Codex — and how to dispatch work — which model runs which task (about half to Codex, the rest to Opus or Sonnet, adjusted by usage), how to write a subagent brief that works, how to run agents in parallel without corrupting one working tree, and how to run lead sessions that each own one feature and run their own implementers. Use this skill whenever delegating, starting or acting as a lead, spawning a subagent, planning a multi-step task, choosing between Codex, Opus and Sonnet, or deciding whether to do something yourself. Use /lead to enter the feature-lead workflow.
---

# ODC Orchestration

Read [the routing table](#routing-table) before dispatching. Apply
[Merging](#merging) to every PR this run recommends. Open the relevant procedure:

- [Review setup](review-setup.md) for every PR you recommend, verifier sparsity,
  and required Codex review.
- [Delegate CLIs](delegate-clis.md) for Codex, Antigravity and second reviews.
- [Run management](run-management.md) for the task list, session titles, merge
  checkpoints, usage limits and Codex takeover.
- [Leads](leads.md) for a broad initiative with independent features in separate
  folders, or when acting on a lead brief.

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
`memory/pulse.md` and the epic or issue. For Poll Agent:
`memory/poll-agent.md` and its design backlog. For ADRs, see `docs/decisions/`. If one of
them answers the question, follow it and name it in the report; do not ask the
operator to decide it again. Everything else — how to build it, which model,
how to split PRs, names, test shape — the orchestrator decides and reports.

### Run automated loops toward a stated goal

What the operator wants from orchestration (2026-11-07): automated loops,
including critical reviews, and independent subagents that make ambiguous
design choices where appropriate. Overarching goals, and decisions on
user-facing features and critical functionality, still go to the operator.

**The loop,** for each unit of work: build → commit, push, open the PR → CI
green → the orchestrator starts [fresh-context reviews](review-setup.md) (see
[the lead’s remit](leads.md#what-a-lead-does-in-order)) → the owner fixes → review again until approved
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

## How every question is asked

This covers every question that reaches the operator, from any session: the
orchestrator, a lead, or a subagent's report passed up. All rules below apply
to [`/poll`](../poll/SKILL.md) with the two exceptions stated in the bullets
(operator, 2026-12-12: "Keep /poll's rule").

- **One question per popup** (`AskUserQuestion`), one at a time; wait for the
  answer before asking the next (operator, 2026-10-21). `AskUserQuestion`
  depends on the operator's installation and may be missing. If the host has
  no native popup, `/poll` may ask one compact numbered question in chat.
- **Short and plain.** One or two sentences of context, then the question.
  Plain words, no jargon, no analogies. Define a term before using it. Name a
  file or PR only when the answer depends on it.
- **Two or three options,** the recommended one first and marked
  "(Recommended)". Each option says in one line what happens if it is picked.
  `/poll` may use two to four options.
- **Say what is already decided,** and where, so the question covers only the
  open part.
- If an answer is unclear or does not arrive, say so and ask again. Never
  guess.

## The standing instruction

The operator's rule, verbatim:

> **"using opus as an orchestrator and for complex implementation, and sonnet
> for routine exploration and simple implementation."**

One exception (operator, 2026-11-07): when Claude usage is running out and
Codex has more left, Codex may take over as orchestrator ([Run management](run-management.md#hand-off-to-codex-as-the-next-orchestrator)).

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

Where these conflict with the first instruction, the later ones win: Codex
takes about half of delegated implementation and lookups, except the merge
checklist, which stays with `odc-navigator`; `contracts/` work
and ADRs, which stay with Opus `odc-architect`, and either verifier, which
stays with `odc-verifier-builder`.

This skill is the single source of truth for what that means in practice. The
root `CLAUDE.md` points here; `.claude/agents/*.md` carry
the same routing baked into each role's `model:` field. If any of the three
disagree, **this file wins and the other two get fixed in the same PR.** On
branches, PRs and merging, `odc-pipeline` is the source; this file follows it.

## Routing table

The "~half" rows split about 50/50 between Codex and Claude, shifted by
usage (operator, 2026-11-14; see "The standing instruction"). Wherever a row
names Codex, Antigravity (`agy`, Neon) may take the unit instead (operator,
2026-12-06, reinstated 2026-12-12; see
[Delegate CLIs](delegate-clis.md#use-antigravity-as-a-third-delegate)).

| Work                                                           | Model                            | Agent                                                                      |
| -------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------- |
| Orchestrating a multi-agent task; deciding what to dispatch    | **Opus**                         | (you)                                                                      |
| Architecture, cross-service planning, phase planning           | **Opus**                         | `odc-architect`                                                            |
| Drafting or editing anything in `contracts/`; writing an ADR   | **Opus**                         | `odc-architect`                                                            |
| Complex implementation outside `contracts/` (service, feature) | **Codex** ~half / Opus           | `codex exec` / `odc-implementer`                                           |
| Building either verifier (contracts-only, fresh context)       | **Opus**                         | `odc-verifier-builder`                                                     |
| Pre-merge review (fresh context)                               | **Opus**                         | `odc-reviewer`                                                             |
| Pre-merge review when Codex orchestrates ("Merging")           | **Codex**                        | fresh `codex exec`                                                         |
| UI and design review of a UI PR (fresh context)                | **Opus**                         | `odc-ui-reviewer`                                                          |
| Second, independent review of a UI or complex PR               | **Codex**                        | `codex review`                                                             |
| Phase-gate security audit (fresh context)                      | **Opus**                         | `odc-security-auditor`                                                     |
| Resolving a contradiction between two documents                | **Opus**                         | (orchestrator judgement)                                                   |
| Exploration, inventory, "where does X live"                    | **Codex** ~half / Sonnet         | `codex exec` / `odc-navigator`                                             |
| Verifying cited facts: does this path/commit/PR/line resolve?  | **Codex** ~half / Sonnet         | `codex exec` / `odc-navigator`                                             |
| Renames, mechanical find-and-replace, formatting               | **Codex** ~half / Sonnet         | `codex exec` / `odc-navigator`                                             |
| Writing tests for delegated implementation                     | **Codex** ~half / Opus or Sonnet | `codex exec` / `odc-implementer`                                           |
| Running tests or guards and reporting the output               | **Codex** ~half / Sonnet         | `codex exec` / `odc-navigator`                                             |
| Simple implementation: a one-behaviour fix with a clear spec   | **Codex** ~half / Sonnet         | `codex exec` / `odc-navigator`                                             |
| Merge mechanics and the merge checklist, memory included       | **Sonnet** (Claude orchestrator) | `odc-navigator`                                                            |
| Taking over as orchestrator when Claude usage runs out         | **Codex**                        | ([hand-off](run-management.md#hand-off-to-codex-as-the-next-orchestrator)) |

**Choose Opus or Sonnet for Claude’s share and when Codex cannot do the step.** Simple means: the
change is fully specified before it starts, touches one file or one
obvious set, and being wrong is _visible_ — a test fails, a build breaks.
Complex means anything where being wrong is _silent_: hashing, event schemas,
storage grants, privacy boundaries, anything a charter rule touches.
**When the Claude route is not obvious, route Opus.**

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
   workstream entry, then the two or three documents the task actually needs
   per [the context protocol](../../../CLAUDE.md#context-protocol-read-this-order-every-session).
   Use only the verifier’s allowed reading list for an isolated verifier build.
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
- **Fresh-context review.** Follow the independence and inputs in
  [odc-code-review](../odc-code-review/SKILL.md#procedure).
- **Fresh-context audit.** `odc-security-auditor` must never be the context that
  designed or implemented the area, nor the one that wrote the previous audit.

"Both are Opus" is not independence. Two Opus contexts that saw the same thing
are one context. Conversely a Sonnet dispatch does **not** earn an exemption
from isolation because it is cheap — an isolated build is an Opus job
(`odc-verifier-builder`) regardless.

## Merging

The orchestrator merges a PR once it is properly reviewed (operator,
2026-11-07). **The operator merges** — the orchestrator reports it ready — any
PR whose diff touches one of these (operator, 2026-11-07):

- `contracts/`, `docs/charter.md`, `services/verifier/`, `tools/verifier-ts/`;
- the merge and review rules: `.claude/skills/odc-orchestration/`,
  `.claude/skills/odc-pipeline/`, `.claude/skills/odc-code-review/`,
  `.claude/skills/lead/`, `.claude/agents/odc-reviewer.md`,
  `.claude/agents/odc-ui-reviewer.md`, `.claude/agents/odc-navigator.md`, and
  root `CLAUDE.md`;
- CI and guards: `.github/` and `lefthook.yml`.

Check it with one command, which prints nothing when the orchestrator may merge:
`gh pr diff <N> --name-only | grep -E '^(contracts/|docs/charter\.md$|services/verifier/|tools/verifier-ts/|\.claude/skills/(odc-(orchestration|pipeline|code-review)|lead)/|\.claude/agents/odc-(ui-reviewer|reviewer|navigator)\.md$|CLAUDE\.md$|\.github/|lefthook\.yml$)'`

**Properly reviewed** means all of these:

- a fresh-context `odc-reviewer` verdict of APPROVE or APPROVE WITH NITS that
  names the sha it reviewed, and that sha is the PR's current head. Any later
  commit needs a fresh `odc-reviewer` on the new head. When the only new commit
  is a `master` merge whose conflict resolution changed no code or tests, a
  short review of `git diff <approved-sha> <head>` is enough;
- for a **UI PR** — one that touches `apps/pulse-web/**`, `services/web/**`,
  `docs/mockups/**`, or user-visible strings in `apps/pulse/**` — also an
  APPROVE or APPROVE WITH NITS from a fresh `odc-ui-reviewer` (a senior UI and
  design reviewer that checks the screens in the real browser) on the same
  sha. Start it in a review worktree at the PR head, like `odc-reviewer`, and
  tell it the worktree's absolute path. First put the main checkout at the PR
  head and serve it on the one 5173/8080 stack (committed `launch.json`
  entries); run UI reviews one at a time, and return the stack to `master`
  afterwards;
- PRs touching `apps/poll-agent-web/` need the same fresh browser review; for
  Poll Agent PRs, the orchestrator names the review stack's ports in the brief.
- every CI check green;
- no blocking or should-fix finding left open, and no open operator question
  on it. Nits may stay if the report lists them.

GitHub does not enforce any of this: the `protect-master` ruleset requires no
approving reviews, only green checks and an up-to-date branch. The rule above is
the gate.

Use the same gate when Codex orchestrates (operator, 2026-11-08). Follow
[Review setup](review-setup.md) to prepare required reviews, including the
Claude browser review for UI PRs.

Follow the [merge checklist](../odc-pipeline/SKILL.md#merge-checklist-owned-by-odc-navigator-on-master)
and the [stack rules](../odc-pipeline/SKILL.md#branch-rules). After each merge,
[update the local hand-off](run-management.md#keep-the-hand-off-note-current-at-each-merge)
and report what merged in one line per PR.

## After the fan-out

You own reconciliation. Read every report; resolve contradictions between them
yourself rather than forwarding them; run `pnpm -s format:check` over the merged
result; and record what landed per `memory/INDEX.md` — **at merge time on
master**, never on the feature branch.
