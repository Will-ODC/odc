---
name: odc-pipeline
description: >-
  Handles ODC branches, PR flow, CI, Git hooks and merge mechanics. Use when setting up or modifying CI, creating branches or PRs, configuring hooks, preparing a merge, or when the user mentions pipelines, CI, deployment, merging or automation. Also use for “why is CI red,” “rebase the stack,” and before the first commit of a new service.
---

# ODC Pipeline & Branch Discipline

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

For selected packages, `checks` runs lint, typecheck and tests through
`.github/scripts/select-tests.mjs`. Turbo supplies build dependencies; CI
provisions PostgreSQL for Pulse and ledger. API and golden-vector checks run
through the selected test suites and the dedicated core checks below.

Additional repository checks:

- `guard` in the `contracts-guard` workflow enforces the
  [contracts change](../odc-contracts/SKILL.md#changing-contracts) and
  [freeze rules](../odc-contracts/genesis-rehearsal.md).
- `diff-size`, `memory-index`, and `guard-tests` run from `repo.yml`.
- Core/full runs check ledger exports through both independent verifiers,
  anchor precedence and the rehearsal’s tamper cases. The fixture manifest
  runs on every PR against the base script, and on core/full runs.

Keep `master` linear. Use [Merging](../odc-orchestration/SKILL.md#merging)
for the CI and review gate and who can merge.
No direct pushes to `master`, no exceptions, including the operator.

## Local hooks (lefthook)

- pre-commit: format + lint on staged files only (must run < 5s)
- pre-push: tests of changed packages and their dependents via
  `TURBO_SCM_BASE=master pnpm turbo run test --affected`
- Never hook anything slower; slow hooks get bypassed and then trusted falsely.

## Reproduce the guards locally before pushing

Run the [local guard commands](local-guards.md) for the diff, including
formatting and the changed unit’s tests.

## Ticket-shaped workflow

1. **The architect (`odc-architect`) cuts issues** from the plan. Each issue
   covers one behavior with 3–5 acceptance bullets. If it can't be described
   that tightly, split it. Use
   [create-issue](../create-issue/SKILL.md) for scope and acceptance criteria.
   Plan dependent issues as an ordered stack up front.
2. **One issue = one branch = one PR = one session**, on the model
   `odc-orchestration` routes it to. The issue text is the session's prompt.
3. **The ticket number is the one handle for the work** — the operator and
   every agent say "#301" and mean the same thing everywhere:
   - **Branch:** `<area>/<issue>-<short>`, the GitHub issue number, never a
     running count (`ledger/14-insert-only-guard`, `pulse/301-conversation-page`).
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
4. Follow the [merge checklist](#merge-checklist-owned-by-odc-navigator-on-master).
5. Board columns = pipeline stages: Backlog → In progress (branch open) →
   Review (PR open) → Done (merged). GitHub Projects, nothing fancier.
6. WIP limit: one active branch per service — an agent should never
   conflict with its own unmerged work. See the [lead delivery exception](../odc-orchestration/leads.md#what-a-lead-does-in-order).

## Branch rules

- One branch = one reviewable idea. Target diff < 400 lines (WARN); hard ceiling
  1000 (FAIL). `.github/scripts/diff-size.sh` is the one home for the live
  thresholds and the exempt paths, including `apps/pulse/` and
  `apps/pulse-web/`. Bigger? Split it.
- **Prefer one branch off `master` at a time.** Merge, then branch the next.
  Independent work has no reason to stack, and every stacked level costs a
  rebase once the level below it merges.
- **Stack only when the work genuinely depends on work that is not merged yet,
  and keep it shallow — two or three deep.** The real cost is review, not the
  merge: until the base lands, the child's diff carries the base's changes too,
  and `odc-code-review`'s fresh-context rule gets harder to honour the deeper
  you go.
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

- Commits: imperative subject ≤ 72 chars; body says WHY, not what, and names
  the ticket.
- PR description: what changed, how it was tested, which contract version
  it targets. A reviewer should need nothing else to start. (The PR template
  in `.github/` mirrors these three fields.)

## Merge checklist (owned by odc-navigator, on master)

1. Verify [the merge gate](../odc-orchestration/SKILL.md#merging), including
   green CI, recorded verdicts for the current head, and who may merge.
2. Squash-merge with `gh pr merge <N> --squash --match-head-commit <approved-sha>`.
   Reference the issue or planned step in the message.
3. Update the workstream’s memory entry (done / next / blockers) on master at
   merge time, per the
   [context protocol](../../../CLAUDE.md#context-protocol-read-this-order-every-session)
   and [memory index](../../../memory/INDEX.md#where-new-information-goes--decide-this-before-you-write-it-down).
   For a new workstream, add its index row in the same PR.
4. Move the board card to Done.
