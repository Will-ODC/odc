# ODC Memory Index

> **Read this file first, every session. It is deliberately small.**
> It tells you which of the long documents you actually need, so you can read
> 2 KB instead of 80 KB. Nothing normative lives here — this file only routes.
> If you find yourself adding an argument, a decision, or a caveat here, it
> belongs in the document this file points at.

What goes in a GitHub issue, in memory, or in an ADR: see the table at the end.

## Workstreams, different rules

| Workstream                         | Lives in                                                     | Governed by                                  | Memory entry           |
| ---------------------------------- | ------------------------------------------------------------ | -------------------------------------------- | ---------------------- |
| **ODC core** (deliberation ledger) | `contracts/`, `services/`, `tools/`                          | `docs/charter.md` — the charter wins, always | `memory/STATE.md`      |
| **Pulse** (community vote product) | `apps/pulse/`, `apps/pulse-web/`, `tests/pulse-integration/` | **Charter-exempt** by operator decision      | `memory/pulse.md`      |
| **Poll Agent** (chat poll MVP)     | `apps/poll-agent/`, `apps/poll-agent-web/`                   | **Charter-exempt** by operator decision      | `memory/poll-agent.md` |

The exemption is real and deliberate, not an oversight: see `apps/pulse/CLAUDE.md`.
Do not apply charter rules to `apps/**`, and do not relax them anywhere else.

## Where things stand right now (one line each — detail behind the link)

> These lines duplicate the status sections they link to, which is the one
> place this file repeats itself. **If a line here disagrees with the workstream
> entry, the entry wins — and fix the line.** You read this file first and it is
> smaller, so on a divergence you would otherwise trust the wrong one.

- **ODC core:** Phase 1. The ledger is built and wired, checked in CI by both
  verifiers. Registration v2 contracts and verification merged in #677.
  Next: enable ledger registration writes. Signer docs merged (#787, #809
  seals in parts, #813 mTLS). ADR-0053 (service auth, mTLS) accepted (#808,
  #811); next its step 1 cert tool (#812), step 2 ledger internal port, then
  unhold #788, then #803. Signer and identity code are unbuilt. → `memory/STATE.md`
- **Pulse:** Railway is chosen; pre-pilot code fixes are merged, no Railway
  deploy yet (operator's Railway setup, DNS and DEPLOY.md live checks remain).
  Pictures on main-page items (ADR-0049/0050) and #427 (thumbnails, excerpts)
  are merged. **Top priority: better sign-in, email + password first.**
  ADR-0052 (password sign-in) is accepted (#758): steps 3, 4a, 4b, 4c, the
  step 5 mockup, step 6 screens, 4d management and step 7 web are merged
  (#761, #765, #777, #781, #767, #790, #810, #820); next 8 audit (must pass
  before production switch-on). Off in production (`PULSE_PASSWORD_SIGN_IN` unset).
  ADR-0051 step 2 merged (#757). Backend refactor: #852, #856, #871
  (public ballot pairing, migration 023; rollout pending) and #873 (shared
  PostgreSQL store setup) merged; next sign-in consolidation after the audit.
  Anonymous or public-vote polls: ADR-0048 steps 1-4a merged, 4b waits on 4a
  being live. A Codex lane owns #536/#537 in `apps/pulse-web` (#500 merged in #763). #586 needs
  an ADR-0050 amendment first. ODC core work resumed (operator, 2026-12-06); Claude orchestrates and reviews; implementation splits about 50/50 Codex/Claude, ties to Codex, no Antigravity (operator, 2026-12-07).
  → `memory/pulse.md`
- **Poll Agent:** Epic `#833` inline poll path, drawers, durable LL-Lamb `carbon` embed (`#868`), `#876` (`PollStore`/auth/rankers; 64 backend tests), `#875` (concise AI opening, direct folded-row vote edit), `#879` (100% × 100% AI iframe sizing, saving-lock states), and `#880` (flat feed polish, pinned comment composer, upvote wrap, kickoff fix; 78 web tests) landed; 2026-12-13/14 decisions settled Postgres (`Q-042`), sign-in required (`Q-017`), any signed-in creator (`Q-041`), Pulse sign-in (`Q-045`), skip left nav for now (`Q-046`), and AI-streamlined poll creation with auto-dedupe & interactive format previews (`Q-047`); approved mockup at `docs/mockups/poll-agent-path.html`; next: `#860` flat-stream mockup review. → `memory/poll-agent.md`

## Load order

1. **This file.**
2. The memory entry for the workstream you are touching (above).
3. Only then the deeper document your task actually needs, from the table below.

Do not read `memory/OPEN-QUESTIONS.md` end to end. It is a topic-indexed
reference, not a briefing; open the entry you need. Settled questions live in
`memory/OPEN-QUESTIONS-archive.md` — open that only when you need the reasoning
behind a decision, or one of the few deferred entries its index names.

## Topic → document

| If your task is about…                             | Read                                                   |
| -------------------------------------------------- | ------------------------------------------------------ |
| Why the project exists; what it may never do       | `docs/charter.md`                                      |
| Which service does what, and in which phase        | `docs/implementation-plan.md`                          |
| Pulse's development loop, trust rules, ticket list | `memory/pulse-development.md`                          |
| The current Phase 0 ticket text and acceptance     | `docs/plans/phase-0.md` (your ticket only)             |
| A settled decision and its reasoning               | `docs/decisions/` — one ADR per decision; `ls` it      |
| An **un**settled design question                   | `memory/OPEN-QUESTIONS.md` (its index, then one entry) |
| Event schema, hashing, export, IDs, fixtures       | `contracts/` + `.claude/skills/odc-contracts`          |
| Adding an endpoint or consuming another service    | `.claude/skills/odc-service-boundaries`                |
| Any schema, migration, or grant                    | `.claude/skills/odc-storage`                           |
| Writing code of any kind                           | `.claude/skills/odc-testing`                           |
| Branches, CI, guards, merging                      | `.claude/skills/odc-pipeline`                          |
| Reviewing a diff                                   | `.claude/skills/odc-code-review`                       |
| User-facing screens or copy                        | `.claude/skills/odc-ui`                                |
| Which model to dispatch, and how to brief it       | `.claude/skills/odc-orchestration`                     |
| Threat models and phase-gate audits                | `docs/security/README.md`, then the dated audit        |
| What the UI is supposed to look like               | `.claude/skills/odc-design`, then `docs/mockups/`      |
| Test-quality and simplicity audits                 | `docs/audits/`                                         |

## Where new information goes — decide this before you write it down

This project once ran a **whole workstream for nineteen PRs without a single
line of memory recording it** (pulse, PRs #79–#97). That is the failure this
index exists to prevent, and the fix is not diligence, it is having an obvious
destination for every kind of fact.

| The thing you learned                                          | Goes in                                                                |
| -------------------------------------------------------------- | ---------------------------------------------------------------------- |
| A ticket landed / a phase moved                                | The workstream's memory entry, **at merge time on master**             |
| A choice with alternatives and consequences                    | A new ADR in `docs/decisions/` (copy `0000-template.md`)               |
| A question you could not settle                                | `memory/OPEN-QUESTIONS.md`, under a dated heading                      |
| A Pulse decision waiting on the operator                       | `memory/pulse.md` → "Open decisions (operator)"                        |
| A trap the next session will otherwise re-hit                  | "Blockers & live cautions" in the workstream's memory entry            |
| A rule about how we work                                       | The matching `.claude/skills/odc-*` skill — **one place only**         |
| A feature, or a bug too big for or unrelated to the PR in hand | A GitHub issue (`create-issue`, "What gets an issue") — the work queue |
| Status, a handoff, a deferred idea                             | Memory, never an issue                                                 |
| A **new workstream**                                           | A new `memory/<name>.md` **and a row in the two tables above**         |

**The rule that keeps this file honest, and the CI job that enforces it:** a
directory that agents commit to and that has no row in the workstream table above
is a bug in this file. Fix it in the same PR that creates the directory —
`.github/scripts/memory-index.sh` fails the build if you do not, and it would have
fired on `apps/` at PR #79.

That guard checks only that the directory is **named** here. It cannot tell
whether the entry is any good; that is review's job. What it removes is the
silent failure — a workstream existing that this file has never heard of.

Memory entries are updated **on master at merge time**, never on feature
branches — parallel agents conflict there. The merge checklist in
`.claude/skills/odc-pipeline` owns this step.
