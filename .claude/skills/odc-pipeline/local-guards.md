# Local guard commands

Before pushing, run each guard that applies to the diff.

- `pnpm -s format:check` — prettier. Markdown is checked (docs, memory, skills);
  `contracts/` is excluded (`.prettierignore`). Fix with
  `pnpm exec prettier --write` (the repo's pinned prettier, not a global one) and
  inspect the result.
- `BASE=origin/master HEAD=HEAD bash .github/scripts/diff-size.sh` — the scripts
  are the source of truth for the ceiling and the exemptions.
- For `contracts/**`, run
  `BASE=origin/master HEAD=HEAD bash .github/scripts/contracts-guard.sh`. If fixtures changed, regenerate them and run
  `.github/scripts/fixtures-manifest.sh`. **Commit first** for diff-based guards,
  then compare `origin/master...HEAD`. See [contracts discipline](../odc-contracts/SKILL.md).
- The changed unit's own tests (`go test ./...`, `pnpm --filter <pkg> test`, etc.).
- Import-boundary changes: `pnpm test:boundaries`. The root and package lint
  commands are also required CI enforcement. Turbo does not cache lint: import
  resolution depends on shared configs, workspace metadata and symlinks outside
  a package. See [the boundary policy](../odc-service-boundaries/SKILL.md)
  and [ADR-0042](../../../docs/decisions/0042-import-boundary-enforcement.md)
  for the rule's exact limits.
- Test-selection changes: `node --test .github/scripts/select-tests.test.mjs`
  and `node --test .github/scripts/select-tests.integration.test.mjs` after
  installing dependencies. The latter checks the real workspace dependency
  graph; new packages or dependency changes must preserve the relevant seams.

**Fresh-clone caveat (Claude Code on the web).** lefthook's hooks are NOT
installed until `pnpm install` runs, so the pre-commit format/lint hook may not
fire on the first commits of a new session — run `format:check` by hand rather
than trusting the hook to catch it. Once `pnpm install` has run, the hooks are
live for the rest of the session.
