# Codex as a delegate

Part of the `odc-orchestration` skill. A quoted section name refers to
`SKILL.md` unless the section is in this file.

## Use Codex where it helps

When Claude orchestrates, Codex (the `codex` CLI) is a different model that has
seen nothing of this run, so it adds independence (operator, 2026-11-07). Use
it where the CLI is installed (`command -v codex`), as `codex review` or
`codex exec`.

**Use the CLI, not the Codex MCP server.** Codex CLI 0.167 removed
`codex mcp-server`, so an MCP entry that launches it fails with "Connection
closed" and no `mcp__codex__*` tools appear (2026-11-10). Every Codex route in
this skill is a CLI command or an interactive terminal tab. To check Codex is
usable, run `codex login status`, then a one-line `codex exec -s read-only`
prompt.

### Delegate to Codex for about half the work

To spread token usage, a Claude orchestrator delegates about half of the
delegated work to Codex (the 2026-11-14 split in "The standing instruction",
adjusted by usage) with
`codex exec -c model="<slug>" -s workspace-write -C <worktree> "<brief>" < /dev/null`.
Keep the `< /dev/null`: run in the background without it, `codex exec` waits
for input forever. The prompt starts with a `Title:` line, Codex gets its own
worktree (run `pnpm install --frozen-lockfile` in it first: the sandbox has
no network), and the brief includes the git guardrails from "Writing a brief
that actually works". Codex does not load `CLAUDE.md` or `.claude/agents/`,
so the brief also gives the text of the role it stands in for:
`.claude/agents/odc-implementer.md` for implementation, fixes and tests,
`.claude/agents/odc-navigator.md` for lookups, test runs and simple fixes. Use this route for implementation and fixes, writing tests,
running tests and guards, and second reviews. Lookups and inventory use the
same command with `-s read-only`.

Claude keeps orchestration decisions; the required fresh `odc-reviewer`
review while Claude orchestrates (the `odc-ui-reviewer` review goes to
Antigravity or Claude, per "Merging"); anything in `contracts/`
and every ADR, which stay with Opus `odc-architect`; the merge checklist in
`odc-pipeline`, memory included, which stays with `odc-navigator`; and any
step the Codex sandbox cannot do. After Codex finishes, the orchestrator runs
steps that need network access, `git push`, or tests that open ports.

Any work that touches `services/verifier/` or `tools/verifier-ts/` — a
build, a fix, a test, a rename — goes to `odc-verifier-builder`, never to
Codex. The only Codex exception is a review in a sparse worktree, as
"Merging" and the second-review bullet below describe.

When Codex hits its usage limit, the orchestrator falls back to Claude
routing (Opus or Sonnet, per the table) and tells the operator (operator,
2026-11-08: "claude carry on work").

Other Codex routes and fallbacks:

- **A second review** on UI PRs and on complex PRs. In a review worktree
  checked out at the PR head (sparse for a verifier PR, as "Review every PR
  you recommend" in `leads.md` describes), run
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
- **Taking over as orchestrator** at 90% usage (see `handoff.md`).
