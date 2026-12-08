# apps/poll-agent — Agent Guide

**Poll Agent is charter-exempt.** Like `apps/pulse`, this is an experimental
product workstream under `apps/` and is not governed by `docs/charter.md`.

## Rules that apply

- **No imports across `services/`, `contracts/`, `tools/`, or sibling `apps/*`.**
  Enforced by `pnpm test:boundaries` and root ESLint.
- **Tests ship with every change** (`odc-testing`).
- **One small branch per change** (`odc-pipeline`): target < 400 changed code
  lines, hard ceiling 1,000.
- **Design questions go to `memory/poll-agent-questions.md`** (deduplicated) and
  are answered by the operator via `/poll`.

## Commands

- `pnpm --filter @odc/poll-agent build`
- `pnpm --filter @odc/poll-agent test`
- `pnpm --filter @odc/poll-agent lint`
- `pnpm --filter @odc/poll-agent typecheck`
