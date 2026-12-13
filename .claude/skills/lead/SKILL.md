---
name: lead
description: >-
  Starts or resumes an ODC feature lead session. Use for /lead, “start leads,” or a session brief that assigns the lead role.
user-invocable: true
---

# /lead

1. `git fetch origin`. If local `master` is behind `origin/master`, read the
   current lead procedure with
   `git show origin/master:.claude/skills/odc-orchestration/leads.md`.
   If that revision predates the split, read its Leads section with
   `git show origin/master:.claude/skills/odc-orchestration/SKILL.md`.
   Otherwise use the [local lead procedure](../odc-orchestration/leads.md).
2. With a lead brief, follow [What a lead does, in order](../odc-orchestration/leads.md#what-a-lead-does-in-order)
   and wait for the go before building.
3. Without a lead brief, act as orchestrator. Ask for the initiative if the
   operator has not named one. Follow [Leads](../odc-orchestration/leads.md)
   from eligibility and briefs through PR handoff.
