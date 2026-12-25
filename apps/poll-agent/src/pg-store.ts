import { SEEDED_COMMENTS, sortComments } from "./comments.js";
import type { CommentSort, PollComment } from "./comments.js";
import {
  DEFAULT_MAX_TURNS,
  SEEDED_POLLS,
  applyRecordedBallot,
  buildComment,
  computeResults,
  computeTrending,
  directVotePairs,
  newSession,
  planOption,
  rankThemes,
  validateBallot,
  type NewCommentInput,
  type Poll,
  type PollOption,
  type PollResults,
  type PollSession,
  type PollTrends,
  type PollWithTrends,
} from "./domain.js";
import {
  RECENT_POLL_LIMIT,
  checkReplay,
  matchQuestion,
  type PollQuestion,
  type PublishConflict,
} from "./poll-matches.js";
import { SessionRegistry } from "./session-registry.js";
import type { PollStore } from "./store.js";
import { getVoteMethod, type VotePair } from "./voting-methods.js";

/**
 * The slice of `pg` this store uses. `pg.Pool` satisfies it structurally, and
 * tests pass a fake so CI needs no live Postgres.
 */
export interface Queryable {
  query(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
}
export interface PgClientLike extends Queryable {
  release(destroy?: boolean): void;
}
export interface PgPoolLike extends Queryable {
  connect(): Promise<PgClientLike>;
  end(): Promise<void>;
}

/** Idempotent schema. Sessions/transcripts stay in memory (Q-015). */
export const POLL_AGENT_SCHEMA = `
CREATE TABLE IF NOT EXISTS poll_agent_polls (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  category TEXT,
  method TEXT NOT NULL,
  method_params JSONB,
  created_by TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE poll_agent_polls ADD COLUMN IF NOT EXISTS created_by TEXT;
CREATE TABLE IF NOT EXISTS poll_agent_options (
  poll_id TEXT NOT NULL REFERENCES poll_agent_polls(id) ON DELETE CASCADE,
  option_id TEXT NOT NULL,
  label TEXT NOT NULL,
  summary TEXT NOT NULL,
  keywords JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by TEXT,
  sort_order INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (poll_id, option_id)
);
CREATE TABLE IF NOT EXISTS poll_agent_votes (
  poll_id TEXT NOT NULL REFERENCES poll_agent_polls(id) ON DELETE CASCADE,
  voter_id TEXT NOT NULL,
  pairs JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (poll_id, voter_id)
);
CREATE TABLE IF NOT EXISTS poll_agent_comments (
  id TEXT PRIMARY KEY,
  poll_id TEXT NOT NULL REFERENCES poll_agent_polls(id) ON DELETE CASCADE,
  voter_id TEXT,
  option_id TEXT,
  author_label TEXT NOT NULL,
  anonymous BOOLEAN NOT NULL,
  content TEXT NOT NULL,
  endorsements INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS poll_agent_comments_poll_idx
  ON poll_agent_comments (poll_id, created_at);
CREATE TABLE IF NOT EXISTS poll_agent_comment_endorsements (
  comment_id TEXT NOT NULL REFERENCES poll_agent_comments(id) ON DELETE CASCADE,
  voter_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (comment_id, voter_id)
);
CREATE INDEX IF NOT EXISTS poll_agent_endorsements_voter_idx
  ON poll_agent_comment_endorsements (voter_id);
`;

const READ_SNAPSHOT =
  "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY";

const POLL_COLUMNS =
  "id, title, prompt, category, method, method_params, created_by";
const OPTION_COLUMNS = "poll_id, option_id, label, summary, keywords";
const OPTION_ORDER = "(option_id = 'other'), sort_order, option_id";
const COMMENT_COLUMNS =
  "id, poll_id, option_id, author_label, anonymous, content, endorsements, created_at";

function toIso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function toOption(row: Record<string, unknown>): PollOption {
  return {
    id: String(row.option_id),
    label: String(row.label),
    description: String(row.summary),
    keywords: Array.isArray(row.keywords) ? row.keywords.map(String) : [],
  };
}

function toPoll(row: Record<string, unknown>, options: PollOption[]): Poll {
  return {
    id: String(row.id),
    createdBy: row.created_by == null ? null : String(row.created_by),
    title: String(row.title),
    prompt: String(row.prompt),
    ...(row.category ? { category: row.category as Poll["category"] } : {}),
    method: row.method as Poll["method"],
    ...(row.method_params
      ? { methodParams: row.method_params as Poll["methodParams"] }
      : {}),
    options,
  };
}

function toComment(row: Record<string, unknown>): PollComment {
  return {
    id: String(row.id),
    pollId: String(row.poll_id),
    optionId: row.option_id == null ? null : String(row.option_id),
    authorLabel: String(row.author_label),
    anonymous: Boolean(row.anonymous),
    content: String(row.content),
    endorsements: Number(row.endorsements),
    createdAt: toIso(row.created_at),
  };
}

/**
 * Durable `PollStore` over PostgreSQL (Q-042). Polls, options, ballots,
 * comments and endorsements live in `poll_agent_*` tables; chat sessions stay
 * in process memory and are discarded on restart (Q-015).
 */
export class PgPollStore implements PollStore {
  private readonly sessions = new SessionRegistry();

  constructor(private readonly pool: PgPoolLike) {}

  /** Create the schema if missing and seed demo polls into an empty DB. */
  static async open(
    pool: PgPoolLike,
    seedPolls: Poll[] = SEEDED_POLLS,
  ): Promise<PgPollStore> {
    const store = new PgPollStore(pool);
    await store.transaction(async (db) => {
      // Serialize concurrent boots so two processes never seed twice.
      await db.query(
        "SELECT pg_advisory_xact_lock(hashtext('poll_agent_init'))",
      );
      await db.query(POLL_AGENT_SCHEMA);
      const { rows } = await db.query(
        "SELECT EXISTS (SELECT 1 FROM poll_agent_polls) AS seeded",
      );
      if (rows[0]?.seeded) return;
      for (const [pollIdx, poll] of seedPolls.entries()) {
        await store.insertPoll(db, { ...poll, createdBy: null }, pollIdx);
        for (const c of SEEDED_COMMENTS.filter((s) => s.pollId === poll.id)) {
          await db.query(
            `INSERT INTO poll_agent_comments (${COMMENT_COLUMNS})
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              c.id,
              c.pollId,
              c.optionId,
              c.authorLabel,
              c.anonymous,
              c.content,
              c.endorsements,
              c.createdAt,
            ],
          );
        }
      }
    });
    return store;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  /** One connection, BEGIN/COMMIT; ROLLBACK and rethrow the original error. */
  private async transaction<T>(
    work: (db: Queryable) => Promise<T>,
    begin = "BEGIN",
  ): Promise<T> {
    const client = await this.pool.connect();
    let broken = false;
    try {
      await client.query(begin);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        broken = true;
      }
      throw error;
    } finally {
      client.release(broken);
    }
  }

  createPoll(poll: Poll): Promise<void> {
    return this.transaction((db) => this.insertPoll(db, poll, 0));
  }

  async recentQuestions(db: Queryable = this.pool): Promise<PollQuestion[]> {
    const { rows } = await db.query(
      "SELECT id, prompt FROM poll_agent_polls ORDER BY created_at DESC, id DESC LIMIT $1",
      [RECENT_POLL_LIMIT],
    );
    return rows.map((row) => ({
      id: String(row.id),
      prompt: String(row.prompt),
    }));
  }

  publishPoll(
    poll: Poll,
    distinctFrom?: string,
  ): Promise<PublishConflict | undefined> {
    return this.transaction(async (db) => {
      // Serialize only the final duplicate check and insert; readers proceed unblocked.
      await db.query("LOCK TABLE poll_agent_polls IN SHARE ROW EXCLUSIVE MODE");
      const existing = await this.loadPoll(db, poll.id);
      if (existing) return checkReplay(existing, poll);
      const conflict = matchQuestion(
        await this.recentQuestions(db),
        poll.prompt,
        distinctFrom,
      );
      if (conflict) return conflict;
      await this.insertPoll(db, poll, 1000);
      return undefined;
    });
  }

  private async insertPoll(
    db: Queryable,
    poll: Poll,
    pollIdx: number,
  ): Promise<void> {
    await db.query(
      `INSERT INTO poll_agent_polls (${POLL_COLUMNS}, sort_order, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, clock_timestamp())`,
      [
        poll.id,
        poll.title,
        poll.prompt,
        poll.category ?? null,
        poll.method,
        poll.methodParams ? JSON.stringify(poll.methodParams) : null,
        poll.createdBy ?? null,
        pollIdx,
      ],
    );
    for (const [optIdx, opt] of poll.options.entries()) {
      await this.insertOption(
        db,
        poll.id,
        opt,
        optIdx,
        poll.createdBy ? "voter" : "seed",
      );
    }
  }

  private async insertOption(
    db: Queryable,
    pollId: string,
    opt: PollOption,
    sortOrder: number,
    createdBy: string,
  ): Promise<void> {
    await db.query(
      `INSERT INTO poll_agent_options
         (${OPTION_COLUMNS}, created_by, sort_order)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
      [
        pollId,
        opt.id,
        opt.label,
        opt.description,
        JSON.stringify(opt.keywords),
        createdBy,
        sortOrder,
      ],
    );
  }

  private async loadPoll(
    db: Queryable,
    pollId: string,
    lock = false,
  ): Promise<Poll | undefined> {
    const polls = await db.query(
      `SELECT ${POLL_COLUMNS} FROM poll_agent_polls WHERE id = $1${lock ? " FOR UPDATE" : ""}`,
      [pollId],
    );
    const row = polls.rows[0];
    if (!row) return undefined;
    const opts = await db.query(
      `SELECT ${OPTION_COLUMNS} FROM poll_agent_options
       WHERE poll_id = $1 ORDER BY ${OPTION_ORDER}`,
      [pollId],
    );
    return toPoll(row, opts.rows.map(toOption));
  }

  private withPollBallots<T>(
    pollId: string,
    summarize: (poll: Poll, ballots: VotePair[][]) => T,
  ): Promise<T | undefined> {
    return this.transaction(async (db) => {
      const poll = await this.loadPoll(db, pollId);
      if (!poll) return undefined;
      const { rows } = await db.query(
        "SELECT pairs FROM poll_agent_votes WHERE poll_id = $1 ORDER BY voter_id",
        [pollId],
      );
      const ballots = rows.map((r) => r.pairs as VotePair[]);
      return summarize(poll, ballots);
    }, READ_SNAPSHOT);
  }

  listPolls(): Promise<Poll[]> {
    return this.loadPolls(this.pool);
  }

  private async loadPolls(db: Queryable): Promise<Poll[]> {
    const polls = await db.query(
      `SELECT ${POLL_COLUMNS} FROM poll_agent_polls ORDER BY sort_order, created_at, id`,
    );
    const opts = await db.query(
      `SELECT ${OPTION_COLUMNS} FROM poll_agent_options ORDER BY poll_id, ${OPTION_ORDER}`,
    );
    const byPoll = new Map<string, PollOption[]>();
    for (const row of opts.rows) {
      const list = byPoll.get(String(row.poll_id)) ?? [];
      list.push(toOption(row));
      byPoll.set(String(row.poll_id), list);
    }
    return polls.rows.map((row) =>
      toPoll(row, byPoll.get(String(row.id)) ?? []),
    );
  }

  listPollsWithTrends(): Promise<PollWithTrends[]> {
    return this.transaction(async (db) => {
      const polls = await this.loadPolls(db);
      // One row per selected option, independent of voter count. Every
      // validated ballot is nonempty, so its first pair counts it exactly once.
      const { rows } = await db.query(`
        SELECT poll_id, pair->>'optionId' AS option_id,
               count(*) FILTER (WHERE pos = 1) AS firsts,
               count(*) AS selections,
               sum((pair->>'value')::numeric) AS points
          FROM poll_agent_votes
          CROSS JOIN LATERAL jsonb_array_elements(pairs) WITH ORDINALITY AS items(pair, pos)
         GROUP BY poll_id, pair->>'optionId'`);
      const byPoll = new Map(
        polls.map((poll) => [
          poll.id,
          { poll, total: 0, weights: new Map<string, number>() },
        ]),
      );
      for (const row of rows) {
        const entry = byPoll.get(String(row.poll_id))!;
        entry.total += Number(row.firsts);
        const metric = getVoteMethod(entry.poll.method)?.trendMetric;
        if (metric)
          entry.weights.set(String(row.option_id), Number(row[metric]));
      }
      return Array.from(byPoll.values(), ({ poll, total, weights }) => ({
        poll,
        trends: rankThemes(poll, total, weights),
      }));
    }, READ_SNAPSHOT);
  }

  getPoll(pollId: string): Promise<Poll | undefined> {
    return this.loadPoll(this.pool, pollId);
  }

  addOption(
    pollId: string,
    input: { label: string; description?: string },
  ): Promise<{ option: PollOption; created: boolean } | undefined> {
    return this.transaction(async (db) => {
      // FOR UPDATE on the poll row serializes concurrent adds to one poll.
      const poll = await this.loadPoll(db, pollId, true);
      if (!poll) return undefined;
      const planned = planOption(poll, input);
      if (planned.created) {
        await this.insertOption(
          db,
          poll.id,
          planned.option,
          poll.options.length,
          "voter",
        );
      }
      return planned;
    });
  }

  getTrendingThemes(pollId: string): Promise<PollTrends | undefined> {
    return this.withPollBallots(pollId, computeTrending);
  }

  async createSession(
    pollId: string,
    voterId: string,
    maxTurns = DEFAULT_MAX_TURNS,
  ): Promise<PollSession | undefined> {
    const poll = await this.getPoll(pollId);
    if (!poll) return undefined;
    return this.sessions.register(newSession(poll, voterId, maxTurns));
  }

  getSession(sessionId: string): PollSession | undefined {
    return this.sessions.get(sessionId);
  }

  async getVoterBallot(
    pollId: string,
    voterId: string,
  ): Promise<VotePair[] | null> {
    const { rows } = await this.pool.query(
      "SELECT pairs FROM poll_agent_votes WHERE poll_id = $1 AND voter_id = $2",
      [pollId, voterId],
    );
    return rows[0] ? (rows[0].pairs as VotePair[]) : null;
  }

  async recordBallot(
    sessionId: string,
    pairs: VotePair[],
  ): Promise<PollSession> {
    const session = this.sessions.require(sessionId);
    const poll = await this.getPoll(session.pollId);
    if (!poll) throw new Error("Poll not found");
    const valid = validateBallot(poll, pairs);
    await this.pool.query(
      `INSERT INTO poll_agent_votes (poll_id, voter_id, pairs, updated_at)
       VALUES ($1, $2, $3::jsonb, now())
       ON CONFLICT (poll_id, voter_id)
       DO UPDATE SET pairs = EXCLUDED.pairs, updated_at = now()`,
      [poll.id, session.voterId, JSON.stringify(valid)],
    );
    return applyRecordedBallot(session, poll, valid);
  }

  async recordVote(sessionId: string, optionId: string): Promise<PollSession> {
    const session = this.sessions.get(sessionId);
    const poll = session ? await this.getPoll(session.pollId) : undefined;
    return this.recordBallot(sessionId, directVotePairs(poll, optionId));
  }

  async listComments(
    pollId: string,
    sort: CommentSort = "balanced",
  ): Promise<PollComment[] | undefined> {
    const exists = await this.pool.query(
      "SELECT 1 FROM poll_agent_polls WHERE id = $1",
      [pollId],
    );
    if (exists.rows.length === 0) return undefined;
    const { rows } = await this.pool.query(
      `SELECT ${COMMENT_COLUMNS} FROM poll_agent_comments
       WHERE poll_id = $1 ORDER BY created_at, id`,
      [pollId],
    );
    return sortComments(rows.map(toComment), sort);
  }

  async addComment(
    pollId: string,
    input: NewCommentInput,
  ): Promise<PollComment | undefined> {
    const poll = await this.getPoll(pollId);
    if (!poll) return undefined;
    const c = buildComment(poll, input);
    await this.pool.query(
      `INSERT INTO poll_agent_comments (${COMMENT_COLUMNS}, voter_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        c.id,
        c.pollId,
        c.optionId,
        c.authorLabel,
        c.anonymous,
        c.content,
        0,
        c.createdAt,
        input.voterId ?? null,
      ],
    );
    return c;
  }

  async hasComment(pollId: string, commentId: string): Promise<boolean> {
    const { rows } = await this.pool.query(
      "SELECT 1 FROM poll_agent_comments WHERE poll_id = $1 AND id = $2",
      [pollId, commentId],
    );
    return rows.length > 0;
  }

  async getEndorsedCommentIds(
    pollId: string,
    voterId: string,
  ): Promise<string[]> {
    const { rows } = await this.pool.query(
      `SELECT e.comment_id FROM poll_agent_comment_endorsements e
       JOIN poll_agent_comments c ON c.id = e.comment_id
       WHERE c.poll_id = $1 AND e.voter_id = $2 ORDER BY c.created_at, c.id`,
      [pollId, voterId],
    );
    return rows.map((r) => String(r.comment_id));
  }

  endorseComment(
    pollId: string,
    commentId: string,
    voterId: string,
  ): Promise<{ comment: PollComment; endorsed: boolean } | undefined> {
    return this.transaction(async (db) => {
      // Row lock: concurrent toggles on one comment apply one at a time.
      const locked = await db.query(
        "SELECT id FROM poll_agent_comments WHERE id = $1 AND poll_id = $2 FOR UPDATE",
        [commentId, pollId],
      );
      if (locked.rows.length === 0) return undefined;
      const removed = await db.query(
        "DELETE FROM poll_agent_comment_endorsements WHERE comment_id = $1 AND voter_id = $2",
        [commentId, voterId],
      );
      const endorsed = (removed.rowCount ?? 0) === 0;
      if (endorsed) {
        await db.query(
          `INSERT INTO poll_agent_comment_endorsements (comment_id, voter_id)
           VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [commentId, voterId],
        );
      }
      const { rows } = await db.query(
        `UPDATE poll_agent_comments
         SET endorsements = GREATEST(endorsements + $2, 0)
         WHERE id = $1 RETURNING ${COMMENT_COLUMNS}`,
        [commentId, endorsed ? 1 : -1],
      );
      const row = rows[0];
      if (!row) throw new Error("Comment vanished during endorsement");
      return { comment: toComment(row), endorsed };
    });
  }

  getResults(pollId: string): Promise<PollResults | undefined> {
    return this.withPollBallots(pollId, computeResults);
  }
}
