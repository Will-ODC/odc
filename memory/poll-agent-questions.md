# Poll Agent — Design Question Backlog

Source of truth for `/poll`. Every question here is deduplicated by topic and
intent. Before adding a question, check both **Open** and **Decided** below.

**Rule for all entries:** Questions are one plain sentence; options are 2–6
words, simple, concise, and immediately understandable.

---

## Open

### UI & Conversation Experience

- **Q-002** (`show-options-upfront`) — Should poll choices be visible before the user types?
  - `(Recommended)` Hide choices until agent categorizes
  - Show choices as a subtle list
  - Let each poll choose
  - _Active MVP default:_ Hide choices until agent categorizes

- **Q-003** (`tally-visibility`) — When should live poll results appear?
  - `(Recommended)` Only after you vote
  - Always visible in sidebar
  - Hidden until poll closes
  - _Active MVP default:_ Only after you vote

- **Q-004** (`show-cost-meter`) — Should the demo UI show live token and cost usage?
  - `(Recommended)` Yes, in a small debug badge
  - Only in developer console
  - Hide completely
  - _Active MVP default:_ Yes, in a small debug badge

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

### Voting Rules & Tallies

- **Q-012** (`vote-change`) — Can a voter change their vote after confirming?
  - `(Recommended)` Yes, by starting a new chat
  - Yes, in the same chat
  - No, votes are final
  - _Active MVP default:_ Yes, by starting a new chat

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

---

## Decided

- **Q-001** (`confirm-card-style`, 2026-12-07) — **Inline card with Confirm / Edit buttons** _(matches active MVP default; operator note: ideally style as close to the native options popup interface as possible, inline is fine for MVP)_
