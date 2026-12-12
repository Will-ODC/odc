# ADR-0054: PostgreSQL enforces that a Pulse vote and its choice share a poll

- **Status:** proposed
- **Date:** 2026-12-12
- **Phase:** Pulse

## Context

[ADR-0021](0021-poll-choices-and-vote-values.md) gives each choice a stable ID and stores
votes as choice/value pairs. The original schema checks each parent ID
independently. A row can therefore reference an existing vote on one poll and
an existing choice on another. The Pulse stores check poll membership when
resolving an incoming ballot. PostgreSQL should enforce the same invariant for
every writer.

## Decision

Store a required `poll_id` on `vote_choice`. Enforce `(vote_id, poll_id)` and
`(choice_id, poll_id)` as composite foreign keys to the corresponding
`(id, poll_id)` unique keys on `vote` and `poll_choice`. The composite keys
replace the original single-column references and both cascade on delete.
Keep the existing primary key `(vote_id, choice_id)`,
stable choice IDs, and integer values. This adds one poll identifier per pair
and lets PostgreSQL check both parent relationships with ordinary foreign keys.

The updated PostgreSQL writer supplies the poll ID when inserting choice
pairs. A `BEFORE INSERT` compatibility trigger runs only when `poll_id` is null,
including when a legacy writer omits the column. It fills the value from the
parent vote. The required column and both composite foreign keys still apply,
and an explicit non-null value is checked as supplied. Store validation continues to resolve positions within the vote's poll, including in
the in-memory store. The ballot wire format and support for adding vote methods
under ADR-0021 are unaffected.

Apply this as a forward migration. Backfill only where both parents agree on
the poll. A historical pair with mismatched parents aborts the migration and
requires operator investigation. The migration never guesses the intended
choice or discards a pair. Lock all three voting tables in access-exclusive
mode for the transaction that checks existing rows, backfills the new column,
and installs the constraints. Concurrent writes cannot invalidate the check
or change a parent poll during backfill.

Schedule a maintenance window for migration 022. Its access-exclusive locks
block both reads and writes on the three tables until commit. Start the
updated server after 022 commits. Valid inserts from the original server
continue to work, so the application can roll back to that version while
keeping migration 022 in place.

## Consequences

- A successfully migrated pair always names a vote and a choice from the same
  poll, including when inserted directly through SQL.
- Recasting still replaces a vote's choice pairs. Deleting either parent still
  removes the dependent pairs.
- The two parent unique keys add indexes. Legacy inserts incur a parent
  lookup. Explicit inserts from the updated server skip the trigger body.

### Documents reconciled

- ADR-0021 links to this amendment. It retains the original model description.
- The Pulse README documents the maintenance window, upgrade order, and
  legacy-writer compatibility. The Pulse API describes the ballot
  representation and behavior, which this change preserves.
- Migration 001 records the original constraint limitation and remains
  checksummed. The new migration supersedes that limitation.
- The historical cross-poll caution in `memory/pulse.md` is updated on master
  during the merge checklist.

## Charter check

Pulse is charter-exempt per `apps/pulse/CLAUDE.md`. This decision applies to
Pulse's own mutable PostgreSQL voting records. Each app keeps its existing
storage boundary, and the public API gains no new claims about how Pulse
records or verifies votes.
