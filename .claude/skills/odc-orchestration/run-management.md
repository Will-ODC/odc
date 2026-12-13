# Run management

The desktop tools named below depend on the operator's installation and may
be missing.

## Track the run in the task list, grouped by Codex and Claude

The task list the app shows under the orchestrator's latest message (the
`update_plan` tool in the Claude desktop app) is the run's tracker (operator,
2026-11-13). Keep it current through the whole run, not only at the start:

- **One item per unit of work, named by ticket and PR**, prefixed with who
  does it: `Codex: #592 resolve merge vs master`, `Claude: #599 form nits`,
  `Claude: UI review #592`. The prefixes keep it grouped by owner, so the
  operator can see the Codex/Claude split at a glance. Order the list Codex
  items first, then Claude items, then queued work.
- **Queued work stays on the list** as pending items prefixed `Queued:`, in
  the order it will start, with its blocker in a few words:
  `Queued: #595 after #592 merges`.
- **Keep a healthy backlog** (operator, 2026-11-18). The list always holds
  queued work, not only the units in hand. When the queued items run low, pull
  the next open GitHub issues that serve the goal (`gh issue list`), in the
  order the workstream's memory entry gives, and add them as `Queued:` items.
  An issue waiting on an operator answer stays on the list with that blocker,
  but does not count toward a healthy backlog. Before queuing, check that a merged PR has not already
  delivered it; if one has, report it for closing rather than queuing it.
- Update it when a unit starts, finishes, is handed to the other side, or is
  paused (say so: `Codex (paused, usage): #593 renumber`). When a turn's
  reply sums up where things stand, write the same grouping in text: Codex,
  Claude, Queued.
- Where the app has no such list (a Codex orchestrator, a cloud run), keep the
  same three groups in the hand-off note instead.

## Keep session titles current

Session titles are how the operator finds work in the sidebar (operator,
2026-11-08). The orchestrator renames its own session
(`mcp__ccd_session_mgmt__set_session_title` with `"self"`) whenever its work
changes, naming the tickets and PRs in hand: "Orchestrator: #488 fixes, #493
merge rule". A lead does the same for its own session. The rename tool is
deferred, so load it with `ToolSearch` first; if the operator set the title,
the app asks them to approve a rename, so rename only titles the app or this
session set, never rename in a session the operator is not watching (such
as a Codex hand-off or a scheduled run), and remember that a subagent cannot
rename its own session. For the Codex session title, every `codex exec` or interactive `codex` prompt starts with
`Title: <ticket or step> <a few words> (<branch>)`.

## Keep the hand-off note current at each merge

Operator, 2026-11-26.
After every merge, update the run's hand-off file in the Claude memory
directory: what merged, what is in flight (branches, PRs, worktrees, the stack's
checkout), open operator questions, and the next step. A run can stop without
warning when usage runs out; the note is what the next session starts from.
This is the local note only: repo `memory/` still changes at merge time through
the `odc-pipeline` checklist.

## Wrap up at 90% usage

Check usage (`mcp__ccd_session_mgmt__get_usage`, a deferred tool: load it with
`ToolSearch` first) at each checkpoint of a long run: a push, a PR, CI going
green, a lead's report. At about 90% (operator, 2026-10-20):

1. Tell every lead and subagent to stop starting new work, finish or park the
   current step, and report.
2. Bring in any changes left in subagent worktrees, then commit the work in
   progress to its branch. Only the orchestrator or the lead commits, and
   subagents keep their git guardrails. Push it.
3. Bring the hand-off note (kept current at each merge, see [the hand-off note above](#keep-the-hand-off-note-current-at-each-merge)) up to
   date so the next session can continue: the goal, sessions,
   branches, PRs, open questions, merge order and the next step. Use the
   Claude memory directory. Each lead writes its own memory file; only the
   orchestrator edits the `MEMORY.md` index line. Repo `memory/` changes only
   at merge time on `master`.
4. **Hand off to Codex if it can continue** (operator, 2026-11-07). See below.
5. Tell the operator in two or three lines where the work stopped and what
   the next session starts with. Then stop.

## Hand off to Codex as the next orchestrator

When Claude usage is running out and Codex has more left, Codex can take over
as orchestrator. This works only where the `codex` CLI is installed and signed
in, and the session has the terminal tools (the operator's Mac). If
`command -v codex` finds nothing, or the terminal tools are missing (any cloud
session), skip this step.

- **Ask the operator in one popup** (Claude cannot see how much Codex usage is
  left): "Claude usage is at about 90%. Codex can carry on as the orchestrator
  from the hand-off notes." Options: "Hand off to Codex (Recommended): Codex
  continues in a terminal tab." / "Stop here: the next Claude session
  continues."
- **Write the hand-off** in the memory file from step 3: the goal, the
  operator's answers so far, open questions, branches and PRs with their
  state, and the next step.
- **Start Codex in a terminal tab the operator can talk to,** not with
  `codex exec`, which cannot ask the operator anything. Open the tab with
  `mcp__terminal__open_terminal_tab` (deferred: load it with `ToolSearch`), cd
  to the repo, and run `codex "<prompt>"`, which starts an interactive session
  with that prompt. Following the context protocol in root `CLAUDE.md`, the
  prompt tells Codex to read `memory/INDEX.md` first, then the memory entry it
  routes to, then this skill, and finally the hand-off file by its absolute
  path. It also tells Codex that writing the hand-off file (outside the repo)
  and `git push` may need the operator's approval in Codex's sandbox; the
  operator approves them in the tab.
- **Codex runs flat.** It does not start or talk to Claude lead sessions.
  Leads stopped in step 1 stay stopped; their state is in the hand-off, and
  the next Claude session resumes them.
- **Codex follows the same rules:** operator questions as this skill says (in
  plain text, one at a time, with numbered options, the recommended one
  first), merging only as [Merging](SKILL.md#merging) allows, and the git guardrails for
  anything it spawns. It runs each required review per [Review setup](review-setup.md#required-review-when-codex-orchestrates), or leaves the PR open and marked unreviewed for the
  next Claude session.
- **Tell the operator** which terminal tab Codex is running in.
