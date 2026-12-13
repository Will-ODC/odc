---
name: odc-design
description: >-
  Finds, authors and publishes ODC design-of-record mockups. Use when designing a screen, creating or editing a mockup, choosing a visual direction or palette, asking “what should this look like,” or publishing a design Artifact. For writing the UI code, use odc-ui.
---

# ODC Design of Record

Keep the design of record as hand-authored HTML in `docs/mockups/`. Build from
it using [odc-ui](../odc-ui/SKILL.md). Never copy mockup markup into a client.

## What is reference, and what is not

[`docs/mockups/CANDIDATE_CONTEXT.md`](../../../docs/mockups/CANDIDATE_CONTEXT.md)
is the canonical index of current references, retained alternatives and
historical decks, for Pulse and the charter-side ODC candidates. Read it before
choosing a deck, and update it in the same change that moves a candidate's
standing; do not duplicate its status table here.

Read mockup tokens from the canonical `:root` block in
`docs/mockups/pulse-screens/_screens.css`. Use the canonical index to distinguish
current designs from archive palettes, including the retired dark swipe ballot
in `01-claim.html`. Follow [odc-ui](../odc-ui/SKILL.md#forms-and-binding-actions)
for the current conversation card’s selection and submission behavior.

## Authoring a mockup

- One screen per file, standalone and openable directly. Shared tokens and
  styles live in `_screens.css`; edit a token there and every screen moves.
- `_nav.js` keeps the flow walkable across files; `index.html` is the gallery.
- A screen that deliberately breaks the shared palette carries its own chrome
  in its own file (the `01-claim.html` precedent) and says why in a comment.
- Mockups are exempt from prettier and the diff-size ceiling, **but the
  pre-commit hook still lints `.js`** — a script in this directory needs
  `/* global document, location */`, since flat config ignores `eslint-env`.
- Fake data is fine and expected ("1,240 verified humans"), but it must be
  obviously fake. Never put a real person, a real email, or real participant
  data in a mockup.

## What a mockup may depict

- Apply the [charter-side MVP log rules](../../../CLAUDE.md#non-negotiable-rules-from-the-implementation-plan). The hub-feed
  decks' threaded discussion is forward-looking illustration. See the canonical
  index for Pulse’s separate comments work (#297).
- In Pulse mockups, apply the [Pulse trust and copy rules](../odc-ui/SKILL.md#pulse-copy-explain-never-claim-more-than-is-built).
- **Charter-side keeps the taxonomy**: Ballots / Opinions / Actions, "Online
  Democratic Community", "verified humans". Ballot and Opinion are never drawn
  so they could be mistaken for each other.
- A design that requires a charter change is a stop-and-flag, not a mockup.

## Review the design

For review, a walk-through, or anything the operator will look at rather than
open locally, publish it as an Artifact.
See [Artifact publishing](preview-and-publishing.md#publishing-a-design-as-an-artifact).
Use [local preview](preview-and-publishing.md#showing-work-locally) to iterate,
one screen at a time with feedback between screens.

## Before you call a design done

- [ ] The deck is openable standalone and walkable via `_nav.js`.
- [ ] Tokens changed in `_screens.css`, not inline in a screen.
- [ ] Palette matches a decided direction, or the decision is now recorded.
- [ ] The vote's six scenarios remain covered per the canonical index, using
      current behavior; every view owes loading / empty / error / content
      per [odc-ui](../odc-ui/SKILL.md#every-view-owes-four-states--no-exceptions).
- [ ] Every screen follows [what a mockup may depict](#what-a-mockup-may-depict)
      and contains no real data.
- [ ] `CANDIDATE_CONTEXT.md` updated if a candidate's standing moved.
