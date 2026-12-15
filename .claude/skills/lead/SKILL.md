---
name: lead
description: Start or run a lead session in the ODC monorepo — either as the orchestrator that splits the operator's direction into one lead per feature, or as a lead that owns one feature and runs its own implementers. Use when the user invokes /lead, asks to start leads, or a brief says this session is a lead.
user-invocable: true
---

# /lead

The rules live in `.claude/skills/odc-orchestration/leads.md`. This
skill is the way in; it adds no rules of its own.

1. `git fetch origin`. If this checkout's `master` is behind `origin/master`,
   read the leads rules from `origin/master`
   (`git show origin/master:.claude/skills/odc-orchestration/leads.md`, and
   `SKILL.md` beside it, which `leads.md` refers to) — the
   copy on disk may be stale.
2. Work out which role this session has:
   - **The session has a lead's brief** (a goal, owned folders, any tickets, and an
     orchestrator to report to): you are a **lead**. Follow "What a lead does,
     in order", starting with the synopsis, and build nothing before the go.
   - **Otherwise** you are the **orchestrator**. If the operator has not named
     the initiative, ask what it is. Then follow "The orchestrator, before
     offering leads" and write one brief per lead from "The lead's brief".
     Relay each lead's synopsis in a few lines and ask every decision as a
     multiple-choice popup ("The orchestrator, while leads run").
     If the work is one feature, or the features share files, say so and stay
     flat instead of starting leads.
3. The orchestrator has every green lead PR reviewed, per "Review every PR you
   recommend" in `leads.md` (operator, 2026-10-20), including PRs from
   Codex or other sessions it will recommend, and re-checks a PR after merging
   `master` into it. The orchestrator merges per "Merging" in
   `odc-orchestration`; leads never merge.
