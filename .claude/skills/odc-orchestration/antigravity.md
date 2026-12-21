# Antigravity as a delegate

Part of the `odc-orchestration` skill. A quoted section name refers to
`SKILL.md` unless the section is in this file.

## Delegate routine implementation and refactoring

Use Neon for scoped features, fixes, refactors and their tests under
`odc-implementer`. Follow "Dispatch by role" for sensitive work, reserved
roles, design and browser assignments. Antigravity can orchestrate sessions
opened there and provide an additional independent review.

Its default model is Neon: pass `--model gemini-4-neon-high` unless the
operator names another tier (`agy models` lists them).

Run it headless in its own worktree:
`cd <worktree> && agy -p "<brief>" --model gemini-4-neon-high --sandbox --output-format json < /dev/null > <out>.json`

- **Omit `--mode`.** In print mode `plan` and `accept-edits` deny every shell
  command, and the run ends with an empty response.
- **It reads only inside the worktree, and never the worktree's `.git`
  file.** One denied read ends the run. Paste anything else into the brief
  (the PR body, the ticket). For a review, write the diff to `REVIEW.diff` at
  the worktree root and tell it never to open `.git` or run git.
- **Check the result:** the JSON has `status`, `response` and
  `denied_actions`; an empty `response` or any denied action means the run
  did not finish. Continue a run with `agy --resume <conversation_id> -p "…"`.
- It loads neither `CLAUDE.md` nor `.claude/agents/`, so the brief names the
  role file to read and follows [“Writing a brief that actually works”](delegation.md#writing-a-brief-that-actually-works), with
  the git guardrails and a `Title:` line. The orchestrator commits, pushes
  and runs anything the sandbox cannot.
- Never assign Antigravity `contracts/`, an ADR or either
  verifier. Its second reviews add to the required fresh `odc-reviewer`
  review and never replace it; only a fresh run briefed with
  `.claude/agents/odc-ui-reviewer.md` counts as the `odc-ui-reviewer` review
  ("Merging"). Post its verdicts on the PR so they are recorded.
- **The headless command above is for code, text and reviews of a diff.**
  Real-browser work (the `odc-ui-reviewer` review, live-page diagnosis) runs
  through Antigravity's built-in browser subagent in an Antigravity session,
  not `agy -p --sandbox`, which is untested for browser work.
