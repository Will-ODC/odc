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

### Delegate architecture and sensitive decisions to Astra

Use a fresh `odc-architect` for design and planning, or `odc-implementer`
for sensitive implementation. For routine fallback work see "Dispatch by
role". Use the matching role instructions and the git guardrails in the
brief. Start with a `Title:` line. Use a dedicated worktree, install
dependencies there first if needed, and keep stdin closed.

`codex exec -c model="gpt-6.3-astra" -s read-only -C <worktree> "<brief>" < /dev/null`

For authorized implementation use `-s workspace-write`. The orchestrator
handles network access, pushes and tests that need ports. Keep contract
and ADR drafting with Opus. Review and merge ownership follow "Merging".

Any work that touches `services/verifier/` or `tools/verifier-ts/` — a
build, a fix, a test, a rename — goes to `odc-verifier-builder`, never to
Codex. The only Codex exception is a review in a sparse worktree, as
"Merging" and the second-review bullet below describe.

If Astra is unavailable, report the blocked decision. Follow the role
table for routine work and "Merging" for review fallbacks.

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
- **For roles without a prescribed model**, if Codex rejects its configured model ("not supported when using Codex
  with a ChatGPT account"), pass a listed one with `-c model="<slug>"`. This
  lists them:
  `codex debug models | jq -r '.models[] | select(.visibility != "hide") | .slug'`. Do not edit the operator's `~/.codex/config.toml`.
- **Taking over as orchestrator** at 90% usage (see `handoff.md`).
