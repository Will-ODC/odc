# Pulse Plan — Work Nobody Has Started

**Written by:** odc-architect, 2026-09-11, by decision 2 of
`docs/decisions/0024-pulse-polls-are-posted-by-the-community-and-navigated-by-computation.md`,
which settles `memory/pulse.md` open decision 4: pulse had nowhere to put a
feature request, so requests accumulated in the memory entry.

**This file is that place.** It holds things we want to build that nobody has
started. Nothing here is a commitment to build it, and nothing here is ordered
except where this file says the operator ordered it.

---

## What goes here, and what does not

`memory/INDEX.md` has the full "where does this fact go" table and this file is
one more row in it. The short version:

| The thing you have                              | Where it goes                                     |
| ----------------------------------------------- | ------------------------------------------------- |
| A thing we want built that nobody has started   | A GitHub issue; its design detail may live here   |
| A ticket that landed, or a phase that moved     | `memory/pulse.md`, at merge time **on master**    |
| A choice with alternatives and consequences     | A new ADR in `docs/decisions/`                    |
| A design question you could not settle          | `memory/OPEN-QUESTIONS.md`, under a dated heading |
| A trap the next session will otherwise re-hit   | "Live cautions" in `memory/pulse.md`              |
| Work already in flight — a branch or an open PR | The PR. Not here.                                 |

An item leaves this file when it lands. The PR that builds it **deletes its
section in the same diff** and records the landing in `memory/pulse.md` at merge
time — that is who prunes this file, and it is the reason the list cannot rot
the way a backlog does. An item nobody ever builds is deleted by the operator,
or it stays; a stale item here is visible, where a stale item in a memory entry
is load-bearing context that a fresh session reads as current.

Pulse is **charter-exempt** (`apps/pulse/CLAUDE.md`). Nothing in this file is
held to `docs/charter.md`, and the two boundaries that survive the exemption —
no reads or writes into `services/` or `contracts/`, and no copy that claims a
hash chain, ledger or check pulse does not have yet (ADR-0039) — apply to every
item below without being restated in each one.

## Required reading, per session

`CLAUDE.md` → `memory/INDEX.md` → `memory/pulse.md` in full → this file (your
item at minimum) → `apps/pulse/CLAUDE.md` and `apps/pulse/API.md` before
touching the server, `apps/pulse-web/CLAUDE.md` and `.claude/skills/odc-ui`
before touching a screen, `.claude/skills/odc-testing` before writing any code
at all.

## Status vocabulary

Every item carries exactly one:

- **READY TO BUILD** — every decision it needs has been made. It may still have
  a dependency on other work; the item says so.
- **BLOCKED ON A DECISION** — somebody has to decide something first, and the
  item names what. Building it anyway means inventing the answer in code, which
  is how a product decision ends up as an implementation detail nobody knows
  was made.

A built item is deleted, not marked built: git and `memory/pulse.md` keep the
record. (P4, P4a, P4b and P7 were pruned on 2026-10-10. P2 and P8 stay while
each has an open part.)

## Ordering

**The only ordering the operator has given is: finish storage, then poll
authoring.** Everything else in this file is unordered, deliberately — do not
read position on the page as priority, and do not assign one.

**Work in flight is not an item here — go to its PR.** Check the open PRs
rather than this paragraph; a hardcoded list of what is in flight is wrong the
next time anyone opens a branch. The storage work and answer-independent related
polls were both listed here as in flight and have since landed (#150, #156, #157,
#158, #159, #160; and ADR-0025 via #148).

---

## P2 — The sign-in community picker · BUILT 2026-10-09; one question left

**Built and merged** (#215, after its base #213). When an
address's domain matches two or more `allowed_domain` rows, `POST /api/sign-in`
answers 422 `choose_community` with the list, sends nothing and writes no claim;
the client asks "Which community are you signing in to?" and sends the same
request with `community`. A pick the address does not belong to is a 400
`unknown_community` at every count of matches, never quietly dropped. Zero or
one match is unchanged. The interim tie-break is **gone**: `DomainAllowlist.check`
became `memberships`, which returns every community at the most specific level
and picks none, because nothing else called it. The rules are in
`apps/pulse/API.md` under "Picking a community".

Decided already, do not re-open: that the person picks (ADR-0023), and that
`(community, domain)` stays the key.

**Open, for the operator — a later pick does not move a returning voter.** The
voter's community is written once, when their first click creates them
(ADR-0030), and redeem was left unchanged. So someone who first signed in to
`ubc-staff` and later picks `ubc-alumni` gets a link whose claim says
`ubc-alumni` and signs in still as `ubc-staff`. They are asked anyway, because
skipping the question only for addresses that have signed in before would tell
anyone which addresses have. `claim.test.ts`
`a_returning_voter_keeps_their_first_community_whatever_they_pick_later` pins
today's answer so a change is deliberate. The likely fix is redeem copying the
claim's community onto an existing voter when it differs — a one-line change,
but it reverses ADR-0030's "decided once" for this case, so it is a decision.

**Not decided, and not this item:** a person who belongs to two communities and
wants to act in both in one session. ADR-0024 point 6 says one community at a
time.

## P3 — Richer browsing · INITIAL LIST BUILT; EXTENSIONS UNSTARTED

Asked for by the operator 2026-08-25 and **sharpened 2026-09-06: a home screen
that browses all polls and batches of related polls, story-style.** That is the
only shape anyone has given it.

It has three jobs, and the third is new:

1. Look through the questions available, rather than only walking the run you
   were given.
2. ADR-0022 names it as the route back to a question from **outside** a run,
   where "Change my answer" is the route from inside one. **This is not a reason
   to weaken the in-run control** — that promise has to hold today, on one
   screen, with no navigation.
3. **ADR-0024 makes it the primary way anyone reaches a second question at
   all**, because under crowdsourced posting `next` is mostly empty.

**The initial list is built** (#260 / PR #426, merged 2026-10-21), using
the community-scoped listing API (#259 / PR #419). Current behavior is recorded
in `memory/pulse.md` and `apps/pulse-web/README.md`.

Remaining work is separate: thumbnails/context excerpts (#427; thumbnails
are planned in P12 below, ADR-0047), the mixed post/poll feed (#397),
related-vote continuation (#425), and MCP discovery (#291). ADR-0025's
related storage/read step remains accepted but unimplemented; a community
listing does not supply those relationships.
Query-selected browsing order (ADR-0021) and answer-independent related
membership (ADR-0025) remain distinct.

## P5 — Pillar 3, the path to action · UI DIRECTION SET; RECORDS AND NOTIFICATION RULES PENDING

Operator direction, 2026-10-11:

- The desktop has substantial unused space in the left and right columns around
  the main poll/questions/decisions. Improve the centre's layout and hierarchy;
  later use the surrounding columns for related polls and documented action
  outcomes from related polls (#331). Related polls use ADR-0025; Next remains
  the answer-selected graph path.
- Once a poll is closed, its final results belong in the centre, alongside any
  action planned because of it. Show subsequent action/progress and documented
  outcomes there too (#332), with evidence and distinct planned, reported and
  reviewed states. Poll closure alone does not prove action happened.
- Publishing a documented poll-linked action outcome triggers email to eligible
  people who opted in, linking back to those results and action records (#333).
  Mere closure or a plan is not the outcome-notification trigger.

Reuse the action record work (#246), contributions/claimed results (#247), and
reviewed evidence (#248), rather than introducing duplicate records. Related
poll reads and action read APIs are dependencies, not shipped features.

[Contributions (#246)](contributions.md) defines signed-in publishing, public
discovery and private organizer messages.

**Still to settle before poll-linked outcomes and notifications:** reviewed
evidence rules from #247–#248; which recipients are associated with which poll; whether
existing `proofEmailsOptIn` covers these messages; consent withdrawal, opt-out
and delivery rules. The preference is collected at sign-in but no outcome mail
is sent today. Soliciting donations/volunteers and funding remain separate work;
no payments or automatic claims of impact are introduced by this UI direction.

The conversation ballot uses pick-then-Submit (ADR-0035); donations and volunteer
commitments also require confirmation.

## P6 — Poll authoring · CREATION BUILT

ADR-0037 records the operator's 2026-10-11 choices: one-week editable close,
suggestions off (#336), signed-in posting, community or General destination,
anonymous public attribution by default, optional naming, five creations per
rolling hour, and Owner/granular unlimited-posting grants. The approved purpose
statement and first-post acknowledgement ship with creation. The served
interfaces are in `apps/pulse/API.md` (PR #389).

The design, storage, HTTP and public attribution foundations are merged; see
`memory/pulse.md` for current status. The implementation slices are:

1. **Merged (#389/#387):** creation HTTP boundary and public attribution:
   authenticated context/create and owner grant/revoke,
   origin checks, bounded input, retry contract and safe public projections.
   Real HTTP with disposable Postgres, all documented error cases and privacy tests.
2. **Merged (PR #393):** creation screen and attribution: first-post promise, anonymous/named choice,
   secondary closing-time control, published conversation link, recoverable
   errors, keyboard and actual phone/desktop checks. No ballot side effects.

Each step receives fresh review (substantive fixes reviewed again), package checks,
push/PR and all required green CI before moving on. No agent approval or merge (superseded 2026-11-07: the orchestrator merges
properly reviewed PRs, per `odc-orchestration`, "Merging").
Use the next unused migration number from current master; never edit an applied
migration.
Do not invent authors or membership for existing data.

Reporting/review (#233–#236), duplicate warnings (#261), suggestions (#336),
photos/summary (#296), comments (#297) and richer browsing previews (#427) remain separate.
The browsing API (#259 / PR #419) and browser (#260 / PR #426) are built;
MCP discovery (#291) remains unbuilt.
Broad public posting launch waits for reporting/review and the automatic-hide
threshold design. ADR-0024's hide-not-delete and automatic-hide direction remain.
Account penalties and appeals do not arrive implicitly with creation.

## The identity work — P8 to P11, and why it is four items

Asked for by the operator 2026-09-12: **can pulse carry varying levels of
authentication — emailed link, public link, in-person verification, an app that
scans people in — or does that need an overhaul?** It does not. But the work
splits four ways because each part is gated differently, and only the first is
ready.

### The interaction principle behind all four

**"I want the app to behave like we are interacting now, where users decide on
bite-sized decisions, which models the community."** — the operator, 2026-09-12.

Pulse already has the machinery: `poll_choice.next_poll_id` means an answer picks
the next question, and ADR-0024 makes computed navigation primary. This states the
intent behind it: the run of small decisions **is** the product. Two consequences
bind every item below — **never interrupt a run with a wall** (a poll wanting a
higher level is one more small decision, offered and declinable), and **asking for
identity is itself one of those decisions**, offered when it buys something rather
than demanded at the door.

### Decided by the operator, 2026-09-12 — do not re-open

1. **Three levels, ordered: `none` < `link` < `email`.** Stored as words with the
   order in code, per ADR-0021's `polls.method` precedent, so `in_person` and
   `scan` are added later **with no migration**. The long-term direction named is
   **people verifying each other** — bumping phones or scanning a QR to confirm a
   real meeting — which is a rung for now, with `voter_credential.params` holding
   "who vouched" when it arrives.
2. **Votes carry `community` and `assurance`** — not who voted, what kind of
   voter.
3. **A stamp describes the answer currently standing.** Signing in does **not**
   re-stamp votes nobody re-cast; but re-casting is a fresh act and is stamped
   afresh. A vote remains changeable until close; the conversation card uses
   pick-then-Submit (ADR-0035).
4. **Anonymous voting stays** — `community NULL, assurance 'none'`.
5. **Signing in upgrades the person, never their past votes.** A guest who
   verifies keeps their identity and gains the credential — unless the address
   already belongs to someone, in which case they become that person and the
   guest identity is dropped. **Nothing ever merges.**
6. **Anonymity is shown, not hidden.** **No such indicator exists today** —
   `apps/pulse-web` has none and `docs/mockups/pulse-screens/` has none; the word
   appears only as sample poll text in ODC-core decks. New UI, not an asset swap.
   It should eventually link to an explanation of data privacy and how pulse is
   paid for; that copy does not exist.
7. **The address is stored readably.** The client renders "Signed in as …"
   (`Redeem.tsx:135`, `Me.email` non-optional at `api/types.ts:105`) and
   `proofEmailsOptIn` promises mail that cannot be sent to a fingerprint. The
   operator's reasoning, recorded: storing addresses is what nearly every site
   does, and pulse's sensitive asset is vote attribution, which is protected
   structurally rather than by hiding addresses.
8. **A filtered tally is hidden below five people.** Filtering to three members of
   one community is close to naming how they voted.
9. **A gate mid-run is offered and declinable** — verify, or skip that question
   and carry on. **This depends on ADR-0025 being built** (see P10).
10. **Gating a poll later does not disturb votes already cast.** They keep the
    stamp they had and keep counting.

### What is still open

- **Does a public-link voter survive signing out?** Sign-out clears the ballot
  cookie (`server.ts:300-301`) and a link voter has no credential to re-present,
  so today they are gone. User-visible either way; confirm it is intended.
- **Does `/api/me` still return an address?** `publicVoter` returns
  `voter.email` (`server.ts:502`) and `API.md` documents `{ id, email, community }`.
  P8 must own that shape and the `API.md` edit, or say it is unchanged.
  **Answered by P8 slice 1: unchanged** (ADR-0033) — `email` is read back from
  the voter's `email` credential. What a credential-less voter is sent is P10's.
- **What does `proofEmailsOptIn` mean for someone with no address?** Stored on
  `voter` and `pending_claim`, asserted in four tests, rendered at
  `SignIn.tsx:172-183`.
- **May a filtered tally imply one person one vote?** It may not. `API.md:160-164`
  recorded that signing out and back in counts the same person **twice**
  (superseded by ADR-0046, #532: a confirmed person now holds one ballot per
  poll, but a vote never confirmed still counts once per browser). A result
  labelled "verified members only" reads as a stronger claim than pulse can
  support, and the label must not overstate it.
- **Is a `community` claimed via a public link worth the same as one proven by a
  domain?** Today both would sit in a tally indistinguishable. They are not the
  same evidence.
- **P2 interacts.** P2 changes how the community is decided at claim time, which
  is what makes P8 cheap. Whichever lands second is rework.

## P8 — Identity becomes a credential · SLICE 1 BUILT, SLICE 2 NOT BUILT

The one piece that needs no admin surface and no unwritten ADR.

**Password (2026-11-30).** A password is an account secret in its own
table, not a `voter_credential`, and confers no level (ADR-0052, accepted).

**Status (2026-10-09).** Split in two, recorded in ADR-0033 (proposed, for the
operator to confirm):

- **Slice 1 — built** (branch `pulse/35-identity-is-a-credential`): the storage
  change, behaviour-preserving. Migration `004_identity_is_a_credential.sql`
  adds `voter_credential`, `voter.assurance` and `pending_claim.kind`, renames
  `pending_claim.email` to `subject`, and drops `voter.email`. The levels live
  in `src/identity/assurance.ts`. `byEmail` → `byCredential(kind, value)`,
  `liveFor(email)` → `liveFor(kind, subject)`, `VoterExistsError` →
  `CredentialTakenError`, and `create(voter, credential)` writes both or
  neither. A voter with no credential is **allowed by the model and created by
  nothing** — that is this item's answer to the P10 tension below. `/api/me`
  is unchanged. The concurrent-create and atomicity tests below are written.
- **Slice 2 — not built:** decision 5's upgrade path. A guest who verifies
  keeps their identity and gains the credential, or becomes the existing
  person; and the ballot cookie. `redeem` still mints a fresh voter
  (`randomUUID()`) and never touches the ballot cookie. Still open.
- **Provider credentials (2026-11-30, ADR-0051 step 2).** New credential kinds
  `google` and `facebook`; the levels are now `none < link < email < provider`
  (ADR-0051 D8, amending ADR-0033 decision 2). The store gains
  `create(voter, credentials[])`, `attach`, `detach` and `credentials()`, and
  recomputes `assurance` after each change; detaching a credential the voter
  does not hold throws `CredentialNotHeldError`, and detaching the last one
  is refused with `LastCredentialError`. Which level each kind gives is now
  ADR-0051 decision 4's table, replacing ADR-0033 decision 3. Both stores pass the shared
  conformance tests. No routes yet; sign-in with a provider is ADR-0051
  step 4.

The file and line references below are as of before slice 1 and are kept as
the reasoning that scoped it; the identifiers they name have since been renamed
as listed above.

**Why the blast radius is small.** `vote.voter_id` is the browser's ballot cookie
and the DDL says explicitly it is **not** a foreign key to `voter`
(`001_initial.sql:64-67`), so changing how people sign in cannot disturb voting.
Community is decided at claim time and stored (`claim.ts:112`), not re-derived.
The stores are interfaces with two implementations each (#156, #158), and the
conformance suite already guards the seam that widens.

Against that, `email` is not a field on the voter — it **is** the key
(`001_initial.sql:114-115`), reached through `VoterStore.byEmail` (`store.ts:54`),
`ClaimStore.liveFor(email)` (`store.ts:74`) and `VoterExistsError`
(`store.ts:46-51`). **Nothing records how a person was verified.**

```
voter              id, community, assurance   (no email column)
voter_credential   (kind, value) -> voter_id, params jsonb, verified_at
pending_claim      + kind; `email` becomes a generic subject column;
                   the index at 001_initial.sql:139 moves with it
```

**Scope, in full — this is larger than "move one column".** The `assurance`
column on `voter` and the ordered level vocabulary are **this item's**, not a
later one's. `liveFor(email)` → `liveFor(kind, subject)` is incoherent over a
table that only knows addresses, so `pending_claim` changes here too: its
Postgres query is `where email = $1` (`pg-store.ts:144`), called from
`claim.ts:105`. Decision 5's upgrade path — a guest who verifies keeps their
identity, or becomes the existing person — is also this item's; today `redeem`
mints an unrelated voter with `randomUUID()` (`claim.ts:165`) and never touches
the ballot cookie, so the path does not exist yet.

**What it must prove.** "Every existing test passes unchanged" is **not
available**: this renames the methods tests call by name —
`conformance/voter-store.ts` (`byEmail` at 41, 43, 115; `VoterExistsError` at 4,
95, 108, 121), `conformance/claim-store.ts:96`, `claim.test.ts:299`,
`http-sign-in.test.ts:310`. The honest criterion is **every existing behavioural
assertion still holds, with call sites renamed mechanically in the same diff.**

And passing them would not catch the regression that matters. Of the two races
#158 closed, race 1 (one link double-clicked) lives in `markUsed` and is
untouched. **Race 2 (two links, one address) is exactly what changes**: today
`PgVoterStore.create` is a single insert guarded by the `voter.email` unique index
and recovered via `isUniqueViolation` (`pg-store.ts:40-64`); it becomes two
inserts across two tables with uniqueness moved to `voter_credential` — new
transaction boundary, new error discrimination, and a new failure mode, **a voter
with no credential**. The tests that look like cover are not: `claim.test.ts:84`
uses the in-memory store, which has no concurrency, and
`conformance/voter-store.ts:89` is sequential. **`pg-identity-stores.test.ts` has
five tests and none creates concurrently.** So this item **adds** tests: two
concurrent `create` calls for one credential against Postgres (row-hold template
at `pg-identity-stores.test.ts:32`), and a case proving voter+credential is
written atomically. `memory/pulse.md` (live cautions) records "tests that could not fail"
four times; this would be the fifth.

**Note the tension with P10:** a public-link voter is _by construction_ a voter
with no credential — the failure mode above. Either this item's model
accommodates a credential-less voter deliberately, or P10 records that a link
voter is a `voter` row with `assurance 'link'` and no credential, unrecoverable
once signed out. **Decide it here, not there.**

**Migration traps.** Do **not** hard-code a number — P10, P11 and P6 all want one
and the runner refuses a file numbering below one already applied
(`migrate.ts:118`, `:194-215`). `test/migrations.test.ts:30-54` allows exactly two
column defaults, `'{}'::jsonb` and `1`, as set-equality — a defaulted `assurance`
fails it. Timestamps must be `timestamptz(3)` (`migrations.test.ts:56-76`).

**One seam to fold in, not duplicate.** `allowlist.ts:30-38` defines
`VerificationMethod`, whose docstring says invite codes and vouching "plug in here
without any caller changing" and whose `check(email)` is itself email-shaped.
Reconcile `voter_credential.kind` with it rather than adding a third word for the
same idea.

## P9 — Votes say what kind of voter cast them · BLOCKED ON A DECISION

Adds `community` and `assurance` to `vote`, written at cast time, plus the
anonymity indicator.

**Blocked because it changes a promise `API.md` makes in plain words:**

> No stored record connects an address to an answer, because the vote was never
> written down beside one. — `API.md:144-145`

The cast route reads no session today, deliberately (`server.ts:337-341`), and
this makes it the **first** handler to touch both the ballot identity and the
session cookie. In a community of three, `community` on a vote row is close to an
identifier — and that is about _storage_, which decision 8's display floor does
not address. **Write the ADR before the code**, and put `API.md` in scope.

**Wider than "the route".** `castVote(pollId, voterId, ballot)`
(`voting/store.ts:61-65`) has nowhere to put a stamp and `Vote`
(`voting/store.ts:17-23`) is shared, so this touches the interface, **both**
stores, the conformance suite and `server.ts:353`. Re-casting is an upsert
(`voting/pg-store.ts:138-145`), and per decision 3 the `do update` **must** carry
the new stamp.

**Recorded only — nothing reads it yet.** `results(pollId)`
(`voting/store.ts:68`) takes a poll id, `Results` (`:37-44`) has no filter, and
the tally is an unfiltered count (`voting/pg-store.ts:199-210`). Reading and
filtering — with decision 8's floor of five — is a further piece of work. Until
it lands, levels are recorded and inert; say so rather than implying the door is
guarded.

## P10 — Public links, and polls that ask for more · BLOCKED ON A DECISION

**Decided:** a link carries **one community**, an **expiry** and an **off
switch** — no use cap, which needs an exact counter under simultaneous clicks for
a limit anyone defeats by minting a second link.

```
invite_link   id, community, token_hash, expires_at, revoked_at, created_at
polls         + min_assurance
```

All timestamps `timestamptz(3)`; a defaulted `min_assurance` trips the guard at
`migrations.test.ts:30` — see P8's traps, they apply here unchanged.

**A public link is a shared secret.** Anyone who sees it can use it from any
number of browsers, so it gives **no deduplication at all**. The operator has
said plainly it is meant as a filter; expiry and revocation are what make it a
real speed bump. Recorded so nobody re-argues it.

**Decision 9 depends on ADR-0025, which is accepted and NOT built.** Skipping a
gated question needs somewhere to go, and `next` hangs off the choice you did not
make. ADR-0025's answer-independent related links are exactly that mechanism —
but there is no related-poll table in `001_initial.sql` and `API.md:198` lists
`GET /api/polls/:id/related` as "Planned — not served". **Building ADR-0025 is a
prerequisite for the skip path.**

**Blocked on P11**, and on three decisions of its own: who may mint a link for
which community; whether a gated poll hides itself or explains what is needed;
and whether a `community` claimed by link is presented differently from one
proven by a domain.

## P11 — An admin surface · BLOCKED ON A DECISION

Chosen by the operator over a throwaway script. **Two items point at this and it
had no entry**, which is what this file exists to prevent.

Needed by P10 for minting links and setting `min_assurance`. P6 now has its own
accepted Owner and narrow posting-grant rules (ADR-0037), implemented in internal
storage; its HTTP routes and form remain unbuilt. Those permissions do not settle
P10's broader administration policy, and P6 does not wait for this decision.

**Undecided, and all of it is "what is an admin?":** what makes someone one; how
they sign in; whether one admin acts for any community or only their own; and
whether this is a screen in `apps/pulse-web` or a separate surface. Read P6
before starting and reuse its established posting authority where applicable;
do not silently broaden those permissions to links or assurance gates.

## P12 — Pictures on every item (polls first) · READY TO BUILD

**Extended 2026-11-18 (ADR-0049, accepted).** Operator: "All polls, posts,
questions or whatever goes on main page should take images as well, like
Rediit." Contributions (#701) and discussion topics (#541) take one picture
each by ADR-0047's rules, in the same store with their own owner kind. Every
posting form uses one shared picture field (#700, mockup first). Every
listing row of every kind carries `image` with the same default chain as
polls: the poster's upload, then the community default, then the tile
(operator E1, 2026-11-18). One picture per item (E2). The site owner's soft
delete also covers topics (E3). ADR-0049 section 9 is the build order; the
scope notes below mark where it widens a step.

Operator direction, 2026-11-12: every poll gets a thumbnail, Reddit-style.
The poster can upload one with the question; otherwise a default shows: one
the site owner uploaded for the poll's category, or a generated tile. ODC
governing decisions have one central default, and Home invites everyone to
vote on them. A picture shows at once; signed-in people can report it.

The design is **ADR-0047 (accepted)**, including the operator's decisions
D0–D9. Pictures ship first; reporting and the site owner's soft delete follow
and pictures add no launch gate of their own (D9, reversed). ADR-0037's gate
on broad public posting launch (reporting/review first) is unchanged. A
category is the community (D4a).

The plain-text context excerpt that #296 and #427 also mention is not part of
this item; it is #581, which does not depend on pictures.

**Coordinates with Contributions (#246, PR #572).** #572 is not merged yet.
It adds migrations 013 and 014, so every P12 migration takes the next free
number after #572 merges (015 or later, never 013 or 014). It also turns
Home/Browse into one date-ordered list of polls and contributions, so the
thumbnail column (step 3) and the Home banner (step 9) are built on that list
and wait for #572. Contribution rows had no picture and an empty slot under
ADR-0047 §6; ADR-0049 replaces that with #701 and the shared default chain.

Steps, in order. Each is one PR on `pulse/<issue>-<short>`, with tests,
fresh review (plus `odc-ui-reviewer` for screens) and green CI before the
next dependent step starts.

1. **Picture store, upload and public `image` field (server).** #579.
   Build now; merge after #572, because its migration number is the next
   free one after #572's.
   - Migration (next free number after #572: 015 or later) adds the neutral
     `image` and `image_bytes` tables (owner link `owner_kind`, `owner_id`;
     ADR-0047 §1) and the append-only change table.
   - `POST /api/poll-images` accepts JPEG/PNG/WebP up to 10 MiB, refuses SVG,
     GIF, HEIC and animated files (multi-page WebP, PNG with `acTL`) with
     `unsupported_image` and files outside the size limits with a separate
     error, and stores only the re-encoded `display` and `thumb` (256
     square, centre crop) WebP.
   - A test uploads a JPEG carrying GPS EXIF and proves neither variant holds
     any metadata; a mislabelled file is judged by its content.
   - `POST /api/polls` accepts `image: { id, alt }` (alt required) for the
     uploader's own pending picture; replay attaches once.
   - Picture routes serve only attached pictures with ADR-0047's headers;
     malformed (checked as a UUID before any query), pending and unknown IDs
     are the same 404.
   - Poll body, listing and MCP `get_poll` carry `image` (`upload` or `tile`)
     from one projection; no uploader data in any body or log line.
   - Upload quotas and the 24-hour pending sweep, with Postgres and in-memory
     conformance tests; nginx upload location; `DEPLOY.md` and `API.md`
     updated; CI builds the musl image.
2. **Add a picture in the posting form.** #580. Depends on 1 and on #700.
   - First #700 (ADR-0049 §7): one shared picture field for every posting
     form, mockup approved by the operator before the component is built.
   - Optional picture on `/new` with local preview (`img-src 'self' blob:`),
     required description and Remove before publishing.
   - Publish waits for the upload; type, size, busy and network errors are
     recoverable without losing the draft.
   - Keyboard, screen reader and real phone/desktop checks.
3. **Thumbnails in the question browser.** #427 (rescoped). Depends on 1
   and on PR #572 being merged.
   - Built on #572's mixed list: thumbnail or tile beside each poll title,
     decorative to screen readers; contribution rows get an empty slot of the
     same size, so all titles stay aligned. A failed picture never hides the
     title, state or link.
   - One listing request per page, checked by a test; mockup approved first.
   - ADR-0049: one row design for every kind; reads `image` from both
     listings, so contribution rows show a thumbnail or tile like polls (the
     empty slot above is dropped) once #701's server PR merges.
4. **Picture on the question page.** #296 (rescoped). Depends on 1.
   - Show the uploaded picture under the question with its description.
     With no upload, a `tile` fallback shows no picture on the question page.
     Item-page display of a `category` default is open (ADR-0050).
     Failures leave no empty frame and voting stays usable.
5. **Poster removes or replaces the picture.** #582. Depends on 1, 2, 4.
   - `DELETE` and `PUT /api/polls/:id/image`, poster only; the old
     picture's `image` row and bytes deleted in the same transaction; audit
     row for each; question and choices stay fixed.
   - Both answer the unknown-poll 404 when the poll is hidden, soft-deleted
     or purged.
   - An authenticated `no-store` route tells the poster they may do this; no
     response reveals an anonymous poster.
6. **Report a picture or a poll; automatic picture hiding.** #583; builds
   #233 and covers #236. Depends on 1, 4 and 5.
   - Shared report store with `poll_image` and `poll` targets; signed-in
     only, ten an hour, one unresolved report per reporter and target.
   - A picture with 3 distinct reporters hides; the poll shows its default;
     its `image` row and bytes purged after 30 days; the poster may replace
     it.
   - A picture that is auto-hidden or has an unresolved report keeps its
     bytes (never served) for 30 days even if the poster removes or replaces
     it, counted from when it stopped being shown (the hide, or else the
     removal); this overrides step 5's immediate delete.
   - Poll reports never hide a poll; they wait for the site owner (step 7).
   - ADR-0049: one picture target per owner kind with pictures when built
     (`contribution_image` too if #701 merged first); 3 reporters hide any
     kind's picture.
7. **Site owner soft-deletes polls.** #584; minimal #234. Depends on 6.
   - Site-owner review list of poll and picture reports, without reporter
     identities.
   - Soft delete hides the poll everywhere at once; restore within 30 days;
     purge afterwards deletes poll, choices, suggestions, votes and every
     `image` row owned by the poll (with any bytes left), and keeps only a
     change-table audit row without content.
   - Purge turns the poll's `poll_creation_replay` row into a tombstone in
     the same transaction: only `voter_id` and `request_key` stay,
     `poll_id` becomes null, the stored input and response are emptied. A
     late retry with that key is refused without content and never
     re-creates the poll (ADR-0047 §9, amending ADR-0037's replay rule). The
     PR lists every other reference to `polls` and what purge does to it.
8. **Site owner soft-deletes contributions.** #585. Depends on 7 and
   on PR #572 (contributions) being merged.
   - Same soft delete, 30-day restore and purge for a whole contribution,
     reusing step 7's review list and audit table.
   - Purge deletes the contribution row (public record and private messages)
     and turns its `contribution_replay` row into a tombstone in the same
     transaction: migration makes `contribution_id` nullable and adds
     `purged_at`; only `voter_id` and `request_key` keep meaning, `canonical`
     is emptied and the counts zeroed. A late retry is refused without
     content and never re-publishes the contribution (ADR-0047 §9).
   - ADR-0049: purge also deletes every `image` row owned by the
     contribution, with its bytes; a soft-deleted contribution's picture is
     never served.
   - Re-check #572's migrations as merged (013, 014 today: `contribution_id`
     `not null`, `no action` reference) and list in the PR every reference to
     a contribution and what purge does to it.
9. **Category defaults, ODC decisions and the Home banner.** #586.
   Depends on 1, 3 and PR #572 being merged.
   - Category = community (D4a); owner-only route sets or clears a
     category's default picture through the upload pipeline (owner kind
     `community`); the old default's `image` row and bytes are deleted in
     the same transaction, with an audit row; resolution adds `category`.
   - Migration reserves `odc-decisions` ("ODC decisions"), refusing a
     collision like `pulse-general`; owner-only `governance_posting` grant
     with audit; creation accepts `community: "odc-decisions"` only from the
     site owner or a grantee.
   - Home shows one dismissible banner while ODC decisions are open, with the
     governance picture and a link to their list; it never casts a vote. It
     sits above #572's mixed list and leaves that list's order and rows
     unchanged.
   - ADR-0049: community defaults also apply to contributions and topics
     (operator E1).

**Contributions take a picture (#701, ADR-0049).** After step 1; its web PR
also after #700. At least a server PR and a web PR. It can run alongside
steps 2–6.

- Migration (next free number; 018 is ADR-0048's) adds owner kind
  `contribution` to `image` and `content_change`, and `contribution.image_id`;
  never edits 016.
- `POST /api/contributions` accepts `image: { id, alt }`; every contribution
  body and row carries `image` (`upload`, else the tile until step 9).
- Poster-only `DELETE`/`PUT /api/contributions/:id/image`, signalled by the
  existing `canManage`; audit rows; `API.md`, `DEPLOY.md` (manual emergency
  path) and `README.md` updated.
- Adds the `contribution_image` report target if step 6 merged first.

Discussion topics (#541) take pictures by ADR-0049 §6 when built: owner kind
`topic` in their own migration, the shared field, `topic_image` reports, the
same default chain, and site-owner soft delete with restore and purge (E3).

Steps 3 and 4 can run in parallel after 1 (step 3 also after #572); step 9
can start once steps 1 and 3 are merged. Until step 7, the only emergency path
is a database operator setting the poll's `hidden` flag (ADR-0047 §10).

Afterwards, not scheduled: point `/questions` at `odc-decisions` instead of
build variables; reuse previews in #397's mixed feed.

---

## Not in this file

- **Infrastructure and deployment status.** Pulse has two Docker images and a
  Compose serving profile (`apps/pulse/docker-compose.yml`, ADR-0028), started
  with `just pulse-up`. See the app READMEs for commands and `memory/pulse.md`
  for remaining deployment prerequisites. The root `docker-compose.yml` and
  `just up` are separate ODC core scaffolding, not the Pulse runtime.
- **Anything already built.** `memory/pulse.md` is the record of what landed and
  is the only place that answers "does this exist already". Three of the
  operator's earlier requests were satisfied by work that shipped afterwards, and
  the entry says so next to each one.
