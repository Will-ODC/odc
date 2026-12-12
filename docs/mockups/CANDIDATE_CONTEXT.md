# ODC mockup candidate context

Updated: 2026-12-05

## Pulse design of record and alternatives

Current build status lives in `memory/pulse.md`. This is the canonical index of
mockup standing; a historical deck is not a description of the running app.

| Record | Standing |
| --- | --- |
| `pulse-light-v1.html`, #482 | **Visual style of record** (approved by the operator 2026-11-07). Light everywhere in white and green, with flat surfaces and 1px gray borders, replacing the dark ballot palette. Phone version under 700px wide: larger type and touch targets, tabs under the top bar, voting as a bottom sheet. Otherwise the layout follows the rows below. |
| `pulse-light-v1.html` sections "Dark theme" (#499) and "The posted notice, compact" (#500) | **Approved by the operator** (#499 on 2026-11-08, comment on #499; #500 on 2026-11-09, comment on #500). #499: a dark value for every colour token in `tokens.css`, a sun/moon theme button last in the top bar on every page, and two-state behavior decided by the operator on 2026-11-08: first visit follows the device; a press is saved unless it lands on the device's own theme, which clears the saved choice and resumes following the device. #500: the "Your question is live" notice as one compact line inside the question's column, with "Copied" in place of Copy link. They join the style of record above; build after the #490 desktop layout. |
| `pulse-picture-field-v1.html`, #700 | **Approved by the operator** (2026-11-25, #700 comment https://github.com/Will-ODC/odc/issues/700#issuecomment-7184004479). The one picture field every posting form uses (ADR-0049 section 7): empty, uploading, chosen, required description, type, size, busy, network and allowance errors, picture unavailable at Post time, removed and replaced, in the poll and contribution forms at phone and desktop width. Light look of record; focus ring is the `tokens.css` green. |
| `pulse-list-thumbnails-v1.html`, #427 | **Approved by the operator as drawn, 2026-11-29** (design of record for the list row). One square picture beside the title in every Home/Explore list row, polls and contributions alike (ADR-0049 section 4): the server's centre-cropped `thumbUrl`, or the letter tile for `{ kind: "tile" }` (ADR-0050: list rows only); decorative to screen readers; 64 px on desktop and 48 px on phone, top-aligned; a failed picture shows the tile in its place (option A, chosen; option B drawn for comparison). Everything else is today's list. The context excerpt is a later change and is not drawn. |
| `pulse-password-signin-v1.html`, ADR-0052 step 5 | **Candidate (operator approved the skip option and wording, 2026-12-05, browser review pending).** Email-and-password sign-in (default view leading with email + password, "Create an account", and small "Forgot your password, or never set one?" fallback link; 401/429/503 and field errors), one-form account creation ("At least 8 characters." upfront, PR #764 rule refusals, multi-community picker and sign-up-cap recovery), "Check your email on this device to confirm your account." and wrong-device 409 `open_on_signup_device` recovery, fallback link + "Choose a password" (`?then=password`, with the approved "Not now" secondary action), and Account's Password row (not set, set/change/remove with normal muted confirm, 10-minute `reauth_required`, and site owner states). Light look of record (`tokens.css`) at desktop and 375 px phone widths. |
| `poll-agent-path.html`, #841 (epic #833) | **Candidate** (Poll Agent, not Pulse; charter-exempt). The inline poll path, one poll at a time as cards in one column, no popups or drawers: Hello (first visit), Question for single, approval, ranked and score (tap inline, one "Lock it in", one exclusive "Other / Unsure" last, "+ Add an option", approval limit), Reveal (bars sorted by share with a labelled "You"; ranked rounds as shares of ballots still counting; score spread per option; `{share}` lines for single and approval only, thanks lines otherwise), Learn, Voices, Next with progress and day streak, the finished set, the inline AI suggestion (Accept / Dismiss) and "Ask about this" chat, with loading, empty and error states, at desktop and 390 px phone widths. Tokens copied from `apps/poll-agent-web/src/styles.css`. |
| `pulse-screens/09-chat-vote.html`; ADR-0035 | **Conversation design reference.** ADR-0044 supersedes card/results placement: results below the saved answer in main content; a bottom voting drawer on phone, and on desktop (#490) voting in the page under the question. |
| [PR #313](https://github.com/Will-ODC/odc/pull/313), #301; [PR #322](https://github.com/Will-ODC/odc/pull/322), #302 | **Historical placement.** #313 built the conversation and #322 made it the default. ADR-0044 / #422 moves voting to a persistent bottom drawer on phone and desktop; results appear under the saved answer in the main content. |
| `pulse-screens/08-desktop-vote.html`, #298 | Retained three-column desktop alternative, not the current default. |
| `pulse-screens/01-claim.html` through `07-action.html` | Historical split story deck, including the retired dark swipe ballot. Useful for earlier design intent, not the current screen inventory. |
| `pulse-vote-states-v1.html` | Historical layout, retained six-state coverage reference: nothing picked, selection, confirming, many options, already voted, closed without voting. Apply current reversible pick-then-Submit behavior (ADR-0035), not the deck's original irreversible-vote wording. |
| `pulse-story-mobile-v1.html` | Historical original single-file story reference, superseded by the split deck and then the conversation. |
| [Issue #314](https://github.com/Will-ODC/odc/issues/314) | Browser extension idea only; sample-data prototype proposed, browser/access decisions pending. |

The three earlier #482 desktop question/voting frames in `pulse-light-v1.html` are labelled "Replaced on desktop by #490"; Home and mobile frames stay unchanged.

Mockup 09 records the conversation direction. Follow ADR-0044 for current
placement: the voting drawer sits at the bottom and results stay in main content. The assistant remains disabled. Welcome now lives at
`/` (#341/PR #347); explicit `/?poll=ID` and `/conversation?poll=ID` links open
the conversation. `/start` and `/questions` are the welcome flow's next pages.
The extension would be another client, with explicit content-to-poll association;
no live assistant or official votes are part of its first prototype.

## Charter-side ODC: pending primary candidates

- Mobile community: `odc-community-mobile-v1.html`
- Mobile ballot: `odc-ballot-voting-mobile-v1.html`
- Desktop: `odc-ballot-voting-desktop-v1-light.html`

Treat these three light-theme files as the charter-side design baselines and the first mockups to update or review in follow-up work.

## Status

- Candidate status: pending primary
- Not yet approved as final
- Dark-theme files remain alternatives and are not the active baseline
- Preserve the Ballots / Opinions / Actions taxonomy and the Online Democratic Community / verified humans terminology

## Current desktop direction

- Wide ballot workspace with a continuous translucent support panel on the left
- Video followed by a traditional filtered comment thread and a same-height objective AI guide
- AI combines plain-language information, a prominent text input, suggested questions, and source-bound answers
- Related ballots and illustrative past-ballot impact use simple arrow-controlled carousels
- Fixed voting bar contains only `Vote no` and `Vote yes`

## Current mobile ballot direction

- Single-column ballot learning flow with a compact explainer video
- One combined AI `Summary` card containing neutral information, a prominent dialog input, quick questions, and its answer area
- Mobile-friendly traditional comment thread replaces the opinion carousel
- Comment filters remain `Agree / Disagree / Popular / Random`
- Comments include posting, Helpful, Reply, stance labels, and a nested reply
- Fixed voting area uses `Vote no` and `Vote yes`

## Current mobile community direction

- Sleek translucent feed with the ballot used for review retained as the top feature
- Feed taxonomy and filters are `All / Ballots / Opinions / Actions`
- Canonical, project-relevant questions and clear category color coding
- Header uses `Online Democratic Community` and the fake `1,240 verified humans` count

## Shared design decisions

- Light-theme candidates are primary for current iteration
- Keep language short, functional, and easy to scan
- AI should appear objective through neutral summaries, balanced prompts, and source-bound answers
- Prefer traditional comment threads over one-opinion-at-a-time browsing
- Voting controls remain permanently accessible and text-light
- Translucent cards, soft gradients, restrained color taxonomy, and rounded controls define the visual system

## Known follow-up

- Desktop still labels its AI component `Plain-English guide`; mobile now uses `Summary`
- Candidate status remains pending until the three baselines are explicitly approved

## Other explorations (not primary candidates)

The following charter-side explorations do not supersede the primary candidates
above and are not references for Pulse.

- Governance/privacy flow: `governance-modern-v1.html` — a "Civic Glass"
  translucent treatment applied to a five-item constitutional/binding ballot
  agenda, with a community-home and ballot-detail screen.
- Original hub feed: `hub-feed-mockup.html` — historical feed exploration.
- Hub feed, import-ready: `hub-feed-v2.html` — feed, ballot, confirm sheet,
  discussion, and a dedicated loading/empty/error states screen.
- Hub feed, app style: `hub-feed-v3.html` — feed, ballot, confirm, discussion,
  and a dark-mode feed variant.

Both hub-feed decks depict a `discussion` surface with free-text positions and
threaded replies. For these charter-side decks, that is a **post-MVP
surface** — `CLAUDE.md` rule 5 (no free-text content in the event log, MVP) and
the current implementation plan scope this out of Phase 0/1. Pulse is
charter-exempt; its unbuilt comments are tracked separately in #297. Treat the
discussion screens as forward-looking illustration, not a claim about what ships
first.
