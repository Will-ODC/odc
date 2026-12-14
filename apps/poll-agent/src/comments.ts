export type CommentSort = "balanced" | "trending" | "random";

export const COLLECTIVE_ACTION_FRAMING =
  "Goal: collective action — we can agree to disagree and try multiple ideas in parallel, not either/or.";

export interface PollComment {
  id: string;
  pollId: string;
  optionId: string | null;
  authorLabel: string;
  anonymous: boolean;
  content: string;
  endorsements: number;
  createdAt: string;
}

export type CommentRanker = (comments: readonly PollComment[]) => PollComment[];

export type ModerationCategory =
  "harassment" | "violence_or_harm" | "illegal_or_doxxing";

export type ModerationDecision =
  | { allowed: true }
  | { allowed: false; category: ModerationCategory; reason: string };

export interface ModerationService {
  screenComment(
    content: string,
  ): Promise<ModerationDecision> | ModerationDecision;
}

const MODERATION_RULES: Array<{
  category: ModerationCategory;
  pattern: RegExp;
  reason: string;
}> = [
  {
    category: "violence_or_harm",
    pattern:
      /\b(?:kill\s+(?:yourself|him|her|them|you)|i(?:'ll| will)\s+(?:hurt|attack|shoot|stab|bomb)|go\s+die|burn\s+down\s+their)\b/i,
    reason: "Comments containing threats of violence or harm cannot be posted.",
  },
  {
    category: "harassment",
    pattern:
      /\b(?:you\s+are\s+(?:scum|trash|worthless|subhuman)|shut\s+up\s+(?:idiot|moron)|harass\s+them|stalk\s+(?:him|her|them))\b/i,
    reason:
      "Personal attacks and harassment cannot be posted. Disagreement about ideas is welcome.",
  },
  {
    category: "illegal_or_doxxing",
    pattern:
      /\b(?:doxx?\s+(?:him|her|them)|here(?:'s| is)\s+(?:his|her|their)\s+(?:home\s+address|ssn|social\s+security)|swat\s+(?:him|her|them))\b/i,
    reason:
      "Sharing private personal details, doxxing, or illegal threats is not allowed.",
  },
];

export class DefaultModerationService implements ModerationService {
  screenComment(content: string): ModerationDecision {
    for (const rule of MODERATION_RULES) {
      if (rule.pattern.test(content)) {
        return {
          allowed: false,
          category: rule.category,
          reason: rule.reason,
        };
      }
    }
    return { allowed: true };
  }
}

function byTrending(a: PollComment, b: PollComment): number {
  const diff = b.endorsements - a.endorsements;
  if (diff !== 0) return diff;
  return b.createdAt.localeCompare(a.createdAt);
}

function rankRandom(
  comments: readonly PollComment[],
  randomFn: () => number = Math.random,
): PollComment[] {
  const copy = comments.map((c) => ({ ...c }));
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(randomFn() * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

function rankBalanced(
  comments: readonly PollComment[],
  randomFn: () => number = Math.random,
): PollComment[] {
  const copy = comments.map((c) => ({ ...c }));
  if (copy.length <= 1) return copy;

  // "balanced": bucket by perspective (optionId or "__general__"), sort each
  // bucket by trending, then round-robin interleave across buckets.
  const buckets = new Map<string, PollComment[]>();
  for (const comment of copy) {
    const key = comment.optionId ?? "__general__";
    const list = buckets.get(key) ?? [];
    list.push(comment);
    buckets.set(key, list);
  }
  for (const list of buckets.values()) list.sort(byTrending);

  const keys = Array.from(buckets.keys());
  const interleaved: PollComment[] = [];
  let added = true;
  while (added) {
    added = false;
    for (const key of keys) {
      const next = buckets.get(key)?.shift();
      if (next) {
        interleaved.push(next);
        added = true;
      }
    }
  }

  // Inject one random pick from the tail (index >= 2) into slot 2 so even
  // lower-endorsement voices remain discoverable.
  if (interleaved.length > 3) {
    const pickIdx = 2 + Math.floor(randomFn() * (interleaved.length - 2));
    const [picked] = interleaved.splice(pickIdx, 1);
    if (picked) interleaved.splice(2, 0, picked);
  }
  return interleaved;
}

export const COMMENT_RANKERS: Readonly<Record<CommentSort, CommentRanker>> = {
  balanced: rankBalanced,
  trending: (comments) => comments.map((c) => ({ ...c })).sort(byTrending),
  random: rankRandom,
};

/**
 * Orders comments to support diverse viewpoints and prevent echo chambers:
 * - "trending": highest endorsements first, then newest.
 * - "random": unbiased Fisher–Yates shuffle.
 * - "balanced": interleaves comments across distinct option perspectives
 *   (agreeing, opposing, alternative) and injects a random voice near the top
 *   so nobody is algorithmically cut off.
 */
export function sortComments(
  comments: readonly PollComment[],
  sort: CommentSort = "balanced",
  rankers:
    | Readonly<Record<CommentSort, CommentRanker>>
    | (() => number) = COMMENT_RANKERS,
): PollComment[] {
  if (typeof rankers === "function") {
    // Preserve the existing custom random source argument.
    if (sort === "random") return rankRandom(comments, rankers);
    if (sort === "trending") return COMMENT_RANKERS.trending(comments);
    return rankBalanced(comments, rankers);
  }
  const ranker = Object.hasOwn(rankers, sort)
    ? rankers[sort]
    : rankers.balanced;
  return ranker(comments);
}

export const SEEDED_COMMENTS: PollComment[] = [
  {
    id: "c-park-1",
    pollId: "park-upgrade",
    optionId: "lighting",
    authorLabel: "Maya R.",
    anonymous: false,
    content:
      "Winter sunsets hit at 4:30 pm — solar LED trail lamps help runners, dog walkers, and families all at once.",
    endorsements: 9,
    createdAt: "2026-12-09T18:00:00.000Z",
  },
  {
    id: "c-park-2",
    pollId: "park-upgrade",
    optionId: "playground",
    authorLabel: "Anonymous",
    anonymous: true,
    content:
      "The current swings have been taped off since August. Even a smaller shade + swing upgrade alongside lighting would make a huge difference.",
    endorsements: 7,
    createdAt: "2026-12-09T19:15:00.000Z",
  },
  {
    id: "c-park-3",
    pollId: "park-upgrade",
    optionId: "dog-park",
    authorLabel: "Devon K.",
    anonymous: false,
    content:
      "A fenced dog area actually reduces off-leash conflicts on the main trail and near the playground — maybe we pilot low-cost fencing in parallel.",
    endorsements: 5,
    createdAt: "2026-12-09T20:30:00.000Z",
  },
  {
    id: "c-park-4",
    pollId: "park-upgrade",
    optionId: null,
    authorLabel: "Priya S.",
    anonymous: false,
    content:
      "Could we split the grant 60/40 so lighting starts this spring and playground shade is phase two?",
    endorsements: 4,
    createdAt: "2026-12-10T01:10:00.000Z",
  },
  {
    id: "c-meet-1",
    pollId: "meeting-format",
    optionId: "hybrid",
    authorLabel: "Jordan T.",
    anonymous: false,
    content:
      "Hybrid lets parents and shift workers join on Zoom while neighbors who prefer face-to-face still have the hall.",
    endorsements: 8,
    createdAt: "2026-12-09T17:00:00.000Z",
  },
  {
    id: "c-meet-2",
    pollId: "meeting-format",
    optionId: "async",
    authorLabel: "Anonymous",
    anonymous: true,
    content:
      "Written summaries + a 48-hour async comment window after each meeting would let people who work evenings actually weigh in.",
    endorsements: 6,
    createdAt: "2026-12-09T21:00:00.000Z",
  },
  {
    id: "c-transit-1",
    pollId: "transit-priority",
    optionId: "bus-freq",
    authorLabel: "Sam L.",
    anonymous: false,
    content:
      "Missing one bus shouldn't mean waiting 30 minutes in the rain. 10-minute headways help riders of every age.",
    endorsements: 10,
    createdAt: "2026-12-09T16:45:00.000Z",
  },
  {
    id: "c-transit-2",
    pollId: "transit-priority",
    optionId: "bike-lanes",
    authorLabel: "Elena V.",
    anonymous: false,
    content:
      "Protected lanes on just the two main east-west corridors would make biking to school realistic for kids.",
    endorsements: 7,
    createdAt: "2026-12-09T22:10:00.000Z",
  },
  {
    id: "c-sat-1",
    pollId: "park-satisfaction",
    optionId: "library",
    authorLabel: "Anonymous",
    anonymous: true,
    content:
      "Library staff are wonderful, just wish study rooms were open past 6 pm on weekdays.",
    endorsements: 6,
    createdAt: "2026-12-09T20:00:00.000Z",
  },
  {
    id: "c-site-1",
    pollId: "site-roadmap",
    optionId: "civic-briefs",
    authorLabel: "Devon M.",
    anonymous: false,
    content:
      "Short 2-minute explainers right in the chat help new neighbors understand why ranked or approval ballots work differently than winner-take-all.",
    endorsements: 9,
    createdAt: "2026-12-10T01:20:00.000Z",
  },
  {
    id: "c-site-2",
    pollId: "site-roadmap",
    optionId: "in-chat-charts",
    authorLabel: "Anonymous",
    anonymous: true,
    content:
      "Seeing visual bars and top-upvoted perspectives inline makes it much easier to grasp where the neighborhood actually agrees.",
    endorsements: 7,
    createdAt: "2026-12-10T01:30:00.000Z",
  },
  {
    id: "c-gov-1",
    pollId: "app-governance",
    optionId: "open-polls",
    authorLabel: "Nadia K.",
    anonymous: false,
    content:
      "If the app hosts community votes, changes to its own moderation rules should go through the same transparent voting process.",
    endorsements: 11,
    createdAt: "2026-12-10T01:40:00.000Z",
  },
  {
    id: "c-gov-2",
    pollId: "app-governance",
    optionId: "rotating-stewards",
    authorLabel: "Chris W.",
    anonymous: false,
    content:
      "Rotating stewards prevent burnout and stop any single clique from owning moderation forever.",
    endorsements: 6,
    createdAt: "2026-12-10T01:50:00.000Z",
  },
];
