---
name: odc-service-boundaries
description: >-
  Defines ODC service ownership and interfaces. Use when adding a service, adding or modifying any API endpoint, touching anything in contracts/, calling another service, sharing types, wiring services, or changing import-boundary lint.
---

# ODC Service Boundaries

## The `apps/**` boundary

Find the charter-exempt Pulse and Poll Agent workstreams in [the memory index](../../../memory/INDEX.md#workstreams-different-rules).
**Nothing in `apps/**` may read or write into `services/**`, `contracts/**` or
`tools/**`** — no imports, no shared types, no shared storage. Pulse owns its
storage and stands alone. If it ever publishes to the ledger it does so through the ledger's public
HTTP API like any other outside client. This runs in both directions: nothing in
`services/**` or `tools/**` may depend on `apps/**` either.

The root and package lint commands enforce source imports statically. Go is
out of scope and lint is not a sandbox. The linter also rejects imports
between any sibling apps. The only
cross-app exception is `tests/pulse-integration/`, for test code only: it
may import both Pulse apps, never `services/**`, `contracts/**` or `tools/**`. Run
`pnpm test:boundaries`; scope and limits are in [ADR-0042](../../../docs/decisions/0042-import-boundary-enforcement.md).

## Service checklist

```
services/<name>/
  README.md      # what it is, how to run it, one paragraph each
  API.md         # every endpoint: method, path, auth, request, response, errors
  src/
  tests/
  docker-compose.yml   # service + its own DB, runnable alone
```

`API.md` is written or updated BEFORE the endpoint is implemented.
If the API can't be written down simply, the design isn't done.

## Adding an endpoint

1. Draft it in `API.md`: noun-based paths, verbs from HTTP methods,
   plural resources (`/events`, `/issues/{id}/tally`).
2. Define every error response now, not when it first happens in prod.
3. Implement; add the tests `odc-testing` requires; done.

## Consuming another service

- Through its public HTTP API only, via one client module per consumed
  service (`src/clients/ledger.ts`). No scattered fetch calls.
- Shared types come from `contracts/` only. Never import another
  service's source. If you're tempted, the type belongs in contracts
  or you're crossing a boundary.
- Every client call handles: timeout, non-2xx, malformed body. The other
  service being down must degrade, not crash.

Use [odc-contracts](../odc-contracts/SKILL.md#changing-contracts) for shared interface changes under `contracts/`.

## Encapsulation test

Before merging, ask: could another agent use this service correctly from
`README.md` + `API.md` alone, without reading the source? If no, the docs
or the design need work. Complexity lives inside; interfaces stay boring.
