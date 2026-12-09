# ADR-0043: A separate registrar signer, and position-free registration

- **Status:** accepted (operator decisions, Will, 2026-10-21), all four
  decisions. Decision 4 needs charter §10 item 6 amended; Will approved that
  amendment on 2026-10-21, and it lands in a separate follow-up PR (see
  "Charter check"). **Amended 2026-12-09 (proposed, awaiting the operator):**
  decision 5, batch sizing and seal idempotency (see "Amendment 2026-12-09"
  at the end); decisions 1 to 4 are unchanged.
- **Date:** 2026-10-21
- **Phase:** 1
- **Settles:** S-C and NS-2 (`memory/OPEN-QUESTIONS-archive.md`, "The registrar
  signs each ballot's final log position") and Q-F ("Q-F — What mitigates the
  registrar's signature…"). **Amends:** the registrar-key custody named in
  ET-9a, ADR-0004 and the archive's "Registrar-side ballot privacy".

## Context

`hashing.md` HA-15 builds every signing preimage over the event's final `seq`,
`ts` and `prev_hash`. Two consequences block the Phase 1 write path.

- **S-C** (`docs/security/t9-reaudit-2026-10-20.md`). ET-17 makes the registrar
  the signer of `vote_cast`, and ET-9a puts that key in identity. So identity
  signs each ballot at append, after the ET-25 shuffle, and learns each ballot's
  line as well as `{voter, issue, choice}`. Identity, which holds the linkage
  map, becomes a voter-to-log-line join, and the shuffle protects nothing
  against it. It also contradicts `services/ledger/CLAUDE.md`'s "no calls to
  other services".
- **NS-2** (`docs/security/t9-reaudit-2-2026-10-20.md`). A registrant's own
  `participant_registered` signature (ET-10) has the same binding, and EV-26
  refuses any event whose signature fails at its final line. A registrant can
  only sign once the ledger has fixed the tail, so the ledger must either hold
  a tail reservation across a client round trip or reject and retry.
- **Q-F** (first T9 audit, S2). Every ballot carries 64 published, permanent
  signature bytes the registrar chooses. A registrar that knows the voter can
  hide the voter's identity in them, and no reader can tell.

The position binding is not a mistake: it is what stops a captured ballot
being replayed at another line (`ballot-replayed.ndjson`, S-C). So ballots keep
it. `contracts/` is RELEASE CANDIDATE (ADR-0007): additive, version-bumped
changes are still allowed and Phase 1 services must tolerate them.

## Decision

### 1. S-C: admission and signing are split

The registrar role (ET-17, ET-20, ET-25) is carried by two components that
never share state:

- **Admission (identity).** Identity decides eligibility and one ballot per
  human per issue, off-log, before admission and final (ET-20, ET-25). It then
  pushes an **unattributed** entry `(issue_id, choice)` to the signer. Identity
  retains only "voter V has voted on issue I". It does not retain the choice,
  and it never learns the batch, line or signature of any ballot.
- **Signing (the signer).** A separate component holds the registrar private
  key and no linkage map. It keeps each issue's open batch as **counts per
  choice**, with no arrival order and no arrival time, and signs every ballot
  of a sealed batch at append, once its line is fixed. It sees positions but
  never voters.
- **No arrival time anywhere.** "No arrival time" covers request logs, metrics,
  traces and stored request ids, on identity and on the signer alike: neither
  may record when a given entry was pushed or received together with its
  issue or choice, because the two records together rebuild the join. Identity
  keeps a request id only while the push is unresolved. The signer keeps, per
  issue, the set of request ids it has admitted, with nothing beside them (no
  batch, choice, order or time), stored unordered: no auto-increment key, no
  `created_at` column, nothing that brings back arrival order. It answers any
  id in the set "accepted" without admitting again, including after the
  issue's last seal, so a push that timed out cannot become a second ballot
  (ET-20) or a counted ballot identity rolled back. It deletes an issue's set
  only when identity calls the signer's public "release issue" endpoint, which
  identity calls only after the issue's last seal and once every push for that
  issue has a definite answer; the signer refuses an earlier release.

No contract change for ballots: `vote_cast` v1 and HA-15 stay as they are.
ET-25 already says it "fixes when the decision is made, not which component
admits or signs".

**Stated residual.** The operator runs identity, the signer and the ledger.
Identity knows `{voter, issue, choice, time}` and the signer knows
`{issue, choice, time}` and every final line; together they can rebuild the
join. Identity alone also narrows a ballot: it knows the voter, the choice and
when it pushed, and it can read batch instants from the public log, so it can
place the ballot among that batch's lines with that choice. When the choice is
unique in the batch, including an under-size last batch of one, that is
exactly one line. Separation is custody, not mathematics, in the same register as ADR-0018:
the log cannot show that the parts are run apart. A signer can also stuff or
drop ballots, which is ET-20's existing trust-by-policy residual moved to a new
holder.

### 2. NS-2: a position-free registration signature

Add **`participant_registered` version 2**, same payload keys (`pubkey`,
`sig`), whose registrant signature does **not** cover `seq`, `ts` or
`prev_hash`. A device can then sign before the ledger fixes the line, and the
ledger appends it whenever it likes. The event's `hash` (HA-13) still covers
all six content fields, so the chain is unchanged. A replayed v2 registration
appended again is a duplicate, already `VALID` under ET-12; derived views
deduplicate by `participant_id` (ID-4), as they must already.

This is version-bumped and allowed under the release candidate, but it is not
purely additive: it needs two scoped exceptions, for `(participant_registered,
2)` only, to rules that today bind every signature. `event-schema.md` ES-32
says a signature covers the same six content fields as the hash preimage, and
`hashing.md` HA-16 says every `sig` is over `SIGN_PRE(E)`. Both gain an
exception naming this one pair. EV-3 and EV-4 still hold: the hash construction
(HA-1 to HA-14, the domain constant, every field encoding) is unchanged, so the
v2 line hashes exactly as any event does and an old verifier recomputes it;
only which bytes the registrant signs differs, and no existing `(type,
version)`, v1 included, changes. v1 stays registered, so every chain written so
far still verifies. T10 re-audits it.

**Possession is checked off-log.** A v2 signature is public and valid at any
line, so holding a copy of one proves nothing about holding the key: anyone
can copy a `pubkey` and `sig` from the log and submit them. Identity MUST link
a `pubkey` to a person only after a fresh challenge-response signed by that
key (`POST /challenge`). It MUST refuse a `pubkey` that is already linked. A
`pubkey` already registered on the log but not linked is accepted only when
identity's own durable record shows an unfinished submission for that same
challenge-verified key (recovery after a crash between append and link), and
refused otherwise.

### 3. Q-F: deterministic signing from an attested build

The signer MUST sign with deterministic Ed25519 exactly as RFC 8032 §5.1.6
specifies (the nonce derived from the key's prefix and the message; no random
or caller-supplied input), and MUST run from a reproducible build of published
source whose digest the operator publishes. The signature bytes are then a
function of the key and the preimage, so an honest signer has nothing to choose.

**Stated residual.** This cannot be checked from the export alone. Checking
that a signature is the deterministic one needs the private key, so readers
rely on trusting the build and the operator's statement that it is what runs.
Threshold signing (for example FROST) removes the single key holder and is the
stronger option. It is deferred and MUST be reconsidered before the T10
freeze. Blind-signature credentials stay on charter §11's deferred list.

Decision 1 narrows what identity can leak through the log: the pool is counts
only and the ledger chooses the order, so nothing identity sends changes any
byte of a ballot line except the tally.

### 4. The signer is its own service

**`services/signer`** is a new Phase 1 service with its own storage and the
registrar private key. It replaces identity as the registrar-key holder. It
never holds the operator key (ET-9a, ET-9d) and never any participant key.

### How the append is coordinated

All calls are to documented public APIs; no service reads another's tables.
Exact paths belong to each service's `API.md`; this ADR fixes who calls whom
and what crosses each boundary.

- **Client → identity, submit a ballot:** an authenticated voter, `issue_id`
  and `choice`. The reply is an unauthenticated "accepted" or "refused" and
  nothing else (ET-21a).
- **Identity → signer, add an entry:** `issue_id`, `choice`, and a fresh random
  request id used only to make retries idempotent. Never a `participant_id`,
  pubkey, session or anything derived from the voter. The reply is "accepted",
  or "refused" (unknown issue, choice out of range, issue closed), with no
  batch id, line or signature. A request id already in the issue's set is
  answered "accepted" without admitting again.
- **Identity → signer, release an issue:** `issue_id` only, sent only after
  the issue's last seal and once every push for that issue has a definite
  answer. The signer refuses a release before the last seal; otherwise it
  deletes the issue's request-id set.
- **Ledger → signer, seal:** `issue_id`, a `seal_id` the ledger chose and
  stored before the call, and whether this is the issue's last batch. The
  signer atomically closes the issue's open batch and returns it as one or more
  parts, each with its own id and counts per choice (decision 5). After a last
  seal it refuses every further entry of that issue. The same `seal_id` always
  returns the same parts (decision 5). _(Amended 2026-12-09: `seal_id` and
  parts; proposed.)_
- **Ledger → signer, sign a batch:** one call carrying the batch id, the batch's
  unsigned `vote_cast` payloads in the ledger's chosen append order, the first
  `seq`, the batch's `ts`, and the `prev_hash` of the first ballot (the hash of
  the event the run follows). Each ballot's hash covers its own `sig` (HA-13,
  HA-15), so ballots 2..N cannot have a `prev_hash` until the ballot before them
  is signed; the ledger therefore cannot send them pre-chained. The signer
  checks that the `(issue, choice)` multiset equals that batch's sealed counts
  exactly, then, in order, assigns each ballot `seq` = first `seq` + its index,
  the shared `ts`, and the `prev_hash` of the ballot before it, signs it,
  computes its hash, and returns the complete signed run. The ledger checks that
  each returned payload equals the one it sent at that index, so the signer
  cannot change the order or swap choices (ET-25: the ledger chooses the order),
  and runs EV-26 on every returned line before appending the run whole. A batch
  is signed at exactly one position: the signer stores each batch's first call's
  inputs, returns identical events for a repeated call with identical inputs
  (decision 3), and refuses any call for that batch whose inputs differ in any
  way. _(Clarified 2026-10-21 at the ledger lead's request; Will chose this over
  one call per ballot.)_
- **Identity → ledger, append a registration:** a client's
  `participant_registered` v2. Linkage is recorded only on confirmed append; a
  retry that appends twice is a harmless duplicate.
- **Identity and signer → ledger, read:** `GET /events?since=` (`read-api.md`)
  for issue existence, `choice_count` and batch parameters. Reads only.

Rules that follow:

- **Identity orders its own write around the push.** It marks the voter
  pending, pushes the entry, and records "voted" only on accepted; on refused
  it rolls back. So a ballot refused after a last seal is refused before the
  registrar records the voter (ET-25). On a timeout or any other indefinite
  outcome the signer may already hold the entry, so identity never rolls back:
  the voter stays pending and identity retries with the same request id until
  it gets a definite answer. Rolling back there could admit a second ballot for
  the same voter (ET-20). Identity discards the request id once the answer is
  definite.
- **Admission is the signer accepting an entry.** The signer runs every
  position-independent EV-26 check first (issue exists and is readable, choice
  in range), so ET-25's admission rule holds. It refuses a non-last seal below
  the issue's `ballot_batch_min` as a second check on the ledger.
- **The ledger stays the producer.** It decides when to seal, the batch instant
  (ET-23, ET-24a), the order (ET-25: not arrival, and the signer holds no
  arrival order to leak), seal-order appends, and one open batch per issue. It
  holds its tail from the sign call until the run is appended, so the signed
  positions stay valid. That lock spans a call to an operator-run service, never
  a client round trip. Before the sign call it persists the sign request,
  exactly that call's inputs (batch id, payloads in order, first `seq`, `ts`,
  first `prev_hash`), and on recovery from a crash it replays that request
  before appending anything else; since the signer signs a batch at one position
  only, losing the request would strand admitted ballots. It verifies every line
  before appending (EV-26).
- **No receipt anywhere on the path (ET-21a).** The signer is now on the
  submission path. It MUST NOT return anything to identity, or to anyone, that
  singles out a ballot's line or batch or attests to it. Identity has nothing
  to leak because it never receives it.
- **Ballots and sentiment stay apart.** The signer accepts `vote_cast` entries
  only and shares no store or pipe with any sentiment component.
- **The linkage map never leaves identity.** Nothing identity sends the signer
  or the ledger about a ballot is derived from the voter.

## Alternatives rejected

- **S-C: identity keeps signing at append** (today's text). It is the
  voter-to-line join S-C names.
- **S-C: identity appends whole batches.** The same join, and the ledger stops
  being the single writer.
- **S-C: ballots signed position-free**, like registrations. A captured ballot
  could then be replayed at any line (`ballot-replayed.ndjson`), and that would
  be ballot stuffing the log cannot see. Ballots keep HA-15.
- **S-C: the signer inside the ledger.** The single writer could then mint
  ballots alone, with no second component to check it.
- **S-C: blind-signature credentials now.** Identity v2 work, deferred by
  charter §11.
- **NS-2: a tail reservation with a timeout.** A slow or hostile registrant
  stalls the whole log, ballots included.
- **NS-2: reject and retry.** Livelocks under load.
- **NS-2: change HA-15 for every type.** Retroactive, which `evolution.md`
  forbids, and it would drop the binding ballots need.
- **Q-F: random nonces with a published derivation.** Deterministic RFC 8032
  signing already is a published derivation, with no extra input to trust.
- **Q-F: threshold signing (FROST) now.** Stronger, deferred for cost and
  maturity; reconsidered before the T10 freeze.
- **Decision 4: the signer as a separately stored part of identity.** Not
  chosen, because one service boundary would hold both halves. This would have
  kept the charter's old wording; Will chose to amend the charter instead.

## Consequences

- Phase 1 has four core services: ledger, verifier, identity and signer. The
  ledger now calls the signer; the "no calls to other services" rule becomes
  "calls only the signer's public API, on the ballot write path".
- A signer outage before the ledger holds a batch's signatures stalls ledger
  appends from the sign call until the signer answers; once the ledger
  holds them, a signer outage stalls nothing. An outage before sealing only
  delays ballots.
- The web client signs registrations without waiting for the ledger, but must
  first read the chain's genesis hash (below).
- An auditor with access to identity can compare its per-issue count of voters
  marked "voted" with the ballot count on the log; a mismatch shows stuffing or
  dropping. Whether to publish that count is a later decision.
- Still open, not settled here: key rotation and compromise (S-G), anchor
  contents (S-D), and the threshold-signing question above.

### Contract work this implies (a later PR; nothing in `contracts/` changes here)

1. **`participant_registered` v2 in `event-types.md`.** Payload as v1. New rule
   (call it ET-10a): `sig` MUST verify under `pubkey` over the registration
   preimage below. ET-4 to ET-4c, ET-11 and ET-12 apply unchanged. Bump the
   file version and add a `CONTRACTS-CHANGE.md` entry.
2. **A new HA rule in `hashing.md`** (call it HA-15a), applying only to
   `(participant_registered, 2)`, plus scoped exceptions in ES-32 and HA-16
   naming this pair (decision 2). HA-15 and every hashing rule stay as they
   are. The registration
   preimage MUST: start with its own fixed ASCII domain tag, distinct from
   `DOMAIN`, so it can never equal any `SIGN_PRE`; cover `type` and `version`;
   cover the chain's identity, the genesis hash (ET-7a), as 64 lowercase-hex
   characters, so a registration cannot be replayed onto another chain or a
   fork (Will's decision, 2026-10-21: keep chain binding); cover every payload key except `sig` (today only `pubkey`); and
   exclude `seq`, `ts` and `prev_hash`. Encodings reuse `ENC_STR` and `ENC_INT`.
   The exact tag bytes and a worked hand-verifiable example are the contracts
   PR's to pin.
3. **Informative and custody text:** ET-9a and the `vote_cast` introduction
   (registrar key held by the signer, not identity); ET-21's residuals restated
   for the split; a normative, log-unverifiable obligation beside ET-21a that
   the registrar signs deterministically per RFC 8032 (it belongs to neither
   verification stage, EV-15).
4. **Verifiers, then vectors (coupling rule, `memory/STATE.md`).** Both
   verifiers register `(participant_registered, 2)`, each built separately by
   `odc-verifier-builder` from the edited `contracts/` alone. The change is a
   no-op on the committed corpus (no v2 lines), so each may land alone. Vectors
   land with or after both, never before: today's verifiers report a v2 line
   `PARTIAL`, so a `VALID` v2 vector would turn CI red. Vectors needed: a valid
   v2; the NS-2 case (signed, then appended one line later) `VALID`; a v2
   appended twice `VALID`; a v2 signed with the v1 preimage `INVALID`; a v1
   signed with the v2 preimage `INVALID`; a v2 signed for another genesis hash
   `INVALID`; a v2 with an extra payload key `INVALID`; and the ET-4a/4b/4c
   non-canonical cases on v2.
5. **The ledger** writes only v2 registrations, and only after its embedded
   verifier registers v2 (EV-26 forbids appending an unregistered pair).
6. **T10** re-audits the v2 preimage and this split before the freeze.

### Documents reconciled

- `docs/implementation-plan.md`: updated in this PR (ledger and identity
  bullets; new signer service; build order).
- `memory/OPEN-QUESTIONS.md` and `-archive.md`: S-C, NS-2 and Q-F moved to
  the archive with pointers here; the "Registrar-side ballot privacy" entry
  notes that custody is settled here. Updated in this PR.
- `docs/charter.md` §10 item 6: **owed.** The amendment is approved by Will
  (Charter check) and lands in the follow-up PR below, not here.
- **Not updated here, owed:** `contracts/event-types.md` ET-9a, the
  `vote_cast` introduction and ET-21, plus `hashing.md` (the contracts PR
  above); `services/ledger/CLAUDE.md` (write-path bullet, `vote_cast` key
  "held by identity", custody bullet), `services/identity/CLAUDE.md`
  (registration and registrar bullets), `services/mcp/CLAUDE.md` and
  `services/web/CLAUDE.md` (who signs; v2 registration), and the root
  `CLAUDE.md` repo map (`services/signer`). Will decided (2026-10-21) that
  these land in **one follow-up PR together with the charter amendment**
  (branch `docs/charter-registrar-split`), and
  that it merges **before any ledger or identity lead starts**. `memory/STATE.md` is updated at merge time, by its owner.

## Charter check

- **P1 (the log is the only truth).** Unchanged: verifiers still check every
  ballot under `registrar_pk` and every registration under its `pubkey` from the
  log alone. Duplicate registrations are recorded, as ET-12 already allows.
- **P2 (one human, two planes).** Strengthened, not closed: no component is
  handed both a voter's identity and a ballot's line, but identity can narrow a
  ballot to the lines of one batch with its choice, sometimes to one line
  (decision 1's residual). Ballots and sentiment stay apart.
- **P3, P4.** Untouched.
- **§5 receipt-freeness.** Holds "against everyone but the registrar", now two
  components; ET-21a now binds the signer too.
- **§10 item 6 is amended, by Will's decision.** The charter says of the
  identity service: "It is also the ballot registrar: it decides who may vote,
  signs every accepted ballot, and in v1 is trusted by policy not to add, drop
  or link ballots". Decision 4 contradicts that. Will approved amending it on
  2026-10-21: the registrar role is split; identity decides who may vote; a
  separate signer service, holding no linkage map, signs every admitted
  ballot. This PR does not edit the charter. The amended wording is owed and
  lands in the follow-up PR with the CLAUDE.md files, before any ledger or
  identity lead starts. Until that PR merges, the charter's current wording
  stands and no code may be built against decision 4.

## Amendment 2026-12-09: batch sizing and seal idempotency (decision 5)

- **Status:** proposed. Asked for by the operator (Will) on 2026-12-09; it
  takes effect when the operator accepts it. Until then nothing below is built.
- **Settles:** the two open questions in `services/signer/API.md` ("Open
  questions (need an ADR-0043 amendment)") and `memory/STATE.md`'s "ADR-0043
  owes one line" (`seal_id`).

### Context

Batching exists for privacy, not for efficiency. Ballots wait in an open batch
that the signer stores only as counts per choice, so the log never shows when a
ballot arrived or in what order. `ballot_batch_min` keeps each batch large
enough that its members cannot be guessed (ET-21, ET-24, ET-25). The design
sets that minimum and no maximum.

That leaves one batch able to grow without limit. The ledger seals an issue at
most once per `ballot_batch_interval_ms`, and that interval has only a lower
bound (ET-14b, at least one minute), so a community may choose an hour or a
day. A non-last batch then holds every ballot of one interval. A ledger outage
while the signer still admits ballots adds the whole outage to it. The last
batch holds everything since the previous seal. None of these is bounded.

The size matters in one place: the Sign call carries every ballot of a batch
both ways. `services/signer/API.md` measures about 92 bytes per ballot in the
request and about 480 in the response, so 50,000 ballots exceed the proposed
4 MiB request limit and need a response of about 24 MB. The ledger holds its
writer lock for the whole call and appends the run in one transaction, so a
very large batch also lengthens the time every other append waits.

Two options were recorded:

- **(a) Cap admission.** The signer refuses new entries once the open batch is
  full, until the ledger seals. It needs a new Add entry refusal code. A
  definite refusal makes identity roll back, so the voter must vote again; a
  retryable code instead keeps the voter pending while identity retries.
- **(b) The last seal closes admission at once and returns a `more` flag**, and
  the ledger keeps sealing until the signer reports nothing left. It needs
  ledger API, client and storage changes.

### Decision 5

**5a. One seal may return several parts; the log still sees one batch.** A seal
closes the issue's entire open batch, as today. The signer then splits the
sealed ballots into `k` parts and returns each part with its own `batch_id` and
its own counts per choice. Each part is signed by its own Sign call, exactly as
a batch is signed today, so every rule of the Sign call holds per part: the
choice multiset must equal that part's sealed counts exactly, and each part is
signed at exactly one position. The ledger gives every part of one seal the
**same batch instant** (`ts`) and appends the parts one after another, in the
order the seal returned them, before any ballot of a later seal of that issue.
On the log, a batch is the maximal run of an issue's ballots that share one
`ts` (ET-24, ET-24a), so all parts of one seal are **one batch**: same size,
same tally, same instant as an unsplit seal would have produced. Events of
other issues, or operator events, MAY fall between two parts, as ET-24 already
allows between any batch's members.

**5b. How the signer splits.** Let `N` be the sealed total, `m` the issue's
`ballot_batch_min`, and `P` the signer's part size, a fixed signer constant
(the operator chooses its value; recommended 10,000). The signer uses

`k = min(ceil(N / P), max(1, floor(N / m)))` parts (and `k = 1` when `N = 0`),

and assigns ballots to parts by a uniformly random partition drawn with a
cryptographically secure generator, with part sizes differing by at most one.
Two properties follow:

- **Every part holds at least `m` ballots whenever `N ≥ m`.** So any prefix of
  a seal's parts is itself a legal batch under ET-24: if a later part is
  stranded (a signer that refuses it forever), the parts already on the log
  never form an under-size batch that is not the issue's last. A non-last seal
  always has `N ≥ m` (the signer refuses it `409 under_min` otherwise), so this
  holds for every non-last seal. A last seal with `N < m` has one part, as
  today.
- **No part holds more than `max(P, 2m)` ballots.** When `m ≤ P / 2`, which
  holds for every value an operator is likely to choose, no part exceeds `P`.
  At `P = 10,000` a Sign request is at most about 0.92 MB and its response
  about 4.8 MB. The signer's Sign request limit MUST admit the largest part it
  can return for that issue, so a large `m` never strands ballots.

When `N ≤ P` the seal returns one part, so a seal below the part size behaves
exactly as before this amendment.

**5c. Admission is never capped.** The signer never refuses an entry because a
batch is large. Add entry gains no refusal code, identity's rules are
unchanged, and no voter is turned away or kept waiting because of batch size.

**5d. `seal_id`.** The Seal call carries a `seal_id`: 128 random bits as 32
lowercase hex characters, chosen by the ledger and durably stored before the
call. It makes the seal idempotent across a crash between the signer sealing
and the ledger recording the answer.

1. The signer looks up `seal_id` before any other check except framing. A
   `seal_id` committed for the same `(issue_id, last)` returns the stored
   parts, unchanged, even after the issue's last seal. A `seal_id` committed
   for a different issue or a different `last` is refused
   `409 seal_conflict`.
2. A non-last seal below `ballot_batch_min` is refused `409 under_min`, seals
   nothing and records nothing, so a later call with the same `seal_id` is
   decided afresh: it seals if the batch now reaches the minimum and is
   refused `under_min` again if not.
3. The signer stores each committed `seal_id` with its issue, `last` and parts
   (ids and counts), and nothing else: no time, no arrival order, nothing about
   any entry. These records hold only what the log will show about the batch.

This writes down what the ledger already does (`services/ledger/API.md`,
"Seal") as a decision. It changes no built behaviour.

**5e. The order is still not arrival.** The signer holds counts only, so no
partition it can draw depends on arrival; the uniform random partition plus
the ledger's shuffle within each part gives a uniformly random order of the
whole batch, the same distribution the ledger's single shuffle gives today.
The ledger still chooses the order within each part and appends the parts in
the order the seal returned them, so "the ledger chooses the order" in "How
the append is coordinated" (the Sign bullet) and "The ledger stays the
producer" now means the order within each part.

### Why 5a, not (a) or (b)

- **(a) caps how fast an issue can take votes.** Every log batch of an issue
  needs its own instant (ET-24a), and the ledger seals at most once per
  interval, so an admission cap of `C` limits the issue to `C` ballots per
  interval. On a day-long interval that is `C` votes a day. Voters past it are
  either refused (and must vote again) or held pending for up to an interval,
  with identity retrying the whole time. Both are worse for voters.
- **(b) covers only the last seal.** A non-last batch can also exceed any limit,
  within one long interval or after a ledger outage. Extending (b) to non-last
  seals means sealing part of the open pool and leaving the rest open. Each
  part would then be a separate log batch at its own instant, so the log could
  still take at most one capped batch per interval, and draining a backlog
  after the last seal would need one new instant per batch: either waiting
  real intervals or stamping instants in the future. It also strains ET-25's
  "every ballot admitted to it" (a batch sealed with ballots left behind) and
  rule 1 (one open batch per issue).
- **5a changes nothing a voter or a reader sees.** The log batch, its instant,
  its size and its tally are what an unsplit seal would have produced, so no
  contract, vector or verifier changes. The split happens only between two
  operator-run services, and only the transport is bounded. Its cost is the
  same ledger work as (b): the Seal response, the ledger's seal storage, and
  the batcher.

Also considered: **the ledger splits, at Sign time.** Seal stays as it is; the
ledger shuffles the whole batch and sends it to the signer in pieces, and the
signer checks each piece against the counts still unsigned. It keeps the
whole order with the ledger, but the signer could check the full multiset only
at the last piece, where today it checks every call exactly. 5a keeps that
exact check on every call. **Compressing the Sign request** (choices as a bare
integer array) cuts the request about thirtyfold but not the response, and
moves the limit rather than removing it.

### Consequences

- The privacy properties hold. The signer still stores counts only, with no
  arrival order or time. Nothing new reaches identity, so there is still no
  receipt (ET-21a). Each part is signed at exactly one position. The log batch
  is unchanged, so `ballot_batch_min` and ET-21's bounds mean what they meant.
  Identity's residual in decision 1 is unchanged: it can tell which batch a
  ballot is in, never which part.
- A batch's size is no longer limited by transport. What remains is the
  ledger's own work: appending many parts takes the writer lock once per part,
  not once for the whole batch, which shortens each wait.
- **Residual: a very large `ballot_batch_min`.** Contracts set no upper bound
  on `ballot_batch_min`, and none can be added (ET-22a makes the parameters
  permanent per issue; narrowing a field is not additive). An issue whose
  minimum exceeds `P / 2` gets parts up to `2m` ballots. The operator's own
  issue-creation tooling should warn on such a value; nothing on the log
  changes.
- A part stranded after earlier parts of its seal were appended loses its
  ballots, as a stranded batch does today, and the parts already appended stay
  a legal batch (5b).

### Contracts

**No change to `contracts/`.** Parts are a property of the call between the
ledger and the signer; the log carries the same batches, instants, sizes and
order rules as before. ET-24, ET-24a and ET-25 (including rule 3, which bars
only ballots of another batch of the same issue between a batch's members) are
satisfied as written.

### Follow-up tickets this implies (none done here)

1. **Ledger: seal parts.** Change the Seal response in
   `services/ledger/src/clients/signer.ts` to a list of parts; store one seal
   result per part with its index (a new insert-only migration under
   `odc-storage`; `src/db/batching.ts`); in `src/batching/batcher.ts` sign and
   append every part at the seal's instant, in order, before any later seal
   of the issue; order `issueProgress.sealed` by instant, then part index; and
   make `issueProgress.closed` true only when **every** part of the last seal
   is complete (today it becomes true on the first completed part of a last
   seal, which would leave later parts unappended). The ledger checks that
   every part has `choice_count` counts and holds at least `ballot_batch_min`
   ballots unless the seal is the last with one part, and alerts otherwise.
   Update `tests/support/fake-signer.ts` and `services/ledger/API.md` ("Seal",
   and drop "ledger-proposed" from `seal_id`). Give the Sign response a size
   limit sized to a part of `max(P, 2m)` ballots.
2. **Signer API and lead.** Rewrite the Seal section of
   `services/signer/API.md` and `services/signer/CLAUDE.md` for parts, the
   split rule and `P`; set the Sign request limit per 5b; mark `seal_id` as
   settled. This lands before or with the signer's Seal and Sign code, which
   `services/signer/CLAUDE.md` already holds back for this amendment.
3. **Operator tooling: warn on a large `ballot_batch_min`** when building an
   `issue_created` (above `P / 2`). Small; it changes nothing on the log.
4. **Memory, at merge time:** `memory/STATE.md` "ADR-0043 owes one line"
   (`seal_id`) is settled by 5d once the operator accepts.

No identity change and no new refusal code: 5c leaves Add entry as it is.

### Documents reconciled (this amendment)

- `services/signer/API.md`, "Open questions (need an ADR-0043 amendment)":
  now points at this decision. **Updated in this PR.** Its Seal section, and
  `services/signer/CLAUDE.md`, still describe one batch per seal and call
  `seal_id` ledger-proposed; **owed**, follow-up 2.
- `services/ledger/API.md` ("Seal") and the ledger source: one batch per seal;
  `seal_id` marked "ADR-0043 does not name it". **Owed**, follow-up 1.
- `memory/STATE.md`: **owed at merge time** (follow-up 4), by its owner.
- `contracts/`, `docs/charter.md`, `docs/implementation-plan.md`,
  `services/identity/CLAUDE.md`: checked; none states a batch's maximum size,
  the Seal call's shape or `seal_id`, so none needs changing.

### Charter check (this amendment)

- **P1.** Unchanged: the log and its verification are untouched.
- **P2.** Unchanged: ballots still carry no voter fingerprint, the signer
  still holds counts only, and the parts' split cannot depend on arrival.
- **§5 receipt-freeness.** Holds as before: nothing new reaches identity or a
  voter, and the batch a ballot lands in is the one it would have landed in.
- **P3, P4.** Untouched.
