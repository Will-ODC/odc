---
name: odc-pipeline
description: CI/CD, git hooks, and branch discipline for the ODC monorepo. Use this skill whenever setting up or modifying CI, creating branches or PRs, configuring hooks, preparing a merge, or when the user mentions pipelines, CI, deployment, merging, or automation. Also consult before the first commit of any new service.
---

# ODC Pipeline & Branch Discipline

Free, simple equivalents of the commercial tools: GitHub Actions replaces
Buildkite; a scripted fresh-context review (`.claude/agents/odc-reviewer.md`, rules in root `REVIEW.md`)
replaces CodeRabbit; lefthook provides local hooks.

## CI (GitHub Actions)

The required `format / lint / typecheck` job starts on every PR. Formatting,
shared-script lint and guard regression tests always run. Package checks use
`.github/scripts/select-tests.mjs`:

- Documentation-only changes skip package runtime suites; Markdown fixtures
  inside source/test directories remain runtime inputs.
- Changed packages select themselves and their transitive dependents through
  Turbo. Either Pulse app therefore selects `tests/pulse-integration/` too.
- Selection is declared workspace dependencies plus the `groups` in the
  selector: `core` (all of `services/` and `tools/`) and `pulse` (both Pulse
  apps). A test that reads another package's files needs a group or a declared
  dependency; `select-tests.integration.test.mjs` scans for such reads and fails.
- Core changes keep the ledger/verifier/conformance seam together. Contracts,
  shared configuration, lockfiles, unknown paths or failed change discovery
  select the full suite.
- The weekly schedule and manual `repo` workflow dispatch run the full suite.
  Every run reports its selection. The `pulse-images` check also starts on every
  PR, skipping builds/scans when no image input changed; its weekly/manual
  runs always build and scan.

For the selected packages, the `checks` job (`format / lint / typecheck` in
`repo.yml`) runs lint, typecheck and tests, with builds supplied by Turbo
dependencies. CI provisions PostgreSQL for Pulse and the ledger; API tests and
golden vectors run inside the selected test suites.

Additional repository checks:

- `guard`, in its own `contracts-guard` workflow — fails if any diff touches
  `contracts/` without a version bump and a `CONTRACTS-CHANGE.md` entry; once
  the `contracts-v1` tag exists, fails on ANY change to `contracts/hashing.md` and on changes to existing
  golden values under ADR-0008's per-file rules.
- `diff-size`, `memory-index` and `guard-tests` run from `repo.yml`.
- Core/full runs check ledger exports through both independent verifiers,
  anchor precedence and the rehearsal's tamper cases. The fixture manifest is
  checked on every PR (with the base branch's script) and on core/full runs.

Merges to `master` require: green CI + one review + linear history. The
orchestrator merges once a PR is properly reviewed; a PR on the operator-merges
list needs the operator's approval of that merge (operator, 2026-11-07;
2026-12-14). The definition and the
list live in `odc-orchestration`, "Merging".
No direct pushes to `master`, no exceptions, including the operator.

## Local hooks (lefthook)

- pre-commit: format + lint on staged files only (must run < 5s)
- pre-push: tests of changed packages and their dependents
  (`TURBO_SCM_BASE=master pnpm turbo run test --affected`)
- Never hook anything slower; slow hooks get bypassed and then trusted falsely.

## Reproduce the guards locally before pushing

The CI guards are plain scripts — run the ones your diff touches **before** you
push, so a PR lands green on the first try instead of round-tripping through red
CI. This is the standing loop for every branch:

- `pnpm -s format:check` — prettier. Markdown is checked (docs, memory, skills);
  `contracts/` is excluded (`.prettierignore`). Fix with
  `pnpm exec prettier --write` (the repo's pinned prettier, not a global one) and
  eyeball the diff (it is usually just `*em*` → `_em_`).
- `BASE=origin/master HEAD=HEAD bash .github/scripts/diff-size.sh` — the scripts
  are the source of truth for the ceiling and the exemptions.
- Touching `contracts/**`:
  `BASE=origin/master HEAD=HEAD bash .github/scripts/contracts-guard.sh` (needs the touched
  spec's `Version:` bumped **and** a `CONTRACTS-CHANGE.md` entry). If fixtures
  changed, regenerate them and run `.github/scripts/fixtures-manifest.sh`. Note
  the guards diff `origin/master...HEAD`, so **commit first**, then run them.
- The changed unit's own tests (`go test ./...`, `pnpm --filter <pkg> test`, etc.).
- Import-boundary changes: `pnpm test:boundaries`. The root and package lint
  commands are also required CI enforcement. Turbo does not cache lint: import
  resolution depends on shared configs, workspace metadata and symlinks outside
  a package. See [the boundary policy](../odc-service-boundaries/SKILL.md)
  and [ADR-0042](../../../docs/decisions/0042-import-boundary-enforcement.md)
  for the rule's exact limits.
- Test-selection changes: `node --test .github/scripts/select-tests.test.mjs`
  and `node --test .github/scripts/select-tests.integration.test.mjs` after
  installing dependencies. The latter checks the real workspace dependency
  graph; new packages or dependency changes must preserve the relevant seams.

**Fresh-clone caveat (Claude Code on the web).** lefthook's hooks are NOT
installed until `pnpm install` runs, so the pre-commit format/lint hook may not
fire on the first commits of a new session — run `format:check` by hand rather
than trusting the hook to catch it. Once `pnpm install` has run, the hooks are
live for the rest of the session.

## Why small branches (the point of all of this)

Small branches simulate a ticket/Jira pipeline for AI development: each branch
is one ticket-sized unit that a single agent session can produce, a fresh
session can review, and CI can test — independently and in parallel. Big
branches break every stage of that loop: they exceed one session's reliable
context, reviews degrade into skims, and failures stop isolating. The branch
IS the ticket.

## Ticket-shaped workflow

1. **The architect (`odc-architect`) cuts issues** from the plan: each issue = one behavior, with
   3–5 acceptance bullets (the ticket shape is the `create-issue` skill). If it
   can't be described that tightly, split it. Dependent issues are planned as
   an ordered stack up front.
2. **One issue = one branch = one PR = one session**, on the model
   `odc-orchestration` routes it to. The issue text is the session's prompt.
3. **The ticket number is the one handle for the work** — the operator and
   every agent say "#301" and mean the same thing everywhere:
   - **Branch:** `<area>/<issue>-<short>`, the GitHub issue number, never a
     running count (`ledger/14-insert-only-guard`, `pulse/301-conversation-page`).
     Pulse once used `pulse/<n>` as a counter, which is how `pulse/38-vote-card`
     came to mean #299.
   - **PR:** the title or first line names the ticket, and the body says
     `Closes #N` (or `Part of #N` for one slice of a larger ticket).
   - **Commits:** the message references the ticket.
   - **No ticket, no branch** — cut one first. Memory-only and docs-only
     housekeeping may go without, but still name the ticket they record.
   - **Planned steps get no ticket** (what gets an issue: `create-issue`,
     "What gets an issue"). A step already written down in `memory/` or an ADR —
     say, the routes ADR-0037 plans — is built without an issue. Its branch
     is `<area>/<short>`, named for the work (`pulse/poll-creation-routes`);
     its PR and commits name that step and where it is written
     (`ADR-0037 creation routes`) instead of `Closes #N`. That name is its
     handle.
4. **Review in a fresh context** per `odc-reviewer` (`.claude/agents/odc-reviewer.md`); **CI green** per this
   skill; **squash-merge** so master reads as one commit per ticket (or
   planned step), message referencing it.
5. Board columns = pipeline stages: Backlog → In progress (branch open) →
   Review (PR open) → Done (merged). GitHub Projects, nothing fancier.
6. WIP limit: one active branch per service — an agent should never
   conflict with its own unmerged work.

## Branch rules

- One branch = one reviewable idea. Target diff < 400 lines (WARN); hard ceiling
  1000 (FAIL). `.github/scripts/diff-size.sh` is the one home for the live
  thresholds and the exempt paths.
  Bigger? Split it.
- **Prefer one branch off `master` at a time.** Merge, then branch the next.
  Independent work has no reason to stack, and every stacked level costs a
  rebase once the level below it merges.
- **Stack only when the work genuinely depends on work that is not merged yet,
  and keep it shallow — two or three deep.** The real cost is review, not the
  merge: until the base lands, the child's diff carries the base's changes too,
  and `odc-reviewer`'s fresh-context rule gets harder to honour the deeper
  you go. Five deep (the `#128`-`#135` pulse stack) was too deep.
- **Capture the base's tip sha before you merge it** — `git rev-parse <base>`.
  The merge takes the branch and the sha with it, and the sha is exactly what
  the rebase below needs.
- **Never merge with `--delete-branch` while a child PR still targets that
  branch.** GitHub is meant to retarget the child onto the base's own base, and
  usually does — but deleting the branch races that and **auto-closes** the
  child instead. It cannot then be reopened if its head was ever force-pushed:
  GitHub answers `state cannot be changed`, saying the branch was force-pushed
  or recreated. Let every child retarget to `master` first, confirm it, then
  delete the branch by hand.
- **After the base merges, rebase the child — do not merge the conflict away.**
  Retargeting moves the child's base pointer; it does not move its commits. The
  child still carries the base's original commits while `master` has one
  squashed commit of the same changes, so git sees them twice and the PR goes
  CONFLICTING. That is not a real conflict. Replay only the child's own work:
  `git rebase --onto origin/master <old-base-tip-sha> <child-branch>`.
  Then verify before pushing: `git diff --name-status origin/master..HEAD` must
  list the child's files and nothing else. Resolving it as a normal conflict
  re-applies the base's changes on top of themselves.
- Force-push only with `--force-with-lease`, never `--force`.

  > **Why this is a discipline and not a ban.** These rules replace a blanket
  > "do not stack PRs in this repo", which was generalized from a single
  > 2026-07-25 incident: PR #11 was stacked on #10, #10 squash-merged first, and
  > #11 was then merged into its dead base — reporting "merged" while delivering
  > nothing. That failure was merging a child into a base nobody re-checked,
  > which the rules above catch directly. The ban was then contradicted in
  > practice twice in two days (the pulse story-UI stack, and `#136`/`#137`),
  > because dependent work has to wait on review latency otherwise. Do not
  > re-derive the ban from that incident.

- Branch names: `<area>/<issue>-<short-description>`, the issue number as in
  "The ticket number is the one handle" above (e.g. `ledger/14-insert-only-guard`,
  `pulse/301-conversation-page`); a planned step with no ticket uses
  `<area>/<short-description>` (see "Planned steps get no ticket").
- Commits: imperative subject ≤ 72 chars; body says WHY, not what, and names
  the ticket.
- PR description: what changed, how it was tested, which contract version
  it targets. A reviewer should need nothing else to start. (The PR template
  in `.github/` mirrors these three fields.)

## Merge checklist (owned by odc-navigator, on master)

1. CI green, all required stages.
2. Review verdict recorded (APPROVE or APPROVE WITH NITS, per `odc-reviewer`)
   on the head commit being merged, plus the `odc-ui-reviewer` verdict for a UI
   PR (`odc-orchestration`, "Merging"), and, for a PR on that section's
   operator-merges list, the operator's approval of this merge.
3. Squash-merge with `gh pr merge <N> --squash --match-head-commit <approved
sha>`; message references the issue.
4. Update the **workstream's** memory entry (done / next / blockers):
   `memory/STATE.md` for the ODC core, `memory/pulse.md` for pulse — see
   `memory/INDEX.md`. This happens HERE, on master at merge time, never on
   feature branches (parallel agents would conflict). If the change started a
   workstream `memory/INDEX.md` does not list, add the row in the same PR.
5. Move the board card to Done.
