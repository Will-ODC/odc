# pulse

The Pulse server. A community votes on a question and sees the result.

Anyone can vote without an account. Signing in uses a link sent by email.
ADR-0052 password sign-up, sign-in and setting a password from the account are
available behind a switch that defaults off; removing a password always works. The
email's domain decides which community, if any, you belong to (ADR-0030). A
vote made while signed in is **confirmed**. Results show all votes and, beside
them, confirmed votes counted once per person (ADR-0040).

Pulse is **exempt from the ODC charter**: votes are plain records that can
change, with no signatures or hash chain. It never touches `services/` or
`contracts/`. Read [CLAUDE.md](./CLAUDE.md) before changing anything here.

| What                           | Where                                                   |
| ------------------------------ | ------------------------------------------------------- |
| API routes                     | [API.md](./API.md)                                      |
| Web app                        | `apps/pulse-web`                                        |
| What is built and what is next | `memory/pulse.md`                                       |
| Plans                          | `docs/plans/pulse.md`, GitHub issues                    |
| Screen designs                 | [Mockup index](../../docs/mockups/CANDIDATE_CONTEXT.md) |

**Signed-in people can publish polls** at `/new` or through `POST /api/polls`
(ADR-0037). See [API.md](./API.md#poll-creation-adr-0037) for quotas and
permissions. The owner signs in with `PULSE_OWNER_EMAIL`.

For contributors, see the [Pulse agent guide](./CLAUDE.md). The API reference
marks planned interfaces separately from routes that are served today.

**Browse questions** on Home or `/browse?community=ID` without signing in.
[API.md](./API.md#polls-ballots-and-results) documents the underlying
`GET /api/polls?community=ID` listing, including visibility and pagination.
MCP discovery remains planned (#291).

**Member profiles** are opt-in and public. A signed-in member chooses a display
name and optional bio, then shares the stable opaque `/u/<publicId>` link. They
can hide the profile again without losing that id. Public responses contain
only the chosen name, bio and creation time; account and voting data remain
private. See [API.md](./API.md#member-profiles) for the exact contract.
Visible profiles list contributions published by their owning account. A
contribution links its organizer by that account while the profile is visible;
the contribution's organizer name remains when no profile is available.

Production cookies are `__Host-pulse_session` and `__Host-pulse_ballot`, with
Secure, HttpOnly, SameSite=Lax, Path=/ and no Domain. Local HTTP development
uses `pulse_session` and `pulse_ballot` without Secure. Production ignores
the old names, so upgrading signs everyone out and ends access to earlier
browser ballots; those votes remain counted. Voting and suggestions require
JSON and the configured web Origin, including for anonymous voters.

## Sign-in link retention

A redeemed link's `pending_claim` row is deleted as it is spent. Links still
last 15 minutes and work once. Only the spent token's SHA-256 digest and its
application-clock timestamp are kept in `used_claim`, without an address or
other claim data, so a repeat click can still be answered "already used".

An expired, unused link becomes eligible for removal when it expires; a replay
marker becomes eligible 20 minutes after use (the 15-minute link lifetime plus
a five-minute margin). Eligible rows, across all addresses, are removed at the
next API startup or link redemption; the next sign-in-link request also
removes expired pending links, but not markers. There is no periodic sweep, so
on an idle deployment that is not restarted, rows can stay past their time.
A failed sweep at startup or redemption is logged and never fails the startup
or the redemption; the sweep inside a sign-in-link request shares that
request's transaction, so a failure there fails the request. An older marker
created before timestamps existed is dated at the first startup or redemption
after upgrading, then gets the same 20-minute window. This does not delete the email
credential belonging to an account that signed in.

## Pictures

A signed-in poster may upload one picture with a poll or contribution (ADR-0047 and ADR-0049). The
server decodes JPEG, PNG and WebP by their content, refuses SVG, GIF, HEIC
and animated files, and stores only two re-encoded WebP variants with all
metadata (EXIF, GPS location, XMP, ICC) removed. Pictures live in Postgres
beside the items that use them; one nobody attached within 24 hours is deleted at the next
startup or upload. See [API.md](./API.md) for the routes and the public
`image` field, and [DEPLOY.md](./DEPLOY.md) for backups and the nginx limit.

## Error-log privacy

Unexpected API and storage faults are logged only by error class and, for
Postgres faults, SQLSTATE. Mail failures record their HTTP status when one was
received. Messages, stacks, database row details, causes and provider response
text are excluded because they can quote addresses or sign-in links. This
also applies to background connection, shutdown and unexpected startup faults;
planned configuration refusals retain their setup instructions. The deliberate
local-development mailbox and `ConsoleMailer` output still show test messages.

## Run it on your computer

```bash
pnpm --filter @odc/pulse dev       # API on http://127.0.0.1:8080
pnpm --filter @odc/pulse-web dev   # app on http://localhost:5173
```

- Enter any test email in the ordinary sign-in form. On Check your email,
  choose **Open local mailbox**, then click the message's sign-in link. The
  mailbox is also at `http://localhost:5173/api/dev/mailbox`.
- No email is sent externally. The local mailbox captures messages; links also
  print in the API terminal. Production has no local mailbox or sign-in shortcut.
- Three demo polls and four starting questions load from `src/dev-server.ts`.
  All seven appear on Home (the General listing); seeding assigns their community
  without inventing an author or replacing their existing votes.
- `@example.test` emails join `demo-community`. `@both.example.test` emails pick
  between two communities. Other emails get no community.
- Data is kept in memory and lost on stop. To keep it, start the test database
  (below) and set `PULSE_DATABASE_URL`, `PULSE_SESSION_SECRET` and
  `PULSE_CONFIRMATION_KEY`.
- `dev` only runs when `NODE_ENV` is unset, `development` or `test`.

| Variable                 | Default                                          |
| ------------------------ | ------------------------------------------------ |
| `PULSE_PORT`             | `8080`                                           |
| `PULSE_SESSION_SECRET`   | new each run, so a restart signs everyone out    |
| `PULSE_CONFIRMATION_KEY` | new each run, so a restart forgets who confirmed |
| `PULSE_WEB_ORIGIN`       | `http://localhost:5173`                          |
| `PULSE_DATABASE_URL`     | unset, so data is kept in memory                 |
| `PULSE_OWNER_EMAIL`      | unset, so nobody is owner                        |

`PULSE_WEB_ORIGIN` is also the only `Origin` that sign-in, link redemption,
sign-out, voting, suggestions and poll creation accept. A `PULSE_SESSION_SECRET`
you set must be at least 32 characters.

Use `localhost:5173` consistently. If the port is occupied, stop the other web
server first; changing the port also requires matching `PULSE_WEB_ORIGIN`.

For a fresh test, restart the default in-memory API and clear this site's
browser data. Signing out alone does not reset posts, the five-per-hour posting
quota or the first-post acknowledgement. With Postgres, use only a disposable
development database and the reset command below. Mailbox contents are always
process-local and disappear on restart; request a fresh link afterward.

Use separate addresses (for example `alice@example.test` and `bob@example.test`)
to test independent accounts, and separate browser profiles when they must be
signed in at the same time. `person@both.example.test` exercises community
selection. Set `PULSE_OWNER_EMAIL` to a test address before starting the API to
test owner permissions. Local capture tests the actual magic-link flow; verify
real email delivery separately before release.

## Test

```bash
pnpm --filter @odc/pulse build   # tests run against dist/, so build first
pnpm --filter @odc/pulse test
pnpm --filter @odc/pulse-integration test  # real-HTTP cross-package suites
```

The integration workspace owns the two suites that exercise Pulse and its
browser client together over real HTTP. Its checks are
`pnpm --filter @odc/pulse-integration typecheck` and
`pnpm --filter @odc/pulse-integration lint`. Root Turbo test commands include
these suites; the Pulse and web builds remain independent. See
[ADR-0041](../../docs/decisions/0041-pulse-integration-test-workspace.md).

Database tests skip unless a Postgres is set. To run them:

```bash
docker compose -f apps/pulse/docker-compose.yml up -d --wait   # Postgres on port 5433
export PULSE_DATABASE_URL=postgres://pulse:pulse@127.0.0.1:5433/pulse_test
export PULSE_REQUIRE_DATABASE=1   # fail instead of skip if the database is missing
```

Stop it with `docker compose -f apps/pulse/docker-compose.yml down`. That also
resets the demo polls. CI runs these tests with a database on every PR.

## Serve it

```bash
just pulse-up      # http://127.0.0.1:8080; `just pulse-down` stops it
```

This runs two Docker images. `web` serves the page and sends `/api` to `api`.
**It sends real email.** Use `dev` to try the sign-in flow.

The server will not start without these:

| Variable                 | Why it has no default                                  |
| ------------------------ | ------------------------------------------------------ |
| `PULSE_SESSION_SECRET`   | a new one each start would sign everyone out           |
| `PULSE_CONFIRMATION_KEY` | a new one each start would forget who confirmed        |
| `PULSE_DATABASE_URL`     | memory would lose every vote on redeploy               |
| `PULSE_RESEND_API_KEY`   | without it, sign-in links would be printed in the logs |
| `PULSE_WEB_ORIGIN`       | a guess would email everyone a link to localhost       |
| `PULSE_MAIL_FROM`        | the sender, e.g. `pulse <sign-in@your-domain.org>`     |

Optional: `PULSE_PASSWORD_SIGN_IN` (defaults off, see [DEPLOY.md](./DEPLOY.md)),
`PULSE_MAIL_REPLY_TO`, `PULSE_PORT` (8080), `PULSE_HOST` (`0.0.0.0`),
`PULSE_TRUSTED_PROXY_HOPS` (1 with the shipped nginx; valid range 1–4, see
[the deploy guide](DEPLOY.md#proxy-configuration-required-before-going-live)),
`PULSE_DATABASE_SCHEMA`, `PULSE_OWNER_EMAIL` (the owner, who may grant
unlimited posting; unset means nobody, and a value that is not an address
stops the start), and the Poll Agent sign-in connect group
(`PULSE_CONNECT_POLL_AGENT_SECRET`, `PULSE_CONNECT_REF_SECRET`,
`POLL_AGENT_CALLBACK_URL`; off unless all three are set — see
[DEPLOY.md](./DEPLOY.md) and [API.md](./API.md)). `PULSE_WEB_ORIGIN` is also the only `Origin` that sign-in,
link redemption, sign-out, voting, suggestions and poll creation accept.
Plain `RESEND_API_KEY` and `DATABASE_URL` are ignored.

**`PULSE_SESSION_SECRET` must be at least 32 characters**
(`openssl rand -base64 48`); the server refuses to start with a shorter one.

**`PULSE_CONFIRMATION_KEY` is as secret as the database.** Anyone with both can
work out who voted what. Make it at least 32 characters
(`openssl rand -base64 32`) and different from `PULSE_SESSION_SECRET`; the
server refuses otherwise. Changing it means anyone who confirms again is
counted as a new confirmed voter. It also seals the public-vote list's page
cursors, so a change ends any cursor a client holds (it starts again from the
first page).

The public-vote list (`GET /api/polls/:id/public-votes`) is limited per client
address by `publicVotesRateLimit`, 60 requests a minute by default. Like every
pulse limit it is held in memory, so each API instance counts separately.

Keep the API port private. The API trusts the client IP only when it comes
from a private address, such as nginx's.

**Upgrading:** migrations run on API startup. If applying any migration
through 021, stop every old API instance before starting the new one. An old
instance left running can break sign-in and sign-out, fail on new community
labels, or record votes without confirmation. Migration 018 (ADR-0048) also refuses to run while any member profile is
named "Verified voter", in any case or spacing; rename or delete those
profiles by hand, then start again. After it, an old instance fails on every
poll it creates. Migration 019 widens the reserved name to any spelling
that reads the same, ignoring case, spacing, punctuation, invisible
characters and blank fillers (for example "Verified voter" with a
zero-width joiner, or "verified-voter"). It refuses to run while any
profile uses such a spelling; rename or delete those rows by hand, then
start again.

### Migration 022 upgrades

Migration 022 enforces that every stored ballot choice belongs to that
ballot's poll. Before the upgrade, run this read-only preflight in the Pulse
schema. Expect zero.

```sql
select count(*) as cross_poll_choices
from vote_choice vc
join vote v on v.id = vc.vote_id
join poll_choice c on c.id = vc.choice_id
where v.poll_id <> c.poll_id;
```

If the count is positive, stop and investigate the affected ballots using a
trusted source. The migration checks again under lock and rolls back if it
finds a mismatch, leaving every ballot untouched.

Take a backup before upgrading. Migration 022 holds exclusive locks on
`vote`, `poll_choice`, and `vote_choice` while it scans, backfills and
validates rows and builds indexes. Voting queries can wait during that work.
Rehearse against a representative copy for larger databases and set a
maintenance window if the lock time would disrupt traffic.

When 022 is the only pending migration, start one new API instance to apply
it before routing traffic to new instances. Older API instances can still
cast votes after 022 commits. PostgreSQL fills the omitted poll ID from the
vote and checks both parents. Verify voting and the public vote list, then
roll out the other instances.

If the API rollout needs to be rolled back, the previous API version can run
against migration 022. Keep the migration in place so it can enforce the
invariant and preserve writes accepted after the upgrade.

### Migration 023 upgrades

Migration 023 requires each public ballot and its account link to commit in
the same transaction. Existing API writers already do this. Follow the
[count-only preflight and rehearsal](./DEPLOY.md#migration-023-preflight)
before upgrading. Schedule a maintenance window because the migration holds
access-exclusive locks on `vote` and `public_vote`, blocking both reads and
writes to those tables until it commits.

If either count is positive, stop the upgrade and investigate. The migration
checks again under lock and aborts on a mismatch. Any data repair requires an
operator decision. The previous API code can still write against this
schema. To revert application code on Railway, use the
[fix-forward deploy procedure](./DEPLOY.md#deploying-a-release) to deploy
a new commit that restores that code and keeps migration 023 applied.

## MCP

`POST /api/mcp` offers three read-only tools: `get_poll`, `get_results` and
`get_public_votes` (a public-vote poll's names and answers). With `dev`
running, point an MCP client at `http://127.0.0.1:8080/api/mcp` and ask for
poll `ads-free`. A served API trusts `PULSE_WEB_ORIGIN` as MCP's public origin,
so through nginx it answers at `<PULSE_WEB_ORIGIN>/api/mcp`. Details are in [API.md](./API.md#mcp-public-reads).

## Contributions

Contributions lets signed-in people publish projects, fundraising requests,
group buys and offers with a title, description and public organizer name. Anyone can browse
records and progress. Signed-in members can send private messages to the
organizer. Organizers read those messages and publish status updates and
evidence links. Named labels
are self-selected, and completion is reported by the organizer.

When an API caller includes commercial pricing, it must show at least 20%
advertised savings. Pulse records the declared prices and pledges. Payments
and independent verification are future work.

The API is documented in [API.md](./API.md#contributions-246-247-252).
Picture removal can name the upload the organizer confirmed. If the
attachment changed before the removal runs, the request leaves it intact.
Migration 013 adds contribution records and durable retries. Migration 014 adds
the private inbox and stores retry revisions. The API reads and writes the inbox
separately from the public record, and checks organizer ownership before reading
messages for display. Production uses Postgres. Development follows its existing
storage selection, so the default in-memory demonstration loses records on
restart. Text posted to the public record and public names are visible to
everyone. Account IDs, email and session data stay private.
