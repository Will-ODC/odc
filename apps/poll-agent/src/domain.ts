import { randomUUID } from "node:crypto";

export interface PollOption {
  id: string;
  label: string;
  description: string;
  keywords: string[];
}

export interface Poll {
  id: string;
  title: string;
  prompt: string;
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
  usage: UsageStats;
}

export interface PollResults {
  pollId: string;
  totalVotes: number;
  counts: Array<{ optionId: string; label: string; count: number }>;
}

export interface TrendingTheme {
  optionId: string;
  label: string;
  summary: string;
  rank: number;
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
      "How should our monthly community meetings run so you can actually participate? Tell me what works best for you.",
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
      "Which local transit upgrade would improve your daily commute most? Describe what slows you down or what you want fixed.",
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
];

export class InMemoryPollStore {
  private readonly polls = new Map<string, Poll>();
  private readonly sessions = new Map<string, PollSession>();
  // Map<pollId, Map<voterId, optionId>> — one vote per voter per poll.
  private readonly votes = new Map<string, Map<string, string>>();

  constructor(initialPolls: Poll[] = SEEDED_POLLS) {
    for (const poll of initialPolls) {
      this.polls.set(poll.id, poll);
      this.votes.set(poll.id, new Map());
    }
  }

  listPolls(): Poll[] {
    return Array.from(this.polls.values());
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

    const cleanLabel = input.label.trim().replace(/\s+/g, " ");
    const norm = normalizeLabel(cleanLabel);
    const existing = poll.options.find(
      (opt) => normalizeLabel(opt.label) === norm,
    );
    if (existing) {
      return { option: existing, created: false };
    }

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
    const otherIdx = poll.options.findIndex((opt) => opt.id === "other");
    if (otherIdx >= 0) {
      poll.options.splice(otherIdx, 0, option);
    } else {
      poll.options.push(option);
    }
    return { option, created: true };
  }

  getTrendingThemes(
    pollId: string,
  ): { totalVotes: number; themes: TrendingTheme[] } | undefined {
    const poll = this.polls.get(pollId);
    if (!poll) return undefined;
    const pollVotes = this.votes.get(poll.id) ?? new Map<string, string>();
    const tally = new Map<string, number>();
    for (const opt of poll.options) tally.set(opt.id, 0);
    for (const optionId of pollVotes.values()) {
      tally.set(optionId, (tally.get(optionId) ?? 0) + 1);
    }
    const sorted = [...poll.options].sort((a, b) => {
      const diff = (tally.get(b.id) ?? 0) - (tally.get(a.id) ?? 0);
      if (diff !== 0) return diff;
      if (a.id === "other" && b.id !== "other") return 1;
      if (b.id === "other" && a.id !== "other") return -1;
      return 0;
    });
    return {
      totalVotes: pollVotes.size,
      themes: sorted.map((opt, idx) => ({
        optionId: opt.id,
        label: opt.label,
        summary: opt.description,
        rank: idx + 1,
      })),
    };
  }

  createSession(
    pollId: string,
    voterId: string,
    maxTurns = DEFAULT_MAX_TURNS,
  ): PollSession | undefined {
    const poll = this.polls.get(pollId);
    if (!poll) return undefined;

    const session: PollSession = {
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
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        model: "none",
      },
    };
    this.sessions.set(session.id, session);
    return session;
  }

  getSession(sessionId: string): PollSession | undefined {
    return this.sessions.get(sessionId);
  }

  recordVote(sessionId: string, optionId: string): PollSession {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error("Session not found");
    const poll = this.polls.get(session.pollId);
    if (!poll) throw new Error("Poll not found");

    const option = poll.options.find((opt) => opt.id === optionId);
    if (!option) {
      throw new Error(`Invalid option "${optionId}" for poll "${poll.id}"`);
    }

    const pollVotes = this.votes.get(poll.id) ?? new Map<string, string>();
    pollVotes.set(session.voterId, option.id);
    this.votes.set(poll.id, pollVotes);

    session.recordedOptionId = option.id;
    session.state = "recorded";
    session.proposal = null;
    // Active MVP default (Q-015): discard raw free-form transcript on record.
    session.messages = [
      {
        role: "assistant",
        content: `Vote recorded under "${option.label}". Your chat text was discarded and only your category choice was counted.`,
        createdAt: new Date().toISOString(),
      },
    ];
    return session;
  }

  getResults(pollId: string): PollResults | undefined {
    const poll = this.polls.get(pollId);
    if (!poll) return undefined;
    const pollVotes = this.votes.get(poll.id) ?? new Map<string, string>();
    const tally = new Map<string, number>();
    for (const opt of poll.options) tally.set(opt.id, 0);
    for (const optionId of pollVotes.values()) {
      tally.set(optionId, (tally.get(optionId) ?? 0) + 1);
    }
    return {
      pollId: poll.id,
      totalVotes: pollVotes.size,
      counts: poll.options.map((opt) => ({
        optionId: opt.id,
        label: opt.label,
        count: tally.get(opt.id) ?? 0,
      })),
    };
  }
}
