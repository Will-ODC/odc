---
name: odc-ui
description: >-
  Implements ODC pages, screens, components, hooks, forms and user-visible strings in Pulse and the charter-side web client. Use when building or changing any of these, including error messages, empty states and button labels, even for small tweaks. Also use for UI state, accessibility, token or component-test changes.
---

# ODC UI — Implementation

Write for an average citizen. Use plain nouns and verbs.

- Read the existing screens before adding one. For mockup selection and
  authoring, see [Design of Record](../odc-design/SKILL.md).
- In `apps/pulse-web`, use the [Pulse implementation reference](pulse-web.md)
  for modules, dev proxy, test fixtures and file locations.
- In `services/web`, read [charter-side copy and trust rules](services-web.md).
- For Poll Agent workstream context, see the
  [Poll Agent guide](../../../apps/poll-agent/CLAUDE.md) and
  [workstream memory](../../../memory/poll-agent.md). The Pulse implementation
  reference describes Pulse’s own modules and stack.

## Reusable components — the rules

1. **One purpose per file.** If the name needs an "and", it is two components.
2. **Presentational by default.** Components may `import type` from
   `api/types`; they never call the API or receive `api` as a prop — fetching
   lives in `hooks/`. Components never import a stylesheet from `screens/`.
   Screens import components and get their data from hooks. Components never import screens.
3. **Keep logic out of JSX.** Past a single ternary, it moves — pure decisions to
   `flow/`, stateful ones to a hook.
4. **Name for what it is, not where it sits.** `<ChoiceRow>`, never
   `<VoteScreenChoiceRow>`.
5. **Compose; do not accumulate flags.** Two booleans that can't both be true
   are one `variant` union. A third boolean that changes layout means you want
   `children` or a slot prop.
6. **Props are a public API.** Explicit unions, no `any`, no spreading unknown
   props onto DOM nodes. Callbacks are named for the person's act — `onPick`,
   `onCast`, `onChangeVote`.
7. **Controlled, not clever.** A component holds no state its parent needs to
   know about; that is a prop plus a callback.
8. **Tokens only.** No hex, no magic pixels, no one-off font sizes.
9. **Extract on the second use.** One use is a candidate, not a component; the
   second use is what proves the prop API.

Inspect `src/components/` before adding a shared piece (`ScreenFrame`,
`ViewState`, `VoteCard`, `ResultsPanel`, `CopyLink`, `BarChart`, …).

For Pulse charts, follow [the Pulse web reference](pulse-web.md).

## Every view owes four states — no exceptions

`loading` · `empty` (with a next step, never a blank) · `error` (one plain
sentence: what happened and what to do) · content.

Write them **once**. In Pulse, a hook returns `ViewData<T>`
(`src/hooks/view-data.ts`; the content branch is `status: "ready"`) and
`<ViewState>` renders the three non-content branches around `children`.
Hand-rolled `isLoading &&` ladders are the failure this rule exists to prevent.
A component PR without all four states is incomplete.

## Design tokens

For Pulse, `src/styles/tokens.css` is the app’s token source. Components reference
`var(--…)` only; changing a value is a token edit, never a component edit. For
visual direction, see `odc-design`.

## Forms and binding actions

- Label every field. Validate inline on blur, not on every keystroke.
- Error text sits beside its field and says what to do next.
- Disable submit while pending; never let a double-tap cast twice.
- **Always confirm a destructive or binding action.** Picking and casting are
  separate presses: Pulse's card uses pick-then-Submit (ADR-0035). ADR-0022's
  one-press exception described the retired swipe ballot; do not apply it to
  the conversation card or AI-app voting.
- A vote is changeable until close: `changed` is a normal outcome, not an
  error, and the UI says so plainly.

## Accessibility floor

Semantic HTML first, visible focus states, 4.5:1 contrast, alt text, full
keyboard operability. **Keyboard-only pass before merging any interactive
component** — no exceptions for "it's just a card".

Gestures are an addition, never the only path: every swipe or drag has a tap
target and an arrow-key path (the current card supports numbered keys and
ordinary form controls). Animation respects `prefers-reduced-motion`.

## Testing UI

`odc-testing` governs; this is the UI-specific part.

- Test behavior through the rendered output — what a person sees and can do.
  No snapshot tests of markup, no testing React itself.
- Every screen test covers the four states and the keyboard path.
- In Pulse, stub the API with a plain object typed to `PulseApi` (`test/stub-api.tsx`) or
  drive the real `HttpPulseApi` with a fake `fetch`. Pick one per suite.
- Pure decisions stay in `flow/` where they are cheap to test exhaustively; a
  screen test should not re-test `isCastable`.

## Pulse copy: explain, never claim more than is built

Pulse may explain how votes are counted in plain language on "Why you can trust
your vote" (`/trust`, [ADR-0039](../../../docs/decisions/0039-pulse-explains-how-votes-are-counted.md)).
Explain each technical term, such as "hash", in one plain sentence where it
first appears. Never claim or imply that Pulse votes are on a hash chain or
ledger before they are.
Keep charter-side trust affordances and the "check the record yourself" link
out of Pulse until its votes are on the ledger. See [the Pulse guide](../../../apps/pulse/CLAUDE.md).

## Before you open a PR

- [ ] Four states present in every view the diff touches.
- [ ] No hex, no magic pixels, no inline font sizes — tokens only.
- [ ] Nothing in `components/` calls the API, takes `api` as a prop, imports a
      `screens/` stylesheet, or names a screen.
- [ ] Logic lives in `flow/` or a hook; JSX renders.
- [ ] Keyboard-only pass done; gestures have a key and tap equivalent.
- [ ] Binding actions confirm; submit disables while pending.
- [ ] Copy passes the dictionary in `services-web.md` (`services/web`) or never
      claims a hash chain, ledger or check that pulse does not have yet (pulse).
- [ ] Tests per `odc-testing`: behavior, four states, keyboard path.
