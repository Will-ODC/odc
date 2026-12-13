---
name: lead
description: >-
  Starts or resumes an ODC feature lead session. Use for /lead, “start leads,” or a session brief that assigns the lead role.
user-invocable: true
---

# /lead

1. `git fetch origin`. If local `master` is behind `origin/master`, resolve
   `origin/master` to its fetched SHA and read
   `git show <sha>:.claude/skills/odc-orchestration/leads.md`. If that revision
   predates the split, read the Leads section of
   `git show <sha>:.claude/skills/odc-orchestration/SKILL.md`.
   Use that same SHA throughout, including for linked skill files and the
   review, merge and pipeline rules. Resolve relative links from the source
   file's repo path and read their targets with `git show <sha>:<repo-path>`.
   In the pre-split fallback, follow the review and merge sections of the
   same orchestration entry. Otherwise use the
   [local lead procedure](../odc-orchestration/leads.md) and its local links.
2. With a lead brief, follow “What a lead does, in order” in the selected
   procedure and wait for the go before building.
3. Without a lead brief, act as orchestrator. Ask for the initiative if the
   operator has not named one. Follow the selected procedure from eligibility
   and briefs through PR review and merge.
