# Poll Agent — Design Question Backlog

Source of truth for `/poll`. Every question here is deduplicated by topic and
intent. Before adding a question, check both **Open** and **Decided** below.

**Rule for all entries:** Questions are one plain sentence; options are 2–6
words, simple, concise, and immediately understandable.

---

## Open

### UI & Conversation Experience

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

- **Q-048** (`proposed-solutions-card`) — How should proposed solutions and projects build on the expandable ArticleCard in the main column?
  - Evolve ArticleCard with Brief/Solution tag
  - Separate section above comments
  - Link from poll options

- **Q-049** (`day-streak`) — Should voters see how many days in a row they voted? It needs a new stored list of the days each person voted.
  - `(Recommended)` No, keep stored data minimal
  - Yes, store the voting days
  - _Active MVP default:_ No streak (Q-042 keeps stored data minimal)

### Agent Behaviour & Categorization

- **Q-008** (`unclear-response`) — What if a user's answer doesn't clearly match any option?
  - `(Recommended)` Ask one short follow-up question
  - Pick closest and confirm
  - Map to "Unsure / Other" immediately
  - _Active MVP default:_ Ask one short follow-up question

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
- **Q-005** (`mobile-layout`, 2026-12-10) — **Slide-out drawer** _(AI moderator panel opens as a drawer on phones; poll + conversation fill the screen)_
- **Q-022** (`post-vote-screen`, 2026-12-10) — **Results + comments** _(live tally plus the conversation feed)_
- **Q-021** (`llm-error-fallback`, 2026-12-10) — **Retry + vote still works** _(short notice and retry; native vote panel keeps working)_
- **Q-007** (`agent-tone`, 2026-12-10) — **Neutral and concise** _(operator: as simple to understand as possible — this is paramount)_
- **Q-009** (`other-bucket`, 2026-12-10) — **Yes, always available**
- **Q-010** (`off-topic-handling`, 2026-12-10) — **Politely redirect back to the poll**
- **Q-039** (`landing-view`, 2026-12-10) — **Signed-out visitors: the AI agent introduces ODC, explains how it works, and suggests an action (likely trending votes)** _(operator's own answer, not one of the listed options)_
- **Q-042** (`storage-backend`, 2026-12-13) — **Postgres database** _(durable storage matching Pulse; PR `#876` extracted `PollStore` to prepare; keep data model minimal: Polls, Votes, Comments + voter identity)_
- **Q-014** (`poll-creation`, 2026-12-13) — **Seeded demo polls + simple form** _(operator will manually supply seed polls when needed; keep creation simple)_
- **Q-017** (`voter-identity-mvp`, 2026-12-13) — **Sign-in required** _(decided: voters will need to sign in. Open: whether to reuse Pulse's sign-in system — including Google sign-in and email confirmation — is tracked in `Q-045`)_
- **Q-041** (`user-created-polls`, 2026-12-13) — **Any signed-in voter** _(open community poll creation once sign-in is wired)_
- **Q-045** (`sign-in-architecture`, 2026-12-14) — **Reuse Pulse sign-in (email + Google)** _(ADR-0056 landed end-to-end across `#918`–`#922` and `#927`)_
- **Q-046** (`left-nav-contents`, 2026-12-14) — **Simple, clean left navigation rail** _(later operator update: Home, Current poll, and a Polls quick-jump list. Landed in PR #885. Revisit the "My polls" recommended feed later.)_
- **Q-047** (`poll-form-fields`, 2026-12-14; policy finalized 2026-12-20) — **AI-streamlined poll creation instead of a form** _(landed across `#928`–`#930`: signed-in Pulse members only; block normalized exact duplicates across the latest 100 polls with no override; surface similar polls to open existing or clarify and proceed; disclose AI idea processing and safety screening; require explicit confirmation before immediate publication with fail-closed screening; keep drafts in tab-only React state cleared on reload, sign-out or account change; provide keyboard and drag-and-drop interactive previews for all four voting formats)_
