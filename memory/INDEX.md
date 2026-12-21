# ODC Memory Index

Read this first for ordinary sessions. Verifier isolation overrides onboarding.
A minimal start can stop here. For a task, read the relevant workstream entry
and required playbooks. Each entry owns its status, next work and blockers.
Check live PRs before relying on a handoff.

## Workstreams

- **Core** — `contracts/`, `services/`, `tools/` → [STATE.md](STATE.md).
  The [charter](../docs/charter.md) wins. Use the current phase of
  `docs/implementation-plan.md`, the ticket and applicable ADRs.
- **Pulse** — `apps/pulse/`, `apps/pulse-web/`, `tests/pulse-integration/` →
  [pulse.md](pulse.md). Read it in full when using `docs/plans/pulse.md`.
  [pulse-development.md](pulse-development.md) covers feedback, trust and reports.
- **Poll Agent** — `apps/poll-agent/`, `apps/poll-agent-web/` →
  [poll-agent.md](poll-agent.md). Look up individual design questions by ID.

Pulse and Poll Agent are charter-exempt by operator decision. Keep app
boundaries and engineering rules. Do not extend the exemption to core.

## Where new information goes

- **Status, handoffs, deferred ideas and live cautions** belong in the
  workstream entry. Update at merge time on master under `odc-pipeline`.
  Replace superseded status. Use git history for completed chronology.
- **Unsettled questions** go in [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)
  by date for core, “Open decisions (operator)” in Pulse, or
  [poll-agent-questions.md](poll-agent-questions.md) for Poll Agent.
  Read one topic at a time. Settled core history is in
  `memory/OPEN-QUESTIONS-archive.md`.
- **Decisions** with alternatives and consequences get an ADR from
  `docs/decisions/0000-template.md`. Security reports use `docs/security/README.md`.
- **Buildable work** goes to GitHub under `create-issue`. Workflow rules
  belong in the matching `.claude/skills/` playbook. For dispatch and merging
  use `odc-orchestration`. For reviews use `odc-reviewer` and root `REVIEW.md`.
- **New workstreams** need a `memory/` entry and a route here in the same PR.
  `.github/scripts/memory-index.sh` checks directory names only.
