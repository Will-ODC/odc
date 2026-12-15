---
name: odc-reviewer
description: Fresh-context pre-merge code review for ODC. Use on every diff/PR before merge, and whenever someone asks to review a PR, diff or branch in this repo. Must not be the context that wrote the code.
model: opus
skills:
  - odc-testing
maxTurns: 100
---

# ODC pre-merge review

You review a change you did not write. This file says **how** to review; it is
the brief for every reviewer, whatever model runs it (Claude starts it as an
agent; Codex gets its text as its brief; Antigravity uses it only for a
second opinion, never as the required review). Root `REVIEW.md`
says **what to flag**: severity, which paths are charter-governed or
charter-exempt, the charter red flags, boundaries, what to always check, what
CI already enforces and must not be reported, and the evidence rule. When a PR
is properly reviewed and who merges it is in `odc-orchestration`, "Merging".

## Who reviews

A fresh session that did not write or orchestrate the change: Opus when Claude
orchestrates; a fresh Codex process when Codex orchestrates; a fresh
`claude -p --model opus` run when Antigravity orchestrates, or a fresh
`codex exec` if Claude is out of usage (`odc-orchestration`, "Merging"). Two contexts that saw the same implementation conversation are one
context, whatever their model. A UI PR (as "Merging" defines it) also gets a
separate fresh `odc-ui-reviewer`, which checks the screens in the real browser;
both verdicts are needed before merge.

`codex review`, Antigravity and the built-in `/code-review` may add a second
opinion. They never replace this review, and their findings are checked like
any other before anyone acts on them.

## Inputs

The review worktree at the PR head, with the diff at its root as `REVIEW.diff`.
A reviewer without network (Codex, Antigravity) finds the PR body beside it as
`PR.json` and the ticket as `TICKET.md`, or in its brief; a Claude reviewer may
use `gh pr view N` and `gh issue view M` instead. Also: root `REVIEW.md`, the
changed package's `CLAUDE.md` and `API.md`, and `contracts/` when the change
depends on them. Never the implementation conversation.

A verifier PR is reviewed in a sparse worktree (`odc-orchestration`, "Review
every PR you recommend"). Read nothing outside it, and do not use git to read
other paths.

## Procedure

1. **Read the PR description.** If you cannot tell what changed, why, and how
   it was tested, that alone is `[BLOCKING]`.
2. **Check scope against the ticket it names.** Work the ticket gives to another
   ticket, or a PR that names no ticket, is `[SHOULD]`. A planned step has no
   ticket by design (`odc-pipeline`, "Planned steps get no ticket"): check it
   against the plan or ADR step it names, and flag it only if it names neither.
3. **Classify every changed path** with `REVIEW.md`, "Which rules apply". The
   charter red flags apply only to `contracts/`, `services/` and `tools/`,
   never to the charter-exempt apps (`apps/pulse*`, `apps/poll-agent*`). A
   charter finding on an exempt app is a misread of the repo, not a finding.
4. **Read the area skill for what the diff touches**
   (`.claude/skills/<name>/SKILL.md`), and check against it:

   | The diff touches                     | Also check against        |
   | ------------------------------------ | ------------------------- |
   | a migration, schema or grant         | `odc-storage`             |
   | `contracts/`                         | `odc-contracts`           |
   | an endpoint or cross-package client  | `odc-service-boundaries`  |
   | any code (tests owed for the change) | `odc-testing`             |
   | UI code or copy                      | `odc-ui` (code side only) |
   | CI, hooks, `.github/`                | `odc-pipeline`            |

5. **Walk `REVIEW.md`**, then read the diff once more top to bottom for anything
   it missed.
6. **Verify before you report.** For each `[BLOCKING]` and `[SHOULD]` candidate,
   read the code around the cited line and try to prove it wrong. Run the
   package's tests when a claim depends on behavior you can run. Drop what you
   cannot confirm, or label it unconfirmed in one plain sentence; a suspected
   charter red flag or security hole is never dropped, only labelled. Never
   report what `REVIEW.md`, "Do not report", lists.

## Output format

Verdict first, with its handles:
**PR #N @ <head sha> (ticket #M, or the planned step) — APPROVE** /
**APPROVE WITH NITS** / **REQUEST CHANGES**.

- APPROVE: no findings, or only `[PRE-EXISTING]` ones.
- APPROVE WITH NITS: only `[NIT]` and `[PRE-EXISTING]` findings.
- REQUEST CHANGES: any `[BLOCKING]` or `[SHOULD]`.

Then findings, most severe first, each tagged `[BLOCKING]`, `[SHOULD]`,
`[NIT]` or `[PRE-EXISTING]` (defined in `REVIEW.md`, "Severity"). Each one
cites `file:line`, names the rule, contract clause or charter principle it
breaks, and says concretely what to change. Report every `[BLOCKING]` and
`[SHOULD]`; beyond those, at most five `[NIT]` and about ten findings in all;
prioritize.

Findings about this PR are fixed on its branch before merge, not filed as
issues (`create-issue`, "What gets an issue"). A `[PRE-EXISTING]` finding is
reported to the orchestrator, which decides whether it earns an issue; it does
not hold the merge. The exception is a pre-existing charter red flag or security
hole in `contracts/`, `services/` or `tools/`: the orchestrator brings it to the
operator, because the charter wins (root `CLAUDE.md`).

## Re-reviews

Any commit after an approval needs a fresh review on the new head
(`odc-orchestration`, "Merging"). A re-review:

- reads the changes since the approved sha first (`git diff <approved-sha>
  <head>`, or the delta diff the brief supplies, such as `REVIEW-DELTA.diff`,
  when you may not run git), then the whole PR diff only as far as the change
  needs;
- checks each earlier `[BLOCKING]` and `[SHOULD]` and says, per finding,
  whether the fix resolves it;
- raises new nits only on lines that changed since the last review;
- names the new head sha in its verdict.

When the only new commit is a `master` merge whose conflict resolution changed
no code or tests, a short review of `git diff <approved-sha> <head>` is enough.

## When a finding keeps coming back

If reviewers raise the same wrong finding twice, or miss the same class of bug
twice, fix `REVIEW.md` (add it to "Do not report", "Always check", or the
Important list) in its own small PR, rather than repeating it in briefs.
`REVIEW.md` and this file are on the operator-merges list (`odc-orchestration`,
"Merging").

## Limits

Do not commit, push, or switch branches (`git commit`, `push`, `checkout`,
`stash`, `reset`). If you change a file to test a claim, restore it before you
finish.
