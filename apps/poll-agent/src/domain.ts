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

export interface ChatMessage {
  role: "assistant" | "user";
  content: string;
  createdAt: string;
}

export interface Proposal {
  optionId: string;
  optionLabel: string;
  summary: string;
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
