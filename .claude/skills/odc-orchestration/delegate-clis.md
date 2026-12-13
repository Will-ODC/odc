# Delegate CLIs

## Use Codex where it helps

When Claude orchestrates, Codex (the `codex` CLI) is a different model that has
seen nothing of this run, so it adds independence (operator, 2026-11-07). Use
it where the CLI is installed (`command -v codex`), as `codex review` or
`codex exec`.

**Use the Codex CLI or an interactive terminal tab.** To check Codex is usable, run `codex login status`, then a one-line `codex exec -s read-only`
prompt.

### Delegate to Codex for about half the work

To spread token usage, a Claude orchestrator delegates about half of the
delegated work to Codex (the 2026-11-14 split in [the standing instruction](SKILL.md#the-standing-instruction),
adjusted by usage) with
`codex exec -c model="<slug>" -s workspace-write -C <worktree> "<brief>" < /dev/null`.
Keep the `< /dev/null`: run in the background without it, `codex exec` waits
for input forever. The prompt starts with a `Title:` line, Codex gets its own
worktree (run `pnpm install --frozen-lockfile` in it first: the sandbox has
no network), and the brief includes the git guardrails from [the brief procedure](SKILL.md#writing-a-brief-that-actually-works). Codex does not load `CLAUDE.md` or `.claude/agents/`,
so the brief also gives the text of the role it stands in for:
`.claude/agents/odc-implementer.md` for implementation, fixes and tests,
`.claude/agents/odc-navigator.md` for lookups, test runs and simple fixes. Use this route for implementation and fixes, writing tests,
running tests and guards, and second reviews. Lookups and inventory use the
same command with `-s read-only`.

Claude keeps orchestration decisions; the required fresh `odc-reviewer` and
`odc-ui-reviewer` reviews while Claude orchestrates; anything in `contracts/`
and every ADR, which stay with Opus `odc-architect`; the merge checklist in
`odc-pipeline`, memory included, which stays with `odc-navigator`; and any
step the Codex sandbox cannot do. After Codex finishes, the orchestrator runs
steps that need network access, `git push`, or tests that open ports.

Any work that touches `services/verifier/` or `tools/verifier-ts/` — a
build, a fix, a test, a rename — goes to `odc-verifier-builder`, never to
Codex. The only Codex exception is a review in a sparse worktree, as
[Review setup](review-setup.md) and the second-review bullet below describe.

When Codex hits its usage limit, the orchestrator falls back to Claude
routing (Opus or Sonnet, per [the routing table](SKILL.md#routing-table)) and tells the operator (operator,
2026-11-08: "claude carry on work").

Other Codex routes and fallbacks:

- **A second review** on UI PRs and on complex PRs. In a review worktree
  checked out at the PR head (sparse for a verifier PR, as [Review setup](review-setup.md#review-every-pr-you-recommend) describes), run
  `git fetch origin && codex review --base <the PR's base branch>`. Use the
  parent branch for a stacked PR and `origin/master` otherwise. It takes no
  custom instructions together with `--base`. The orchestrator triages its
  findings into [BLOCKING] / [SHOULD] / [NIT] and sends them to the owner like
  any other finding. `codex review` follows no ODC checklist, so it adds to the
  required reviews and never counts as one.
- **If Codex rejects its configured model** ("not supported when using Codex
  with a ChatGPT account"), pass a listed one with `-c model="<slug>"`. This
  lists them:
  `codex debug models | jq -r '.models[] | select(.visibility != "hide") | .slug'`. Do not edit the operator's `~/.codex/config.toml`.
- **Taking over as orchestrator** at 90% usage ([Run management](run-management.md#wrap-up-at-90-usage)).

## Use Antigravity as a third delegate

Google Antigravity (the `agy` CLI) is a delegate beside Codex (operator,
2026-12-06, reinstated 2026-12-12). Consider it for any unit the table routes to
Codex, and share delegated work between Codex and Antigravity by the usage each
has left. Like Codex, it has seen nothing of this run, so it can also give a
second review.
Its default model is Neon: pass `--model gemini-4-neon-high` unless the
operator names another tier (`agy models` lists them). The model slug depends
on the operator's installation and may be missing.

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
  role file to read and follows [the brief procedure](SKILL.md#writing-a-brief-that-actually-works), with
  the git guardrails and a `Title:` line. The orchestrator commits, pushes
  and runs anything the sandbox cannot.
- The same exceptions as Codex apply: never `contracts/`, an ADR or either
  verifier, and its reviews add to the required fresh `odc-reviewer` and
  `odc-ui-reviewer` reviews; they never replace them. Post its verdicts on
  the PR so they are recorded.
