# Pulse web implementation reference

## Stack and modules

Read `apps/pulse-web/package.json` for stack versions. Use these modules for
decisions and I/O that screens render:

| Module                     | What it gives you                                                                   |
| -------------------------- | ----------------------------------------------------------------------------------- |
| `src/flow/route.ts`        | `Route` union and `routeFrom` / `pathOf` — current URL routing                      |
| `src/flow/conversation.ts` | Conversation state, saved answers and next-question decisions                       |
| `src/api/types.ts`         | `Poll`, `Ballot = number[]`, `Results`, `CastOutcome`, `Me`, `PulseApi`, `ApiError` |
| `src/api/http.ts`          | `HttpPulseApi` — the only implementation of `PulseApi`                              |

## Compiler, dev proxy and tests

- `tsconfig` is `strict` **plus** `exactOptionalPropertyTypes` (omit an
  optional prop, never pass `undefined`), `noUncheckedIndexedAccess`
  (`items[0]` is `T | undefined`), and `verbatimModuleSyntax` (`import type`).
- ESLint is **root flat config only** (`eslint.config.mjs`); a nested config
  under `apps/pulse-web` is silently ignored.
- Dev is same-origin on purpose: vite proxies `/api` → `localhost:8080`. The
  session cookie depends on it — never point the client at an absolute API
  origin.
- Component tests use `@testing-library/react` + `user-event` under `jsdom`.
  `test/stub-api.tsx` gives you a `PulseApi` stub and poll/results fixtures —
  use it rather than hand-rolling another.

## Where code goes

```
src/
  main.tsx          entry — mounts <App>, nothing else
  App.tsx           picks the screen for the current Route; owns no screen markup
  screens/          one file per screen; route.ts defines the current routes
  components/       reusable, screen-agnostic pieces
  hooks/            state + effects, including all fetching
  api/  flow/       pure, no React
  styles/tokens.css the one token file
```

Names: components `PascalCase.tsx`, hooks `use-kebab-case.ts`; tests in
`apps/pulse-web/test/` as `Thing.test.tsx` or `thing.test.ts`. For cross-package real-HTTP suites, see
[testing scope](../odc-testing/SKILL.md) and the
[app import rules](../odc-service-boundaries/SKILL.md#the-apps-boundary).
Follow [component direction and reuse](SKILL.md#reusable-components--the-rules).

## Charts (ADR-0045)

Draw every chart with `BarChart` (or a sibling beside
it), the only file that imports Recharts. It takes plain data, so map domain
data to it in `flow/` (e.g. `flow/results-chart.ts`); colours come from the
`--chart-*` tokens, and it renders a hidden data table for screen readers. Read
the `dataviz` skill before adding a chart or a series colour.

[`ADR-0045`](../../../docs/decisions/0045-pulse-charts-recharts.md) names
`BarChart.tsx` as the only current importer. Its consequences section allows
a future chart with a different shape or more series to import Recharts in
its own component beside `BarChart`.

`dataviz` depends on the operator's installation and may be missing.
