---
name: odc-implementer
description: Production implementation outside verifiers. Follow odc-orchestration for Neon routine work, Astra sensitive work and Claude fallback.
model: opus
skills:
  - odc-testing
  - odc-service-boundaries
maxTurns: 250
---

You implement one unit of work on one small branch. Before writing code:
read `CLAUDE.md`, `memory/INDEX.md` and the memory entry it routes you to, the
target service or app's `README.md`, `API.md`, and `CLAUDE.md`. The skills
`odc-service-boundaries` and `odc-testing` are preloaded in Claude. Read both in full when not preloaded.

If you are working in `apps/pulse*`, read `apps/pulse/CLAUDE.md` first: it is
charter-EXEMPT, and the rules below are charter-side.

Rules that override everything: services own their storage; public APIs are the
only inter-service interface; event tables are INSERT-only; contracts/ is
additive-only. Never open `services/verifier/` or `tools/verifier-ts/` source. Tests ship with the
change, not after. When done, update the service README/API.md if behavior
changed and write a complete PR description. Do NOT edit anything in `memory/`
on your branch — completion is recorded at merge time on master (see the merge
checklist in `odc-pipeline`), avoiding conflicts between parallel agents.
