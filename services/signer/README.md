# signer

**Status: not started. Phase 1 — builds against the contracts RELEASE CANDIDATE
(ADR-0007); nothing waits on the freeze.** No code exists yet. This directory
currently holds its design docs only (`README.md`, `CLAUDE.md`, `API.md`).
The planned Seal, Declare, and Sign endpoints follow ADR-0043 decision 5.
Implement these endpoints after the [API design](API.md) lands.

## What it is

The signing half of the ballot registrar (ADR-0043, `docs/charter.md` §10 item
6). `identity` decides eligibility and one ballot per human off-log, then pushes
unattributed `(issue_id, choice)` entries here. `signer` holds each issue's open
batch as counts per choice. A seal from `ledger` closes the entire open batch
atomically. After the last seal, `signer` refuses further entries for the issue.
`ledger` draws and declares the parts of each seal. `signer` signs each part's
ordered `vote_cast` v1 run at the position `ledger` fixes. All parts of one
seal share one batch instant on the log.

`signer` reads `ledger`'s public API (`GET /events?since=`, `contracts/read-api.md`)
to learn `genesis.registrar_pk` and each issue's `choice_count` and batch
parameters. It never calls `identity`, never calls `ledger`'s internal port, and
never reads another service's database.

See `docs/implementation-plan.md` §"3a. `signer` — Phase 1" and
`docs/decisions/0043-registrar-signer-and-position-free-registration.md` for the
architecture, `CLAUDE.md` for non-negotiable agent rules, and `API.md` for the
planned HTTP interface. On first code commit, consult `odc-service-boundaries`,
`odc-storage`, `odc-testing`, and `odc-pipeline`: every service ships
`README.md`, `CLAUDE.md`, `API.md`, `src/`, `tests/`, and `docker-compose.yml`.

## What it holds — and never holds

- **Holds:** the **registrar private key** (matching `registrar_pk` in
  `genesis`), open-batch counts per choice, seal records, first
  sign-call inputs per part, and per-issue admitted `request_id` sets until
  released.
- **Never holds:** the **operator key** (ET-9a, ET-9d), any **participant key**,
  or the **private linkage map**.
- **Never receives:** any voter-derived data (`participant_id`, `pubkey`,
  session, or anything derived from a voter).
- **Never records:** arrival order or arrival time of any ballot — not in its
  database, request logs, metrics, or traces.
- **Ballots only:** accepts `vote_cast` entries only and shares no store or pipe
  with any sentiment component (`evolution.md` EV-22).

## Storage

`signer` owns its own database, physically separate from `ledger` and
`identity`. No other service reads it. Migrations follow `odc-storage`:
explicit, forward-only, reviewed SQL files with a two-role pattern (a migration
role for DDL, and a runtime role for the service).

Its database stores four things:

1. **Per-issue admitted request-id sets.** Unordered `(issue_id, request_id)`
   rows with nothing beside them — no batch, no choice, no auto-increment key,
   and no `created_at` column. Deleted for an issue only when `identity` calls
   the release-issue endpoint after the issue's last seal.
2. **Open batch per issue and issue close state.** At most one unsealed batch
   per issue, stored only as counts per choice (no arrival order, no arrival
   time), plus whether the issue's last batch has been sealed.
3. **Seal records.** Each committed `seal_id` stores `issue_id`, `last`,
   counts per choice, the number of parts `k`, and the configured part size
   `P` used for that seal. The signer stores the declared counts for each
   part when it commits the whole declaration. Seal and declaration records
   are immutable once committed.
4. **First sign-call inputs per part.** Durably written before computing or
   returning any signature for the part. Identical retries return the same
   signed run. Differing inputs are refused. The inputs are immutable once
   committed.

It may also cache its `GET /events?since=` cursor and known issues
(`choice_count`, `ballot_batch_min`, `ballot_batch_interval_ms`,
`genesis.registrar_pk`) locally; that cache is derived and rebuildable from
`ledger`.

**No arrival order or time in storage internals or access logs.** The
implementation MUST NOT leak ballot arrival order or arrival time through
Postgres internals (row `xmin`/`ctid` insertion order, old MVCC row versions of
a counts row, `track_commit_timestamp`, or WAL retention) or through HTTP and
infrastructure access logs. Add-entry puts `issue_id` in the request body
(`POST /entries`), never in the URL path. The implementation ticket owes a test
for this property.

## How it is run

`signer` is an **operator-run** service on a private network. It is never
exposed directly to end-user clients. It runs apart from `identity` and `ledger`
with its own process, database, and two private-network HTTPS ports (one for
`identity`, one for `ledger`; see `API.md`).

- **Mutual TLS from day one.** Both ports require a client certificate for the
  expected caller (`identity` on the admission port, `ledger` on the ledger
  port) and refuse any other caller. The two ports remain as defense in depth.
  Certificate handling follows
  [ADR-0053](../../docs/decisions/0053-service-authentication-mtls.md).
  The built ledger client uses a single unauthenticated `LEDGER_SIGNER_URL`.
  The client and “Calls the ledger makes” in `services/ledger/API.md` need an
  mTLS update pending ADR-0053 build step 3.
- **Admission port.** Successful connections and requests must leave no log
  line, metric, trace, or timestamped per-connection or per-request counter.
  Keep TLS-library and runtime debug output off for this traffic (ADR-0053
  decision 10, ADR-0043 decision 1).
- **Deterministic Ed25519 (RFC 8032 §5.1.6).** Every `vote_cast` signature uses
  standard deterministic Ed25519 with no random or caller-supplied nonce, so the
  signature bytes depend only on the registrar key and the HA-15 signing
  preimage (ADR-0043 decision 3, Q-F).
- **Reproducible build.** Production deployments run from a reproducible build
  of published source whose digest the operator publishes.
- **Startup key check.** Once `genesis` is on the log, `signer` verifies its
  loaded private key matches `genesis.registrar_pk` and refuses to sign on any
  mismatch.

**Stated residual (ADR-0043).** Running `signer` apart from `identity`, and
running the published build, are operational custody; neither can be verified
from the log export alone. Threshold signing (for example FROST) is deferred and
must be reconsidered before the T10 freeze.
