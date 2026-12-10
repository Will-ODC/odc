# signer — API

> **Status: Planned — not built.**
> `services/signer/` has no implementation yet. Seal, Declare, and Sign
> follow ADR-0043 decision 5. The ledger's parts follow-up updates its
> client and API docs for these calls. The built ledger client uses a single
> unauthenticated `LEDGER_SIGNER_URL`. The client and
> `services/ledger/API.md`’s “Calls the ledger makes” section need an mTLS update
> pending ADR-0053 build step 3.

## Ports and caller authentication

Both signer ports MUST use **mutual TLS (mTLS)** from day one and terminate
TLS inside the signer process. [ADR-0053](../../docs/decisions/0053-service-authentication-mtls.md)
sets certificate issuance, rotation, and trust rules. Keep the two separate
private-network ports as defense in depth (**signer-proposed**).

- **Admission port** (`SIGNER_ADMISSION_PORT`, private network) admits only
  `spiffe://<trust-domain>/identity`.
  - `POST /entries`
  - `DELETE /issues/{issue_id}/request-ids`
- **Ledger port** (`SIGNER_LEDGER_PORT`, private network) admits only
  `spiffe://<trust-domain>/ledger`.
  - `POST /issues/{issue_id}/seals`
  - `POST /seals/{seal_id}/parts`
  - `POST /batches/{batch_id}/signatures`

The signer identifies the caller by the client certificate's single URI SAN.
The trust domain comes from the signer's own certificate. Together, mTLS and
port separation prevent `ledger` from submitting ballots on its own (ADR-0043)
and prevent `identity` from sealing, declaring, or signing ballots (ET-21a,
ADR-0043).

All four TLS settings are required. `SIGNER_TLS_CERT`, `SIGNER_TLS_KEY`, and
`SIGNER_TLS_CA` hold the signer's certificate, private key, and CA bundle as
PEM text. `SIGNER_TLS_DENY` holds a comma-separated list of SHA-256
fingerprints of DER certificates, each 64 lowercase hex characters. It may
be empty. The signer refuses to start if it is unset or contains a malformed
fingerprint.

Under ADR-0053 decision 9, the signer refuses to start in any of these cases.

- Its own certificate is outside `odc-test` and its CA bundle contains a CA
  with a published test CA fingerprint, regardless of
  `ODC_ALLOW_TEST_CERTS`. The signer keeps the published fingerprints in an
  append-only list compiled into the service, including the other test CA.
- Its own certificate is outside `odc-test` and `ODC_ALLOW_TEST_CERTS=1`.
- Its own certificate is in `odc-test` and `ODC_ALLOW_TEST_CERTS` is unset.
  With an `odc-test` certificate and `ODC_ALLOW_TEST_CERTS=1`, the signer logs
  a warning at startup.

## Common conventions (signer-proposed where not set by `services/ledger/API.md`)

- **Content type:** JSON request and response bodies are `application/json`.
  `DELETE` endpoints take no request body.
- **Error envelope:** all error responses are `{ "error": "<code>" }`.
- **Definite refusal vs "no answer":** matches `services/ledger/API.md` and
  `services/ledger/src/clients/signer.ts`. Only a `4xx` whose body is
  `{ "error": "<code>" }` with one of that endpoint's documented refusal codes
  is a definite refusal. Everything else — a timeout, network error, `5xx`,
  `408`, `429`, an undocumented `4xx`, or a malformed `200` body — is "no
  answer", because `signer` may already have acted. Callers MUST retry on "no
  answer" with identical inputs.
- **Common transport/framing errors:** on either port, the signer closes the
  connection at the TLS layer if the client certificate is missing or wrong
  or the caller is not admitted. There is no HTTP response. An unknown path
  is `404 not_found`, a disallowed HTTP method is `405 method_not_allowed`
  (with `Allow`), a body over the endpoint's size
  limit is `413 payload_too_large`, a non-JSON body on a `POST` is
  `415 unsupported_media_type`, a malformed JSON body or wrong framing/keys is
  `400 bad_request`, and a server fault (including a registrar-key mismatch
  against `genesis.registrar_pk`) is `500 internal`.
- **Request body size limits (signer-proposed):** 1024 bytes on Add entry and
  Seal. See [Declare](#declare-post-sealsseal_idparts) and
  [Sign](#sign-part-post-batchesbatch_idsignatures) for their limits.
- **Exact JSON keys:** every `POST` endpoint rejects missing or unexpected keys
  with `400 bad_request`. Standard JSON object key order is accepted (the
  ledger sends `Sign` keys in a fixed order; `signer` accepts any key order).
- **On-demand ledger sync (signer-proposed):** `signer` caches known issues and
  `genesis.registrar_pk` from `GET /events?since=` on the ledger's public port,
  using no client certificate. Before returning `404 unknown_issue`, it
  refreshes once from `ledger`. If `ledger` is
  unreachable during that refresh, it returns `503 ledger_unavailable` (not
  `404`), which callers treat as "no answer" and retry.
- **No logging of ballot metadata (ADR-0043):** request bodies are never logged.
  Application logs, access logs, metrics, and traces never record timestamps
  together with `issue_id`, `choice`, or `request_id`. Add-entry places
  `issue_id` in the body (`POST /entries`), never the URL path, so
  infrastructure access logs cannot pair an issue with a time.

## Admission port (`identity` → `signer`)

### Add entry: `POST /entries`

Path, body shape, status code, and error codes are **signer-proposed**; the
crossing fields and semantics are fixed by ADR-0043.

Admit one unattributed ballot entry into an issue's open batch. `issue_id` is in
the request body, not the path, so infrastructure access logs never pair an
`issue_id` with a timestamp. Admission has no batch-size cap.

- **Request (`application/json`):**
  `{ "issue_id": "<64 lowercase hex>", "request_id": "<32 lowercase hex>", "choice": <int> }`.
  - `issue_id`: 64 lowercase hex characters.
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
  1. Validate exact request body shape, `issue_id` format, `request_id` format,
     and integer `choice` (`400 bad_request`).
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

Delete an issue's admitted `request_id` set. `identity` calls this only once
every push for that issue has a definite answer. `identity` learns that an issue
has had its last seal by calling this endpoint and treating
`409 issue_not_closed` as "not yet" (no separate close-status interface is
needed).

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
  - `409 issue_not_closed`: the issue has not yet had its `last` seal ("not
    yet").
- **Retryable ("no answer"):** `503 ledger_unavailable`, `500 internal`, `408`,
  `429`, timeouts, network errors, malformed responses.

## Ledger port (`ledger` → `signer`)

In the Sign call, “batch” and the wire name `batch_id` refer to one part of a
seal. On the log, all parts of a seal form one batch. The ledger gives every
part the same batch instant (`ts`) and appends them in part order before any
ballot of a later seal of the same issue. Operator events and ballots of other
issues may fall between parts (ET-24, ET-24a, ET-25).

The ledger checks whether a batch has reached its minimum by re-asking one live
`seal_id` per issue at most once per batch interval. A `409 under_min` keeps the
batch open for that retry.

### Seal: `POST /issues/{issue_id}/seals`

Close the issue's entire open batch in one transaction. A `last` seal also
closes admission for the issue. An already-admitted request ID can still be
acknowledged under the Add entry replay rules.

- **Path parameter** `issue_id` is 64 lowercase hex characters.
- **Request** `{ "seal_id": "<32 lowercase hex>", "last": <bool> }`.
  The ledger chooses a random 128-bit `seal_id` and stores it before calling.
- **Success** `200 { "counts": [<int>, ...], "k": <int>, "P": <int> }`.
  `counts` has one non-negative integer per choice. Its sum is the sealed total
  `N`. `k` is the number of parts. `P` is the configured part size the signer
  stored with the seal. The ledger derives the part IDs from `seal_id`.
- **Check order and idempotency** After framing, serialize the seal lookup,
  closed-state and minimum checks, count snapshot, and writes in one
  transaction against concurrent Seal and Add entry calls. If a ledger sync
  interrupts the transaction, restart the checks at the `seal_id` lookup
  (**signer-proposed**).
  1. Validate framing, exact keys, and the formats of `issue_id`, `seal_id`, and
     `last` (`400 bad_request`).
  2. Look up `seal_id` before any other check. A committed seal for the same
     `(issue_id, last)` returns the stored `counts`, `k`, and `P`, even after
     the issue closes. A different issue or `last` value returns
     `409 seal_conflict`.
  3. Look up the issue, with one on-demand ledger sync on a miss. An unknown
     issue returns `404 unknown_issue` (or `503 ledger_unavailable` if the
     sync fails).
  4. An issue already closed by a different seal returns `409 issue_closed`.
  5. A non-last seal below `ballot_batch_min` returns `409 under_min`. The
     batch stays open and the signer stores nothing. A retry with the same
     `seal_id` is evaluated afresh.
  6. Close the entire open batch, store `(seal_id, issue_id, last, counts, k, P)`,
     and close admission if this is the last seal. Commit and return the stored
     outcome.
- **Definite refusals** are `404 unknown_issue`, `409 issue_closed`,
  `409 seal_conflict`, and `409 under_min`. Framing errors and
  `503 ledger_unavailable` are “no answer” to the ledger under the common
  conventions above.

### Part sizes and the ledger's draw

Let `m` be the issue's `ballot_batch_min`. Both services use the same
configured `P` (10,000 recommended). The ledger checks the returned `P`
against its own, checks that the counts have `choice_count` entries and total at
least `m` for a non-last seal, and checks that `k` follows the rule below.
A failed check raises an ALERT and leaves the seal pending. Both services use
the stored `P` for all later steps of that seal. Change `P` on both services
together, only when every stored seal's parts are complete.

- `k = min(ceil(N / P), max(1, floor(N / m)))`, with `k = 0` when `N = 0`.
  When `0 < N ≤ P`, there is one part.
- For `k > 0`, the first `N mod k` parts hold `ceil(N / k)` ballots each,
  and the rest hold `floor(N / k)` each. Sizes differ by at most one, with
  larger parts first.
- The ledger names part `i` as `<seal_id>-<i>`, with `i` a decimal index
  starting at zero.

The ledger expands the sealed counts into choices, shuffles the entire
multiset with a cryptographically secure random number generator, and cuts it
into consecutive parts of the required sizes. This fixes both part membership
and order within each part. It checks the sizes and choice totals before
storing the draw. A failed check raises an ALERT and leaves the seal pending.
The ledger writes the seal outcome and all parts in one transaction before
declaring. In ledger storage, a seal outcomes table and a
parts table replace `batch_seal_results`. The outcomes store `seal_id`,
`counts`, `k`, and `P`. The parts store `seal_id`, part index, `batch_id`, and
the part's ordered choices. Sign requests and completions reference the part's
`batch_id`. Once the draw is stored, the ledger never redraws it.

The ledger closes the issue when every part of its last seal is complete.
For a zero-ballot last seal (`k = 0`), the ledger closes the issue as soon as
it stores the outcome, with no part rows, Declare call, or Sign call.

### Declare: `POST /seals/{seal_id}/parts`

The path, JSON envelopes, and refusal codes are **signer-proposed**. The
ledger declares every part in one call before signing any part of the seal.

- **Path parameter** `seal_id` is 32 lowercase hex characters.
- **Request** `{ "parts": [{ "batch_id": "<seal_id>-<i>", "counts": [<int>, ...] }, ...] }`.
  Parts are in index order. Each `counts` array has one non-negative integer
  per choice.
- **Body size limit (signer-proposed)** One part's entry is under 2 KiB:
  `choice_count ≤ 64` (ET-14a), each count at most 20 digits, and a
  `batch_id` of at most 128 characters. The request limit is therefore
  `(k + 1) × 2 KiB`, using `k` from the stored seal outcome, so all `k` parts
  fit in one call.
- **Success** `200 { "status": "declared" }`.
- **Checks and commit**
  1. Validate framing, exact keys, and field types (`400 bad_request`).
  2. Look up the committed seal (`404 unknown_seal` if absent). If it
     already has a declaration, return the stored success for an identical
     declaration or `409 declaration_conflict` for a different one.
  3. Using the seal's stored `P`, check that there are exactly `k` parts
     and that their IDs, order, and sizes follow the rule above. Each part
     must have at least `m` ballots, except for a last seal with
     `0 < N < m`, which has one part. Check that the counts sum to the
     sealed counts choice by choice. A zero-part seal or a declaration that
     fails these checks returns `409 invalid_parts`.
  4. Commit all part counts as one declaration. Concurrent calls for the
     same seal follow the same idempotency rule.
- **Definite refusals** are `404 unknown_seal`, `409 declaration_conflict`,
  and `409 invalid_parts`. On a refusal the ledger raises an ALERT and
  leaves the seal pending. On a refusal or “no answer,” it retries with the
  stored draw, unchanged. The ledger limits refusal alerts to one per minute
  per issue.

### Sign part: `POST /batches/{batch_id}/signatures`

Path, request fields, response shape, and the existing refusal codes
(`404 unknown_batch`, `409 position_taken`, `409 payload_mismatch`,
`409 counts_mismatch`) match `services/ledger/API.md` and `SIGN_REFUSALS` in
`services/ledger/src/clients/signer.ts`. Durable-commit timing on timeout,
folding ET-23 `ts` quantization and `first_seq` checks into
`409 payload_mismatch`, and accepting any JSON key order
are **signer-proposed**.

`409 seal_not_declared` and the Declare refusal codes are not yet in
`SIGN_REFUSALS`; until the ledger's parts ticket (#803) adds them, the built
ledger client treats them as "no answer" and retries.

Sign every ballot of a declared part in one call, chaining `prev_hash` and
computing `hash` in the ledger's exact order, at **exactly one position**.

- **Path parameter** `batch_id` is the part ID, within the wire format of
  1–128 characters of `[A-Za-z0-9_-]`.
- **Body size limits (signer-proposed)** At `P = 10000` and `m ≤ P / 2`,
  the request limit is 1 MiB and the response limit is 5 MiB (the largest
  part's bodies are about 0.92 MB and 4.8 MB). In general a part can hold
  up to `max(P, 2m)` ballots. Set the signer's request limit and the ledger's
  response limit to 1 MiB and 5 MiB respectively, each multiplied by
  `ceil(max(P, 2m) / 10000)` using the seal's stored `P`.
- **Request (`application/json`):**
  `{ "issue_id": "<64 lowercase hex>", "first_seq": <int>, "ts": "<ES-20>", "first_prev_hash": "<64 lowercase hex>", "payloads": [{ "issue_id": "<64 lowercase hex>", "choice": <int> }, ...] }`.
  - `issue_id`: must equal the part's `issue_id`.
  - `first_seq`: canonical integer `> issue_created.seq` (and
    `first_seq + payloads.length - 1 <= 2^53 - 1`).
  - `ts`: valid ES-20 UTC timestamp, quantized to the issue's
    `ballot_batch_interval_ms` (ET-23).
  - `first_prev_hash`: 64 lowercase hex characters (the `hash` of the event at
    `first_seq - 1`).
  - `payloads`: non-empty array of `{ "issue_id", "choice" }` objects in the
    ledger's chosen append order (not arrival order; ET-25). Exact keys only.
    (`ledger` never calls `Sign` on a zero-ballot `last` seal.)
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
     - Look up the part's seal and committed declaration. Refuse an unknown
       part with `404 unknown_batch`. If the seal has that part index but no
       committed declaration, return `409 seal_not_declared` (**signer-proposed**).
     - **If a first sign-call record already exists for `batch_id`:**
       - Compare incoming `(issue_id, first_seq, ts, first_prev_hash, payloads)`
         for exact equality (including `payloads` order) against the stored
         record.
       - If identical, exit the transaction and compute/return the deterministic
         `200 { "events": [...] }`.
       - If anything differs, return `409 position_taken`.
     - **If no sign-call record exists yet for `batch_id`:**
       - Validate before committing so an invalid call never locks the part:
         - `issue_id` differs from the part's `issue_id`, any payload's
           `issue_id` differs, any payload's `choice`
           is outside `[0, choice_count - 1]`, `ts` is not quantized to the
           issue's `ballot_batch_interval_ms` (ET-23), or `first_seq` is not
           `> issue_created.seq` (or `first_seq + len - 1 > 2^53 - 1`) →
           `409 payload_mismatch`.
         - Multiset of `choice` values in `payloads` does not equal the part's
           declared `counts` exactly → `409 counts_mismatch`.
       - **Durably commit** `(batch_id, issue_id, first_seq, ts, first_prev_hash, payloads)`
         **before** computing or returning any signature.
  4. After commit, deterministically sign and chain the events in order and
     return `200 { "events": [...] }`.
  - **Timeout consequence:** if the first call times out _before_ the database
    commit, no position is recorded, and `ledger`'s identical retry (replayed
    from its persisted sign request) commits and succeeds. If it times out
    _after_ the commit (during signing or on the response wire), the position is
    already locked: `ledger`'s identical retry returns the exact same signed
    run, and any attempt to sign the part at a different position is refused
    with `409 position_taken`. Each part is signed at one position.
- **Documented refusal codes**
  - `404 unknown_batch` if `batch_id` does not name a part of a committed seal.
  - `409 seal_not_declared` if the seal has no committed declaration.
  - `409 position_taken`: `batch_id` already has committed sign inputs that
    differ from this request in any field or payload order.
  - `409 payload_mismatch`: top-level `issue_id` or any payload's `issue_id`
    does not match the part's `issue_id`, a payload's `choice` is out
    of range, `ts` is not quantized to the issue's `ballot_batch_interval_ms`
    (ET-23), `first_seq` is not `> issue_created.seq` (or overflows
    `2^53 - 1`).
  - `409 counts_mismatch`: payloads' `(issue_id, choice)` multiset does not
    equal the part's declared `counts` exactly.
- **Framing/retryable errors ("no answer" to `ledger`):** `400 bad_request`
  (malformed JSON, missing/extra keys, wrong types, malformed `ts` or
  `first_prev_hash`), `500 internal`, `408`, `429`, timeouts, network errors,
  malformed responses.

## Decision record

[ADR-0043 decision 5](../../docs/decisions/0043-registrar-signer-and-position-free-registration.md#decision-5)
settles seal sizing and `seal_id` idempotency.
