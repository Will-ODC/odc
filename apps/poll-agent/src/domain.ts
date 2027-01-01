import { randomUUID } from "node:crypto";
import {
  SEEDED_COMMENTS,
  sortComments,
  type CommentSort,
  type PollComment,
} from "./comments.js";
import {
  RECENT_POLL_LIMIT,
  checkReplay,
  matchQuestion,
  type PollQuestion,
  type PublishConflict,
} from "./poll-matches.js";
import { SessionRegistry } from "./session-registry.js";
import type { PollStore } from "./store.js";
import {
  getVoteMethod,
  type MethodParams,
  type MethodResults,
  type ResultOptionSummary,
  type VotePair,
  type VotingMethodName,
} from "./voting-methods.js";

export interface PollOption {
  id: string;
  label: string;
  description: string;
  keywords: string[];
}

export type PollCategory = "community" | "site" | "governance";

export interface Poll {
  createdBy?: string | null;
  id: string;
  title: string;
  prompt: string;
  category?: PollCategory | undefined;
  method: VotingMethodName;
  methodParams?: MethodParams | undefined;
  options: PollOption[];
}

export type SessionState = "conversing" | "confirming" | "recorded";

export interface ChatAttachment {
  fileId: string;
  name: string;
  mediaType: string;
  url: string;
}

export interface ChatMessage {
  role: "assistant" | "user";
  content: string;
  createdAt: string;
  attachments?: ChatAttachment[] | undefined;
}

export interface Proposal {
  optionId: string;
  optionLabel: string;
  summary: string;
  isNewOption?: boolean;
}

export interface UsageStats {
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  model: string;
}

export interface PollSession {
  id: string;
  pollId: string;
  voterId: string;
  state: SessionState;
  turnCount: number;
  maxTurns: number;
  messages: ChatMessage[];
  proposal: Proposal | null;
  recordedOptionId: string | null;
  recordedBallot: VotePair[] | null;
  usage: UsageStats;
}

export interface PollResults {
  pollId: string;
  method: VotingMethodName;
  methodParams?: MethodParams | undefined;
  totalVotes: number;
  counts: ResultOptionSummary[];
  methodResults: MethodResults;
}

export interface TrendingTheme {
  optionId: string;
  label: string;
  summary: string;
  rank: number;
}

export interface PollTrends {
  totalVotes: number;
  themes: TrendingTheme[];
}

export interface PollWithTrends {
  poll: Poll;
  trends: PollTrends;
}

/** The public fields common to HTTP and MCP. Poll also contains private creator data. */
export function pollSummary(poll: Poll, trends: PollTrends | undefined) {
  return {
    id: poll.id,
    title: poll.title,
    prompt: poll.prompt,
    method: poll.method,
    ...(poll.methodParams ? { methodParams: poll.methodParams } : {}),
    totalVotes: trends?.totalVotes ?? 0,
    themes: trends?.themes ?? [],
  };
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "for",
  "to",
  "of",
  "in",
  "on",
  "at",
  "with",
  "new",
  "more",
  "add",
]);

function normalizeLabel(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, " ");
}

function extractKeywords(label: string, description: string): string[] {
  const words = `${label} ${description}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  return Array.from(new Set(words));
}

function slugifyLabel(label: string): string {
  const base = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return base || "option";
}

export const DEFAULT_MAX_TURNS = 6;

export const SEEDED_POLLS: Poll[] = [
  {
    id: "park-upgrade",
    title: "Riverside Park Upgrade",
    prompt:
      "What improvement should we fund first at Riverside Park? Share what matters most to you in your own words.",
    method: "single",
    options: [
      {
        id: "playground",
        label: "New kids playground",
        description: "Modern climbing structures, swings, and shaded seating.",
        keywords: [
          "kid",
          "kids",
          "child",
          "children",
          "playground",
          "swing",
          "play",
          "family",
        ],
      },
      {
        id: "lighting",
        label: "Night trail lighting",
        description: "Solar LED lamps along the main walking and running loop.",
        keywords: [
          "light",
          "lights",
          "lighting",
          "dark",
          "night",
          "safe",
          "safety",
          "trail",
          "walk",
          "run",
        ],
      },
      {
        id: "dog-park",
        label: "Fenced dog park",
        description: "Off-leash enclosure with water stations for pets.",
        keywords: [
          "dog",
          "dogs",
          "pet",
          "pets",
          "puppy",
          "leash",
          "fence",
          "bark",
        ],
      },
      {
        id: "other",
        label: "Other / Unsure",
        description: "A different priority or still undecided.",
        keywords: ["other", "unsure", "neither", "none", "undecided"],
      },
    ],
  },
  {
    id: "meeting-format",
    title: "Monthly Community Meetings",
    prompt:
      "Which monthly community meeting formats work for you? Pick every option you'd attend.",
    method: "approval",
    options: [
      {
        id: "in-person",
        label: "In-person only",
        description: "Meet face-to-face at the community center.",
        keywords: [
          "person",
          "room",
          "face",
          "center",
          "hall",
          "physical",
          "live",
        ],
      },
      {
        id: "hybrid",
        label: "In-person + Zoom",
        description:
          "Meet in person with a live video stream for remote folks.",
        keywords: [
          "hybrid",
          "both",
          "zoom",
          "video",
          "remote",
          "stream",
          "online",
        ],
      },
      {
        id: "async",
        label: "Async online forum",
        description: "Written discussion threads people can answer anytime.",
        keywords: [
          "async",
          "forum",
          "written",
          "thread",
          "text",
          "anytime",
          "schedule",
        ],
      },
      {
        id: "other",
        label: "Other / Unsure",
        description: "A different format or still undecided.",
        keywords: ["other", "unsure", "neither", "none", "undecided"],
      },
    ],
  },
  {
    id: "transit-priority",
    title: "Local Transit Priority",
    prompt:
      "Rank the local transit upgrades that would improve your daily commute most, starting with your top choice.",
    method: "ranked",
    options: [
      {
        id: "bus-freq",
        label: "More frequent buses",
        description: "Shorter wait times and extended evening bus service.",
        keywords: [
          "bus",
          "buses",
          "transit",
          "wait",
          "schedule",
          "route",
          "frequency",
        ],
      },
      {
        id: "bike-lanes",
        label: "Protected bike lanes",
        description: "Curb-separated cycling paths on main corridors.",
        keywords: [
          "bike",
          "bikes",
          "cycle",
          "cycling",
          "lane",
          "lanes",
          "scooter",
        ],
      },
      {
        id: "parking",
        label: "Downtown parking",
        description: "More affordable, clearly marked parking near shops.",
        keywords: [
          "park",
          "parking",
          "car",
          "cars",
          "drive",
          "driving",
          "garage",
          "lot",
        ],
      },
      {
        id: "other",
        label: "Other / Unsure",
        description: "A different transit priority or still undecided.",
        keywords: ["other", "unsure", "neither", "none", "undecided"],
      },
    ],
  },
  {
    id: "park-satisfaction",
    title: "Neighborhood Amenities Check-In",
    prompt:
      "Rate how well each neighborhood amenity serves you today on a 1–5 scale (1 = needs work, 5 = great).",
    method: "score",
    methodParams: {
      minScore: 1,
      maxScore: 5,
      displayHint: "rating_scale",
    },
    options: [
      {
        id: "trails",
        label: "Walking & bike trails",
        description: "Condition, lighting, and connectivity of local paths.",
        keywords: ["trail", "trails", "walk", "walking", "path", "bike"],
      },
      {
        id: "parks",
        label: "Parks & green space",
        description: "Maintenance, seating, shade, and play areas.",
        keywords: ["park", "parks", "green", "tree", "trees", "shade"],
      },
      {
        id: "library",
        label: "Library & community rooms",
        description: "Hours, programming, and bookable meeting space.",
        keywords: ["library", "books", "room", "rooms", "center", "hours"],
      },
      {
        id: "other",
        label: "Other / Unsure",
        description: "A different amenity or still undecided.",
        keywords: ["other", "unsure", "neither", "none", "undecided"],
      },
    ],
  },
  {
    id: "site-roadmap",
    title: "Guide This Site: Next Feature Priority",
    prompt:
      "Which upgrades would make this civic chat tool more useful for you? Pick up to two.",
    category: "site",
    method: "approval",
    methodParams: { maxSelections: 2 },
    options: [
      {
        id: "in-chat-charts",
        label: "Richer vote charts in chat",
        description:
          "Clearer graphical breakdowns of tallies, rounds, and consensus directly inside chat.",
        keywords: ["chart", "charts", "graph", "visual", "tally", "results"],
      },
      {
        id: "civic-briefs",
        label: "Short civic-education briefs",
        description:
          "Two-minute neutral explainers on voting methods, budgets, and tradeoffs.",
        keywords: [
          "education",
          "learn",
          "brief",
          "briefs",
          "explainer",
          "civic",
        ],
      },
      {
        id: "public-audits",
        label: "Exportable public tally audits",
        description:
          "One-click downloadable proof anyone can verify independently.",
        keywords: ["audit", "verify", "proof", "export", "transparent"],
      },
      {
        id: "issue-tracker",
        label: "Neighborhood follow-through tracker",
        description:
          "Track whether winning ideas actually get funded and built.",
        keywords: ["track", "tracker", "follow", "funded", "progress"],
      },
      {
        id: "other",
        label: "Other / Unsure",
        description: "A different site feature or still undecided.",
        keywords: ["other", "unsure", "neither", "none", "undecided"],
      },
    ],
  },
  {
    id: "app-governance",
    title: "App Governance: Moderation & Rules",
    prompt:
      "How should moderation guidelines and platform rules for this app be governed over time?",
    category: "governance",
    method: "single",
    options: [
      {
        id: "open-polls",
        label: "Open community votes on rule changes",
        description:
          "Any major rule change goes through a public poll before taking effect.",
        keywords: ["vote", "poll", "open", "community", "rules"],
      },
      {
        id: "rotating-stewards",
        label: "Rotating volunteer stewards",
        description:
          "Short-term community stewards review edge cases and publish monthly logs.",
        keywords: ["steward", "stewards", "volunteer", "rotate", "council"],
      },
      {
        id: "ai-plus-appeal",
        label: "Automated screening + transparent human appeal",
        description:
          "Fast automated harm checks paired with an open peer appeal process.",
        keywords: ["ai", "appeal", "human", "transparent", "moderation"],
      },
      {
        id: "published-charter",
        label: "Published charter with quarterly review",
        description:
          "A plain-language constitution revisited by voters every quarter.",
        keywords: ["charter", "constitution", "quarterly", "principles"],
      },
      {
        id: "other",
        label: "Other / Unsure",
        description: "A different approach to the rules or still undecided.",
        keywords: ["other", "unsure", "neither", "none", "undecided"],
      },
    ],
  },
];

/** A ballot or comment the poll rejects; the HTTP layer maps it to 400. */
export class PollValidationError extends Error {
  override name = "PollValidationError";
}

/** Dedupe a proposed option against the poll, or plan a new one (no mutation). */
export function planOption(
  poll: Poll,
  input: { label: string; description?: string },
): { option: PollOption; created: boolean } {
  const cleanLabel = input.label.trim().replace(/\s+/g, " ");
  const norm = normalizeLabel(cleanLabel);
  const existing = poll.options.find(
    (opt) => normalizeLabel(opt.label) === norm,
  );
  if (existing) return { option: existing, created: false };
  const cleanDesc =
    input.description?.trim() || `Voter-added option: ${cleanLabel}.`;
  const baseSlug = slugifyLabel(cleanLabel);
  let id = baseSlug;
  let suffix = 2;
  while (poll.options.some((opt) => opt.id === id)) {
    id = `${baseSlug}-${suffix}`;
    suffix += 1;
  }
  const option: PollOption = {
    id,
    label: cleanLabel,
    description: cleanDesc,
    keywords: extractKeywords(cleanLabel, cleanDesc),
  };
  return { option, created: true };
}

export function computeTrending(poll: Poll, ballots: VotePair[][]): PollTrends {
  // Trends need first choices, selections or points, never runoff rounds or histograms.
  const metric = getVoteMethod(poll.method)?.trendMetric;
  const weights = new Map<string, number>();
  if (!metric) return rankThemes(poll, ballots.length, weights);
  const add = (id: string, n: number) =>
    weights.set(id, (weights.get(id) ?? 0) + n);
  for (const ballot of ballots) {
    if (metric === "firsts") {
      const first = ballot.find((pair) => pair.value === 1);
      if (first) add(first.optionId, 1);
    } else {
      for (const p of ballot)
        add(p.optionId, metric === "points" ? p.value : 1);
    }
  }
  return rankThemes(poll, ballots.length, weights);
}

export function rankThemes(
  poll: Poll,
  totalVotes: number,
  weights: ReadonlyMap<string, number>,
): PollTrends {
  const sorted = [...poll.options].sort((a, b) => {
    const diff = (weights.get(b.id) ?? 0) - (weights.get(a.id) ?? 0);
    if (diff !== 0 && poll.method !== "score") return diff;
    if (a.id === "other" && b.id !== "other") return 1;
    if (b.id === "other" && a.id !== "other") return -1;
    return diff;
  });
  return {
    totalVotes,
    themes: sorted.map((opt, idx) => ({
      optionId: opt.id,
      label: opt.label,
      summary: opt.description,
      rank: idx + 1,
    })),
  };
}

export function computeResults(poll: Poll, ballots: VotePair[][]): PollResults {
  const methodSpec = getVoteMethod(poll.method);
  if (!methodSpec) {
    throw new Error(`Unsupported voting method "${poll.method}"`);
  }
  const computed = methodSpec.tally(ballots, poll.options, poll.methodParams);
  return {
    pollId: poll.id,
    method: poll.method,
    ...(poll.methodParams ? { methodParams: poll.methodParams } : {}),
    totalVotes: computed.totalVotes,
    counts: computed.counts,
    methodResults: computed.methodResults,
  };
}

export function newSession(
  poll: Poll,
  voterId: string,
  maxTurns = DEFAULT_MAX_TURNS,
): PollSession {
  return {
    id: randomUUID(),
    pollId: poll.id,
    voterId,
    state: "conversing",
    turnCount: 0,
    maxTurns,
    messages: [
      {
        role: "assistant",
        content: poll.prompt,
        createdAt: new Date().toISOString(),
      },
    ],
    proposal: null,
    recordedOptionId: null,
    recordedBallot: null,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      model: "none",
    },
  };
}

/** Validate a ballot against the poll's method; returns the normalized pairs. */
export function validateBallot(poll: Poll, pairs: VotePair[]): VotePair[] {
  const methodSpec = getVoteMethod(poll.method);
  if (!methodSpec) {
    throw new PollValidationError(`Unsupported voting method "${poll.method}"`);
  }
  const validation = methodSpec.validate(
    pairs,
    poll.options,
    poll.methodParams,
  );
  if (!validation.ok) throw new PollValidationError(validation.error);
  return validation.pairs;
}

/** Mark a session recorded and discard its transcript (Q-015). */
export function applyRecordedBallot(
  session: PollSession,
  poll: Poll,
  pairs: VotePair[],
): PollSession {
  const labels = pairs
    .map((p) => poll.options.find((opt) => opt.id === p.optionId)?.label)
    .filter((l): l is string => Boolean(l));
  session.recordedOptionId = pairs[0]?.optionId ?? null;
  session.recordedBallot = pairs.map((pair) => ({ ...pair }));
  session.state = "recorded";
  session.proposal = null;
  const privacyNotice = session.messages.some((msg) => msg.role === "user")
    ? " Your chat messages were cleared for privacy."
    : "";
  // Active MVP default (Q-015): discard raw free-form transcript on record.
  session.messages = [
    {
      role: "assistant",
      content: `Saved: ${labels.join(", ")}.${privacyNotice}`,
      createdAt: new Date().toISOString(),
    },
  ];
  return session;
}

/** The single-pair ballot a direct pick records ("other" on score = min). */
export function directVotePairs(
  poll: Poll | undefined,
  optionId: string,
): VotePair[] {
  const value =
    optionId === "other" && poll?.method === "score"
      ? (poll.methodParams?.minScore ?? 1)
      : 1;
  return [{ optionId, value }];
}

export interface NewCommentInput {
  voterId?: string;
  content: string;
  optionId?: string | null;
  anonymous: boolean;
  authorLabel?: string;
}

export function buildComment(poll: Poll, input: NewCommentInput): PollComment {
  const optionId = input.optionId?.trim() || null;
  if (optionId && !poll.options.some((opt) => opt.id === optionId)) {
    throw new PollValidationError(
      `Invalid option "${optionId}" for poll "${poll.id}"`,
    );
  }
  return {
    id: randomUUID(),
    pollId: poll.id,
    optionId,
    authorLabel: input.anonymous
      ? "Anonymous"
      : input.authorLabel?.trim() || "Neighbor",
    anonymous: input.anonymous,
    content: input.content.trim(),
    endorsements: 0,
    createdAt: new Date().toISOString(),
  };
}

export class InMemoryPollStore implements PollStore {
  private readonly polls = new Map<string, Poll>();
  private readonly recent: PollQuestion[] = [];
  private readonly sessions = new SessionRegistry();
  // Map<pollId, Map<voterId, VotePair[]>> — one ADR-0021 ballot per voter per poll.
  private readonly votes = new Map<string, Map<string, VotePair[]>>();
  private readonly comments = new Map<string, PollComment[]>();
  private readonly commentAuthors = new Map<string, string>();
  private readonly commentEndorsers = new Map<string, Set<string>>();

  constructor(initialPolls: Poll[] = SEEDED_POLLS) {
    for (const poll of initialPolls) {
      this.createPoll({ ...poll, createdBy: null });
      this.comments.set(
        poll.id,
        SEEDED_COMMENTS.filter((c) => c.pollId === poll.id).map((c) => ({
          ...c,
        })),
      );
    }
  }

  createPoll(poll: Poll): void {
    if (this.polls.has(poll.id))
      throw new PollValidationError("Poll already exists");
    this.recent.unshift({ id: poll.id, prompt: poll.prompt });
    if (this.recent.length > RECENT_POLL_LIMIT) this.recent.pop();
    this.polls.set(
      poll.id,
      structuredClone({ ...poll, createdBy: poll.createdBy ?? null }),
    );
  }

  recentQuestions(): PollQuestion[] {
    return this.recent.map((q) => ({ ...q }));
  }

  publishPoll(poll: Poll, distinctFrom?: string): PublishConflict | undefined {
    const existing = this.polls.get(poll.id);
    if (existing) return checkReplay(existing, poll);
    const conflict = matchQuestion(this.recent, poll.prompt, distinctFrom);
    if (conflict) return conflict;
    this.createPoll(poll);
    return undefined;
  }

  private ballots(pollId: string): VotePair[][] {
    return Array.from(this.votes.get(pollId)?.values() ?? []);
  }

  listPolls(): Poll[] {
    return Array.from(this.polls.values());
  }

  listPollsWithTrends(): PollWithTrends[] {
    return this.listPolls().map((poll) => ({
      // addOption can append before the caller resumes after await.
      poll: { ...poll, options: poll.options.slice() },
      trends: computeTrending(poll, this.ballots(poll.id)),
    }));
  }

  getPoll(pollId: string): Poll | undefined {
    return this.polls.get(pollId);
  }

  addOption(
    pollId: string,
    input: { label: string; description?: string },
  ): { option: PollOption; created: boolean } | undefined {
    const poll = this.polls.get(pollId);
    if (!poll) return undefined;
    const planned = planOption(poll, input);
    if (!planned.created) return planned;
    const otherIdx = poll.options.findIndex((opt) => opt.id === "other");
    if (otherIdx >= 0) {
      poll.options.splice(otherIdx, 0, planned.option);
    } else {
      poll.options.push(planned.option);
    }
    return planned;
  }

  getTrendingThemes(pollId: string): PollTrends | undefined {
    const poll = this.polls.get(pollId);
    return poll ? computeTrending(poll, this.ballots(poll.id)) : undefined;
  }

  createSession(
    pollId: string,
    voterId: string,
    maxTurns = DEFAULT_MAX_TURNS,
  ): PollSession | undefined {
    const poll = this.polls.get(pollId);
    if (!poll) return undefined;
    return this.sessions.register(newSession(poll, voterId, maxTurns));
  }

  getSession(sessionId: string): PollSession | undefined {
    return this.sessions.get(sessionId);
  }

  getVoterBallot(pollId: string, voterId: string): VotePair[] | null {
    const ballot = this.votes.get(pollId)?.get(voterId);
    return ballot ? ballot.map((pair) => ({ ...pair })) : null;
  }

  recordBallot(sessionId: string, pairs: VotePair[]): PollSession {
    const session = this.sessions.require(sessionId);
    const poll = this.polls.get(session.pollId);
    if (!poll) throw new Error("Poll not found");
    const valid = validateBallot(poll, pairs);
    const pollVotes = this.votes.get(poll.id) ?? new Map<string, VotePair[]>();
    pollVotes.set(session.voterId, valid);
    this.votes.set(poll.id, pollVotes);
    return applyRecordedBallot(session, poll, valid);
  }

  recordVote(sessionId: string, optionId: string): PollSession {
    const session = this.sessions.get(sessionId);
    const poll = session && this.polls.get(session.pollId);
    return this.recordBallot(sessionId, directVotePairs(poll, optionId));
  }

  listComments(
    pollId: string,
    sort: CommentSort = "balanced",
  ): PollComment[] | undefined {
    if (!this.polls.has(pollId)) return undefined;
    return sortComments(this.comments.get(pollId) ?? [], sort);
  }

  addComment(pollId: string, input: NewCommentInput): PollComment | undefined {
    const poll = this.polls.get(pollId);
    if (!poll) return undefined;
    const comment = buildComment(poll, input);
    const list = this.comments.get(poll.id) ?? [];
    if (input.voterId) this.commentAuthors.set(comment.id, input.voterId);
    list.push(comment);
    this.comments.set(poll.id, list);
    return { ...comment };
  }

  hasComment(pollId: string, commentId: string): boolean {
    const list = this.comments.get(pollId);
    return Boolean(list?.some((c) => c.id === commentId));
  }

  getEndorsedCommentIds(pollId: string, voterId: string): string[] {
    const list = this.comments.get(pollId);
    if (!list) return [];
    const ids: string[] = [];
    for (const c of list) {
      if (this.commentEndorsers.get(`${pollId}:${c.id}`)?.has(voterId)) {
        ids.push(c.id);
      }
    }
    return ids;
  }

  endorseComment(
    pollId: string,
    commentId: string,
    voterId: string,
  ): { comment: PollComment; endorsed: boolean } | undefined {
    const list = this.comments.get(pollId);
    if (!list) return undefined;
    const comment = list.find((c) => c.id === commentId);
    if (!comment) return undefined;
    const key = `${pollId}:${commentId}`;
    let voters = this.commentEndorsers.get(key);
    if (!voters) {
      voters = new Set<string>();
      this.commentEndorsers.set(key, voters);
    }
    let endorsed: boolean;
    if (voters.has(voterId)) {
      voters.delete(voterId);
      comment.endorsements = Math.max(0, comment.endorsements - 1);
      endorsed = false;
    } else {
      voters.add(voterId);
      comment.endorsements += 1;
      endorsed = true;
    }
    return { comment: { ...comment }, endorsed };
  }

  getResults(pollId: string): PollResults | undefined {
    const poll = this.polls.get(pollId);
    return poll ? computeResults(poll, this.ballots(poll.id)) : undefined;
  }
}
