# Delegation

Part of `odc-orchestration`. Keep sequential work with the primary. Delegate
only a bounded, independent result, a required role or a specific blocker.
Keep the goal in the operator’s words and check each report against it.

## Writing a brief that actually works

Start with the goal, ticket or planned step, and branch. Include five items.

1. Owned paths and paths off limits, including concurrent work.
2. Git limits. Unless assigned merge mechanics, subagents must not commit,
   push, check out, stash or reset. Leave edits for the primary or lead.
3. Required reading. Follow `memory/INDEX.md` and the relevant workstream
   for ordinary tasks. Verifier work uses only its isolated allowlist.
4. Acceptance criteria, tests and guards.
5. Return the ticket, PR, changes and rationale, checks, unresolved
   findings and any operator decision needed.

## Parallel agents in one working tree

Always use a separate worktree for each reviewer and mutation run.
Whenever the primary has uncommitted work, every delegate that edits files
must use its own worktree, even for disjoint paths. Commit the candidate
before review or mutation testing. Partition shared trees by disjoint paths.
Tell each agent who else is active and where. Respect the pipeline WIP limit.

Claude uses native agents for Claude roles. From other engines run
`claude -p --model opus --allowedTools "<tools>" -- "<brief>" < /dev/null`
in the unit’s worktree. Name the role file. Verifier work requires a sparse
worktree and instructions to read nothing outside it, including through git.
Claude agent `model:` fields configure Claude only. Give external engines
the same role instructions. A Gemini child cannot fulfill an Opus or Astra role.

## Reconciliation

Track one task per ticket and PR in the task list or handoff. Group active
work by engine and queued work by start order with blockers. Update on changes.
Check merged work before queuing open issues within the goal. Keep operator
questions distinct from ready tasks. Read each report, resolve contradictions,
check the combined result and run `pnpm -s format:check`. Record landings only
at merge time on master under `odc-pipeline`.
