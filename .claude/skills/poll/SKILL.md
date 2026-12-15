---
name: poll
description: Walk through open design, UI, and behaviour questions from the Poll Agent backlog one at a time using native multiple-choice popups with short, simple, understandable options, record decisions, remove answered items from the open backlog, and deduplicate new questions. Use when the user invokes /poll or asks to vote on backlog design questions.
disable-model-invocation: true
---

# Poll — Design Backlog Voting

Help the operator make design, UI, and behaviour decisions from
`memory/poll-agent-questions.md` on their own schedule, with minimal effort.

## Paramount rule: simple, concise, short, understandable options

Every question and every option shown in `/poll` MUST obey these limits:

- **Question:** One short, plain-language sentence (ideally under 14 words).
- **Option labels:** 2–6 words, everyday language, zero jargon or internal
  identifiers. Put the recommended choice first prefixed with `(Recommended)`.
- **Option count:** 2–4 concrete choices. Never dump walls of text or
  implementation details into an option.
- **One question at a time:** Ask one question per `ask_question` call. Wait for
  the actual reply before recording the decision or asking the next question.

## Running `/poll`

1. Read `memory/poll-agent-questions.md`.
2. Pick the highest-priority `Open` question (or the topic the operator asked
   for, e.g. `/poll ui`). If the `Open` section is empty, say so briefly.
3. Present it using the host's native multiple-choice popup (`ask_question`,
   `is_multi_select: false` unless choices genuinely combine).
   - Keep the question and option labels short, simple, and immediately
     understandable.
   - If the host has no popup tool, show one compact numbered question in chat.
4. When the operator answers:
   - Move the question out of `## Open` and into `## Decided` in
     `memory/poll-agent-questions.md` with the date (`YYYY-MM-DD`) and the
     chosen answer (plus any custom note the operator gave).
   - Briefly confirm the recorded decision in one line, then immediately ask
     whether to continue to the next open question — or proceed straight to the
     next question if the operator asked for a batch (e.g. `/poll 5`).
   - If the decision differs from the current active MVP default, note it under
     `Pending code updates` in `memory/poll-agent.md` so the next PR applies it.

## Adding & deduplicating questions

Whenever implementation, testing, or review surfaces a new UI, behaviour, or
product choice:

1. **Search `memory/poll-agent-questions.md` first** — check both `## Open` and
   `## Decided` by topic slug and underlying intent, not just exact wording.
2. **If an `Open` question already covers the same choice:** do NOT add a new
   entry. Refine or tighten the existing entry's options if needed.
3. **If a `Decided` question already settles it:** follow the settled decision.
   Only re-open if new testing evidence materially invalidates the old choice
   (and link the old ID).
4. **If genuinely new:** append under `## Open` with the next `Q-NNN` ID, a
   short topic slug, a plain-language question, 2–4 short options (recommended
   first), and the active default currently built into the code.
