# ADR-0055: PostgreSQL pairs every public Pulse ballot with its account record

- **Status:** proposed
- **Date:** 2026-12-13
- **Phase:** Pulse

## Context

[ADR-0048 decision 3](0048-pulse-anonymous-or-public-vote-polls.md#decision)
requires each `public_vote` row to match a public ballot in `vote`. The
database accepts a public ballot without that row. It can count the ballot
while omitting it from the public list and from the voter's ballot and removal
paths. Deleting only the account record can leave the same inconsistency.
Pulse already writes both rows together during a public cast.

## Decision

Require one matching `public_vote` row for each public ballot when its
transaction commits. Keep the existing keys that enforce matching poll and
voter identity, one account record per ballot, and one public ballot per
account and poll.

Migration 023 adds an internal nullable UUID to `vote` with no default.
Before an insert or an update of `id` or `voter_id`, PostgreSQL derives the
column from the ballot's own ID for a `pv:` voter identity and writes null for
an anonymous ballot. A null-safe check using `IS NOT DISTINCT FROM` enforces
this relationship even for updates that name only the internal column. Store
queries and the API continue to use the existing fields.

A reverse foreign key points the internal column at `public_vote.vote_id`
with `DEFERRABLE INITIALLY DEFERRED` and `NO ACTION`. A partial index covers
non-null references. Deferral allows the existing vote-first insert followed
by its matching account record in one transaction. Recasts keep the pair, and
deleting the ballot or poll cascades to remove both rows. PostgreSQL rejects
an orphan insert or a link-only delete at commit. It also rejects truncating
just the link table when the statement runs.

Use a count-only preflight for unpaired records on databases where 018 has
created `public_vote`. Rehearse the full upgrade on a copy for earlier
versions. Run the same check under
access-exclusive locks on `vote` and `public_vote` before backfill, and abort
on a nonzero count. Repair decisions belong to the operator. Backfill the
internal ID for public ballots and then install the constraints and index.
The current API writes the pair together and can run after the migration.
Rolling back the application keeps the migration in place.

## Consequences

The migration holds its locks through validation and index creation. Rehearse
the upgrade with representative data and schedule a maintenance window.
The nullable column and public-only backfill avoided the heap rewrite
observed with a stored generated column in a prototype with 200,000 anonymous
and 1,000 public synthetic ballots on PostgreSQL 16. Rehearsal, lock contention
and production data size determine the actual window.

Fixtures and maintenance scripts that create a public ballot must insert its
account record in the same transaction. Keep tests for rejected orphan
inserts, link-only deletion and truncation, current cast and recast, both
deletion cascades, and anonymous ballots. Verify rollback on a failed upgrade,
and ensure the preflight identifies an orphan without printing ballot data.

### Documents reconciled

- ADR-0048 decision 3 links to this amendment.
- The Pulse README and deployment guide cover preflight, rehearsal, and
  upgrades. The public API retains its existing fields and behavior.
- Migration 018 remains checksummed. Migration 023 adds the reverse
  relationship. The in-memory store already writes each public ballot with
  its account record.
- The proxy and storage fixtures write the pair in one transaction where
  they exercise the latest schema.

## Charter check

Pulse is charter-exempt. This decision applies to its own mutable PostgreSQL
voting records and keeps its anonymous ballot model from ADR-0040 and
ADR-0046. Pulse continues to own its storage.
