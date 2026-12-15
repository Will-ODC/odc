# Wrapping up and handing off

Part of the `odc-orchestration` skill. A quoted section name refers to
`SKILL.md` unless the section is in this file.

## Wrap up at 90% usage

Check usage at each checkpoint of a long run: a push, a PR, CI going green, a
lead's report. On the operator's Mac, run `model-usage --once`
(`~/.local/bin/model-usage`): it prints the live remaining 5-hour and weekly
quota for Claude, Codex and Antigravity in one snapshot. Elsewhere, Claude's
own usage is `mcp__ccd_session_mgmt__get_usage` (a deferred tool: load it with
`ToolSearch` first). At about 90% (operator, 2026-10-20):

1. Tell every lead and subagent to stop starting new work, finish or park the
   current step, and report.
2. Bring in any changes left in subagent worktrees, then commit the work in
   progress to its branch. Only the orchestrator or the lead commits, and
   subagents keep their git guardrails. Push it.
3. Bring the hand-off note (kept current at each merge, see "Merging") up to
   date so the next session can continue: the goal, sessions,
   branches, PRs, open questions, merge order and the next step. Use the
   Claude memory directory. Each lead writes its own memory file; only the
   orchestrator edits the `MEMORY.md` index line. Repo `memory/` changes only
   at merge time on `master`.
4. **Hand off to the engine with the most quota left** (operator,
   2026-11-07; widened to Antigravity 2026-12-14). Run `model-usage --once`
   and pick, of Codex and Antigravity, the one with the most quota left,
   counting each by the lower of its 5-hour and weekly remaining. See below.
5. Tell the operator in two or three lines where the work stopped and what
   the next session starts with. Then stop.

## Hand off to Codex as the next orchestrator

When Claude usage is running out, orchestration goes to whichever remaining
engine `model-usage --once` shows with the most quota left (step 4 above).
The steps below are for Codex. If Antigravity has more, write the same
hand-off and ask the operator to open an Antigravity session on it, pointing
at the same files; it then orchestrates as "Dispatch by role" and "Merging"
describe for Antigravity. The Codex route works only where the `codex` CLI is
installed and signed in, and the session has the terminal tools (the
operator's Mac). If `command -v codex` finds nothing, or the terminal tools
are missing (any cloud session), skip it.

- **Ask the operator in one popup,** naming the engine and its quota from
  `model-usage --once`: "Claude usage is at about 90%. Codex has the most
  quota left (<5-hour>/<weekly>) and can carry on as the orchestrator from the
  hand-off notes." Options: "Hand off to Codex (Recommended): Codex continues
  in a terminal tab." / "Stop here: the next Claude session continues." If
  `model-usage` is not available, say so in the popup; Claude cannot see the
  other engines' usage without it.
- **Write the hand-off** in the memory file from step 3: the goal, the
  operator's answers so far, open questions, branches and PRs with their
  state, and the next step.
- **Start Codex in a terminal tab the operator can talk to,** not with
  `codex exec`, which cannot ask the operator anything. Open the tab with
  `mcp__terminal__open_terminal_tab` (deferred: load it with `ToolSearch`), cd
  to the repo, and run `codex "<prompt>"`, which starts an interactive session
  with that prompt. The prompt tells Codex to read, in order: root
  `CLAUDE.md`, this skill, `memory/INDEX.md`, and the hand-off file by its
  absolute path. It also tells Codex that writing the hand-off file (outside
  the repo) and `git push` may need the operator's approval in Codex's
  sandbox; the operator approves them in the tab.
- **Codex runs flat.** It does not start or talk to Claude lead sessions.
  Leads stopped in step 1 stay stopped; their state is in the hand-off, and
  the next Claude session resumes them.
- **Codex follows the same rules:** operator questions as this skill says (in
  plain text, one at a time, with numbered options, the recommended one
  first), merging only as "Merging" allows, and the git guardrails for
  anything it spawns. It runs each required review as "Merging" describes for
  a Codex orchestrator, or leaves the PR open and marked unreviewed for the
  next Claude session.
- **Tell the operator** which terminal tab Codex is running in.
