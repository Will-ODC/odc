# ledger — API

The ledger listens on two ports.

- **Public** (`LEDGER_PUBLIC_PORT`): the read API. Unauthenticated, read-only.
  It exposes only what is already in the export (`contracts/read-api.md`).
- **Internal** (`LEDGER_INTERNAL_PORT`): the write path and the operator's
  close call. It requires mutual TLS (ADR-0053; see "Internal port" below):
  only a caller holding a certificate the ledger admits can open a
  connection, and each caller may make only its own calls. Bind it to a
  private interface too (`LEDGER_INTERNAL_HOST`); the private network stays as
  a second layer.

Ballots are never submitted to the ledger. They reach the log only through
batches the ledger seals and the signer signs (see "Calls the ledger makes").

All error bodies are `{ "error": "<code>" }`, plus the fields named below.
On either port, an unknown path is `404 not_found`, a body over the port's
size limit is `413 payload_too_large`, a body whose content type is neither
JSON nor plain text is `415 unsupported_media_type`, and a server fault is
`500 internal`.
Request bodies are never logged.

## Operator decisions this API follows

Will chose these on 2026-10-21, during ledger planning. They are recorded here
because they shape the endpoints below.

- **Operator events are a conditional append (D2).** The operator signs
  `genesis` and `issue_created` against the head it read and submits them to
  `POST /appends`. If the tail has moved, the answer is `409 stale_tail` with
  the current head, and the operator re-signs. The endpoint is on the internal
  port only, and the ledger never holds the operator key.
- **Identity submits registrations (ADR-0043 decision 2).**
  `POST /appends` accepts `participant_registered` version 2 from `identity`
  only; a v1 registration, or any registration from `operator`, is
  `403 caller_not_allowed`. The ledger's checker verifies v1 and v2
  registrations in exports.
- **An operator-signed close call seals an issue's last batch (D4).**
  `POST /issues/{issue_id}/close`, signed by the chain's `operator_pk`, seals
  the issue's open batch as its last (ET-24, ET-25). Without it an issue's
  batches are only ever sealed at `ballot_batch_min` or more.

## Public port

The public port's request-body limit is 1024 bytes.

### `GET /events?since={seq}&limit={n}`

Exactly `contracts/read-api.md` RA-1 to RA-13.

- `since`: canonical non-negative integer (ES-5); exclusive; default `0`.
- `limit`: canonical positive integer; default `1000`; values above `1000` are
  clamped to `1000`.
- `200`, `application/json`: `{ "events": [...], "next": <int|null>, "head": "<64 hex>" }`.
  Events are full envelopes, ascending and contiguous, byte-identical in
  content to their export lines. `next` is the `seq` of the last event in the
  page when the server holds a later event, else `null`. `head` is the hash of
  the highest-`seq` event held, or 64 zeros when the log is empty.
- `since` beyond the head: `200` with `events: []`, `next: null` (RA-12).
- `400 bad_since`, `400 bad_limit` (RA-11): non-canonical or negative value, or
  `limit=0`. No partial page.
- `POST`, `PUT`, `DELETE`, `PATCH` on `/events`: `405 method_not_allowed`,
  with `Allow: GET, HEAD` (RA-13).

### `GET /head`

- `200`, `application/json`: `{ "seq": <int>, "hash": "<64 hex>" }`. For an
  empty log, `seq` is `0` and `hash` is 64 zeros. Advisory, like RA-8: it is
  not an anchor.

### `GET /export`

- `200`, `application/x-ndjson`: the whole log as an `export-format.md` file,
  streamed in `seq` order. Every line ends in LF (EX-4); an empty log is a
  zero-length body (EX-6). The bytes are the stored canonical lines, so the
  response verifies exactly as the log does.

## Internal port

### Mutual TLS and admitted callers (ADR-0053)

The internal port speaks HTTPS only, TLS 1.3 only, with ECDSA P-256 keys and
SHA-256 signatures. There is no plaintext mode and no setting that turns TLS
off, and no session resumption: every connection is a full handshake whose
client certificate is verified afresh. The ledger presents its own
certificate and requires one from the caller.

A connection is accepted only when the caller's certificate chains to the
ledger's CA bundle (`LEDGER_TLS_CA`, never the system's public roots), is inside
its validity window, carries the client-authentication extended key usage (a
certificate with no extended key usage is refused too), is not on the
deny list (`LEDGER_TLS_DENY`), and has **exactly one** URI SAN, of the form
`spiffe://<trust domain>/<service>`, whose trust domain is the trust domain of
the ledger's own certificate. That URI SAN names the caller. The common name,
DNS names, IP address and request headers (`X-Forwarded-Client-Cert` or any
other) are never used to identify a caller.

| Caller                             | May call                                                                               |
| ---------------------------------- | -------------------------------------------------------------------------------------- |
| `spiffe://<trust domain>/identity` | `POST /appends` with `participant_registered` version 2 only                           |
| `spiffe://<trust domain>/operator` | `POST /appends` with `genesis` or `issue_created`, and `POST /issues/{issue_id}/close` |

Refusals:

- **At the TLS layer, with no HTTP response** (the connection is closed): no
  certificate; one that does not chain to the CA bundle, has expired or is not
  yet valid, or lacks the client-authentication usage; one whose SHA-256
  fingerprint is on the deny list; one with no URI SAN or several; one in
  another trust domain; and one naming a service this port does not admit at
  all (anything but `identity` and `operator`). A caller treats this as "no
  answer", never as a definite refusal. The ledger may log a refused
  handshake with its reason and the presented URI SAN (if exactly one), never
  the certificate or its fingerprint.
- **`403 caller_not_allowed`**: an admitted caller asks for something outside
  its row of the table above. On `POST /appends` this is checked right after
  the body is parsed (so `400 bad_request`, `413` and `415` come first) and
  before every other check: before `422 type_not_accepted`, `409 stale_tail`,
  `503 batch_pending`, `422 chain_not_valid` and EV-26. So `identity` sending
  a v1 registration, `genesis`, `issue_created` or `vote_cast`, and `operator`
  sending a registration or `vote_cast`, is `403`. On
  `POST /issues/{issue_id}/close` a call by `identity` is `403` before the
  body is read. The operator signature checks are unchanged: mutual TLS is in
  front of them, not instead of them.

Mutual TLS adds no request logging. The port is never platform
health-checked; a probe has no certificate and would only be refused.

**Configuration.** All four are required, as PEM text (not file paths); an
error names the variable and never echoes its value. `LEDGER_TLS_CERT` and
`LEDGER_TLS_CA` must hold only `CERTIFICATE` PEM blocks and whitespace (a
`TRUSTED CERTIFICATE` block, a key or any other text refuses start), and the
port serves and trusts exactly the certificates checked at start.

- `LEDGER_TLS_CERT`: the ledger's certificate. Its single URI SAN must be
  `spiffe://<trust domain>/ledger`; the trust domain is taken from it. It must
  carry the server-authentication extended key usage and chain to
  `LEDGER_TLS_CA`.
- `LEDGER_TLS_KEY`: its ECDSA P-256 private key.
- `LEDGER_TLS_CA`: the CA bundle, one or more CA certificates (two during a
  planned CA rotation), each inside its validity window at start.
- `LEDGER_TLS_DENY`: SHA-256 fingerprints (of the DER certificate) of
  revoked certificates, 64 lowercase hex characters each, separated by commas
  or newlines. It may be empty, but unset refuses start, and any entry that is
  not 64 lowercase hex characters refuses start.

**Start-up refusals.** The ledger refuses to start when its own certificate
has expired or is not yet valid, and logs a warning at start and once a day
while it is within 21 days of expiry. It carries, compiled in, the SHA-256
fingerprints of every CA certificate ever published under
`tools/service-certs/test/` (append-only). If its own certificate's trust
domain is not `odc-test`, it refuses to start when `LEDGER_TLS_CA` holds any of
them, whatever `ODC_ALLOW_TEST_CERTS` says. `ODC_ALLOW_TEST_CERTS=1` is
honoured only when its own certificate is in `odc-test` (it then logs a
warning at start); set with any other trust domain it refuses to start, and
with its own certificate in `odc-test` and the flag unset it also refuses to
start. Any value other than unset, empty or `1` refuses start. No production
configuration ever sets the flag.

### `POST /appends`

Conditionally append one event at the tail. Callers (see "Mutual TLS and
admitted callers"; a caller sending a type outside its row is
`403 caller_not_allowed` first):

- `operator`: `genesis` or `issue_created`. The operator reads `GET /head`,
  sets `seq = head.seq + 1` and `prev_hash = head.hash`, chooses `ts` and
  signs the event with the operator key (HA-15, HA-16).
- `identity`: `participant_registered` version 2 only.

**Registrations.** Only `identity` may submit `participant_registered`
version 2, and the ledger knows the caller only from its client certificate
(mutual TLS, ADR-0053). The event cannot show it: a v2 signature is public and
position-free, so anyone holding a copy could replay it at any line. The
ledger checks the signature under the event's `pubkey` against this chain's
genesis hash (ET-10a, HA-15a). Identity checks fresh proof of possession
separately, before it submits (ADR-0043 decision 2).

Identity sets `type` to `participant_registered` and `version` to `2`.
The payload contains exactly `pubkey` (64 lowercase hex characters) and
`sig` (128 lowercase hex characters). Identity sets `seq`, `prev_hash` and
`ts` as for any conditional append, using the existing signature over the
position-free preimage. Send only the event. Identity keeps linkage, account,
session and challenge data private and records linkage only after a confirmed
append. A retry at a new position with the same signature can append a
duplicate registration.

- Request, `application/json`: `{ "event": { "seq", "type", "version", "payload", "ts", "prev_hash" } }`.
  No `hash`: the ledger computes it at insert (HA-13).
- `201`: `{ "seq": <int>, "hash": "<64 hex>" }`.
- `409 stale_tail`, with `"head": { "seq", "hash" }`: `seq` or `prev_hash` does
  not match the current tail (another append got there first). Re-read the
  head and retry at it: the operator re-signs; identity resends the same v2
  signature at the new `seq` and `prev_hash`.
- `403 caller_not_allowed`: the caller may not submit this event (see
  "Mutual TLS and admitted callers"). Checked right after `400 bad_request`
  and before everything below.
- `422 type_not_accepted`: `vote_cast` (ballots arrive only in batches) or
  `participant_registered` with any version other than 2. No admitted caller
  reaches it today, since each of those is already `403 caller_not_allowed`
  for both callers; it stays as a guard behind the caller check.
- `422 rejected`, with `"reason"`: the event would not leave the export `VALID`
  (EV-26), or a line would exceed the EV-25 cap. For registration this
  includes missing or extra payload keys, an invalid signature or key, and
  signatures for another genesis hash or over the v1 preimage. The reason
  is advisory text.
- `422 chain_not_valid`: the stored log does not verify `VALID`, so EV-26 bars
  every append.
- `503 batch_pending`: a ballot batch's sign request is stored but its run is
  not appended yet (for example, the signer is down). That batch is signed for
  the current tail only, so another append would strand its ballots. It is
  checked under the writer lock, so no sign request can appear between the
  check and the insert. Re-read the head before retrying. The operator
  re-signs if the tail moved. Identity reuses the v2 signature.
- `400 bad_request`: the body is not a JSON object of the shape above:
  exactly the key `event`, holding exactly those six keys; `seq` and `version`
  integers up to 2^53 − 1; `type`, `ts` and `prev_hash` strings; `payload` an
  object whose values are strings or numbers. Values are judged by EV-26
  (`422 rejected`), not here.
- The body limit is 131072 bytes (twice the EV-25 line cap).

The tail check and the insert happen under one lock: of two submitters racing
for the same tail, exactly one gets `201` and the other `409`.

### `POST /issues/{issue_id}/close`

Seal the issue's open ballot batch as its **last** (ET-24, ET-25). Caller:
`operator` only; a call by `identity` is `403 caller_not_allowed` before the
body is read. From then on the signer refuses every further ballot of the issue. There is no close event
on the log; readers learn an issue is closed only because no later ballot of it
appears.

- Request, `application/json`: `{ "ts": "<ES-20 timestamp>", "sig": "<128 hex>" }`.
  `sig` is an Ed25519 signature by the chain's `operator_pk` over the UTF-8
  bytes of
  `"ODC-LEDGER-CLOSE-ISSUE-v1\n" + <genesis hash> + "\n" + <issue_id> + "\n" + <ts>`,
  where the genesis hash is the chain's identity (ET-7a). `ts` must be within
  five minutes of the ledger's clock.
- This endpoint has its own 1024-byte body limit.
- `202`: `{ "status": "closing" }` while the last batch is sealed, signed and
  appended; `200`: `{ "status": "closed" }` once done or if already closed.
- `400 bad_request` (the body is not exactly `{ "ts", "sig" }`, both
  strings), `400 bad_ts` (malformed or outside the window),
  `404 unknown_issue` (no genesis yet, or `issue_id` is not the hash of an
  `issue_created` on the log), `401 bad_signature`.
- `503 batching_unavailable`: the request is valid but this ledger process
  runs no batcher, so nothing is sealed. The server runs none only when its
  stored log is not `VALID` (EV-26 then bars every append).
- Checked in this order: caller, body, `ts`, signature, issue, batching. A log with
  no genesis, or an `issue_id` that is not 64 lowercase hex, is `404` before
  the signature (there is no key to check it against, or nothing it could
  name). A replay inside the window is harmless: closing is idempotent.

## Calls the ledger makes

The ledger calls only the signer's public API (ADR-0043), on the ballot write
path, through one client module (`src/clients/signer.ts`), from its batcher
(`src/batching/`). `services/signer` does not exist yet; this is the shape the
ledger is built against, and its tests use an HTTP double
(`tests/support/fake-signer.ts`). Bodies are `application/json`. Every call
has a timeout (default 10 s). Only a `4xx` whose body is
`{ "error": "<code>" }` with one of that call's documented codes (below) is a
definite refusal. Everything else is "no answer", because the signer may
already have acted: a timeout, network error, `5xx`, `408`, `429`, a `4xx`
without a documented code (a wrong path, a proxy), or a malformed `200` body.
The ledger then retries later with identical inputs. A signer
outage never crashes the ledger: batches stay pending.

### Seal: `POST /issues/{issue_id}/seals`

- Request: `{ "seal_id": "<32 hex>", "last": <bool> }`.
- `200`: `{ "batch_id": "<1-128 of [A-Za-z0-9_-]>", "counts": [<int>, ...] }`.
  `counts[c]` is the number of ballots for choice `c`; its length is the
  issue's `choice_count`. The signer closes the issue's open batch atomically.
  After a `last` seal it refuses every further entry of the issue.
- `seal_id` is an idempotency key the ledger chooses and stores before the
  call: the same `seal_id` MUST return the same batch, so a crash between the
  signer sealing and the ledger recording the answer is finished by asking
  again. **Ledger-proposed; ADR-0043 does not name it. To be confirmed when
  `services/signer` is built.**
- Refusals the ledger expects: `409 under_min` (a non-last seal below the
  issue's `ballot_batch_min`; nothing is sealed and the batch stays open),
  `404 unknown_issue`, `409 issue_closed`, `409 seal_conflict` (this
  `seal_id` was already used for another issue or another `last`).
  Ledger-proposed: a non-last seal refused `409 under_min` has sealed nothing,
  so the signer MUST answer a later request with the same `seal_id` afresh: it
  seals if the batch now meets `ballot_batch_min`, and refuses `under_min`
  again if not. The ledger re-asks one live `seal_id` per issue at most once
  per batch interval, so a quiet issue costs no stored rows. For any other
  refusal, or when the issue is being closed, the ledger records the refusal
  and moves on to a new `seal_id`. A last seal is re-asked with the same
  `seal_id` until it succeeds; a definite refusal of it (which a retry cannot
  change) is logged as an alert on every attempt. One issue's seal failing
  never holds up another issue's batches; only a stored, unappended sign
  request stops every other append.

### Sign: `POST /batches/{batch_id}/signatures`

- Request, in this key order:
  `{ "issue_id", "first_seq", "ts", "first_prev_hash", "payloads": [{ "issue_id", "choice" }, ...] }`.
  `payloads` is the batch in the ledger's order (a cryptographic shuffle, not
  arrival order; ET-25). `ts` is the batch instant (ET-23); `first_seq` and
  `first_prev_hash` continue the tail the ledger holds locked.
- `200`: `{ "events": [<full envelope>, ...] }`, one `vote_cast` v1 per
  payload, in order: `seq` from `first_seq`, contiguous, all at `ts`, each
  `prev_hash` the `hash` of the event before it (the first is
  `first_prev_hash`), each signed by the registrar key, deterministically
  per RFC 8032, and carrying its `hash`.
- The signer checks the payloads' `(issue_id, choice)` multiset equals the
  sealed counts exactly. A batch is signed at one position only: the same
  request again returns the same run, and any other request for that batch is
  refused (`409 position_taken`). Its other documented refusals:
  `404 unknown_batch`, `409 payload_mismatch`, `409 counts_mismatch`.
- The ledger checks each returned event against what it sent at that index
  (`seq`, `ts`, `prev_hash`, payload, hash), then runs EV-26 on every line,
  and appends the run whole or not at all. A refused or mismatching run is
  never appended; the batch stays pending and is logged.

Before the sign call the ledger stores exactly that call's inputs (batch id,
issue, first `seq`, `ts`, first `prev_hash`, ordered choices), committed while
it holds the writer lock. After a crash, or after any sign attempt without an
appended run, it replays the stored request, unchanged, before appending
anything else; if the log already holds the run it only records completion.

The ledger also never tells anyone which line or batch holds a given ballot
(ET-21a). Nothing on either port is keyed by a ballot's submitter, and the
batcher's records hold counts and positions only, never an arrival time.
