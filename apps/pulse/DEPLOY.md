# Deploy Pulse

This is the operator checklist for a small invited test. It does not create an
account, buy anything, or change DNS.

Pulse is two images on one public origin:

- `apps/pulse/Dockerfile` is the private API. It runs on port `8080` by default,
  connects to Postgres, runs migrations, and sends mail through Resend.
- `apps/pulse-web/Dockerfile` is the public front door. nginx listens on port
  `8080`, serves the browser app, and proxies `/api` to the configured API
  upstream (`api:8080` by default).

The API must not be exposed directly. Keep both processes behind the web image
so the page and API share one origin; the session cookies depend on it.

By default nginx proxies `/api` to `api:8080` and resolves names through
Docker's DNS (`127.0.0.11`), which is what docker compose provides. Hosts with
another private-network name or resolver set `PULSE_API_UPSTREAM` and
`PULSE_DNS_RESOLVER` on the web service (see the Railway section). nginx
resolves the upstream name on requests with a 10-second cache, so the web
service can start before the API exists (requests return 502 until it does)
and an API address change needs no web restart. Changing the settings
themselves requires restarting the web container.

## Proxy configuration required before going live

Keep `PULSE_TRUSTED_PROXY_HOPS=1` with the shipped nginx. The API trusts
that hop only if nginx connects from a private address (`src/main.ts`,
`src/http/server.ts`). nginx replaces `X-Forwarded-For` with its one known
client address. With a host edge in front and no nginx real-IP configuration,
that address belongs to the edge and clients share its rate-limit bucket.
Increasing the hop count cannot recover an address nginx never forwarded.
Configure nginx to obtain the client address from the host's trusted edge
before going live. Railway uses the real-IP setup below. For another host,
verify how its edge supplies the client address and restrict who can send it.
Verify that two clients get distinct rate-limit buckets and cannot spoof
their address.

## HTTPS and browser security headers

The web nginx listens on HTTP port `8080`. Terminate HTTPS at the host edge
and redirect public HTTP to HTTPS there. Once HTTPS works on the chosen
hostname, require `Strict-Transport-Security: max-age=31536000` on HTTPS
responses, including proxied API responses and nginx errors. Configure it at
the TLS terminator when the host supports that. On Railway, follow the
conditional nginx setup below. Add `includeSubDomains` only if every subdomain
is ready for HTTPS. Preloading is a separate operator decision.

nginx sends CSP, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`
and a Permissions-Policy denying camera, microphone and geolocation on pages,
assets, proxied API responses and errors. The page's earlier `no-referrer` meta
policy remains stricter to protect sign-in tokens. The CSP allows same-origin
scripts and fonts, and inline styles required by the results/charts; it denies
framing and object embeds. Inter is bundled locally, with no font-host requests.
`server_tokens off` suppresses the nginx version. The shared header include must
stay in every location if cache headers or new locations are added.

## Open operator questions

Nothing in this runbook answers these questions:

1. **Which host?** Railway (operator, 2026-11-15). See the Railway section.
   Render and Fly.io are kept below as alternatives.
2. **Which public hostname?** Options: the root
   (`https://onlinedemocracy.org`) or a product subdomain such as
   `https://pulse.onlinedemocracy.org`.
3. **Which domain sends mail?** Options: the public hostname, a dedicated
   subdomain such as `mail.onlinedemocracy.org`, or another subdomain. The From
   address must use the domain that is verified in Resend.

## Postgres

Provision persistent managed Postgres and give the API a connection string in
`PULSE_DATABASE_URL`. PostgreSQL 17 is the version used by the repository's
Compose setup; using another major version needs separate verification. Do not
use the Compose database for a deployment: its data directory is a temporary
filesystem.

The database must use the UTF8 server encoding. Pulse's text limits
(question, choices, names, picture descriptions) are counted in code points,
and under `SQL_ASCII` Postgres counts bytes instead, so valid non-ASCII text
can break a check constraint and fail as a 500. Check with `show
server_encoding;`.

The database user needs permission to create and change tables in the selected
schema. Set `PULSE_DATABASE_SCHEMA` only when Pulse should use a non-default
schema. Backups, retention, restore testing, TLS requirements, and connection
limits are host/database-operator settings rather than application settings.

Migrations run automatically before the API starts listening. They take a
Postgres advisory lock, skip already-applied files, and refuse changed or
out-of-order migrations. For an upgrade, stop all old API instances before
starting the new version; do not use a rolling API deployment that overlaps old
and new code.

### Migration 023 preflight

Before upgrading an existing Pulse database to migration 023, check
`select version from schema_migrations where version = '018'` in the Pulse
schema. If 018 has run, use the read-only query below. Both counts must be
zero. For a database older than 018, run the full upgrade on a representative
copy first. Migration 018 creates `public_vote`, then 023 checks the counts
under lock as part of the upgrade. Run the query on that upgraded copy before
scheduling the production upgrade.

```sql
select
  (select count(*) from vote v
   where v.voter_id like 'pv:%'
     and not exists (select 1 from public_vote pv where pv.vote_id = v.id)
  ) as votes_without_link,
  (select count(*) from public_vote pv
   where not exists (select 1 from vote v where v.id = pv.vote_id)
  ) as links_without_vote;
```

If either count is positive, stop and resolve the discrepancy with the
operator before proceeding. The migration repeats the check under lock and
rolls back on a mismatch. Take a backup and time the upgrade on a
representative copy of the database. Use that timing to schedule a maintenance
window. The access-exclusive locks on `vote` and `public_vote` block voting
and ballot, results, vote history and public-vote reads through the backfill,
index build and constraint validation.

If startup fails with 023 pending, check which versions applied in
`schema_migrations`. Once 018 is recorded, rerun the count query above.
Startup logs report the database fault without the exception message.
A positive count identifies a pairing mismatch for the operator to
investigate before retrying.

After startup, verify anonymous voting and results. If the deployment has
an open public-vote test poll, verify cast, list, recast and removal there.
Otherwise, verify those operations on a seeded rehearsal database. The
currently served API cannot create a public-vote poll.

### Sign-in link retention

`pending_claim` rows are deleted when redeemed. An expired, unused row is
eligible for removal once it expires. Eligible rows are removed at the next
API startup, link redemption or sign-in-link request. There is no scheduler
and no extra environment variable: with no restart, redemptions or sign-in
link requests, expired rows remain until the next one. The sweep uses the same
application clock as link expiry, and does not change the 15-minute link
lifetime. A failed sweep at startup or redemption is logged as a fault and
does not stop the API starting or fail that redemption; the sweep inside a
sign-in-link request runs in the request's own transaction, so a failure there
fails that request.

Migration 010 removes previously used pending rows. A separate `used_claim`
table retains only spent token digests and application timestamps, with no
address, community or opt-in, to preserve the "already used" response.
Migration 012 adds the timestamp. A marker is eligible for removal 20 minutes
after use (the link's 15-minute lifetime plus a five-minute margin) and is
removed at the next API startup or link redemption; sign-in-link requests do
not remove markers, so on an idle deployment they can likewise remain past
that window. A pre-012 marker is dated at the first startup or redemption
after upgrading and retained for the full window from then. Account email credentials and database backups have separate
retention; this cleanup does not erase them from backups.

### Passwords in the database and its backups (ADR-0052)

With `PULSE_PASSWORD_SIGN_IN=on`, the database holds secrets worth stealing:
`voter_password` keeps one scrypt hash per account that set a password, and
`pending_claim` keeps the hash of a password chosen at sign-up for up to 15
minutes until it is confirmed. Hashes are slow to guess, not impossible, and
people reuse passwords elsewhere. A password removed or changed in the app is
gone from the live table at once but **stays in every backup taken before**,
for the backup retention period. So:

- Treat database backups and exports with the same care as
  `PULSE_SESSION_SECRET`: encrypted at rest, readable only by the operator,
  never copied to a laptop, a shared drive or a support ticket.
- Keep backup retention no longer than recovery needs; delete old snapshots
  rather than archiving them.
- Restore tests run in a private environment that is deleted afterwards.
- If a backup or database copy may have leaked, treat every password in it as
  exposed. Rotating `PULSE_SESSION_SECRET` ends every session and resets the
  password-guessing counters, but it does nothing to the leaked hashes, and
  asking people to change their password protects only those who act. So
  remove every stored password and end every session at once, in the Pulse
  schema, in one transaction (2026-12-15 password audit, S1, #906):

  ```sql
  begin;
  delete from voter_password;
  update pending_claim
     set pending_password_hash = null, pending_password_binding = null
   where pending_password_hash is not null
     and pending_password_hash <> '';
  update voter set session_generation = session_generation + 1;
  commit;
  ```

  Ending sessions in the same transaction matters: setting a password needs
  only a recent sign-in, not the old password (ADR-0052 decision 7), so a
  session opened with a cracked password could otherwise set a new one before
  the secret rotation takes effect. The `<> ''` skips sign-ups still being
  hashed. This locks nobody out: every account still signs in with the
  emailed link and can choose a new password from "Forgot your password, or
  never set one?" (ADR-0052 decision 8). Then rotate `PULSE_SESSION_SECRET`,
  which resets the password-guessing counters, and tell people that
  passwords were reset, that a cracked password must be changed wherever
  else they used it, and how to set a new one.

The `password_throttle` table holds no address (its key is a keyed hash) and
needs no special care.

### Pictures (ADR-0047, ADR-0049)

Uploaded poll and contribution pictures are stored in this database: `image` holds each
picture's size, owner link and description, `image_bytes` its two re-encoded
WebP variants (about 150–300 KB and 15–30 KB). The original upload is never
stored. **Database backups therefore contain picture bytes and descriptions,
including pictures later removed or purged, for the backup retention period.**
Plan backup size and retention with that in mind.

A picture uploaded but not attached to an item within 24 hours is deleted with
its bytes at the next API startup or upload. Like the sign-in sweep there is
no scheduler; a failed sweep is logged and never stops startup or an upload.
The same sweep removes `image_upload` rows (an account id and upload time,
which the hourly upload quota counts) once they are more than an hour old.

The API image includes `sharp` (libvips) with prebuilt `linuxmusl-x64`
binaries for the Alpine runtime; a libvips advisory means rebuilding the
image. Picture decoding runs one at a time per instance, and a busy instance
answers 503 `image_busy` rather than slowing votes.

Give each API instance **at least 512 MiB of RAM** for the pilot. Three
consecutive 40-megapixel uploads per format passed through `POST /api/poll-images`
in the Linux amd64 API image with a 512 MiB container limit and swap disabled.
The highest measured container peak was 376 MiB for an interlaced RGBA PNG.
The benchmark used generated files, an in-memory store, and no background
traffic. Check the API's memory on the deployed host with a near-limit upload
while serving ordinary traffic, and raise the allocation if it approaches the
limit or the instance restarts.

The web image's nginx allows a request body of 10 MiB on `POST
/api/poll-images` only; every other location keeps nginx's 1 MiB default. A
proxy or host edge in front of nginx must allow 10 MiB on that path too.
[Railway documents](https://docs.railway.com/networking/public-networking/specs-and-limits.md)
no request-body size limit, only that requests must finish within 5 minutes;
verify a 10 MiB `POST /api/poll-images` on the first deploy.

Until reporting and the site owner's soft delete are built, the only
emergency path for an abusive picture is a database operator setting the
poll's existing `hidden` flag (`update polls set hidden = true where id =
…`), which hides the poll and so its picture; served copies leave browser
caches within an hour. Record by hand that this was done.

For an abusive contribution picture before #585, the database operator uses
one transaction. Lock the contribution row and read its current picture ID
and display variant SHA-256. Insert a `content_change` row with
`target_kind = 'contribution'`, `action = 'image_remove'`,
`actor_kind = 'site_owner'`, the target and image IDs, the display SHA-256,
a reason and the time. Set `contribution.image_id` to null, then delete the
`image` row so both variants are deleted by cascade. The contribution
shows its fallback, and the same browser cache window applies.

## API environment

Blank values count as unset. The production server reads only the variables
below; it ignores ambient `DATABASE_URL`, `RESEND_API_KEY`, and `PORT`.

- `PULSE_SESSION_SECRET` (required): stable secret that signs session and ballot
  cookies. It must be at least 32 characters; the API refuses to start with a
  shorter one. Generate one with `openssl rand -base64 48`. Store it as a
  secret; changing it signs everyone out.
- `PULSE_CONFIRMATION_KEY` (required): HMAC key for confirmed-voter codes. It
  must be at least 32 characters and different from the session secret.
  Changing it makes earlier confirmations unrecognisable.
- `PULSE_DATABASE_URL` (required): Postgres connection string, including any
  provider-required TLS parameters.
- `PULSE_RESEND_API_KEY` (required): Resend API credential used to send real
  sign-in mail. Store it as a secret.
- `PULSE_WEB_ORIGIN` (required): exact public bare origin, such as
  `https://pulse.onlinedemocracy.org`; no path or trailing slash. It is used in
  emailed links and is the only accepted Origin for sign-in, link redemption,
  sign-out and poll-creation mutations. It is also MCP's one trusted public
  origin, so it must be `https://` (plain `http://` only on localhost,
  127.0.0.1 or [::1]); the API refuses to start otherwise.
- `PULSE_MAIL_FROM` (required): From identity on the verified sending domain,
  for example `Pulse <sign-in@mail.onlinedemocracy.org>`.
- `PULSE_MAIL_REPLY_TO` (optional): Reply-To address. If unset, no Reply-To is
  sent.
- `PULSE_DATABASE_SCHEMA` (optional): Postgres schema to use. Unset uses the
  connection's default schema.
- `PULSE_OWNER_EMAIL` (optional): normalised email of the owner who may grant
  unlimited posting. Unset means no owner; an invalid address stops startup.
  The owner's account signs in with an emailed link only and cannot set a
  password (ADR-0052 decision 12); `/api/me` says `owner: true` for it.
- `PULSE_PASSWORD_SIGN_IN` (optional): defaults off. The exact value `on`
  enables ADR-0052 password sign-up, password sign-in, setting or changing a
  password from the account, and the "choose a password" wording and
  `then=password` hint on `intent: "reset"` sign-in links. Removing a
  password and `hasPassword` on `/api/me` work either way, so a password set
  while it was on can always be removed. With it on, backups need the care in
  [Passwords in the database](#passwords-in-the-database-and-its-backups-adr-0052).
  Keep it off in production
  until the [Railway password hash timing](#password-hash-timing), security
  audit, and Resend verification for `onlinedemocracy.org` are complete.
  The Resend test sender delivers confirmation and ordinary sign-in links
  only to the Resend account's own address.
- `PULSE_CONNECT_POLL_AGENT_SECRET` (optional): shared Bearer secret used by
  Poll Agent to redeem one-time connect codes at `POST /api/connect/redeem`.
  Connect is off unless `PULSE_CONNECT_POLL_AGENT_SECRET`,
  `PULSE_CONNECT_REF_SECRET`, and `POLL_AGENT_CALLBACK_URL` are all set; startup
  refuses identical connect secrets. This secret can be rotated freely. See
  [API.md](./API.md).
- `PULSE_CONNECT_REF_SECRET` (optional): HMAC key that derives each account's
  pseudonymous Poll Agent `accountRef`. Must differ from
  `PULSE_CONNECT_POLL_AGENT_SECRET`. **Never rotate this secret without a
  migration plan** — changing it re-keys every Poll Agent account and orphans
  its votes and polls. See [API.md](./API.md).
- `POLL_AGENT_CALLBACK_URL` (optional): exact Poll Agent callback URL that
  Pulse redirects to after a user clicks Continue on `/connect/poll-agent`
  (no query, fragment, credentials, whitespace, or backslash). See
  [API.md](./API.md).
- `PULSE_PORT` (optional): API listen port; defaults to `8080`. The app does not
  read the common host variable `PORT`.
- `PULSE_HOST` (optional): API bind address; defaults to `0.0.0.0`.

Source references (relative to `apps/pulse/`):

| Setting                  | Source                             |
| ------------------------ | ---------------------------------- |
| `PULSE_SESSION_SECRET`   | `src/main.ts:111`                  |
| `PULSE_CONFIRMATION_KEY` | `src/main.ts:122`                  |
| `PULSE_DATABASE_URL`     | `src/db/config.ts:23`              |
| `PULSE_RESEND_API_KEY`   | `src/identity/resend-mailer.ts:58` |
| `PULSE_WEB_ORIGIN`       | `src/main.ts:118`                  |
| `PULSE_MAIL_FROM`        | `src/identity/resend-mailer.ts:61` |
| `PULSE_MAIL_REPLY_TO`    | `src/identity/resend-mailer.ts:70` |
| `PULSE_DATABASE_SCHEMA`  | `src/main.ts:165`                  |
| `PULSE_OWNER_EMAIL`      | `src/authoring/owner.ts:14`        |
| `PULSE_PORT`             | `src/main.ts:168`                  |
| `PULSE_HOST`             | `src/main.ts:169`                  |

Generate the two application secrets independently and keep them stable across
deploys. The confirmation key is sensitive alongside the database because the
pair can reveal which confirmed person cast a vote.

### Password hash timing

On an Apple M4 MacBook Air (arm64, macOS 27.2.1, Node 24.7.0), the built Pulse
hasher at the default scrypt settings (`N=32768`, `r=8`, `p=3`) took a median
of 111 ms to hash (range 110–117 ms) and 111 ms to verify (range 110–116 ms).
Each operation was timed with `performance.now()` across 12 sequential calls
after two warm-ups, with one operation in flight and no HTTP or database work.

**Required before setting `PULSE_PASSWORD_SIGN_IN=on` in production.**
Measure both hash and verify time on the running Railway API service.
Railway timing is pending. Base the production sizing of the two-slot gate
on those measurements and the service's CPU and memory limits. The gate
admits two concurrent operations per API process.

Open a shell in the running Railway API container with the intended production
CPU and memory limits. Run this command in that shell with the switch still off.
It uses the deployed hasher with default settings and a sample password.

```sh
cd /app
node --input-type=module <<'JS'
import { createPasswordHasher } from './dist/src/identity/password.js';

const hasher = createPasswordHasher();
const password = 'sample password for Railway timing';
const hashTimes = [];
const verifyTimes = [];

for (let i = 0; i < 14; i++) {
  const hashStart = performance.now();
  const hash = await hasher.hash(password);
  const hashMs = performance.now() - hashStart;
  const verifyStart = performance.now();
  const matches = await hasher.verify(password, hash);
  const verifyMs = performance.now() - verifyStart;
  if (!matches) throw new Error('Benchmark password failed verification');
  if (i >= 2) {
    hashTimes.push(hashMs);
    verifyTimes.push(verifyMs);
  }
}

for (const [operation, times] of [['hash', hashTimes], ['verify', verifyTimes]]) {
  times.sort((a, b) => a - b);
  const median = (times[5] + times[6]) / 2;
  console.log(`${operation}: median ${median.toFixed(1)} ms, range ${times[0].toFixed(1)}–${times[11].toFixed(1)} ms`);
}
JS
```

Record the Railway medians and ranges here along with the service's CPU and
memory limits before enabling the switch.

## Web image build and port

The web container listens publicly on port `8080` and reads the runtime
settings `PULSE_API_UPSTREAM`, `PULSE_DNS_RESOLVER` and `PULSE_REAL_IP_HEADER`
(see `apps/pulse-web/README.md`, "Web container runtime settings"). The poll IDs below are build-time only; four
optional build arguments publish the starting-question poll IDs used by
`/questions`:

- `VITE_PULSE_FIRST_POLL_ID`
- `VITE_PULSE_DATA_POLL_ID`
- `VITE_PULSE_FUNDING_POLL_ID`
- `VITE_PULSE_REVOTE_POLL_ID`

If they are omitted, those starting questions show as coming soon. They are
Vite build-time values, so changing one requires rebuilding the web image.
The mappings are in `apps/pulse-web/src/main.tsx:22-34`.

## Health checks

There is no dedicated health endpoint. Configure the host's basic web health
check as `GET /` on the web container's port `8080`. After each deploy, make an
end-to-end check through the public origin:

```text
GET /api/polls?community=pulse-general
```

A `200` JSON response checks nginx routing, API startup, and a database query.
Then check MCP through the same origin (ADR-0048 decision 11); a `403` means
`PULSE_WEB_ORIGIN` does not match the public hostname exactly:

```sh
curl -sS -X POST https://<public-hostname>/api/mcp \
  -H 'Origin: https://<public-hostname>' \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

The answer lists `get_poll`, `get_results` and `get_public_votes`. CI's
`pulse-images` job runs the same path against both images on every Pulse
change (`apps/pulse-web/test/public-proxy-smoke.sh`).
Also request a real sign-in link at an invited address before admitting the
pilot; a page/API check does not prove mail delivery.

## Verify the Resend sending domain

Do this only after the operator chooses the sending subdomain and a Resend
account exists:

1. Add the chosen domain in Resend and select its sending region if prompted.
2. In DNS, add the records shown for that exact domain in the Resend dashboard.
   The required authentication records are:
   - **DKIM:** a `TXT` record at the selector Resend supplies (commonly
     `resend._domainkey.<sending-domain>`) whose value is the supplied DKIM
     public key.
   - **SPF:** a `TXT` record at the mail-from name Resend supplies (commonly
     `send.<sending-domain>`) whose value is the supplied SPF policy (commonly
     `v=spf1 include:amazonses.com ~all`).
   - Add the matching MX record for the custom mail-from name if Resend lists
     one. It supports SPF alignment and is separate from mailboxes for the root
     domain.
3. Copy the dashboard's names and values exactly rather than copying the
   examples above; selectors, region endpoints, and provider instructions can
   change. If a DNS provider automatically appends the zone name, enter only
   the host portion to avoid duplicating the domain.
4. Wait until Resend reports DKIM and SPF as verified. Then set
   `PULSE_MAIL_FROM` to an address on that verified domain and make a real
   delivery test. Do not publish a second SPF record at a name that already has
   one; merge authorised senders into a single SPF policy instead.

DMARC is recommended for operational mail but is a separate policy choice from
the SPF/DKIM records Pulse needs to send.

## Point the public hostname at the host

After the host and public hostname are chosen, add only the record the host
assigns:

- For a subdomain, this is usually a `CNAME` to the host-provided target.
- For the root domain, use the host's documented `A`/`AAAA`, `ALIAS`, or
  flattening target; a normal root `CNAME` is not supported by every DNS
  provider.

Attach the hostname to the public web service, not the API service. Set
`PULSE_WEB_ORIGIN` to the exact HTTPS origin from the start; the API requires
it to start. If the origin changes on Railway, stage the variable and follow
"Deploying a release". Wait for the host to provision TLS, then verify that `/` and
`/api/polls?community=pulse-general` work at that same origin before sending an
invitation.

## Railway

The chosen host (operator, 2026-11-15). Verify the networking and application
checks below on the first deploy.

### Services

Create three services in one Railway project and environment: Postgres, the
API, and the web. Decide the origin first. If you will test on the generated
domain, create the web service and generate its domain before setting the API
variables, or set
`PULSE_WEB_ORIGIN=https://${{<web-service>.RAILWAY_PUBLIC_DOMAIN}}` using the
web service's actual name. For a custom hostname, set the literal origin,
not this reference. Verify on the first deploy that the domain and variable
reference are configured as expected.

1. **Postgres:** provision a fresh `Postgres` service from Railway's official
   SSL-enabled image `ghcr.io/railwayapp-templates/postgres-ssl:17`. The `:17`
   tag tracks minor updates within major version 17. Set the tag before the
   first start on the new volume. Follow Railway's [service source guide](https://docs.railway.com/services#service-source),
   [database service setup](https://docs.railway.com/databases/build-a-database-service)
   and [image documentation](https://github.com/railwayapp-templates/postgres-ssl#version-tags).

   - On the project canvas, create an empty service. In **Settings → Source**,
     set the **Source Image** to the image above. Attach a persistent volume at
     `/var/lib/postgresql/data`. Leave Public Access and the TCP proxy off.
   - Set the following service variables before deploying. Use a unique
     password of URI-safe characters, for example one generated with
     `openssl rand -hex 32`. Keep it secret.

     | Variable               | Value                                                                                                      |
     | ---------------------- | ---------------------------------------------------------------------------------------------------------- |
     | `POSTGRES_USER`        | `postgres`                                                                                                 |
     | `POSTGRES_PASSWORD`    | Generated secret                                                                                           |
     | `POSTGRES_DB`          | `railway`                                                                                                  |
     | `PGDATA`               | `/var/lib/postgresql/data/pgdata`                                                                          |
     | `POSTGRES_INITDB_ARGS` | `--encoding=UTF8`                                                                                          |
     | `DATABASE_URL`         | `postgresql://${{POSTGRES_USER}}:${{POSTGRES_PASSWORD}}@${{RAILWAY_PRIVATE_DOMAIN}}:5432/${{POSTGRES_DB}}` |

     See the [Postgres image variables](https://github.com/docker-library/docs/tree/master/postgres#environment-variables)
     and [Railway variable references](https://docs.railway.com/reference/variables).
     The API uses `PULSE_DATABASE_URL=${{Postgres.DATABASE_URL}}`.

   - Deploy Postgres first. Verify the attached volume and private-only
     networking in the project. Connect with `railway ssh --service Postgres`
     and run `psql -U postgres -d railway -c 'show server_version;' -c 'show server_encoding;'`.
     Expect 17.x and UTF8 before starting the API. Use a fresh volume for
     this setup. For an existing database use a supported major-version
     migration or a backup and restore procedure before changing majors.
     This image-based setup is operator-managed under Railway's
     [database support policy](https://docs.railway.com/databases#database-support-scope).

2. **API:** immediately after creating the API service from the repository,
   before setting its variables, disable automatic deploys
   ([Railway's GitHub auto-deploy guide](https://docs.railway.com/deployments/github-autodeploys)
   says "Click Disable"; the control is in the service's Settings, Source
   section — verify on the first deploy). Railway may start a build as soon
   as the repository is connected. Keep the API's database URL unset during
   that initial connection, so any initial deployment cannot run migrations.
   Apply its variables without starting a deployment, as described in
   "Deploying a release". Build from the repository root (the Dockerfiles copy
   workspace files from the root) and
   set `RAILWAY_DOCKERFILE_PATH=apps/pulse/Dockerfile`; see
   [Railway's Dockerfile guide](https://docs.railway.com/builds/dockerfiles).
   Give it **no public domain**. Run exactly **one replica**: rate limits are
   per instance, so a second replica would let each client have a separate
   budget per replica. Verify these settings on the first deploy.
   Set its health check to `GET /api/polls?community=pulse-general` and its
   service variable `PORT=8080` so Railway checks the API's listening port
   (the API ignores `PORT`). A failed new API stays unpromoted, so a bad build
   in a release with no migration does not take the site down; see
   [Railway's health check guide](https://docs.railway.com/guides/healthchecks).
   Verify on the first deploy that the health check passes on a service with
   no public domain and with a query string in the path. If it does not, clear
   the API health check and rely on check 1 under "Check after deploy".
3. **Web:** build from the repository root with
   `RAILWAY_DOCKERFILE_PATH=apps/pulse-web/Dockerfile`. This is the only
   service with a public domain; set its target port to `8080`. Attach the
   chosen hostname here (see "Point the public hostname at the host"). Set the
   health check to `GET /`. Set the service variable `PORT=8080` on the web
   service so Railway's deploy health check reaches nginx (nginx ignores it).
   Railway uses the injected `PORT` for the check and runs it only at deploy
   time; it is not monitoring. See Railway's
   [health check guide](https://docs.railway.com/guides/healthchecks).

Pass the `VITE_PULSE_*_POLL_ID` build arguments (see "Web image build and
port") as service variables if the starting questions are published.
[Railway's Dockerfile guide](https://docs.railway.com/builds/dockerfiles) says
service variables are available at build time when declared with `ARG` in the
stage that needs them. `apps/pulse-web/Dockerfile` declares all four `VITE_`
arguments; verify the starting questions appear on `/questions`.

### Web service settings

| Setting                | Value                                      |
| ---------------------- | ------------------------------------------ |
| `PULSE_API_UPSTREAM`   | `<api-service-name>.railway.internal:8080` |
| `PULSE_DNS_RESOLVER`   | `[fd12::10]`                               |
| `PULSE_REAL_IP_HEADER` | `X-Real-IP`                                |

Use the API service's actual name in `PULSE_API_UPSTREAM`; no `http://`, path
or trailing slash. `[fd12::10]` is the nameserver in Railway containers'
`/etc/resolv.conf` according to Railway community answers; it is not in
Railway's docs and may change. Verify it on the first deploy: use `railway ssh`
into the web service and run `cat /etc/resolv.conf`. If the resolver is wrong,
`/` loads but every `/api` request returns 502.

[Railway's private-networking guide](https://docs.railway.com/networking/private-networking/how-it-works)
says environments created after 2025-10-16 resolve private names to IPv4 and
IPv6; older environments resolve them to IPv6 only. The web image serves on
IPv4 and IPv6, so Railway's edge can reach it either way.

### API service settings

Set every variable under "API environment" above, plus:

| Setting                    | Value                                                                        |
| -------------------------- | ---------------------------------------------------------------------------- |
| `PULSE_HOST`               | `::` (bind IPv6 so the web service can reach the API on the private network) |
| `PULSE_TRUSTED_PROXY_HOPS` | `1`                                                                          |
| `PULSE_DATABASE_URL`       | `${{Postgres.DATABASE_URL}}` (private URL from the Postgres service)         |

Leave `PULSE_PORT` unset (`8080`). `PULSE_TRUSTED_PROXY_HOPS=1` is correct here
because the web nginx replaces the forwarded address with the one real client
address (below), so the API sees one proxy hop. Do not use `2`.

In a dual-stack environment, nginx may reach the API over private IPv4.
[Railway documents no private IPv4 range](https://docs.railway.com/networking/private-networking/how-it-works).
If the address is outside `10/8`, `172.16/12` and `192.168/16` (for example,
`100.64/10`), the API's private-proxy check (`src/http/server.ts:65-69`) rejects
nginx as a trusted proxy and every user shares one rate-limit bucket. The
post-deploy bucket check below detects this.

`PULSE_WEB_ORIGIN` is required for the API to start. Set it from the start to
the exact HTTPS origin people will use: the custom hostname, or the generated
`https://<name>.up.railway.app` domain for a first test. For origin changes,
use the settings and deployment procedure in "Deploying a release". Sign-in
links point at the origin and mutations are accepted only from it, so check
HTTPS works there. Production
cookies are named `__Host-pulse_session` and
`__Host-pulse_ballot` (`apps/pulse/API.md`); the browser rejects `__Host-`
cookies over plain HTTP.

[Railway's edge](https://docs.railway.com/networking/public-networking/specs-and-limits.md)
terminates TLS, redirects plain HTTP GET requests to HTTPS with a 301, and
reports `X-Forwarded-Proto: https` to nginx. Deploy a web build containing
[PR #693](https://github.com/Will-ODC/odc/pull/693) before inviting anyone.
With `PULSE_REAL_IP_HEADER=X-Real-IP`, that build sends
`Strict-Transport-Security: max-age=31536000` when the edge reports exactly
lowercase `https`. The shared policy covers pages, assets, both API locations,
and nginx errors including upload refusals. Default mode omits HSTS. The
Railway header has no `includeSubDomains` or `preload` directive. Verify
HTTPS and the response header at the public hostname after the web deploy.

### Real client address and what it trusts

With `PULSE_REAL_IP_HEADER=X-Real-IP`, nginx takes the client address from
`X-Real-IP` from any peer (Railway publishes no edge address ranges; verify
on the first deploy).
[Railway's edge](https://docs.railway.com/networking/public-networking/specs-and-limits.md)
is documented as setting `X-Real-IP` to the client address; replacing a value
the client sent is not documented. Verify this on the first deploy with check
4 under "Check after deploy". This also depends on the edge being the only
public route to the web port. Any other service in the same Railway
environment can reach the web service over the private network and send its
own `X-Real-IP`, choosing its own rate-limit bucket. Keep no untrusted
services in this environment, and do not give the web service a TCP proxy or
any second public route.

### Deploying a release

With API automatic deploys disabled during setup, start every API release by
hand. [Railway's deployment teardown docs](https://docs.railway.com/deployments/deployment-teardown)
say the old deployment stops after the new one deploys, with the overlap set
by `RAILWAY_DEPLOYMENT_OVERLAP_SECONDS`. This conflicts with the rule under
"Postgres" during a schema change: the old code could write against, or choke
on, the new schema while migrations run.

Before each API release, coordinate one deployment at a time. Fetch `master`
and select the full commit SHA to deploy (`PULSE_RELEASE_SHA`). Set
`PULSE_ACTIVE_API_SHA` to the full commit SHA shown on the active API
deployment. Check the migration diff between those exact commits:

```sh
git diff --name-status "${PULSE_ACTIVE_API_SHA:?Set the active API SHA}" \
  "${PULSE_RELEASE_SHA:?Set the release SHA}" -- apps/pulse/migrations
```

If Git cannot resolve either commit, fetch it and repeat the comparison
before deploying.

- **Release with a schema change (any migration diff):** remove the API's active
  deployment first: in the Deployments tab, open its three-dot menu and choose
  **Remove** (verify on the first deploy), or run
  `railway down --service <api-service-name>`.
  [The CLI command](https://docs.railway.com/cli/down) removes the most recent
  successful deployment. Wait until the deployment shows removed, then deploy
  the new version as described below. Accept the outage and watch the deploy
  logs until the migrations finish and the API is listening. Do not use
  **Rollback** or **Redeploy** of an older deployment after a migration has
  run (Rollback restores the previous image and variables, per
  [Railway's deployment actions](https://docs.railway.com/deployments/deployment-actions));
  fix forward with a new commit.
- **Release with an empty migration diff:** deploy the new version as described
  below; the old deployment can keep serving until the new API passes its
  health check.

On the first release into an empty database with no active API, proceed
directly to the pinned deploy. If a previous deploy failed after the old API
was removed, establish which migrations actually ran before retrying. Keep
the old API stopped and fix forward if the schema changed.

For settings changes, review the staged diff, then hold **Alt** (Option on
Mac) and click **Deploy** to apply the settings without starting a redeploy.
This is Railway's documented [staged changes shortcut](https://docs.railway.com/deployments/staged-changes).
Verify on the first deploy that the settings were applied and no deployment
was queued. Keep automatic deploys disabled and the API connected to `master`.
Use the pinned deploy even when applying a settings-only change.

Use Railway's [`serviceInstanceDeployV2`](https://docs.railway.com/integrations/api/manage-services#deploy-a-service)
with the same `PULSE_RELEASE_SHA` used in the migration check. Railway
validates it against the connected GitHub repository. In the project's
command palette (Cmd/Ctrl+K), copy the API service ID and the environment ID
into `PULSE_RAILWAY_API_SERVICE_ID` and `PULSE_RAILWAY_ENVIRONMENT_ID`.
Supply `PULSE_RAILWAY_PROJECT_TOKEN` as a secret using a project token scoped
to that environment. See [Railway API authentication and resource IDs](https://docs.railway.com/integrations/api).
With `curl` and `jq` installed, run:

```sh
jq -n \
  --arg serviceId "${PULSE_RAILWAY_API_SERVICE_ID:?Set the API service ID}" \
  --arg environmentId "${PULSE_RAILWAY_ENVIRONMENT_ID:?Set the environment ID}" \
  --arg commitSha "${PULSE_RELEASE_SHA:?Set the checked release SHA}" \
  '{query: "mutation DeployPulse($serviceId: String!, $environmentId: String!, $commitSha: String!) { serviceInstanceDeployV2(serviceId: $serviceId, environmentId: $environmentId, commitSha: $commitSha) }", variables: {$serviceId, $environmentId, $commitSha}}' |
  curl --fail-with-body --silent --show-error \
    --url https://backboard.railway.com/graphql/v2 \
    --header "Project-Access-Token: ${PULSE_RAILWAY_PROJECT_TOKEN:?Set the project token}" \
    --header 'Content-Type: application/json' \
    --data-binary @- \
  | jq -er 'if .errors then error(.errors | tostring) else .data.serviceInstanceDeployV2 end'
```

The mutation returns a deployment ID. Check that deployment's source SHA
and logs in Railway. Verify on the first deploy that the project token and
GitHub connection allow this request with automatic deploys disabled. If
the request fails, check the deployment list before retrying the same SHA.
**Deploy Latest Commit** can select a different commit after the migration
check. **Redeploy** uses an existing deployment's source. Use the mutation
above for API releases.

The web service has no schema and may redeploy at any time; nginx re-resolves
the API address, so no web restart is needed after an API redeploy.

### Check after deploy

1. `/` loads at the public HTTPS origin and `GET /api/polls?community=pulse-general`
   returns `200` JSON (see "Health checks").
2. Request a real sign-in link at an invited address and redeem it; confirm the
   `__Host-pulse_session` cookie is set.
3. Rate-limit buckets: use two different networks (for example a home
   connection and a laptop on a phone's mobile hotspot). Use networks that
   have made no sign-in request in the last hour (check 2 counts as one),
   and send the following request eleven times from the first network,
   replacing `https://<origin>` with the exact public origin in both places:

   ```sh
   curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<origin>/api/sign-in -H 'Origin: https://<origin>' -H 'Content-Type: application/json' -d '{"email":"not-an-address"}'
   ```

   Expect ten 400s, then 429 `too_many_requests`. The other network must still
   get 400; send the same request there and complete eleven requests in total
   to check its own ten-then-429 count. No mail is sent. Each tested network
   stays limited for an hour. If both networks hit the limit together, every
   user is in one bucket: check the proxy settings above, including whether
   nginx's private IPv4 address passes the API's private-proxy check. A 403
   on every request means the Origin header does not exactly match
   `PULSE_WEB_ORIGIN`; fix it and wait an hour.

4. Spoofing: once the buckets are fresh again (wait an hour), repeat the same
   test with `-H 'X-Real-IP: 203.0.113.9' -H 'X-Forwarded-For: 203.0.113.9'`
   added to the curl command. Expect the same ten 400s then 429 count on each
   network, with the other network still getting 400 after the first is
   limited. This checks that forged headers cannot change the client's bucket.
5. HSTS: check public HTTP redirects to HTTPS. On HTTPS inspect response
   headers for `/`, `GET /api/polls?community=pulse-general`, and a missing
   asset returning an nginx 404. Expect exactly one `Strict-Transport-Security`
   header with `max-age=31536000` on each response.

### Before inviting anyone

- All checks under "Check after deploy" pass.
- Check 4 confirms forged headers cannot change the client's bucket.
- The web deployment includes #693 (ticket #691), and check 5 passes.

## Render

Written before the web image's runtime settings (`PULSE_API_UPSTREAM`,
`PULSE_DNS_RESOLVER`, `PULSE_REAL_IP_HEADER`) existed; check it against them
before use.

- Create a managed Postgres database and a private Docker service for the API
  using `apps/pulse/Dockerfile`. Configure the API variables above and keep the
  service off the public internet.
- Create a public Docker web service from `apps/pulse-web/Dockerfile`, expose
  port `8080`, and attach the chosen custom hostname to it.
- Before deployment, confirm Render makes the API service resolvable from the
  web service. Set `PULSE_API_UPSTREAM` to its private hostname and port, and
  `PULSE_DNS_RESOLVER` to the resolver available inside the web container
  (see "Web image build and port").
- Use a deployment strategy that stops old API instances before the new API
  starts and runs its migrations.

## Fly.io

Written before the web image's runtime settings (`PULSE_API_UPSTREAM`,
`PULSE_DNS_RESOLVER`, `PULSE_REAL_IP_HEADER`) existed; check it against them
before use.

- Run the API and web images as separate private-networked apps or Machine
  groups, with managed Postgres reachable only by the API. Expose only the web
  service on port `8080` and attach the chosen hostname there.
- Set API secrets with Fly's secret mechanism and non-secret settings as
  environment variables. Keep the API's internal port at `8080` unless
  `PULSE_PORT` and routing are changed together.
- Before deployment, set `PULSE_API_UPSTREAM` to the API's private hostname
  and port (such as `<app>.internal:8080`) and `PULSE_DNS_RESOLVER` to the
  resolver available inside the web Machine. Confirm the web Machine can
  resolve that hostname (see "Web image build and port").
- Do not overlap old and new API Machines during a schema-changing deployment;
  stop the old API, start the new one, and let startup migrations finish before
  admitting traffic.
