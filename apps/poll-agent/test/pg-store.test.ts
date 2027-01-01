import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import pg from "pg";
import { castListBallots } from "./poll-list-cases.js";
import {
  buildServer,
  InMemoryPollStore,
  PgPollStore,
  PollValidationError,
  type PgClientLike,
  type PgPoolLike,
} from "../src/index.js";

type Row = Record<string, unknown>;

/**
 * A tiny in-process stand-in for Postgres that understands exactly the
 * statements PgPollStore issues, so these tests run in CI with no database.
 * Unknown SQL throws, so a new query cannot slip past untested.
 */
class FakePool implements PgPoolLike {
  polls: Row[] = [];
  nextCreatedAt = 1;
  options: Row[] = [];
  votes: Row[] = [];
  comments: Row[] = [];
  endorsements: Row[] = [];
  log: string[] = [];
  released: boolean[] = [];
  schemaRuns = 0;
  outsideTransaction = 0;
  failOn: RegExp | null = null;
  failRollback = false;

  async connect(): Promise<PgClientLike> {
    let snapshot: ReturnType<FakePool["snapshot"]> | undefined;
    const restore = () => Object.assign(this, snapshot);
    return {
      query: async (text, values) => {
        const result = await this.execute(text, values);
        if (text === "BEGIN") snapshot = this.snapshot();
        if (text === "ROLLBACK") restore();
        if (text === "COMMIT" || text === "ROLLBACK") snapshot = undefined;
        return result;
      },
      release: (destroy) => {
        if (destroy) restore();
        this.released.push(Boolean(destroy));
      },
    };
  }

  private snapshot() {
    const { polls, options, votes, comments, endorsements, schemaRuns } = this;
    return structuredClone({
      polls,
      options,
      votes,
      comments,
      endorsements,
      schemaRuns,
    });
  }

  async end(): Promise<void> {
    this.log.push("END");
  }

  query(text: string, values: unknown[] = []) {
    this.outsideTransaction++;
    return this.execute(text, values);
  }

  private async execute(text: string, values: unknown[] = []) {
    const sql = text.replace(/\s+/g, " ").trim();
    this.log.push(sql);
    if (sql === "ROLLBACK" && this.failRollback) throw new Error("conn lost");
    if (this.failOn?.test(sql)) throw new Error(`boom: ${sql.slice(0, 30)}`);
    const rows = this.run(sql, values);
    return { rows, rowCount: rows.length };
  }

  private sortedOptions(pollId?: string): Row[] {
    return this.options
      .filter((o) => pollId === undefined || o.poll_id === pollId)
      .sort(
        (a, b) =>
          String(a.poll_id).localeCompare(String(b.poll_id)) ||
          Number(a.option_id === "other") - Number(b.option_id === "other") ||
          Number(a.sort_order) - Number(b.sort_order),
      );
  }

  private run(sql: string, v: unknown[]): Row[] {
    const [a, b, c, d, e, f, g, h] = v;
    if (
      /^(BEGIN\b|COMMIT$|ROLLBACK$|LOCK TABLE poll_agent_polls IN SHARE ROW EXCLUSIVE MODE$)|pg_advisory_xact_lock/.test(
        sql,
      )
    )
      return [];
    if (sql.startsWith("CREATE TABLE IF NOT EXISTS poll_agent_polls")) {
      this.schemaRuns += 1;
      return [];
    }
    if (sql.includes("SELECT EXISTS (SELECT 1 FROM poll_agent_polls)")) {
      return [{ seeded: this.polls.length > 0 }];
    }
    if (sql.startsWith("INSERT INTO poll_agent_polls")) {
      assert.match(
        sql,
        /method_params, created_by, sort_order, created_at\) VALUES .*\$7, \$8, clock_timestamp\(\)\)/,
      );
      const row = { id: a, title: b, prompt: c, category: d, method: e };
      const params = f === null ? null : JSON.parse(String(f));
      this.polls.push({
        ...row,
        method_params: params,
        created_by: g,
        sort_order: h,
        created_at: this.nextCreatedAt++,
      });
      return [];
    }
    if (sql.startsWith("INSERT INTO poll_agent_options")) {
      if (this.options.some((o) => o.poll_id === a && o.option_id === b)) {
        throw new Error("duplicate key poll_agent_options_pkey");
      }
      this.options.push({
        poll_id: a,
        option_id: b,
        label: c,
        summary: d,
        keywords: JSON.parse(String(e)),
        created_by: f,
        sort_order: g,
      });
      return [];
    }
    if (sql.startsWith("INSERT INTO poll_agent_comments")) {
      if (v.length === 9)
        assert.match(sql, /created_at, voter_id\) VALUES .*\$9\)/);
      const row = { id: a, poll_id: b, option_id: c, author_label: d };
      this.comments.push({
        ...row,
        anonymous: e,
        content: f,
        endorsements: g,
        created_at: new Date(String(h)),
        voter_id: v[8] ?? null,
      });
      return [];
    }
    if (/FROM poll_agent_polls WHERE id = \$1/.test(sql)) {
      return this.polls.filter((p) => p.id === a);
    }
    if (
      /^SELECT id, prompt FROM poll_agent_polls ORDER BY created_at DESC, id DESC LIMIT \$1$/.test(
        sql,
      )
    ) {
      return [...this.polls]
        .sort(
          (x, y) =>
            Number(y.created_at) - Number(x.created_at) ||
            String(y.id).localeCompare(String(x.id)),
        )
        .slice(0, Number(a));
    }
    if (/FROM poll_agent_polls ORDER BY/.test(sql)) {
      return [...this.polls].sort(
        (x, y) =>
          Number(x.sort_order) - Number(y.sort_order) ||
          Number(x.created_at) - Number(y.created_at) ||
          String(x.id).localeCompare(String(y.id)),
      );
    }
    if (/FROM poll_agent_options WHERE poll_id = \$1/.test(sql)) {
      return this.sortedOptions(String(a));
    }
    if (/FROM poll_agent_options ORDER BY/.test(sql)) {
      return this.sortedOptions();
    }
    if (
      sql.includes("jsonb_array_elements") &&
      sql.includes("FROM poll_agent_votes")
    ) {
      // Exercise the aggregate itself against PostgreSQL, not a second SQL implementation.
      assert.equal(this.votes.length, 0);
      return [];
    }
    if (/FROM poll_agent_votes WHERE poll_id = \$1 AND voter_id/.test(sql)) {
      return this.votes.filter((r) => r.poll_id === a && r.voter_id === b);
    }
    if (/FROM poll_agent_votes WHERE poll_id = \$1/.test(sql)) {
      return this.votes.filter((r) => r.poll_id === a);
    }
    if (sql.startsWith("INSERT INTO poll_agent_votes")) {
      assert.match(sql, /ON CONFLICT \(poll_id, voter_id\) DO UPDATE/);
      this.votes = this.votes.filter(
        (r) => !(r.poll_id === a && r.voter_id === b),
      );
      this.votes.push({
        poll_id: a,
        voter_id: b,
        pairs: JSON.parse(String(c)),
      });
      return [];
    }
    if (/^SELECT id FROM poll_agent_comments WHERE id = \$1/.test(sql)) {
      return this.comments.filter((r) => r.id === a && r.poll_id === b);
    }
    if (/FROM poll_agent_comments WHERE poll_id = \$1 AND id = \$2/.test(sql)) {
      return this.comments.filter((r) => r.poll_id === a && r.id === b);
    }
    if (/FROM poll_agent_comments WHERE poll_id = \$1/.test(sql)) {
      return this.comments.filter((r) => r.poll_id === a);
    }
    if (sql.startsWith("SELECT e.comment_id")) {
      return this.endorsements.filter(
        (r) =>
          r.voter_id === b &&
          this.comments.some(
            (cm) => cm.id === r.comment_id && cm.poll_id === a,
          ),
      );
    }
    if (sql.startsWith("DELETE FROM poll_agent_comment_endorsements")) {
      const before = this.endorsements;
      this.endorsements = before.filter(
        (r) => !(r.comment_id === a && r.voter_id === b),
      );
      return before.filter((r) => !this.endorsements.includes(r));
    }
    if (sql.startsWith("INSERT INTO poll_agent_comment_endorsements")) {
      this.endorsements.push({ comment_id: a, voter_id: b });
      return [];
    }
    if (sql.startsWith("UPDATE poll_agent_comments")) {
      const row = this.comments.find((r) => r.id === a);
      if (!row) return [];
      row.endorsements = Math.max(0, Number(row.endorsements) + Number(b));
      return [row];
    }
    throw new Error(`FakePool: unhandled SQL: ${sql}`);
  }
}

for (const [name, openStore] of [
  ["InMemoryPollStore", () => new InMemoryPollStore()],
  ["PgPollStore", () => PgPollStore.open(new FakePool())],
] as const) {
  describe(`${name} sessions`, () => {
    it("keeps seeded polls unowned and persists the creator of a new poll", async () => {
      const store = await openStore();
      const seed = (await store.getPoll("park-upgrade"))!;
      assert.equal(seed.createdBy, null);
      const created = { ...seed, id: "new-park", createdBy: "pulse:creator" };
      await store.createPoll(created);
      assert.deepEqual(await store.getPoll(created.id), created);
      assert.deepEqual(
        (await store.listPolls()).find((p) => p.id === created.id),
        created,
      );
      assert.deepEqual(await store.listComments(created.id), []);
    });

    it("creates a live session and records votes on the same object", async () => {
      const store = await openStore();
      const pollId = "meeting-format";
      const voterId = "voter-1";
      const session = await store.createSession(pollId, voterId, 3);
      assert.ok(session);
      assert.equal(session.pollId, pollId);
      assert.equal(session.voterId, voterId);
      assert.equal(session.maxTurns, 3);
      assert.equal(session.state, "conversing");
      assert.equal(
        session.messages[0]?.content,
        (await store.getPoll(pollId))?.prompt,
      );
      assert.equal(await store.getSession(session.id), session);

      const chatText = "I can attend remotely.";
      session.messages.push({
        role: "user",
        content: chatText,
        createdAt: new Date().toISOString(),
      });
      const directVote = [{ optionId: "hybrid", value: 1 }];
      assert.equal(await store.recordVote(session.id, "hybrid"), session);
      assert.equal(session.state, "recorded");
      assert.equal(session.recordedOptionId, "hybrid");
      assert.deepEqual(session.recordedBallot, directVote);
      assert.deepEqual(await store.getVoterBallot(pollId, voterId), directVote);
      assert.deepEqual(
        session.messages.map(({ role }) => role),
        ["assistant"],
      );
      assert.match(session.messages[0]?.content ?? "", /cleared for privacy/);

      const ballot = [...directVote, { optionId: "async", value: 1 }];
      assert.equal(await store.recordBallot(session.id, ballot), session);
      assert.equal(await store.getSession(session.id), session);
      assert.deepEqual(session.recordedBallot, ballot);
      assert.deepEqual(await store.getVoterBallot(pollId, voterId), ballot);
    });

    it("returns undefined for missing lookups and rejects votes without a session", async () => {
      const store = await openStore();
      const ballot = [{ optionId: "hybrid", value: 1 }];
      assert.equal(await store.createSession("missing", "voter-1"), undefined);
      assert.equal(await store.getSession("missing"), undefined);
      await assert.rejects(async () => store.recordVote("missing", "hybrid"), {
        message: "Session not found",
      });
      await assert.rejects(async () => store.recordBallot("missing", ballot), {
        message: "Session not found",
      });
    });
  });
}

describe("PgPollStore", () => {
  it("creates the schema and seeds demo data once, in one locked transaction", async () => {
    const pool = new FakePool();
    await PgPollStore.open(pool);
    assert.equal(pool.schemaRuns, 1);
    assert.match(
      pool.log[2]!,
      /ALTER TABLE poll_agent_polls ADD COLUMN IF NOT EXISTS created_by TEXT;/,
    );
    assert.ok(pool.polls.every((row) => row.created_by === null));
    assert.equal(pool.polls.length, 6);
    assert.ok(pool.comments.length > 0);
    assert.equal(pool.log[0], "BEGIN");
    assert.match(pool.log[1] ?? "", /pg_advisory_xact_lock/);
    assert.equal(pool.log.at(-1), "COMMIT");
    assert.deepEqual(pool.released, [false]);

    // A second boot re-runs the idempotent schema but never re-seeds.
    await PgPollStore.open(pool);
    assert.equal(pool.schemaRuns, 2);
    assert.equal(pool.polls.length, 6);
  });

  it("reads polls, options and comments back identical to the in-memory store", async () => {
    const store = await PgPollStore.open(new FakePool());
    const memory = new InMemoryPollStore();
    assert.deepEqual(await store.listPolls(), memory.listPolls());
    assert.deepEqual(
      await store.getPoll("site-roadmap"),
      memory.getPoll("site-roadmap"),
    );
    assert.equal(await store.getPoll("nope"), undefined);
    assert.deepEqual(
      await store.listComments("park-upgrade", "trending"),
      memory.listComments("park-upgrade", "trending"),
    );
    assert.equal(await store.listComments("nope"), undefined);
  });

  it("adds options before Other / Unsure and dedupes by normalized label", async () => {
    const pool = new FakePool();
    const store = await PgPollStore.open(pool);
    const added = await store.addOption("park-upgrade", {
      label: "  Splash   Pad ",
    });
    assert.equal(added?.created, true);
    assert.equal(added?.option.id, "splash-pad");
    assert.ok(pool.log.some((s) => /WHERE id = \$1 FOR UPDATE/.test(s)));
    const ids = (await store.getPoll("park-upgrade"))?.options.map((o) => o.id);
    assert.deepEqual(ids?.slice(-2), ["splash-pad", "other"]);

    const again = await store.addOption("park-upgrade", {
      label: "splash pad",
    });
    assert.deepEqual(again, { option: added?.option, created: false });
    assert.equal(
      pool.options.filter((o) => o.option_id === "splash-pad").length,
      1,
    );
    assert.equal(await store.addOption("nope", { label: "x y" }), undefined);
  });

  it("upserts one ballot per voter and tallies results from stored ballots", async () => {
    const pool = new FakePool();
    const store = await PgPollStore.open(pool);
    const s1 = await store.createSession("park-upgrade", "voter-1");
    const s2 = await store.createSession("park-upgrade", "voter-2");
    assert.ok(s1 && s2);
    assert.equal(await store.createSession("nope", "voter-1"), undefined);
    assert.equal(await store.getSession(s1.id), s1);

    await store.recordVote(s1.id, "playground");
    const switched = await store.recordVote(s1.id, "lighting");
    assert.equal(switched.state, "recorded");
    assert.deepEqual(switched.recordedBallot, [
      { optionId: "lighting", value: 1 },
    ]);
    await store.recordVote(s2.id, "lighting");

    assert.equal(pool.votes.length, 2);
    assert.deepEqual(await store.getVoterBallot("park-upgrade", "voter-1"), [
      { optionId: "lighting", value: 1 },
    ]);
    assert.equal(await store.getVoterBallot("park-upgrade", "voter-3"), null);
    const beforeReads = pool.log.length;
    const results = await store.getResults("park-upgrade");
    assert.equal(results?.totalVotes, 2);
    const trending = await store.getTrendingThemes("park-upgrade");
    assert.equal(trending?.themes[0]?.optionId, "lighting");
    const begin = "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY";
    const commands = pool.log
      .slice(beforeReads)
      .filter((sql) => !sql.startsWith("SELECT"));
    assert.deepEqual(commands, [begin, "COMMIT", begin, "COMMIT"]);
    assert.equal(await store.getResults("nope"), undefined);
  });

  it("rejects invalid ballots with PollValidationError and writes nothing", async () => {
    const pool = new FakePool();
    const store = await PgPollStore.open(pool);
    const session = await store.createSession("park-upgrade", "voter-1");
    assert.ok(session);
    await assert.rejects(
      async () => store.recordVote(session.id, "not-an-option"),
      PollValidationError,
    );
    assert.equal(pool.votes.length, 0);
    assert.equal(session.state, "conversing");
    await assert.rejects(async () => store.recordVote("missing", "lighting"), {
      message: "Session not found",
    });
  });

  it("persists comments and toggles endorsements idempotently per voter", async () => {
    const store = await PgPollStore.open(new FakePool());
    const comment = await store.addComment("park-upgrade", {
      content: "  More shade please  ",
      optionId: "playground",
      anonymous: true,
    });
    assert.ok(comment);
    assert.equal(comment.content, "More shade please");
    assert.equal(comment.authorLabel, "Anonymous");
    assert.equal(await store.hasComment("park-upgrade", comment.id), true);
    assert.equal(await store.hasComment("meeting-format", comment.id), false);
    await assert.rejects(
      async () =>
        store.addComment("park-upgrade", {
          content: "bad option",
          optionId: "zzz",
          anonymous: false,
        }),
      PollValidationError,
    );
    assert.equal(
      await store.addComment("nope", { content: "x", anonymous: true }),
      undefined,
    );

    const on = await store.endorseComment("park-upgrade", comment.id, "v1");
    assert.deepEqual([on?.endorsed, on?.comment.endorsements], [true, 1]);
    await store.endorseComment("park-upgrade", comment.id, "v2");
    assert.deepEqual(await store.getEndorsedCommentIds("park-upgrade", "v1"), [
      comment.id,
    ]);
    const off = await store.endorseComment("park-upgrade", comment.id, "v1");
    assert.deepEqual([off?.endorsed, off?.comment.endorsements], [false, 1]);
    assert.deepEqual(
      await store.getEndorsedCommentIds("park-upgrade", "v1"),
      [],
    );
    assert.equal(
      await store.endorseComment("meeting-format", comment.id, "v1"),
      undefined,
    );
  });

  it("undoes an endorsement insert and rethrows when the count update fails", async () => {
    const pool = new FakePool();
    const store = await PgPollStore.open(pool);
    pool.failOn = /^UPDATE poll_agent_comments/;
    await assert.rejects(
      store.endorseComment("park-upgrade", "c-park-1", "v1"),
      /boom: UPDATE/,
    );
    assert.equal(pool.log.at(-1), "ROLLBACK");
    assert.match(pool.log.at(-3) ?? "", /^INSERT INTO poll_agent_comment/);
    assert.equal(pool.released.at(-1), false);
    const endorsed = await store.getEndorsedCommentIds("park-upgrade", "v1");
    assert.deepEqual(endorsed, []);

    // A rollback that itself fails keeps the original error and discards the connection.
    pool.failOn = /^DELETE FROM poll_agent_comment_endorsements/;
    pool.failRollback = true;
    await assert.rejects(
      async () => store.endorseComment("park-upgrade", "c-park-1", "v1"),
      /boom: DELETE/,
    );
    assert.equal(pool.released.at(-1), true);

    pool.failRollback = false;
    pool.failOn = /FROM poll_agent_votes/;
    await assert.rejects(async () => store.getResults("park-upgrade"), /boom/);
    assert.equal(pool.log.at(-1), "ROLLBACK");
    await store.close();
    assert.equal(pool.log.at(-1), "END");
  });

  it("stores Pulse comment authors privately", async () => {
    const pool = new FakePool();
    const store = await PgPollStore.open(pool);
    const comment = await store.addComment("park-upgrade", {
      content: "More benches",
      anonymous: true,
      voterId: "pulse:author",
    });
    assert.equal(pool.comments.at(-1)?.voter_id, "pulse:author");
    assert.doesNotMatch(JSON.stringify(comment), /pulse:author/);
    assert.doesNotMatch(
      JSON.stringify(await store.listComments("park-upgrade")),
      /pulse:author/,
    );
  });

  it("lists all polls over HTTP and MCP in one read-only snapshot apiece", async () => {
    const pool = new FakePool();
    const app = buildServer({ store: await PgPollStore.open(pool) });
    try {
      for (const request of [
        { method: "GET", url: "/api/polls" },
        {
          method: "POST",
          url: "/api/mcp",
          payload: {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "list_polls" },
          },
        },
      ] as const) {
        pool.log.length = 0;
        pool.outsideTransaction = 0;
        const response = await app.inject(request);
        assert.equal(response.statusCode, 200);
        assert.match(response.body, /park-upgrade/);
        assert.equal(
          pool.outsideTransaction,
          0,
          "use the snapshot client for every read",
        );
        assert.equal(
          pool.log[0],
          "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
        );
        assert.equal(pool.log.at(-1), "COMMIT");
        assert.ok(
          pool.log.length <= 5,
          "at most three reads for all six polls",
        );
      }
    } finally {
      await app.close();
    }
  });

  it("serves the HTTP API and maps storage failures to 500, not 400", async () => {
    const pool = new FakePool();
    const app = buildServer({ store: await PgPollStore.open(pool) });
    try {
      const polls = await app.inject({ method: "GET", url: "/api/polls" });
      assert.equal(polls.statusCode, 200);
      assert.equal((polls.json() as { polls: unknown[] }).polls.length, 6);

      const created = await app.inject({
        method: "POST",
        url: "/api/polls/park-upgrade/sessions",
      });
      const cookie = String(created.headers["set-cookie"]).split(";")[0] ?? "";
      const { session } = created.json() as { session: { id: string } };
      const ballot = (optionId: string) =>
        app.inject({
          method: "POST",
          url: `/api/sessions/${session.id}/ballot`,
          headers: { cookie },
          payload: { pairs: [{ optionId, value: 1 }] },
        });

      assert.equal((await ballot("bogus")).statusCode, 400);
      assert.equal((await ballot("lighting")).statusCode, 200);
      assert.equal(pool.votes.length, 1);

      pool.failOn = /^INSERT INTO poll_agent_votes/;
      assert.equal((await ballot("playground")).statusCode, 500);
    } finally {
      await app.close();
    }
  });

  it("publishes polls atomically, enforces duplicates/replays, and rolls back on option failure", async () => {
    const pool = new FakePool();
    const store = await PgPollStore.open(pool);
    const base = {
      id: "pub-1",
      title: "Library hours",
      prompt: "Should the library open on Sunday?",
      method: "single" as const,
      category: "community" as const,
      createdBy: "pulse:creator-a",
      options: [
        {
          id: "initial_0",
          label: "Yes",
          description: "Yes",
          keywords: ["yes"],
        },
        { id: "initial_1", label: "No", description: "No", keywords: ["no"] },
        {
          id: "other",
          label: "Other / Unsure",
          description: "Other / Unsure",
          keywords: ["other"],
        },
      ],
    };
    assert.equal(await store.publishPoll(base), undefined);
    assert.equal((await store.recentQuestions())[0]?.id, "pub-1");
    // Replay with unchanged content succeeds; changed content conflicts.
    assert.equal(await store.publishPoll(base), undefined);
    assert.deepEqual(await store.publishPoll({ ...base, method: "approval" }), {
      error: "request_reused",
    });
    // Exact duplicate from another request is blocked even with distinctFrom.
    assert.deepEqual(
      await store.publishPoll({ ...base, id: "pub-2" }, "pub-1"),
      { error: "duplicate", match: { id: "pub-1", prompt: base.prompt } },
    );
    // Rollback leaves no partial poll if option insert fails.
    pool.failOn = /^INSERT INTO poll_agent_options/;
    await assert.rejects(
      store.publishPoll({
        ...base,
        id: "pub-3",
        prompt: "What park shade do we need?",
      }),
    );
    pool.failOn = null;
    assert.equal(await store.getPoll("pub-3"), undefined);
  });
});

const testDatabaseUrl = process.env.POLL_AGENT_TEST_DATABASE_URL;
it(
  "seeds, upserts ballots and rolls back endorsements in PostgreSQL",
  { skip: !testDatabaseUrl && process.env.POLL_AGENT_REQUIRE_DATABASE !== "1" },
  async () => {
    assert.ok(testDatabaseUrl, "POLL_AGENT_TEST_DATABASE_URL is required");
    const schema = `poll_agent_test_${randomUUID().replaceAll("-", "")}`;
    const url = new URL(testDatabaseUrl);
    url.searchParams.set("options", `-c search_path=${schema}`);
    const pool = new pg.Pool({ connectionString: url.toString() });
    try {
      await pool.query(`CREATE SCHEMA ${schema}`);
      const store = await PgPollStore.open(pool);
      assert.equal((await store.listPolls()).length, 6);
      // Simulate the schema from before ADR-0056, with existing rows.
      await pool.query("ALTER TABLE poll_agent_polls DROP COLUMN created_by");
      const upgraded = await PgPollStore.open(pool);
      const seed = (await upgraded.getPoll("park-upgrade"))!;
      assert.equal(seed.createdBy, null);
      await upgraded.createPoll({
        ...seed,
        id: "created",
        createdBy: "pulse:creator",
      });
      await castListBallots(store);
      const session = await store.createSession("park-upgrade", "v1");
      assert.ok(session);
      await store.recordVote(session.id, "playground");
      await store.recordVote(session.id, "lighting");
      const reopened = await PgPollStore.open(pool);
      assert.equal(
        (await reopened.getPoll("created"))?.createdBy,
        "pulse:creator",
      );
      assert.equal((await reopened.getResults("park-upgrade"))?.totalVotes, 1);
      const listed = await reopened.listPollsWithTrends();
      assert.deepEqual(
        listed.map(({ poll }) => poll),
        await reopened.listPolls(),
      );
      for (const { poll, trends } of listed) {
        assert.deepEqual(
          trends,
          await reopened.getTrendingThemes(poll.id),
          poll.id,
        );
      }
      assert.deepEqual(await reopened.getVoterBallot("park-upgrade", "v1"), [
        { optionId: "lighting", value: 1 },
      ]);
      await pool.query(
        "ALTER TABLE poll_agent_comments ADD CHECK (endorsements < 0) NOT VALID",
      );
      await assert.rejects(
        reopened.endorseComment("park-upgrade", "c-park-1", "v1"),
        { code: "23514" },
      );
      const proposal = {
        ...seed,
        id: "concurrent-1",
        createdBy: "pulse:a",
        prompt: "Should we add a new neighborhood playground?",
        options: [
          {
            id: "initial_0",
            label: "Yes",
            description: "Yes",
            keywords: ["yes"],
          },
          { id: "initial_1", label: "No", description: "No", keywords: ["no"] },
          {
            id: "other",
            label: "Other / Unsure",
            description: "Other / Unsure",
            keywords: ["other"],
          },
        ],
      };
      const barrier = await pool.connect();
      let outcomes: Awaited<ReturnType<typeof store.publishPoll>>[];
      try {
        await barrier.query("BEGIN");
        await barrier.query(
          "LOCK TABLE poll_agent_polls IN SHARE ROW EXCLUSIVE MODE",
        );
        const { rows: pidRows } = await barrier.query<{ pid: number }>(
          "SELECT pg_backend_pid() AS pid",
        );
        const holderPid = pidRows[0]!.pid;
        const p1 = reopened.publishPoll(proposal);
        const p2 = store.publishPoll({
          ...proposal,
          id: "concurrent-2",
          createdBy: "pulse:b",
        });
        let blocked = 0;
        const deadline = Date.now() + 2000;
        while (blocked < 2 && Date.now() < deadline) {
          const { rows } = await pool.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))",
            [holderPid],
          );
          blocked = rows[0]?.n ?? 0;
          if (blocked < 2) await new Promise((r) => setTimeout(r, 15));
        }
        assert.equal(blocked, 2);
        await barrier.query("ROLLBACK");
        outcomes = await Promise.all([p1, p2]);
      } finally {
        await barrier.query("ROLLBACK").catch(() => undefined);
        barrier.release();
      }
      assert.equal(outcomes.filter((c) => c === undefined).length, 1);
      assert.equal(outcomes.filter((c) => c?.error === "duplicate").length, 1);
      const fresh = await PgPollStore.open(pool);
      const winner = (await fresh.recentQuestions())[0]!;
      assert.equal(winner.prompt, proposal.prompt);
      const winnerPoll = (await fresh.getPoll(winner.id))!;
      assert.equal(await fresh.publishPoll(winnerPoll), undefined);
      assert.deepEqual(
        await fresh.publishPoll({ ...winnerPoll, method: "approval" }),
        { error: "request_reused" },
      );
      assert.equal((await fresh.getResults(winner.id))?.totalVotes, 0);
      const endorsed = await store.getEndorsedCommentIds("park-upgrade", "v1");
      assert.deepEqual(endorsed, []);
    } finally {
      await pool
        .query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
        .finally(() => pool.end());
    }
  },
);
