---
name: odc-code-review
description: >-
  Reviews a PR, branch, diff or any code in the ODC monorepo in a fresh context that did not write it. Use for “review this,” “review this PR,” “review the diff,” or the required pre-merge code review. UI review is a separate gate.
---

# ODC Code Review

## Procedure

1. Review in a fresh session that neither wrote nor orchestrated the change.
   Follow [review setup](../odc-orchestration/review-setup.md) for routing and
   verifier isolation. Read the diff, PR description, the service’s `API.md`
   and `contracts/` subject to that isolation. Keep the implementation conversation out.
2. Read the PR description first; if you can't tell what/why/how-tested,
   that alone is a blocking finding. Then read **the ticket it names**
   (`gh issue view N`; a Codex reviewer, which has no network, reads
   `PR.json` and `TICKET.md` beside `REVIEW.diff` instead) and check the
   diff's scope against it: work the ticket gives to another ticket, or a PR that names no ticket, is a `[SHOULD]`.
   A planned step has no ticket by design (`odc-pipeline`, "Planned steps get
   no ticket"): check its scope against the plan or ADR step it names instead,
   and flag it only if it names neither.
3. Walk the checklist below, then read the diff once more top-to-bottom for
   anything the checklist missed.
4. Follow the [merge gate](../odc-orchestration/SKILL.md#merging), including the
   additional browser verdict for UI PRs.

## Output format

Verdict first, with its handles: **PR #N @ <head sha> (ticket #M, or the
planned step) — APPROVE** /
**APPROVE WITH NITS** / **REQUEST CHANGES**.
Then findings, each tagged:

- `[BLOCKING]` correctness, security, charter, or boundary violation
- `[SHOULD]` worth fixing now, wouldn't block alone
- `[NIT]` style/preference — author may ignore
  Every `[BLOCKING]` cites file:line and says concretely what to change.
  Max ~10 findings; prioritize. A wall of nits is a failed review.

Findings about this PR are fixed on its branch before merge, not filed as
issues (`create-issue`, "What gets an issue").
When a finding is too large for the PR, file one issue for
it and say why in the PR.
Filing an issue cannot clear an open blocking or should-fix finding under the
[merge gate](../odc-orchestration/SKILL.md#merging).

## Scope: which checklist applies

Check first whether the diff is charter-governed.

- **`contracts/`, `services/`, `tools/`** — everything below applies.
- **`apps/pulse`, `apps/pulse-web`** — **charter-exempt**
  (`apps/pulse/CLAUDE.md`, `memory/pulse.md`). Apply Boundaries, Security and
  Quality. Skip Charter red flags for Pulse, whose votes are deliberately a
  plain, mutable record with no keys, no signatures and no hash chain.
  The Pulse-specific blocking rule is **any read or write from `apps/**`
  into `services/**` or `contracts/**`**.

## Checklist

**Boundaries & contracts**

- No reads of another service's tables or private modules.
- Check event schema, fields, types and hashing for drift. Verify any
  intentional change against [contracts discipline](../odc-contracts/SKILL.md#changing-contracts).
- New/changed endpoints are reflected in the service's `API.md`.

**Charter red flags (always blocking)**

- Any UPDATE/DELETE on event tables, or code paths that could produce one.
- Linkage-map data in any response, log line, metric, or error message.
- Ballot and sentiment data touching the same store, queue, or endpoint.
- Any way for a voter to PROVE a ballot's contents to a third party.
- Free-text user content written into the log (MVP).

**Security**

- Every mutating endpoint authenticates; signatures verified before append.
- Parameterized queries only; no string-built SQL.
- Keys and secrets never logged, never in fixtures, never in error output.

**Quality**

- Tests required by `odc-testing` are present and meaningful (assert
  behavior, not implementation details).
- Errors handled at boundaries; no swallowed exceptions; failure messages
  actionable.
- Diff size within `odc-pipeline` limits; unrelated changes split out.
