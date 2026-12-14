---
name: odc-code-review
description: Code review procedure for ODC — who reviews, what they read, how to verify findings, the verdict format, and re-reviews after new commits. Use this skill whenever reviewing a PR, diff, branch, or any code in the ODC monorepo, whenever the user asks "review this", and as the required pre-merge step for every change. Review runs in a FRESH context that did not write the code. What to flag lives in the root REVIEW.md.
---

# ODC Code Review

Two files, two jobs:

- **Root `REVIEW.md`** says **what to flag**: severity, which paths are
  charter-governed or charter-exempt, the charter red flags, boundaries, what to
  always check, what CI already enforces and must not be reported, and the
  evidence rule. It is the one home for those rules, and Claude Code's built-in
  `/code-review` reads it too.
- **This skill** says **how to run a review**: who reviews, what they read,
  the steps, the verdict format and re-reviews. When a PR is properly reviewed
  and who merges it is in `odc-orchestration`, "Merging".

## Who reviews

A fresh session that did not write or orchestrate the change: Opus
(`odc-reviewer`) when Claude orchestrates, a fresh Codex process when Codex
orchestrates (`odc-orchestration`, "Merging"). Two contexts that saw the same
implementation conversation are one context, whatever their model. A UI PR (as
"Merging" defines it) also gets a separate fresh `odc-ui-reviewer`, which checks
the screens in the real browser; both verdicts are needed before merge.

`codex review` and the built-in `/code-review` may add a second opinion. They
never replace the required review, and their findings are checked like any
other before anyone acts on them.

## Inputs

The review worktree at the PR head, with the diff at its root as `REVIEW.diff`.
A Codex reviewer has no network, so the PR body is beside it as `PR.json` and
the ticket as `TICKET.md`; a Claude reviewer may use `gh pr view N` and
`gh issue view M` instead. Also: root `REVIEW.md`, the changed package's
`CLAUDE.md` and `API.md`, and `contracts/` when the change depends on them.
Never the implementation conversation.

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
3. **Classify every changed path** with `REVIEW.md`, "Which rules apply". A
   `[BLOCKING]` charter finding on a charter-exempt app is a misread of the
   repo, not a finding.
4. **Load the area skill for what the diff touches,** and check against it:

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
   charter red flag or security hole is never dropped, only labelled. Never report
   what `REVIEW.md`, "Do not report", lists.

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
`[SHOULD]`; at most five `[NIT]`, and about ten findings in all; prioritize.

Findings about this PR are fixed on its branch before merge, not filed as
issues (`create-issue`, "What gets an issue"). A `[PRE-EXISTING]` finding is
reported to the orchestrator, which decides whether it earns an issue; it does
not hold the merge. The exception is a pre-existing charter red flag or security
hole in `contracts/`, `services/` or `tools/`: the orchestrator brings it to the
operator, because the charter wins (root `CLAUDE.md`).

## Re-reviews

Any commit after an approval needs a fresh review on the new head
(`odc-orchestration`, "Merging"). A re-review:

- reads `git diff <approved-sha> <head>` first, then the whole PR diff only as
  far as the change needs;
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
`REVIEW.md` and this skill are on the operator-merges list (`odc-orchestration`,
"Merging").
