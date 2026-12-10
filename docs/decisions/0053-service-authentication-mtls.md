# ADR-0053: Service authentication between core services (mutual TLS)

- **Status:** proposed
- **Date:** 2026-12-09
- **Phase:** 1
- **Builds on:** the operator's decision of 2026-12-06 that calls between core
  services use mutual TLS from day one; ADR-0043 (who calls whom on the
  ballot and registration write paths).
- **Unblocks:** PR #788 (ledger accepts `participant_registered` v2 appends),
  held until the ledger's internal port requires mutual TLS; the signer's
  first code (`services/signer/`).

## Context

ADR-0043 fixed which core service calls which. Three of those calls change
state and must come only from one named caller:

| Call                                  | Changes                       | Who may make it |
| ------------------------------------- | ----------------------------- | --------------- |
| Add entry, release issue (signer)     | the open ballot batch         | identity only   |
| Seal, declare, sign (signer)          | sealed batches, signed runs   | ledger only     |
| Append a v2 registration (ledger)     | the log                       | identity only   |
| Append an operator event, close issue | the log, an issue's last seal | operator only   |

Today nothing checks the caller. The ledger's internal port relies on being
bound to a private network (`services/ledger/API.md`, "Internal port"). That
is enough for operator events and the close call, because each carries an
operator signature the ledger checks against the log. It is not enough for
registrations: a v2 registration is self-signed and position-free (ADR-0043
decision 2), so anyone who can reach the port can append registrations that
never passed identity's one-human check. PR #788 says so and is held for it.
The signer is worse off: Add entry carries no signature at all, so any process
that reaches the admission port can stuff ballots, and any process that
reaches the ledger port can seal batches early. The ledger's signer client
uses one plain `LEDGER_SIGNER_URL` today.

The operator decided on 2026-12-06 that these calls use mutual TLS from day
one. `services/signer/API.md` already requires it on both signer ports and
leaves certificates, issuance and rotation to this ADR. This ADR settles how.

## Decision

### 1. Which calls are mutually authenticated

Every call to a non-public port of a core service uses mutual TLS. Today that
is:

- **identity → signer admission port** (`POST /entries`,
  `DELETE /issues/{issue_id}/request-ids`).
- **ledger → signer ledger port** (seal, declare, sign).
- **identity → ledger internal port** (`POST /appends`, registrations only).
- **operator tooling → ledger internal port** (`POST /appends` for `genesis`
  and `issue_created`, `POST /issues/{issue_id}/close`). The operator signature
  stays required; mutual TLS is added in front of it, not instead of it.

These calls do **not** use client certificates:

- **Reads of the ledger's public port** (`GET /events`, `/head`, `/export`)
  by identity, the signer, tally or anyone. The data is public by charter
  (P1), so who reads it is not checked.
- **End-user calls** (web and MCP clients to identity). That is participant
  authentication (`POST /challenge`), a separate matter, not service
  authentication.
- **Each service's connection to its own database.** Hosting configuration,
  outside this ADR.

A service added later that exposes a port other services call follows this
ADR and lists its admitted callers in its `API.md`.

### 2. Mutual TLS, not another mechanism

Mutual TLS authenticates both ends and encrypts the channel in one step, sits
below the HTTP layer so no handler can forget to check it, and is built into
the runtimes we use (Node's `tls` and `https`, Fastify's `https` option,
undici's client `connect` options; Go's `crypto/tls`). It needs no new
dependency. Rejected:

- **Private network only** (#788's position). Names no caller: any process on
  the network can append registrations or stuff ballots.
- **Shared bearer tokens.** A static secret in a header can be replayed,
  appears in proxies and logs, and does not encrypt the channel.
- **Signed requests** (for example HTTP Message Signatures, RFC 9421, with a
  per-service Ed25519 key). Sound, but each service must build canonical
  request signing and a replay window by hand, and it still needs TLS for
  confidentiality. More code for the same result.
- **A service mesh or sidecar** (Linkerd, Istio, Envoy). Needs a specific host
  platform (a hosting decision), and the service would see only a header
  naming its caller, which decision 6 needs to trust.

### 3. TLS ends inside the service

Each service terminates TLS in its own process on every mutually
authenticated port. No platform proxy, load balancer or sidecar may end TLS in
front of such a port, and no service takes its caller's identity from a
request header (`X-Forwarded-Client-Cert` or similar). The ledger's internal
port admits two callers with different rights (decision 6), so the ledger must
see the verified certificate itself. In production this needs a host whose
services reach each other over raw TCP on a private network (see "Open
operator questions").

Settings, the same everywhere: TLS 1.3 only; ECDSA P-256 keys with SHA-256
signatures; no plaintext fallback and no setting that turns TLS off. These
keys are TLS keys only. A service never uses the operator key, the registrar
key or any participant key as a TLS key, and never uses a TLS key to sign
anything on the log.

### 4. One private certificate authority per environment

- **One CA per environment**, used for service authentication and nothing
  else. Production has its own; a test CA is published (decision 9). A
  certificate from one environment never validates in another. Services trust
  only the CA bundle they are configured with, never the system's public
  roots.
- **The production CA key never sits on a server, in CI or in the repo.** The
  operator generates it and keeps it offline, encrypted, on a machine the
  operator controls; it comes out only to issue or revoke. CA lifetime is two
  years.
- **One certificate per service**, valid for both client and server use
  (extended key usage `clientAuth` and `serverAuth`), carrying **exactly one
  URI SAN** that names the service (decision 5). Lifetime at most 90 days.
  The operator issues certificates with a script in the repo
  (`tools/service-certs/`, build step 1), using `openssl` only, and puts each
  key and certificate into that service's secret store. The script refuses to
  write any key into the repository tree, except the published test set.

### 5. A certificate names a service, never a person

The URI SAN has the form `spiffe://<trust-domain>/<service>`:

- `<trust-domain>` names the environment: `odc-test` for the published test
  set, `odc-prod` for production, and a new name for any later environment.
- `<service>` is one of `ledger`, `signer`, `identity`, `operator`. Later
  services add their own name.

A service's trust domain is the trust domain of its own certificate; there is
no separate setting to get wrong. Certificates carry no participant, voter,
pubkey, issue or other data. Nothing about a participant ever appears in a
certificate, a handshake or a TLS log, so the linkage map has no path into
this layer.

### 6. How a server maps a certificate to a caller, and what it refuses

On every mutually authenticated port, a server accepts a connection only when
the client's certificate chains to its CA bundle, is inside its validity
window, is not on the deny list (decision 8), and has exactly one URI SAN in
the server's own trust domain. That URI SAN is the caller. The common name,
DNS names, IP address and headers are never used to identify a caller.

Each port admits a fixed set of callers:

| Port                  | Admitted callers       | Per caller                                                                                                                                                         |
| --------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| signer admission port | `identity`             | every admission route                                                                                                                                              |
| signer ledger port    | `ledger`               | every ledger route                                                                                                                                                 |
| ledger internal port  | `identity`, `operator` | `identity`: `POST /appends` with `participant_registered` only. `operator`: `POST /appends` with `genesis` or `issue_created`, and `POST /issues/{issue_id}/close` |

Refusals:

- **At the TLS layer, with no HTTP response:** no certificate, an untrusted
  or expired one, one on the deny list, one with no or several URI SANs or
  another trust domain, and a caller the port does not admit at all (for
  example `ledger` on the signer admission port).
- **`403 caller_not_allowed`** on the ledger internal port only: an admitted
  caller asks for something only the other may do (for example `identity`
  submitting `issue_created`, or `operator` submitting a registration). For
  `POST /appends` this is checked after the body is parsed and before EV-26;
  the operator signature checks are unchanged.

Callers treat a TLS failure as "no answer" (`services/ledger/API.md`, "Calls
the ledger makes"): the other side may be misconfigured or restarting, and a
definite refusal is only a documented `4xx` code.

### 7. Clients check the server too

A client trusts only its CA bundle, and accepts the server only if its
certificate's URI SAN is exactly `spiffe://<own trust domain>/<expected
service>`. Hostnames are not used for identity, so certificates need not name
a platform's internal hostname. The ledger's `LEDGER_SIGNER_URL` must be
`https:`.

### 8. Rotation and revocation

- **Service certificates** are replaced before they expire. Old and new chain
  to the same CA, so replacing one needs no change on any other service. A
  service loads its certificate at start only; rotation is a new secret and a
  restart. A restart is safe for the ledger (its recovery replays any stored
  sign request) and for the signer (every call is idempotent). Each service
  logs one warning a day once its own certificate is within 21 days of expiry,
  and refuses to start with an expired one. The 90-day lifetime is enforced
  where certificates are made (the issuing script refuses a longer one), not
  by the services.
- **Revoking one certificate:** each server takes a deny list,
  `<SERVICE>_TLS_DENY`, of SHA-256 fingerprints of certificates (DER),
  comma-separated, lowercase hex. The operator adds the fingerprint on every
  server that admits that caller, restarts them, and issues a replacement. No
  CRL and no OCSP: with 90-day certificates, four services and one operator,
  a deny list is enough and has no moving parts.
- **Rotating the CA, or CA compromise:** the CA bundle may hold two CA
  certificates. The operator adds the new CA to every bundle and restarts,
  issues every service a certificate under the new CA, then removes the old
  CA from every bundle and restarts again. On compromise the same steps are
  done at once, and no certificate of the old CA is accepted after the second
  restart.

### 9. Published test certificates, never accepted in production

- A test set is committed under `tools/service-certs/test/`: the test CA with
  its private key, and a key and certificate for each service, all in trust
  domain `odc-test`, plus the certificates tests need to see refused (wrong
  trust domain, another CA, expired, two URI SANs, a caller no port admits).
  Its keys are public on purpose, like the published `0x01…01` and `0x02…02`
  seeds S-G names. Test certificates run until 2036, so CI does not break on
  expiry; the script's `test-set` mode alone may exceed 90 days.
- Every service **refuses to start** if its own certificate or any CA in its
  bundle is in trust domain `odc-test` or is the published test CA (by
  fingerprint), unless `ODC_ALLOW_TEST_CERTS=1` is set. With it set, the
  service logs a warning at start. Local development and CI set it; no
  production configuration ever does, and the deployment checklist says so.
- Local development, the services' own tests and CI all use this one test
  set. Tests read it as data files, by path; no source is imported across a
  boundary (ADR-0042 is about imports).

### 10. Configuration and logging

- Each service takes `<SERVICE>_TLS_CERT`, `<SERVICE>_TLS_KEY` and
  `<SERVICE>_TLS_CA` (PEM text) and `<SERVICE>_TLS_DENY` (decision 8), for
  example `LEDGER_TLS_CERT`. PEM text, not file paths, because platform secret
  stores hold values. A configuration error names the variable and never
  echoes its value.
- Mutual TLS adds no request logging. A server may log a refused handshake
  with the presented URI SAN (if any) and the reason. It never logs a
  successful connection or request on the signer admission port, because that
  would be an arrival time (ADR-0043 decision 1, "No arrival time anywhere").
  Keys are never logged.
- The ledger keeps binding its internal port to a private interface
  (`LEDGER_INTERNAL_HOST`); the private network stays as a second layer.

## Build order

Each step is one small branch. Step 1 first; then 2 and 3 can run in
parallel.

1. **Test set and issuing script** (`tools/service-certs/`): the `openssl`
   script with an `issue` mode (CA, one service certificate, refusing a
   lifetime over 90 days) and a `test-set` mode that regenerates the
   published test set; the committed test set; a README that says, first,
   that the test keys are public and never for production. Tests: the
   script's output has the SAN, usages and lifetimes above; the negative
   certificates fail for the reason their name says.
2. **Ledger internal port** (server side). Update `services/ledger/API.md`
   first: TLS on the internal port, the callers table,
   `403 caller_not_allowed`, the configuration variables; then `README.md` and
   `CLAUDE.md`. Then build: TLS listener, certificate checks and caller
   mapping (decisions 5, 6), the test-certificate refusal (9), deny list and
   expiry checks (8). Move the internal-port tests onto the test set. Tests:
   each refusal in decision 6, each start-up refusal in decisions 8 and 9.
   **Then PR #788 is rebased onto it and unheld:** registrations from
   `identity` only, a registration from `operator` refused `403`.
3. **Ledger signer client** (client side): `LEDGER_SIGNER_URL` must be
   `https:`; the client presents the ledger certificate and checks the signer's
   URI SAN (decision 7); TLS failures are "no answer". The test double
   (`tests/support/fake-signer.ts`) serves mutual TLS with the test set.
   Update "Calls the ledger makes" in `services/ledger/API.md`. Independent of
   #803 (seal parts); either may land first.
4. **Signer** (`services/signer/`): both ports mutual TLS from its first
   server code, per decisions 3 to 10; its docs updated first (owed list
   below).
5. **Identity** (`services/identity/`): its clients for the ledger internal
   port and the signer admission port present the identity certificate and
   check the server (decision 7).
6. **Production issuance runbook**, before any production deployment of the
   core: the CA ceremony, issuing each service, where each secret goes,
   rotation dates, and the line that `ODC_ALLOW_TEST_CERTS` is never set.
   Waits on the hosting question below.

The `odc-security-auditor` gate before identity's first merge covers this
layer as built.

## Consequences

- Only identity can append registrations or add ballot entries, and only the
  ledger can seal and sign. A leaked operator certificate lets its holder
  reach the internal port but do nothing there without the operator key.
- A stolen service key lets its holder act as that service until the deny
  list or expiry stops it. That is the same trust-by-policy residual as the
  rest of v1 custody (ADR-0018, ADR-0043): the operator runs every service
  and holds the CA.
- Every core service gains certificate configuration, and the operator gains
  a task every 90 days. The issuing script keeps that to one command per
  service.
- A host that ends TLS in front of services (a platform HTTP proxy) cannot
  carry these ports. The public read port is unaffected.
- Not covered: reads of the ledger's public port by identity and the signer
  are not authenticated. A process that could impersonate the ledger's public
  port on the private network could feed the signer a wrong `choice_count`;
  the ledger's EV-26 check then refuses the signed run and the batch halts.
  That fails closed for integrity but stops appends. Serving the public port
  over TLS to internal readers is a possible later step.
- Nothing in `contracts/` changes, and nothing on the log or in an export.

### Documents reconciled

- `services/ledger/API.md`: its "Internal port" text says it "needs no session
  or token". **Updated in this PR** with a one-line pointer to this ADR; the
  full rewrite is owed in build steps 2 and 3.
- `services/ledger/README.md` ("bind it to a private network only", the run
  command without TLS variables) and `services/ledger/CLAUDE.md`: **owed**,
  build step 2.
- `services/signer/API.md`, `README.md`, `CLAUDE.md`: each says certificate
  handling is "set by the service-authentication ADR, owed", and `API.md`
  allows a wrong certificate to be refused with `403` "if terminated at a
  local sidecar", which decision 3 rules out. **Owed**, outside this PR
  because another branch (#804) is editing those files; the exact changes
  are listed in this PR's description.
- `services/identity/CLAUDE.md` and `README.md`: state nothing about service
  authentication; identity's `API.md` does not exist yet. **Owed** in build
  step 5, when identity's docs are written.
- PR #788's `services/ledger/API.md` text ("identity-only access depends on
  private ingress"): **owed** in that PR's rebase, build step 2.
- `docs/implementation-plan.md` and `docs/charter.md`: checked; neither states
  how services authenticate each other. No change.
- `memory/STATE.md`: **owed at merge time**, by its owner.
- `contracts/`: no change.

## Open operator questions

These need money or a hosting choice, so they are the operator's. Nothing in
build steps 1 to 5 waits on them.

1. **Where the core services run in production.** Pulse uses Railway; no host
   is chosen for the core. This ADR needs a host whose services reach each
   other over raw TCP on a private network, with no proxy ending TLS between
   them, and a secret store for PEM values. The choice of host and its cost
   are the operator's.
2. **Whether to buy a hardware token for the production CA key.** The default
   in decision 4 (an encrypted file on an offline machine the operator
   controls) costs nothing. A hardware token is stronger and costs money.

## Charter check

- **P1 (the log is the only truth).** Untouched. No event, hash or export
  changes, and the public read API stays open to everyone without a
  certificate.
- **P2 (one human, two planes).** Strengthened: only identity can submit
  ballot entries and registrations, so no other process can add either.
  Certificates name services, never people, and the admission port logs no
  arrival, so this layer adds no path for the linkage map or for an arrival
  time (ADR-0043).
- **P3, P4.** Untouched. Mutual TLS gates services, not participants.
- **§5 receipt-freeness.** Unchanged: nothing new reaches a voter or identity.
- **Implementation-plan rules 1 and 2.** Kept: services still talk only
  through their documented APIs; this ADR decides who may call them.
