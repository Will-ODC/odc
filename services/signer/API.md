# signer — API

> **Status: Planned — not built.**
> `services/signer/` has no implementation yet. Endpoints and rules fixed by
> ADR-0043 and the already-built `ledger` client (`services/ledger/API.md`) are
> shown as specified; every choice left open by ADR-0043 is marked
> **signer-proposed**.

## Ports and caller separation (signer-proposed)

`signer` listens on two private-network ports so each caller can reach only its
own endpoints. Neither port is public.

- **Admission port** (`SIGNER_ADMISSION_PORT`, private network reachable by
  `identity` only):
  - `POST /issues/{issue_id}/entries`
  - `DELETE /issues/{issue_id}/request-ids`
- **Ledger port** (`SIGNER_LEDGER_PORT`, private network reachable by `ledger`
  only):
  - `GET /issues/{issue_id}/open-batch`
  - `POST /issues/{issue_id}/seals`
  - `POST /batches/{batch_id}/signatures`

Separating ports prevents `ledger` from submitting ballots on its own (ADR-0043)
and prevents `identity` from sealing batches, checking readiness, or signing
(ET-21a, ADR-0043), while matching `ledger`'s current unauthenticated
`LEDGER_SIGNER_URL` client. Bind both ports to private networks only; add
per-caller transport auth (mTLS or bearer tokens) before production deployment.

## Common conventions (signer-proposed where not set by `services/ledger/API.md`)

- **Content type:** JSON request and response bodies are `application/json`.
  `GET` and `DELETE` endpoints take no request body.
- **Error envelope:** all error responses are `{ "error": "<code>" }`.
- **Definite refusal vs "no answer":** matches `services/ledger/API.md`. Only a
  `4xx` whose body is `{ "error": "<code>" }` with one of that endpoint's
  documented refusal codes is a definite refusal. Everything else — a timeout,
  network error, `5xx`, `408`, `429`, an undocumented `4xx`, or a malformed
  `200` body — is "no answer", because `signer` may already have acted. Callers
  MUST retry on "no answer" with identical inputs.
- **Common transport/framing errors:** on either port, an unknown path is
  `404 not_found`, a disallowed HTTP method is `405 method_not_allowed` (with
  `Allow`), a body over the endpoint's size limit is `413 payload_too_large`, a
  non-JSON body on a `POST` is `415 unsupported_media_type`, and a server fault
  (including a registrar-key mismatch against `genesis.registrar_pk`) is
  `500 internal`.
- **Body size limits (signer-proposed):** 1024 bytes on all endpoints except
  `POST /batches/{batch_id}/signatures`, which allows up to 4,194,304 bytes
  (4 MiB).
- **Exact JSON keys:** every `POST` endpoint rejects missing or unexpected keys
  with `400 bad_request`. Standard JSON object key order is accepted (the
  ledger sends `Sign` keys in a fixed order; `signer` accepts any key order).
- **On-demand ledger sync (signer-proposed):** `signer` caches known issues and
  `genesis.registrar_pk` from `ledger`'s `GET /events?since=`. Before returning
  `404 unknown_issue`, it refreshes once from `ledger`. If `ledger` is
  unreachable during that refresh, it returns `503 ledger_unavailable` (not
  `404`), which callers treat as "no answer" and retry.
- **No logging of ballot metadata (ADR-0043):** request bodies are never logged.
  Logs, metrics, and traces never record timestamps together with `issue_id`,
  `choice`, or `request_id`.

## Admission port (`identity` → `signer`)

### Add entry: `POST /issues/{issue_id}/entries`

Path, body shape, status code, and error codes are **signer-proposed**; the
crossing fields and semantics are fixed by ADR-0043.

Admit one unattributed ballot entry into the issue's open batch.

- **Path parameter:** `issue_id` — 64 lowercase hex characters.
- **Request (`application/json`, max 1024 bytes):**
  `{ "request_id": "<32 lowercase hex>", "choice": <int> }`.
  - `request_id`: 128-bit random lowercase hex (`^[0-9a-f]{32}$`,
    **signer-proposed**), chosen fresh by `identity` per ballot push and used
    only for idempotency. Never derived from the voter.
  - `choice`: canonical non-negative integer (`0 <= choice < choice_count`).
  - No other keys are allowed. Any extra field (including any voter-derived
    field) is rejected with `400 bad_request`.
- **Success (`200`, `application/json`):** `{ "status": "accepted" }`. Returns
  nothing else — no `batch_id`, `seq`, `ts`, `sig`, `hash`, count, or replay
  flag (ET-21a).
- **Check order and idempotency:**
  1. Validate `issue_id` format and exact request body shape (`400 bad_request`).
  2. Look up `issue_id` (with one on-demand ledger sync on miss):
     `404 unknown_issue` (or `503 ledger_unavailable`).
  3. Validate `0 <= choice < choice_count` (`422 invalid_choice`).
  4. Atomically in one transaction:
     - If `request_id` is already in this issue's admitted set, return
       `200 { "status": "accepted" }` without incrementing any count — **even if
       the issue's `last` seal has already been committed** (ADR-0043, ET-20).
       Because `signer` stores nothing beside `request_id` (no `choice`, no
       order, no time), it does not compare `choice` on replay.
     - If the issue is closed (its `last` seal has been committed), return
       `409 issue_closed`.
     - Otherwise, insert `(issue_id, request_id)` into the unordered admitted
       set, increment the open batch's `counts[choice]` by 1, and return
       `200 { "status": "accepted" }`.
- **Documented refusal codes (definite refusals; `identity` rolls back the
  pending voter mark and discards `request_id`):**
  - `400 bad_request`: malformed JSON, invalid `issue_id` or `request_id`,
    non-integer `choice`, or missing/extra keys.
  - `404 unknown_issue`: `issue_id` is not an `issue_created` on the log.
  - `422 invalid_choice`: `choice` is outside `[0, choice_count - 1]`.
  - `409 issue_closed`: the issue's `last` seal has been committed and
    `request_id` is not in the issue's admitted set.
- **Retryable ("no answer"; `identity` keeps the voter pending and retries with
  the same `request_id`):** `503 ledger_unavailable`, `500 internal`, `408`,
  `429`, timeouts, network errors, malformed responses.

### Release issue: `DELETE /issues/{issue_id}/request-ids`

Path, method, response body, and error codes are **signer-proposed**; the
precondition and deletion semantics are fixed by ADR-0043.

Delete an issue's admitted `request_id` set. `identity` calls this only after
the issue's `last` seal and once every push for that issue has a definite
answer.

- **Path parameter:** `issue_id` — 64 lowercase hex characters.
- **Request:** no body (non-empty body is `400 bad_request`).
- **Success (`200`, `application/json`):** `{ "status": "released" }`. Returns
  no count of deleted IDs and no timestamp. Idempotent: calling again after the
  set is already deleted returns `200 { "status": "released" }`.
- **Check order:**
  1. Validate `issue_id` format (`400 bad_request`).
  2. Look up `issue_id` (with one on-demand ledger sync on miss):
     `404 unknown_issue` (or `503 ledger_unavailable`).
  3. Verify the issue's `last` seal has been committed; if not, refuse
     `409 issue_not_closed` and delete nothing.
  4. Delete all rows for `issue_id` from the admitted `request_id` set and
     return `200 { "status": "released" }`.
- **Documented refusal codes:**
  - `400 bad_request`: invalid `issue_id` or unexpected request body.
  - `404 unknown_issue`: `issue_id` is not an `issue_created` on the log.
  - `409 issue_not_closed`: the issue has not yet had its `last` seal.
- **Retryable ("no answer"):** `503 ledger_unavailable`, `500 internal`, `408`,
  `429`, timeouts, network errors, malformed responses.

## Ledger port (`ledger` → `signer`)

### Open-batch readiness (cheap "batch at minimum?" read): `GET /issues/{issue_id}/open-batch`

**Signer-proposed** (answers the ledger's open point for a cheap "batch at
minimum?" read without allocating or storing a `seal_id` on quiet issues).

Check whether an issue's open batch currently meets `ballot_batch_min` and
whether the issue is closed.

- **Path parameter:** `issue_id` — 64 lowercase hex characters.
- **Request:** no body.
- **Success (`200`, `application/json`):**
  `{ "at_min": <bool>, "closed": <bool> }`.
  - `closed`: `true` if the issue's `last` seal has been committed, else
    `false`.
  - `at_min`: `false` when `closed` is `true`; otherwise `true` iff the open
    batch's total ballot count is `>= ballot_batch_min`.
  - **Privacy invariant:** never returns per-choice counts, total count,
    `batch_id`, or any timestamp.
  - Advisory read: `ledger` still seals atomically via
    `POST /issues/{issue_id}/seals`.
- **Documented refusal codes:**
  - `400 bad_request`: invalid `issue_id`.
  - `404 unknown_issue`: `issue_id` is not an `issue_created` on the log.
- **Retryable ("no answer"):** `503 ledger_unavailable`, `500 internal`, `408`,
  `429`, timeouts, network errors, malformed responses.

### Seal: `POST /issues/{issue_id}/seals`

Path, request, response, `seal_id` idempotency, and the four `404`/`409` codes
match `services/ledger/API.md` (where `seal_id` and `under_min` retry behavior
were marked ledger-proposed; **confirmed here**). Zero-ballot `last` seal
behavior, `batch_id` format, and `400 bad_request` are **signer-proposed**.

Atomically close an issue's open batch and return its `batch_id` and counts per
choice.

- **Path parameter:** `issue_id` — 64 lowercase hex characters.
- **Request (`application/json`, max 1024 bytes):**
  `{ "seal_id": "<32 lowercase hex>", "last": <bool> }`.
  - `seal_id`: 32 lowercase hex characters (`^[0-9a-f]{32}$`), chosen and
    persisted by `ledger` before calling.
  - `last`: boolean. `true` seals the issue's final batch and permanently closes
    the issue to new entries.
- **Success (`200`, `application/json`):**
  `{ "batch_id": "<32 lowercase hex>", "counts": [<int>, ...] }`.
  - `batch_id`: random, non-sequential 32 lowercase hex characters
    (**signer-proposed**; fits `ledger`'s `<1-128 of [A-Za-z0-9_-]>` rule).
  - `counts`: array of non-negative integers of length `choice_count`, where
    `counts[c]` is the ballot count for choice `c`.
  - **Zero-ballot `last` seal (signer-proposed):** if `last` is `true` and the
    open batch holds 0 ballots, the seal still succeeds with `200`, a
    `batch_id`, and all-zero `counts` (length `choice_count`), and permanently
    closes the issue. `ledger` sees total count 0 and does not call `Sign`.
- **Check order and idempotency (in one atomic transaction):**
  1. Validate `issue_id`, `seal_id`, `last`, and exact keys (`400 bad_request`).
  2. Look up `seal_id` **before** checking `issue_closed`:
     - If `seal_id` was committed for this exact `(issue_id, last)`, return the
       stored `200 { "batch_id", "counts" }` — even if the issue is now closed.
     - If `seal_id` was committed for a different `issue_id` or different
       `last`, return `409 seal_conflict`.
  3. Look up `issue_id` (with one on-demand ledger sync on miss):
     `404 unknown_issue` (or `503 ledger_unavailable`).
  4. If the issue is already closed (a `last: true` seal was committed under
     another `seal_id`), return `409 issue_closed`.
  5. If `last` is `false` and the open batch total is `< ballot_batch_min`:
     seal nothing, do **not** record `seal_id`, leave the open batch untouched,
     and return `409 under_min`. A later call with the same `seal_id` is
     evaluated afresh.
  6. Otherwise: snapshot `counts`, reset the open batch to zeros (or mark the
     issue closed if `last` is `true`), persist the sealed batch and
     `seal_id -> (issue_id, last, batch_id, counts)`, and return `200`.
- **Documented refusal codes:**
  - `404 unknown_issue`: `issue_id` is not an `issue_created` on the log.
  - `409 under_min`: `last` is `false` and open-batch total `< ballot_batch_min`
    (batch stays open; `seal_id` not recorded).
  - `409 issue_closed`: the issue already has a committed `last` seal under a
    different `seal_id`.
  - `409 seal_conflict`: `seal_id` was already committed for a different
    `issue_id` or a different `last`.
  - `400 bad_request` (**signer-proposed**): malformed JSON, invalid `issue_id`
    or `seal_id`, non-boolean `last`, or missing/extra keys.
- **Retryable ("no answer"):** `503 ledger_unavailable`, `500 internal`, `408`,
  `429`, timeouts, network errors, malformed responses.

### Sign batch: `POST /batches/{batch_id}/signatures`

Path, request, response, and the four `404`/`409` codes match
`services/ledger/API.md`. Durable-commit timing on timeout, `409 empty_batch`,
`409 invalid_ts`, `400 bad_request`, and accepting standard JSON key order are
**signer-proposed**.

Sign every ballot of a sealed batch in one call, chaining `prev_hash` and
computing `hash` in the ledger's exact order, at **exactly one position**.

- **Path parameter:** `batch_id` — 1–128 characters of `[A-Za-z0-9_-]`.
- **Request (`application/json`, max 4,194,304 bytes):**
  `{ "issue_id": "<64 lowercase hex>", "first_seq": <int>, "ts": "<ES-20>", "first_prev_hash": "<64 lowercase hex>", "payloads": [{ "issue_id": "<64 lowercase hex>", "choice": <int> }, ...] }`.
  - `issue_id`: must equal the sealed batch's `issue_id`.
  - `first_seq`: canonical integer `> issue_created.seq` (and
    `first_seq + payloads.length - 1 <= 2^53 - 1`).
  - `ts`: valid ES-20 UTC timestamp, quantized to the issue's
    `ballot_batch_interval_ms` (ET-23).
  - `first_prev_hash`: 64 lowercase hex characters (the `hash` of the event at
    `first_seq - 1`).
  - `payloads`: array of `{ "issue_id", "choice" }` objects in the ledger's
    chosen append order (not arrival order; ET-25). Exact keys only.
- **Success (`200`, `application/json`):**
  `{ "events": [<full vote_cast v1 envelope>, ...] }`.
  One `vote_cast` v1 event envelope per payload, in the exact index order sent:
  - `seq = first_seq + index`
  - `type = "vote_cast"`, `version = 1`
  - `payload = { "issue_id", "choice", "sig" }` where `sig` is the deterministic
    RFC 8032 §5.1.6 Ed25519 signature by the registrar key over `SIGN_PRE`
    (HA-15, HA-16)
  - `ts = <request ts>`
  - `prev_hash = first_prev_hash` for index 0, and `events[index - 1].hash` for
    index `> 0`
  - `hash` = canonical event hash covering all six content fields including
    `sig` (HA-13)
- **Durable position recording and timeout rule (signer-proposed; answers the
  ledger's open point):**
  1. Validate framing and request syntax (`400 bad_request`).
  2. Verify the loaded registrar key matches `genesis.registrar_pk`
     (`500 internal` if not).
  3. In one atomic, row-locked database transaction on `batch_id`:
     - Look up the sealed batch (`404 unknown_batch` if absent).
     - **If a first sign-call record already exists for `batch_id`:**
       - Compare incoming `(issue_id, first_seq, ts, first_prev_hash, payloads)`
         for exact equality (including `payloads` order) against the stored
         record.
       - If identical, exit the transaction and compute/return the deterministic
         `200 { "events": [...] }`.
       - If anything differs, return `409 position_taken`.
     - **If no sign-call record exists yet for `batch_id`:**
       - Validate before committing so an invalid call never locks the batch:
         - Total sealed count is 0 → `409 empty_batch`.
         - `issue_id` differs from the batch's `issue_id`, or any payload's
           `issue_id` differs, or any payload's `choice` is outside
           `[0, choice_count - 1]` → `409 payload_mismatch`.
         - Multiset of `choice` values in `payloads` does not equal the sealed
           batch's `counts` exactly → `409 counts_mismatch`.
         - `ts` is not quantized to the issue's `ballot_batch_interval_ms` →
           `409 invalid_ts`.
         - `first_seq <= issue_created.seq` or `first_seq + len - 1 > 2^53 - 1`
           → `400 bad_request`.
       - **Durably commit** `(batch_id, issue_id, first_seq, ts, first_prev_hash, payloads)`
         **before** computing or returning any signature.
  4. After commit, deterministically sign and chain the events in order and
     return `200 { "events": [...] }`.

  **Timeout consequence:** if the first call times out _before_ the database
  commit, no position is recorded, and `ledger`'s identical retry (replayed from
  its persisted sign request) commits and succeeds. If it times out _after_ the
  commit (during signing or on the response wire), the position is already
  locked: `ledger`'s identical retry returns the exact same signed run, and any
  attempt to sign the batch at a different position is refused with
  `409 position_taken`. A batch can never be signed at two positions.

- **Documented refusal codes:**
  - `404 unknown_batch`: `batch_id` does not name a sealed batch.
  - `409 position_taken`: `batch_id` already has committed sign inputs that
    differ from this request in any field or payload order.
  - `409 payload_mismatch`: top-level `issue_id` or any payload's `issue_id`
    does not match the sealed batch's `issue_id`, or a payload's `choice` is out
    of range.
  - `409 counts_mismatch`: payloads' `(issue_id, choice)` multiset does not
    equal the sealed batch's `counts` exactly.
  - `409 empty_batch` (**signer-proposed**): the sealed batch has zero ballots
    (an empty `last` seal).
  - `409 invalid_ts` (**signer-proposed**): `ts` is not quantized to the issue's
    `ballot_batch_interval_ms` (ET-23).
  - `400 bad_request` (**signer-proposed**): malformed JSON, missing/extra keys,
    wrong types, malformed `ts` or `first_prev_hash`, or `first_seq` not
    `> issue_created.seq`.
- **Retryable ("no answer"):** `500 internal`, `408`, `429`, timeouts, network
  errors, malformed responses.
