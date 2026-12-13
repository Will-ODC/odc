# Leads: one level between the orchestrator and the implementers

Decided by the operator 2026-10-08. Use this when an initiative has two or more
whole features that live in **separate folders** and the operator's direction
is broad rather than step by step. For one feature or features that share
files, tell the operator, stay flat and use [the ordinary workflow](SKILL.md).

**Three levels.** The **orchestrator** is the session the operator talks to. It
turns the operator's direction into one goal per lead. A **lead** owns one
feature and one set of folders, and decides how to build it. **Implementers**
and helpers are subagents the lead starts, routed by [the routing table](SKILL.md#routing-table).

**A lead must be its own session, not a subagent.** A subagent cannot start
subagents, so a lead started with the Agent tool could not run implementers.
The orchestrator offers each lead with `spawn_task`; the operator starting it
is the go-ahead. Each lead works in its own worktree. The two sessions talk with
`SendMessage` (find the other with `ListAgents`).

The desktop tools named on this page depend on the operator's installation
and may be missing.

## The orchestrator, before offering leads

1. **Fetch first.** `git fetch origin`, and branch every lead's worktree from
   `origin/master`, not the local `master`. The skills a session loads come
   from its own checkout; a stale checkout hands the lead stale rules.
2. **Name the branches.** A new feature has an issue and uses
   `<area>/<issue>-<short>`; a step already planned in memory or an ADR gets no
   ticket and uses `<area>/<short>`. Follow the
   [ticket and branch rules](../odc-pipeline/SKILL.md#ticket-shaped-workflow). Never guess "the next free number".
3. **Ask the operator's questions now,** per [How every question is asked](SKILL.md#how-every-question-is-asked),
   and put the answers in the brief. Re-issuing a lead's card with the
   answers in it is cheaper than relaying them afterwards.

## The lead's brief

Use [the five standard sections](SKILL.md#writing-a-brief-that-actually-works), plus:

- the goal in the operator's words, and every answer the operator has given;
- its tickets, if any, and branch names;
- the folders it owns, and the folders other leads own right now;
- **how a go reaches it** — the operator answering in the lead's own session,
  or the orchestrator relaying a go that quotes the operator. Name one or both;
- if it will check screens in the browser, that it may add a temporary
  `.claude/launch.json` entry (see step 3 below), since that file sits outside
  its folders;
- the orchestrator's session name to report to.

## What a lead does, in order

1. **Read** what the brief names, then **send a synopsis and stop.** It is for
   the operator, so it is a few lines in plain words, no jargon: what will be
   built, what a user will notice, which folders change, and how the work will
   split into PRs. Write each decision the way [How every question is asked](SKILL.md#how-every-question-is-asked)
   says, so it can be asked as a popup.
   Show it in the lead's own session and send it to the orchestrator. **Build
   nothing until a go arrives by the channel the brief names. Silence is not a
   yes:** never write "my pick goes ahead unless told otherwise".
2. **Build the whole feature** on one local branch, with implementer and helper
   subagents. The lead is the one context in its worktree that commits, and it
   commits as it goes; its subagents get [the standard git guardrails](SKILL.md#writing-a-brief-that-actually-works).
3. **Check it itself:** the unit's tests, `pnpm -s format:check`, and for any
   screen, the real browser — green jsdom tests are not proof a screen works.
   `preview_start` reads `.claude/launch.json` from the checkout the session
   was opened in, and its entries `cd` by relative path, so as written they
   start that checkout's servers, not the lead's worktree. Add a temporary
   entry that `cd`s to the worktree's absolute path, use it, then restore the
   file. Never commit that entry.
4. **Bring it up to date with `origin/master`,** then split it into small PRs.
   The operator allowed a lead to deliver one feature as several PRs at once
   (2026-10-08); that is the one exception to the WIP limit in `odc-pipeline`.
   Follow the [branch and stack rules](../odc-pipeline/SKILL.md#branch-rules):
   an independent PR branches off `master`. Only a PR that needs an unmerged
   PR stacks on it, two or three deep at most. Push and get CI green.
5. **Report to the orchestrator and stop,** in a few lines: the PRs
   (`#301 → PR #307`), how they fit together, anything stale it saw, and any
   decision, written as options the way step 1 says.

**What a lead never does:** merge anything, or start a reviewer or auditor. The
orchestrator starts [reviews](review-setup.md); audits stay the operator's call. A lead
also stops and sends the question up — rather than deciding — on a charter
conflict, any change under `contracts/`, a file in another lead's folders, or
anything the operator owns. After a restart it re-reads its brief and does not
go past it.

## The orchestrator, while leads run

- **After offering `spawn_task` cards, check every one is still pending.** A new
  card can silently push an older one off the list.
- **Relay short, ask in popups** (operator, 2026-10-20: "faster and simpler").
  Cut each synopsis or report to two or three lines and put every decision into
  `AskUserQuestion`, one per popup, per [How every question is asked](SKILL.md#how-every-question-is-asked). Do not
  paste a lead's full text or a prose list of decisions.
- **Keep one list of open questions.** The operator may answer inside a lead's
  session; update the list from what leads report as answered.
- **Do not wait for a message.** A lead with no commits may have built
  everything, and a lead may finish without reporting. Check `gh pr list` and
  the lead's worktree.
- **Grant cross-folder edits narrowly.** They tend to appear at the end, when
  CI runs another folder's tests. Grant one only when no other lead holds those
  files, and say it is one-off.
- **After any lead restarts, re-check the open PRs for overlap.**
- Follow [Review every PR you recommend](review-setup.md), including the
  checks after merging `master` into a PR.
- **When the leads report,** check their PRs do not collide — settle a clash
  between two leads by message — and tell the operator which PRs are ready to
  merge, in what order, with each review's verdict. Merge them per
  [Merging](SKILL.md#merging); a PR in the operator's exception list waits for the operator.
