import type { CommentSort, PollComment } from "./comments.js";
import type { PollQuestion, PublishConflict } from "./poll-matches.js";
import type {
  NewCommentInput,
  Poll,
  PollOption,
  PollResults,
  PollSession,
  PollTrends,
  PollWithTrends,
} from "./domain.js";
import type { VotePair } from "./voting-methods.js";

/**
 * Either a value or a promise of one. The in-memory store answers
 * synchronously; the Postgres store answers asynchronously. Callers always
 * `await`, so both satisfy the same interface.
 */
export type Awaitable<T> = T | Promise<T>;

export interface PollStore {
  createPoll(poll: Poll): Awaitable<void>;
  recentQuestions(): Awaitable<PollQuestion[]>;
  publishPoll(
    poll: Poll,
    distinctFrom?: string,
  ): Awaitable<PublishConflict | undefined>;
  listPolls(): Awaitable<Poll[]>;
  listPollsWithTrends(): Awaitable<PollWithTrends[]>;
  getPoll(pollId: string): Awaitable<Poll | undefined>;
  addOption(
    pollId: string,
    input: { label: string; description?: string },
  ): Awaitable<{ option: PollOption; created: boolean } | undefined>;
  getTrendingThemes(pollId: string): Awaitable<PollTrends | undefined>;
  createSession(
    pollId: string,
    voterId: string,
    maxTurns?: number,
  ): Awaitable<PollSession | undefined>;
  getSession(sessionId: string): Awaitable<PollSession | undefined>;
  getVoterBallot(pollId: string, voterId: string): Awaitable<VotePair[] | null>;
  /** Throws `PollValidationError` when the poll's method rejects the ballot. */
  recordBallot(sessionId: string, pairs: VotePair[]): Awaitable<PollSession>;
  recordVote(sessionId: string, optionId: string): Awaitable<PollSession>;
  listComments(
    pollId: string,
    sort?: CommentSort,
  ): Awaitable<PollComment[] | undefined>;
  addComment(
    pollId: string,
    input: NewCommentInput,
  ): Awaitable<PollComment | undefined>;
  hasComment(pollId: string, commentId: string): Awaitable<boolean>;
  getEndorsedCommentIds(pollId: string, voterId: string): Awaitable<string[]>;
  endorseComment(
    pollId: string,
    commentId: string,
    voterId: string,
  ): Awaitable<{ comment: PollComment; endorsed: boolean } | undefined>;
  getResults(pollId: string): Awaitable<PollResults | undefined>;
  /** Release external resources (pool connections). Optional. */
  close?(): Promise<void>;
}
