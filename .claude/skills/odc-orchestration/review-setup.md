# Review setup

## Review every PR you recommend

Operator instruction (2026-10-20: "confirm you have been
doing code review on all PRs?", then "do it").

Once a PR's CI is green, start a fresh-context `odc-reviewer` on it, routed by [the skill](SKILL.md#routing-table), in its own
review worktree with the PR's diff at the root as `REVIEW.diff`. For a PR that
touches either verifier, the review worktree is sparse: only `contracts/`,
that verifier, `docs/charter.md` and `.claude/`, so the reviewer never sees
`services/ledger/`, the other verifier, or (for the TS one)
`tools/fixtures-gen/` and `tools/rehearsal/`. For the TS verifier, run
`pnpm install` before narrowing so `node_modules` exists, and keep
`.github/`, because the eslint config imports `.github/scripts/`. Send each
finding to the lead that owns the PR, and review the fix again. A PR the
orchestrator wrote itself needs a reviewer that did not write it either.
Apply this to **every PR the orchestrator recommends for merging**, including
PRs from leads, Codex and other sessions.

- **Re-check a PR after `master` is merged into it.** Whoever merges `master`
  in (the orchestrator, or the lead that owns the PR) runs the unit's tests,
  lint, typecheck and `pnpm -s format:check` on the merged result before
  pushing. Use [Merging](SKILL.md#merging) for the new head’s review.

## Poll Agent browser review

Before starting the fresh `odc-ui-reviewer`, serve the PR head from its review
worktree. From that worktree's root, run the API with
`POLL_AGENT_HOST=127.0.0.1 POLL_AGENT_PORT=8111 pnpm --filter @odc/poll-agent dev`.
Use the mock LLM default if the review needs no live provider.

In that worktree's `apps/poll-agent-web/`, create an untracked
`vite.review.config.ts` by copying `vite.config.ts` and changing its
`server` settings to host `127.0.0.1`, port `5195`, `strictPort: true`,
and `/api` proxy target `http://127.0.0.1:8111`. From the worktree root, run
`pnpm --filter @odc/poll-agent-web exec vite --config vite.review.config.ts`.
Confirm the worktree's web and API processes are listening on those exact
ports and `http://127.0.0.1:5195/api/health` reaches the API through Vite
before handing off. Never use 5173, 5174, 8080 or 8081 for Poll Agent review.

Give the reviewer the PR head SHA, absolute worktree path and this explicit
browser instruction: open `http://127.0.0.1:5195` for Poll Agent screens.
This URL and the separate stack override the Pulse-specific browser setup
in the `odc-ui-reviewer` agent definition for those screens. Apply the same
browser checks and verdict format. The orchestrator stops its review
processes and removes the temporary config when the review is done. Never
commit the config.

## Required review when Codex orchestrates

**The same gate whoever orchestrates** (operator, 2026-11-08). When Codex is
the orchestrator it may merge too, on the same list and the same gate. It meets
the `odc-reviewer` requirement with an independent reviewer: a separate, fresh
Codex process that did not write or orchestrate the change. To start one:

1. Make a review worktree at the PR head and run
   `pnpm install --frozen-lockfile` in it (the Codex sandbox has no network).
   For a PR that touches either verifier, make the worktree sparse exactly as
   "Review every PR you recommend" describes; never give the reviewer a full
   checkout. Write `git diff <base>...HEAD` to `REVIEW.diff` at its root.
   `<base>` is the PR's base branch: the parent branch for a stacked PR,
   otherwise `origin/master`. The reviewer has no network, so it cannot run
   `gh`; beside `REVIEW.diff`, also write `gh pr view <N> --json title,body`
   to `PR.json`, and the ticket to `TICKET.md`: `gh issue view <M>`, or, for a
   planned step, the plan or ADR step the PR names.
2. Run `codex exec -c model="<slug>" -s workspace-write -C <worktree> "<brief>" < /dev/null`.
   The brief starts with the `Title:` line from [Run management](run-management.md#keep-session-titles-current).
   Then it gives the text of `.claude/agents/odc-reviewer.md`, the PR number,
   the base and the head sha. It says the diff is at `REVIEW.diff`, the PR
   description is in `PR.json` and the ticket is in `TICKET.md`, and that the
   verdict line must name that sha. For a verifier PR it also says: read
   nothing outside this worktree, and do not use git to read other paths.

For UI PRs, use a Claude session for the [required browser review](SKILL.md#merging). Any PR whose
reviews Codex cannot run stays open and is marked unreviewed in the hand-off
for the next Claude session. Every report names the model and sha of each
review. After a Codex merge, Codex walks the `odc-pipeline` merge checklist
itself (memory on `master` included), since it cannot start `odc-navigator`;
if it cannot, it lists the owed memory update in the hand-off for the next
Claude session.
