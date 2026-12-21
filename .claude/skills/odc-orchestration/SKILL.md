---
name: odc-orchestration
description: Select the ODC primary model, enforce independent review and merge gates, and coordinate optional delegated work. Use for routing, delegation, leads, review setup and merging.
---

# ODC development

## Single-agent first

Choose **one primary agent per ticket**. The primary owns the plan, edits,
tests, documentation, self-check, PR and fixes. Keep routine decisions,
lookups and test runs in that session. Run independent commands in parallel
when safe. A multi-step task alone needs no coordinator.

In the rules below, **orchestrator** means the session responsible for
the run. Normally that is the primary. It follows its engine’s review and
merge procedure even when it authored the change. It can never serve as
its own independent reviewer. Explicit leads and sandboxed delegates retain
their limits on commits, reviews and merges.

1. Start with the operator’s goal and the applicable repo instructions.
   Load only relevant workstream context. Honor mandatory full reads and
   verifier isolation. Recover any truncated required material.
2. Use one small branch per ticket under `odc-pipeline`. Check the diff
   against acceptance criteria, tests and docs. Report failures, skips,
   counts and exit status. Keep verbose logs local and free of secrets.
3. Commit, push and open the PR. After green CI, start the required fresh
   reviews under “Merging”. Where revisions are likely, code review can
   precede browser review. Group related fixes, rerun checks and repeat
   review on the new head. Merge only through the gate below. Audits are
   separate and require operator direction.

## Dispatch by role

### Routing table

Choose among three models by responsibility. **No allocation target applies.**
Check `model-usage --once` before dispatch and at
long-run checkpoints for availability and handoff only.

- **Antigravity Neon** — routine features, fixes, refactors and their tests
  (`odc-implementer`), mockups (`odc-design`) and live-page diagnosis.
- **Claude Opus** — delegated mechanical work such as inventories, renames,
  formatting or test runs (`odc-navigator`), contract and ADR drafting
  (`odc-architect`), isolated verifier builds and fixes
  (`odc-verifier-builder`), and fresh phase-gate audits
  (`odc-security-auditor`).
- **Codex Astra** — architecture, cross-service and phase planning,
  conflicting guidance and sensitive decisions (`odc-architect`), plus
  ambiguous or sensitive implementation where errors could be silent
  (`odc-implementer`). For an additional independent review of UI or
  complex work use `codex review` per [codex.md](codex.md).

Use an existing eligible session. Route a decision outside its role to
the designated specialist with the goal, options and constraints. For
ambiguous internal design use a fresh Astra architect and request a short
rationale. Opus drafts any required ADR from the decision. If routine
implementation is unavailable, report it and use the available Codex or
Claude implementation route. Preserve reserved roles and use only the
review fallbacks under “Merging”. Claude retains Opus `odc-navigator` for
merge mechanics and memory. Codex follows its checklist below.

Operator decisions, isolation and reserved roles take precedence. A
routine refactor preserves behavior and fails visibly if wrong. Escalate
uncertainty around auth, privacy, hashing, grants or event semantics before
editing. Keep verifier work within its isolated role, including design
questions that would require verifier source. Raise an ambiguous contract
as a specification bug. Never pass implementation details across isolation
boundaries.

## Operator decisions

The operator owns direction, user-facing behavior, critical functionality
(including voting, privacy, hashing, contracts and charter rules), conflicting
goals, protected merges, audits, deployments, spending and anything reserved
by an ADR or memory. Stop and flag charter conflicts. Check the applicable
charter, plan, workstream entry, ticket and ADRs before asking. Follow
settled decisions and cite them. Decide ordinary implementation details
within the agreed scope.

### How every question is asked

Ask one short, plain question per popup (`AskUserQuestion`), stating what
is settled and where. Offer two or three options with consequences, the
recommended one first and marked “(Recommended)”. Wait for a clear answer.
If unclear, ask again. Keep unrelated authorized work moving.

## Optional coordination

Use a separate coordinator only for genuinely independent work that
benefits from parallel ownership. Opus coordinates in Claude, or use the
active Codex or Antigravity orchestrator under the handoff rules. For
a stalled task, isolate the unresolved problem before seeking a second
perspective. Required independent roles always apply.

- For delegated work read [delegation.md](delegation.md) and the relevant
  [Codex](codex.md) or [Antigravity](antigravity.md) instructions.
- Before offering, starting or acting as a lead read [leads.md](leads.md).
- At 90% usage follow [handoff.md](handoff.md). Transfer the goal, branch,
  head, checks, open questions and next action without inheriting author
  history into a review.

### Keep session titles current

Use the ticket and branch in the title. Rename only app- or session-set
titles in a watched session. In Claude use
`mcp__ccd_session_mgmt__set_session_title` with `self`. Subagents cannot
rename themselves. Begin Codex prompts with
`Title: <ticket or step> <a few words> (<branch>)`.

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

Changing models never restores independence. A fresh reviewer must not
inherit the author’s conversation.

## Review and release

Use a fresh Opus `odc-reviewer` when Claude runs the work. Codex and
Antigravity follow their required reviewer routes under “Merging”.
A UI PR also requires a separate fresh browser review. Neither self-checks
nor optional second opinions replace either gate.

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
  head and serve it (Pulse: the 5173/8080 `launch.json` stack), give the
  reviewer the URL, run UI reviews one at a time, and return to `master` after;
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
