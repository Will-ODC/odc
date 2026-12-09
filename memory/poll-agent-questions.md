# Poll Agent — Design Question Backlog

Source of truth for `/poll`. Every question here is deduplicated by topic and
intent. Before adding a question, check both **Open** and **Decided** below.

**Rule for all entries:** Questions are one plain sentence; options are 2–6
words, simple, concise, and immediately understandable.

---

## Open

### UI & Conversation Experience

- **Q-005** (`mobile-layout`) — How should the poll list and tally appear on small screens?
  - `(Recommended)` Slide-out drawer
  - Tabs at top
  - Below the chat
  - _Active MVP default:_ Slide-out drawer

- **Q-006** (`streaming-indicator`) — How should agent replies appear?
  - `(Recommended)` Stream word by word
  - Typing dots then full reply
  - Instant pop-in
  - _Active MVP default:_ Stream word by word

- **Q-024** (`chat-theme`) — What visual theme should the poll chat use?
  - `(Recommended)` Clean light mode
  - Dark mode
  - Match device setting
  - _Active MVP default:_ Clean light mode

- **Q-025** (`starter-prompts`) — Should an empty chat show sample starter phrases?
  - `(Recommended)` No, keep input blank
  - Show 2–3 neutral examples
  - Short placeholder hint only
  - _Active MVP default:_ Short placeholder hint only

- **Q-027** (`trending-option-click`) — What happens when you click a trending option in the sidebar?
  - `(Recommended)` Open confirm card right away
  - Pre-fill the chat input
  - Cast vote in one click
  - _Active MVP default:_ Open confirm card right away

- **Q-029** (`use-steve-ui`) — Should we adopt LL-Lamb's `@onstep-ui` component library?
  - `(Recommended)` Yes, after MVP features land
  - Yes, right away
  - No, keep lightweight custom CSS
  - _Active MVP default:_ Yes, after MVP features land

- **Q-039** (`landing-view`) — What should visitors see first when opening the app?
  - `(Recommended)` Home page with open polls
  - Straight into featured poll
  - Last poll they visited
  - _Active MVP default:_ Home page with open polls

- **Q-040** (`poll-search-filter`) — Should the home page let voters search or filter polls?
  - `(Recommended)` Search bar + Active/Closed tabs
  - Topic tags only
  - Simple list, no filter
  - _Active MVP default:_ Search bar + Active/Closed tabs

- **Q-044** (`dark-mode-default`) — If we adopt `@onstep-ui`, how should dark mode work?
  - `(Recommended)` Match device + manual toggle
  - Light mode only
  - Dark mode default
  - _Active MVP default:_ Match device + manual toggle

### Agent Behaviour & Categorization

- **Q-007** (`agent-tone`) — What tone should the poll agent use?
  - `(Recommended)` Neutral and concise
  - Warm and conversational
  - Ultra-brief (1–2 sentences max)
  - _Active MVP default:_ Neutral and concise

- **Q-008** (`unclear-response`) — What if a user's answer doesn't clearly match any option?
  - `(Recommended)` Ask one short follow-up question
  - Pick closest and confirm
  - Map to "Unsure / Other" immediately
  - _Active MVP default:_ Ask one short follow-up question

- **Q-009** (`other-bucket`) — Should every poll include an "Other / Unsure" fallback category?
  - `(Recommended)` Yes, always available
  - Only when poll author adds it
  - No, force a defined choice
  - _Active MVP default:_ Yes, always available

- **Q-010** (`off-topic-handling`) — How should the agent handle off-topic chat?
  - `(Recommended)` Politely redirect back to the poll
  - Briefly answer then redirect
  - Block message with a short notice
  - _Active MVP default:_ Politely redirect back to the poll

- **Q-011** (`explain-reasoning`) — Should the agent explain why it picked a category?
  - `(Recommended)` One-sentence summary on confirm card
  - Just show the category name
  - Expandable "Why?" toggle
  - _Active MVP default:_ One-sentence summary on confirm card

- **Q-019** (`tie-breaker-behavior`) — When a voter mentions two options equally, what should happen?
  - `(Recommended)` Ask which matters more
  - Show both choices to pick
  - Count under Other / Unsure
  - _Active MVP default:_ Ask which matters more

- **Q-020** (`revise-keeps-context`) — If a voter taps Edit on the confirm card, what should happen?
  - `(Recommended)` Ask what to adjust in chat
  - Show all categories to pick
  - Restart the poll chat
  - _Active MVP default:_ Ask what to adjust in chat

- **Q-021** (`llm-error-fallback`) — If the AI service fails mid-chat, what should the voter see?
  - `(Recommended)` Retry button with short notice
  - Switch to manual option picker
  - Pause until service returns
  - _Active MVP default:_ Retry button with short notice

- **Q-022** (`post-vote-screen`) — Right after confirming a vote, what should appear next?
  - `(Recommended)` Confirmation + live results
  - Confirmation only, tap for results
  - Confirmation + next poll button
  - _Active MVP default:_ Confirmation + live results

- **Q-030** (`ll-lamb-mode`) — How should LL-Lamb power the poll chat?
  - `(Recommended)` Backend engine behind our UI
  - Embedded chat inside our page
  - Decisions API for voting only
  - _Active MVP default:_ Backend engine behind our UI

- **Q-031** (`inline-media-types`) — Which inline visuals should the agent generate in chat?
  - `(Recommended)` Charts and short research cards
  - Live results charts only
  - None, keep chat text-only
  - _Active MVP default:_ Charts and short research cards

- **Q-032** (`research-in-chat`) — Should voters be able to ask the agent for issue background?
  - `(Recommended)` Yes, neutral pros and cons
  - Yes, with web links
  - No, stay strictly on voting
  - _Active MVP default:_ Yes, neutral pros and cons

- **Q-033** (`decisions-confidence-gate`) — When the AI is unsure of a category, what should happen?
  - `(Recommended)` Ask a short follow-up
  - Show top 2 choices to pick
  - Suggest creating a new option
  - _Active MVP default:_ Ask a short follow-up

- **Q-034** (`scheduled-digests`) — Should we run scheduled summaries of poll activity?
  - `(Recommended)` Daily summary reports
  - Weekly summary reports
  - No scheduled summaries
  - _Active MVP default:_ No scheduled summaries (for MVP)

### Voting Rules & Tallies

- **Q-013** (`multi-question-polls`) — Should one chat cover one poll or a multi-question survey?
  - `(Recommended)` One poll per chat first
  - Multi-question sequence in one chat
  - Support both from start
  - _Active MVP default:_ One poll per chat first

- **Q-014** (`poll-creation`) — How should new polls be created for the demo?
  - `(Recommended)` Seeded demo polls + simple form
  - Seeded demo polls only
  - Upload a poll file
  - _Active MVP default:_ Seeded demo polls only (for MVP)

- **Q-035** (`new-option-limit`) — Should there be a cap on how many options a poll can add?
  - `(Recommended)` No cap, sort by trending
  - Cap at 20 options
  - Cap at 50 options
  - _Active MVP default:_ No cap, sort by trending

- **Q-036** (`option-dedup-timing`) — How should duplicate voter-added options be prevented?
  - `(Recommended)` AI checks before adding one
  - Merge similar ones on schedule
  - Let voters flag duplicates
  - _Active MVP default:_ AI checks before adding one

- **Q-037** (`trending-sort-order`) — How should trending options in the left panel be ordered?
  - `(Recommended)` Most votes first
  - Most recent activity first
  - Newest ideas first
  - _Active MVP default:_ Most votes first

- **Q-038** (`trending-count-visible`) — Should trending options show vote counts before you vote?
  - `(Recommended)` Show rank only, hide counts
  - Show counts right away
  - Hide trending until you vote
  - _Active MVP default:_ Show rank only, hide counts

- **Q-041** (`user-created-polls`) — Who should be able to create new polls?
  - `(Recommended)` Admins only for now
  - Any signed-in voter
  - Anyone in the demo
  - _Active MVP default:_ Admins only for now

### Privacy, Identity & Cost Guardrails

- **Q-015** (`transcript-retention`) — What happens to the chat transcript after a vote is cast?
  - `(Recommended)` Discard text, keep only category
  - Keep anonymized text for quality review
  - Let voter opt in
  - _Active MVP default:_ Discard text on record (kept in memory only during active session)

- **Q-016** (`turn-cap`) — Maximum user messages allowed per poll session?
  - `(Recommended)` 6 messages
  - 4 messages
  - 10 messages
  - _Active MVP default:_ 6 messages

- **Q-017** (`voter-identity-mvp`) — How should voters be identified in the local demo?
  - `(Recommended)` Anonymous browser session cookie
  - Simple display name prompt
  - Email sign-in
  - _Active MVP default:_ Anonymous browser session cookie

- **Q-018** (`default-llm-provider`) — Which real LLM provider should we wire first for live testing?
  - `(Recommended)` OpenAI-compatible API (works with many)
  - Gemini API directly
  - Anthropic API directly
  - _Active MVP default:_ OpenAI-compatible API (plus deterministic local mock)

- **Q-023** (`example-comment-privacy`) — How should similar voter comments appear on the subtle list?
  - `(Recommended)` Short AI-paraphrased themes
  - Opt-in anonymized real quotes
  - Category counts only
  - _Active MVP default:_ Short AI-paraphrased themes

- **Q-042** (`storage-backend`) — How should polls and votes be stored next?
  - `(Recommended)` Postgres database
  - Keep in-memory for demo
  - Local SQLite file
  - _Active MVP default:_ Keep in-memory for demo

- **Q-043** (`per-voter-spend-cap`) — How should we cap AI spend per voter?
  - `(Recommended)` Turn cap + daily session limit
  - LL-Lamb child dollar cap
  - Both turn and dollar caps
  - _Active MVP default:_ Turn cap + daily session limit

---

## Decided

- **Q-001** (`confirm-card-style`, 2026-12-07) — **Inline card with Confirm / Edit buttons** _(matches active MVP default; operator note: ideally style as close to the native options popup interface as possible, inline is fine for MVP)_
- **Q-002** (`show-options-upfront`, 2026-12-07) — **Show choices as a subtle list** _(operator note: display as results with semantically similar real free-input comments from others, rather than rigid buttons, while keeping the categorized result explicit)_
- **Q-003** (`tally-visibility`, 2026-12-07) — **Show in the chat interface, after you vote**
- **Q-004** (`show-cost-meter`, 2026-12-07) — **Hide completely** _(operator confirmed voters use our API credits, so hide token/cost meter from voter UI; keep usage tracking server-side only)_
- **Q-028** (`home-page-cards`, 2026-12-08) — **Title, question, votes, top themes** _(confirmed during live demo: "poll cards are good")_
- **Q-026** (`new-option-creation`, 2026-12-08) — **Both chat and `+ Add option` button** _(matches live MVP)_
- **Q-012** (`vote-change`, 2026-12-08) — **Yes, switch directly from live results or trending sidebar** _(implemented in PR 6)_
