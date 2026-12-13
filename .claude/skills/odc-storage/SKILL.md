---
name: odc-storage
description: >-
  Defines schema, migration, role and grant discipline for ODC service databases. Use whenever creating or modifying any database schema, migration, table grant or ORM configuration in any service, especially for insert-only event tables.
---

# ODC Storage Discipline

This entire skill applies to charter-governed services. Follow the
[repository storage rules](../../../CLAUDE.md#non-negotiable-rules-from-the-implementation-plan)
there. All of `apps/**` is exempt from this skill. See the
[workstream index](../../../memory/INDEX.md#workstreams-different-rules)
for app-specific guidance.

## Two-role pattern (every service with a DB)

Never run ORM auto-migrations with full DDL/DML rights.

- **Migration role**: owns DDL, runs migrations, then is not used at runtime.
- **Runtime role**: what the service connects as. On event tables it has
  `INSERT, SELECT` only — migrations explicitly
  `REVOKE UPDATE, DELETE, TRUNCATE` from it.
- Add a trigger on event tables that raises on UPDATE/DELETE regardless of role.
- Grants are PART OF THE MIGRATION, never manual setup. A fresh
  `docker compose up` must land in the correct-grants state.

## Migration rules

- Forward-only. No down-migrations on event tables.
- Event tables are additive-only: new nullable columns or new tables.
  NEVER `ALTER` a column that participates in the hash preimage.
- No ORM auto-migrate against event tables — migrations are explicit,
  reviewed SQL files.
- Re-run the [insert-only guard test](../odc-testing/SKILL.md#odc-specific-required-tests)
  on every migration PR.

## Non-event tables

Normal rules apply (identity's linkage map, tally's view caches) — but the
linkage map additionally never leaves identity's own database in any form,
including via migration tooling, dumps, or fixtures.
