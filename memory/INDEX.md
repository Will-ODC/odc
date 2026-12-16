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
  The internal ledger port requires mutual TLS (#812, #819, #821) and accepts
  v2 registrations from Identity (#788). Signer docs merged (#787, #809,
  #813). Next are the ledger signer client (ADR-0053 step 3) and seals in
  parts (#803). Signer and identity code are unbuilt. → `memory/STATE.md`
- **Pulse:** Railway is chosen; pre-pilot code fixes are merged; live on
  Railway since 2026-11-29; upgraded to master `ae458838` 2026-12-15
  (migrations through 023; auto-deploys off; DNS, Resend verification and DEPLOY.md live checks remain).
  Pictures on main-page items (ADR-0049/0050) and #427 (thumbnails, excerpts)
  are merged. **Top priority: better sign-in, email + password first.**
  ADR-0052 (password sign-in) is accepted (#758): steps 3, 4a, 4b, 4c, the
  step 5 mockup, step 6 screens, 4d management and step 7 web are merged
  (#761, #765, #777, #781, #767, #790, #810, #820); the step 8 audit is
  merged (#908; verdict REQUEST CHANGES only for a runbook gap, #906; nits
  #907). Off in production (`PULSE_PASSWORD_SIGN_IN` unset); switch-on waits
  on #906, Railway hash timing, Resend verification and backup checks.
  ADR-0051 step 2 merged (#757). Backend refactor: #852, #856, #871
  (public ballot pairing, migration 023; rolled out 2026-12-15) and #873 (shared
  PostgreSQL store setup) merged; next sign-in consolidation after the audit.
  Anonymous or public-vote polls: ADR-0048 steps 1-4a merged, 4b merged 2026-12-15
  (#739, #740; not yet in production; follow-ups #909). A Codex lane owns #536/#537 in `apps/pulse-web` (#500 merged in #763). #586 needs
  an ADR-0050 amendment first. ODC core work resumed (operator, 2026-12-06); role-based dispatch across Claude, Codex, and Antigravity replaced the 2026-12-07 rule (operator, 2026-12-14, #883; see `.claude/skills/odc-orchestration/SKILL.md`).
  → `memory/pulse.md`
- **Poll Agent:** Inline comments (`#882`), collapsible left rail (`#885`), async `PollStore` + durable PostgreSQL `PgPollStore` (`#886`/`#888`), instant AI summary with 8 s timeout + Retry (`#889`), sibling full-height nav/AI sidebars with `delivery.v1` AI kickoff (`#891`), symmetric panel toggles + AI topic bar (`#892`), all four backend refactor waves (`#910`, `#912`, `#913`, `#914`), comment timestamps + collapse (`#860` → PR `#905`; 108 web tests), and `Q-045` Pulse sign-in reuse backend (`#918` ADR-0056, `#919` PR 2 session/auth routes, `#920` PR 3 `created_by` & `Q-017`/`Q-041` write gating; 123 backend tests) landed. PR `#917` (Web Refactor PR 2 `useEmbedToken.ts`, 115 web tests) is CI-green and code-APPROVED, awaiting browser UI review. Next: browser UI review + merge `#917` → web refactor waves (PRs 4/6/8), `Q-045` PR 1 (Pulse connect + migration 024) & PR 4 (Poll Agent web sign-in UI), real PostgreSQL smoke run, `Q-047`, and `Q-048`. → `memory/poll-agent.md`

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
| Reviewing a diff                                   | `.claude/agents/odc-reviewer.md` + root `REVIEW.md`    |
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
