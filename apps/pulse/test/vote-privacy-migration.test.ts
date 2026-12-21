import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { Pool, PoolClient } from "pg";
import { loadMigrations, migrate } from "../src/db/migrate.js";
import { inTransaction } from "../src/db/transaction.js";
import { isReservedName } from "../src/profiles/input.js";
import { atBarrier } from "./support/barrier.js";
import {
  databaseSkip,
  migratedSchema,
  throwawaySchema,
} from "./support/database.js";
import {
  ALLOWED_SPELLINGS,
  RESERVED_SPELLINGS,
} from "./support/reserved-names.js";

/**
 * ADR-0048 decision 3: the storage layer refuses what the stores above it
 * never do, whatever code runs. Raw SQL, so no store can stand in for the
 * schema. The conformance suite (`conformance/public-votes.ts`) runs the same
 * cases through both stores.
 */
const AT = new Date("2026-11-18T12:00:00.123Z");
const options = { skip: databaseSkip };

async function before018(t: TestContext): Promise<Pool> {
  return before(t, "018");
}

/** A schema migrated up to, not including, `version`. */
async function before(t: TestContext, version: string): Promise<Pool> {
  const { pool } = await throwawaySchema(t);
  const dir = await mkdtemp(path.join(tmpdir(), "pulse-685-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const m of (await loadMigrations()).filter((m) => m.version < version))
    await writeFile(path.join(dir, `${m.version}_${m.name}.sql`), m.sql);
  await migrate(pool, { dir, clock: () => AT });
  return pool;
}

async function account(pool: Pool, id: string): Promise<void> {
  await pool.query(
    "insert into voter (id, community, claimed_at, proof_emails_opt_in, session_generation, assurance) values ($1, null, $2, false, 0, 'email')",
    [id, AT],
  );
}

async function pollOf(pool: Pool, id: string, privacy: string): Promise<void> {
  await pool.query(
    "insert into polls (id, question, method, created_at, accepts_suggestions, vote_privacy) values ($1, 'Q', 'single', $2, false, $3)",
    [id, AT, privacy],
  );
}

const INSERT_VOTE =
  "insert into vote (id, poll_id, voter_id, cast_at) values ($1, $2, $3, $4)";

async function vote(
  pool: Pool | PoolClient,
  poll: string,
  voter: string,
): Promise<string> {
  const id = randomUUID();
  await pool.query(INSERT_VOTE, [id, poll, voter, AT]);
  return id;
}

async function link(
  pool: Pool | PoolClient,
  voteId: string,
  poll: string,
  voter: string,
  acct: string,
  privacy = "public",
): Promise<void> {
  await pool.query(
    "insert into public_vote (vote_id, poll_id, voter_id, vote_privacy, account_id, list_key) values ($1, $2, $3, $4, $5, $6)",
    [voteId, poll, voter, privacy, acct, randomUUID()],
  );
}

function pairedVote(pool: Pool, poll: string, voter: string, acct: string) {
  return inTransaction(pool, async (client) => {
    const id = await vote(client, poll, voter);
    await link(client, id, poll, voter, acct);
    return id;
  });
}

const count = async (pool: Pool, sql: string, args: unknown[] = []) =>
  Number((await pool.query<{ n: string }>(sql, args)).rows[0]?.n);

test(
  "upgrading_makes_every_existing_poll_anonymous_with_no_default",
  options,
  async (t) => {
    const pool = await before018(t);
    await pool.query(
      "insert into polls (id, question, method, created_at, accepts_suggestions) values ('legacy', 'Q', 'single', $1, false)",
      [AT],
    );
    await vote(pool, "legacy", "b:browser");
    assert.deepEqual((await migrate(pool)).applied, [
      "018",
      "019",
      "020",
      "021",
      "022",
      "023",
      "024",
    ]);
    assert.deepEqual(
      (await pool.query("select id, vote_privacy from polls")).rows,
      [{ id: "legacy", vote_privacy: "anonymous" }],
    );
    // No default: an insert that does not say which is refused.
    await assert.rejects(
      pool.query(
        "insert into polls (id, question, method, created_at, accepts_suggestions) values ('new', 'Q', 'single', $1, false)",
        [AT],
      ),
      /null value in column "vote_privacy"/,
    );
    await assert.rejects(
      pollOf(pool, "odd", "secret"),
      /polls_vote_privacy_check/,
    );
  },
);

test(
  "018_refuses_to_run_over_a_reserved_profile_name_and_leaves_nothing_applied",
  options,
  async (t) => {
    const pool = await before018(t);
    await account(pool, "ada");
    await pool.query(
      "insert into member_profile (voter_id, public_id, display_name, bio, visible, created_at, updated_at) values ('ada', $1, 'Verified  VOTER', '', true, $2, $2)",
      [randomUUID(), AT],
    );
    await assert.rejects(migrate(pool), (error: Error) => {
      assert.match(String(error.cause), /reserved name "Verified voter"/);
      return true;
    });
    assert.equal(
      await count(
        pool,
        "select count(*) as n from information_schema.columns where table_schema = current_schema() and table_name = 'polls' and column_name = 'vote_privacy'",
      ),
      0,
    );
    // Fixed by hand, it runs.
    await pool.query("update member_profile set display_name = 'Ada'");
    assert.deepEqual((await migrate(pool)).applied, [
      "018",
      "019",
      "020",
      "021",
      "022",
      "023",
      "024",
    ]);
    await assert.rejects(
      pool.query("update member_profile set display_name = 'verified voter'"),
      /member_profile_name_not_reserved/,
    );
  },
);

test("a_polls_vote_privacy_never_changes", options, async (t) => {
  const pool = await migratedSchema(t);
  await pollOf(pool, "anon", "anonymous");
  await pollOf(pool, "pub", "public");
  await assert.rejects(
    pool.query("update polls set vote_privacy = 'public' where id = 'anon'"),
    /vote privacy is fixed at creation/,
  );
  await assert.rejects(
    pool.query("update polls set vote_privacy = 'anonymous' where id = 'pub'"),
    /vote privacy is fixed at creation/,
  );
  // Other columns still change.
  await pool.query("update polls set hidden = true where id = 'pub'");
});

test(
  "the_database_refuses_every_mix_of_public_and_ballot_identities",
  options,
  async (t) => {
    const pool = await migratedSchema(t);
    await account(pool, "ada");
    await account(pool, "bo");
    await pollOf(pool, "anon", "anonymous");
    await pollOf(pool, "pub", "public");

    // A cookie-filed row on a public-vote poll, a pv: row on an anonymous one.
    await assert.rejects(vote(pool, "pub", "b:browser"), /filed under a pv:/);
    await assert.rejects(vote(pool, "anon", "pv:x"), /never filed under a pv:/);

    // An account on an anonymous poll's vote, whatever the row claims.
    const cookie = await vote(pool, "anon", "b:browser");
    await assert.rejects(
      link(pool, cookie, "anon", "b:browser", "ada"),
      /public_vote_voter_id_check/,
    );
    await assert.rejects(
      link(pool, cookie, "anon", "pv:x", "ada"),
      /public_vote_vote_id_poll_id_voter_id_fkey/,
    );
    await assert.rejects(
      link(pool, cookie, "anon", "b:browser", "ada", "anonymous"),
      /public_vote_voter_id_check|public_vote_vote_privacy_check/,
    );

    // A linked row cannot change its identity.
    const named = await pairedVote(pool, "pub", "pv:ada", "ada");
    await assert.rejects(
      pool.query("update vote set voter_id = 'pv:other' where id = $1", [
        named,
      ]),
      /public_vote_vote_id_poll_id_voter_id_fkey/,
    );
    await assert.rejects(
      pool.query("update vote set voter_id = 'b:browser2' where id = $1", [
        named,
      ]),
      /filed under a pv:/,
    );
    await assert.rejects(
      pool.query("update vote set id = $1 where id = $2", [
        randomUUID(),
        named,
      ]),
      /public_vote_vote_id_poll_id_voter_id_fkey/,
    );
    // A second row for the same (poll, account).
    await assert.rejects(
      pairedVote(pool, "pub", "pv:ada-2", "ada"),
      /public_vote_poll_id_account_id_key/,
    );

    // What still works: an unlinked anonymous row moves (the ADR-0046 shape),
    // and a re-cast updates cast_at.
    await pool.query("update vote set voter_id = 'b:moved' where id = $1", [
      cookie,
    ]);
    await pool.query("update vote set cast_at = $2 where id = $1", [
      named,
      new Date(AT.getTime() + 1000),
    ]);
  },
);

test(
  "deleting_the_vote_or_the_poll_deletes_the_account_link",
  options,
  async (t) => {
    const pool = await migratedSchema(t);
    await account(pool, "ada");
    for (const id of ["pub", "pub2"]) {
      await pollOf(pool, id, "public");
      await pairedVote(pool, id, `pv:${id}`, "ada");
    }
    await pool.query("delete from vote where poll_id = 'pub'");
    await pool.query("delete from polls where id = 'pub2'");
    assert.equal(await count(pool, "select count(*) as n from public_vote"), 0);
  },
);

test(
  "023_preflight_sees_an_orphan_committed_while_waiting_for_the_lock",
  options,
  async (t) => {
    const pool = await before(t, "023");
    await pollOf(pool, "pub", "public");
    const orphan = randomUUID();
    // Keep the orphan uncommitted until migration 023 queues for the lock.
    // A preflight that reads before taking the lock misses this ballot.
    await assert.rejects(
      atBarrier(
        pool,
        INSERT_VOTE,
        [orphan, "pub", "pv:orphan", AT],
        1,
        () => migrate(pool),
        /lock table vote, public_vote in access exclusive mode/,
      ),
      (error: Error) => {
        assert.ok(error.cause instanceof Error);
        assert.equal(
          error.cause.message,
          "public ballot pairing: 1 vote(s) without a link, 0 link(s) without a vote; resolve them before re-running 023",
        );
        return true;
      },
    );
    assert.equal(
      await count(
        pool,
        "select count(*) as n from schema_migrations where version = '023'",
      ),
      0,
    );
    assert.equal(
      await count(
        pool,
        "select count(*) as n from information_schema.columns where table_schema = current_schema() and table_name = 'vote' and column_name = 'public_vote_id'",
      ),
      0,
    );
    assert.equal(
      await count(pool, "select count(*) as n from vote where id = $1", [
        orphan,
      ]),
      1,
    );

    await account(pool, "ada");
    await link(pool, orphan, "pub", "pv:orphan", "ada");
    assert.deepEqual((await migrate(pool)).applied, ["023", "024"]);
  },
);

test("023_backfills_only_existing_public_votes", options, async (t) => {
  const pool = await before(t, "023");
  await account(pool, "ada");
  await pollOf(pool, "pub", "public");
  await pollOf(pool, "anon", "anonymous");
  const named = await pairedVote(pool, "pub", "pv:ada", "ada");
  const cookie = await vote(pool, "anon", "b:browser");

  assert.deepEqual((await migrate(pool)).applied, ["023", "024"]);
  assert.deepEqual(
    (await pool.query("select id, public_vote_id from vote order by poll_id"))
      .rows,
    [
      { id: cookie, public_vote_id: null },
      { id: named, public_vote_id: named },
    ],
  );
});

test(
  "023_rejects_orphan_creation_and_link_only_removal_at_commit",
  options,
  async (t) => {
    const pool = await migratedSchema(t);
    await account(pool, "ada");
    await pollOf(pool, "pub", "public");

    let insertFinished = false;
    await assert.rejects(
      inTransaction(pool, async (client) => {
        await vote(client, "pub", "pv:orphan");
        insertFinished = true;
      }),
      { code: "23503", constraint: "vote_public_vote_id_fkey" },
    );
    assert.equal(insertFinished, true);
    assert.equal(await count(pool, "select count(*) as n from vote"), 0);

    const named = await pairedVote(pool, "pub", "pv:ada", "ada");
    let deleteFinished = false;
    await assert.rejects(
      inTransaction(pool, async (client) => {
        await client.query("delete from public_vote where vote_id = $1", [
          named,
        ]);
        deleteFinished = true;
      }),
      { code: "23503", constraint: "vote_public_vote_id_fkey" },
    );
    assert.equal(deleteFinished, true);
    await assert.rejects(
      inTransaction(pool, async (client) => {
        await client.query("truncate public_vote");
        assert.fail("truncation should fail before commit");
      }),
      { code: "0A000" },
    );
    assert.equal(
      await count(
        pool,
        "select count(*) as n from public_vote where vote_id = $1",
        [named],
      ),
      1,
    );
  },
);

test(
  "023_holds_both_pairing_tables_exclusive_before_preflight",
  options,
  async (t) => {
    const pool = await before(t, "023");
    const result = await atBarrier(
      pool,
      "lock table public_vote in access share mode",
      [],
      1,
      () => migrate(pool),
      /lock table vote, public_vote in access exclusive mode/,
      async () => {
        assert.equal(
          await count(
            pool,
            `
        select count(*) as n
        from pg_locks held join pg_locks waiting on held.pid = waiting.pid
        where held.relation = 'vote'::regclass and held.granted
          and held.mode = 'AccessExclusiveLock'
          and waiting.relation = 'public_vote'::regclass and not waiting.granted
          and waiting.mode = 'AccessExclusiveLock'
      `,
          ),
          1,
        );
      },
    );
    assert.deepEqual(result.applied, ["023", "024"]);
  },
);

test("023_checks_direct_writes_to_the_pairing_column", options, async (t) => {
  const pool = await migratedSchema(t);
  await account(pool, "ada");
  await pollOf(pool, "pub", "public");
  await pollOf(pool, "anon", "anonymous");
  const named = await pairedVote(pool, "pub", "pv:ada", "ada");
  const cookie = await vote(pool, "anon", "b:browser");

  for (const [value, id] of [
    [null, named],
    [randomUUID(), named],
    [named, cookie],
  ]) {
    await assert.rejects(
      pool.query("update vote set public_vote_id = $1 where id = $2", [
        value,
        id,
      ]),
      { code: "23514", constraint: "vote_public_vote_id_check" },
    );
  }
  assert.deepEqual(
    (
      await pool.query(
        "update vote set voter_id = 'b:moved' where id = $1 returning public_vote_id",
        [cookie],
      )
    ).rows,
    [{ public_vote_id: null }],
  );
});

// Migration 019: the reserved name in every spelling that reads the same
// (ADR-0048 decision 8), held to the same table as `isReservedName`.
async function profile(pool: Pool, voter: string, name: string) {
  await pool.query(
    "insert into member_profile (voter_id, public_id, display_name, bio, visible, created_at, updated_at) values ($1, $2, $3, '', true, $4, $4)",
    [voter, randomUUID(), name, AT],
  );
}

test(
  "019_reserves_every_spelling_the_app_check_reserves_and_no_other",
  options,
  async (t) => {
    const pool = await migratedSchema(t);
    await account(pool, "ada");
    await profile(pool, "ada", "Ada");
    // Trimmed, as the app stores every name (015 refuses any other).
    const rename = (name: string) =>
      pool.query("update member_profile set display_name = $1", [name.trim()]);
    for (const name of RESERVED_SPELLINGS) {
      assert.equal(isReservedName(name), true);
      await assert.rejects(
        rename(name),
        /member_profile_name_not_reserved/,
        JSON.stringify(name),
      );
    }
    for (const name of ALLOWED_SPELLINGS) {
      assert.equal(isReservedName(name), false);
      await rename(name);
    }
  },
);

test(
  "019_key_reserves_the_same_spellings_whatever_the_collation",
  options,
  async (t) => {
    // lower() follows the locale; the key must not (under "C", U+0130 would
    // stay itself and "Ver\u0130fied voter" would pass).
    const pool = await migratedSchema(t);
    for (const collation of ["C", "POSIX", "default"])
      for (const [name, reserved] of [
        ...RESERVED_SPELLINGS.map((n) => [n.trim(), true] as const),
        ...ALLOWED_SPELLINGS.map((n) => [n, false] as const),
      ]) {
        const { rows } = await pool.query(
          `select pulse_reserved_name_key($1::text collate "${collation}") = 'verifiedvoter' as hit`,
          [name],
        );
        assert.equal(
          rows[0].hit,
          reserved,
          `${collation} ${JSON.stringify(name)}`,
        );
      }
  },
);

test(
  "019_refuses_to_run_over_a_hidden_reserved_name_and_leaves_018s_check",
  options,
  async (t) => {
    const pool = await before(t, "019");
    await account(pool, "ada");
    await profile(pool, "ada", "Verified\u200D voter");
    await assert.rejects(migrate(pool), (error: Error) => {
      assert.match(String(error.cause), /re-run 019/);
      return true;
    });
    // 018's check is still there.
    await assert.rejects(
      pool.query("update member_profile set display_name = 'verified voter'"),
      /member_profile_name_not_reserved/,
    );
    // Fixed by hand, it runs.
    await pool.query("update member_profile set display_name = 'Ada'");
    assert.deepEqual((await migrate(pool)).applied, [
      "019",
      "020",
      "021",
      "022",
      "023",
      "024",
    ]);
  },
);
