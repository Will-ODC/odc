import type { CommentSort, PollComment } from "./comments.js";
import type {
  Poll,
  PollOption,
  PollResults,
  PollSession,
  TrendingTheme,
} from "./domain.js";
import type { VotePair } from "./voting-methods.js";

export interface PollStore {
  listPolls(): Poll[];
  getPoll(pollId: string): Poll | undefined;
  addOption(
    pollId: string,
    input: { label: string; description?: string },
  ): { option: PollOption; created: boolean } | undefined;
  getTrendingThemes(
    pollId: string,
  ): { totalVotes: number; themes: TrendingTheme[] } | undefined;
  createSession(
    pollId: string,
    voterId: string,
    maxTurns?: number,
  ): PollSession | undefined;
  getSession(sessionId: string): PollSession | undefined;
  getVoterBallot(pollId: string, voterId: string): VotePair[] | null;
  recordBallot(sessionId: string, pairs: VotePair[]): PollSession;
  recordVote(sessionId: string, optionId: string): PollSession;
  listComments(pollId: string, sort?: CommentSort): PollComment[] | undefined;
  addComment(
    pollId: string,
    input: {
      content: string;
      optionId?: string | null;
      anonymous: boolean;
      authorLabel?: string;
    },
  ): PollComment | undefined;
  hasComment(pollId: string, commentId: string): boolean;
  getEndorsedCommentIds(pollId: string, voterId: string): string[];
  endorseComment(
    pollId: string,
    commentId: string,
    voterId: string,
  ): { comment: PollComment; endorsed: boolean } | undefined;
  getResults(pollId: string): PollResults | undefined;
}
