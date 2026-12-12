import { createHash } from "node:crypto";

interface ArticleCard {
  id: string;
  title: string;
  source: string;
  readTime: string;
  summary: string;
  body: string;
  url?: string;
}

interface PollReference {
  label: string;
  url: string;
  note: string;
}

// List each poll's articles in order of relevance.
const POLL_CARD_CONTENT: Record<
  string,
  { articles: readonly ArticleCard[]; reference: PollReference }
> = {
  "park-upgrade": {
    articles: [
      {
        id: "art-park-budget",
        title: "Riverside Park capital budget: what $180k covers",
        source: "Parks & Rec Brief",
        readTime: "2 min read",
        summary:
          "Cost breakdown for solar trail lighting, splash-pad plumbing, and fenced dog-park turf before next month's allocation.",
        body: "Solar LED trail lighting along the 1.2 km main loop is estimated at $68k with minimal annual upkeep. A fenced dog park runs $55k–$75k depending on drainage, while splash-pad resurfacing and water lines start near $110k. Phasing lighting alongside smaller turf upgrades is feasible within one cycle.",
      },
    ],
    reference: {
      label: "Parks for People (Trust for Public Land)",
      url: "https://www.tpl.org/our-work/parks-for-people",
      note: "How neighborhood park upgrades improve safety and daily use.",
    },
  },
  "meeting-format": {
    articles: [
      {
        id: "art-meeting-turnout",
        title: "How hybrid town halls affected turnout last quarter",
        source: "Civic Participation Notes",
        readTime: "2 min read",
        summary:
          "Evening hybrid sessions doubled attendance from parents and shift workers compared to weekday-only meetings.",
        body: "Across four neighborhood meetings, adding an async comment window before live votes brought in 43% first-time participants. Captioning and a 48-hour summary recap reduced repeat questions during Q&A.",
      },
    ],
    reference: {
      label: "Participedia — Public Meetings",
      url: "https://participedia.net/",
      note: "Examples of how communities run open, accessible meetings.",
    },
  },
  "transit-priority": {
    articles: [
      {
        id: "art-transit-corridor",
        title: "East–West corridor ridership & bike-lane safety data",
        source: "Mobility Working Group",
        readTime: "3 min read",
        summary:
          "Peak bus headways slipped to 19 minutes on Oak Ave; protected intersections cut near-misses by 60% in pilot blocks.",
        body: "Signal priority at six intersections would trim average bus trip times by 7 minutes without removing curb loading zones. Protected bike lanes on the school stretch remain the top safety request from families.",
      },
    ],
    reference: {
      label: "NACTO Urban Street Design Guide",
      url: "https://nacto.org/publication/urban-street-design-guide/",
      note: "Simple visual guides on bus lanes, bikeways, and street space.",
    },
  },
  "park-satisfaction": {
    articles: [
      {
        id: "art-park-maintenance",
        title:
          "Seasonal maintenance log: benches, restrooms, and trail grading",
        source: "Public Works Digest",
        readTime: "2 min read",
        summary:
          "Restroom winterization and north-loop gravel regrading are scheduled; volunteer cleanup days resume in April.",
        body: "Crews logged 142 service tickets across Riverside Park over the past six months, with lighting outages and drainage near the south bridge accounting for half of all reports.",
      },
    ],
    reference: {
      label: "Strong Towns — Neighborhood Investments",
      url: "https://www.strongtowns.org/",
      note: "Practical ideas for maintaining trails, parks, and libraries.",
    },
  },
  "site-roadmap": {
    articles: [
      {
        id: "art-site-priorities",
        title: "What helps people follow a public vote?",
        source: "Poll Agent",
        readTime: "1 min read",
        summary:
          "Different tools can help neighbors before, during, and after a vote.",
        body: "Short guides can help people understand the choices before they vote. Charts make results easier to read, and public records let people check how votes were counted. A project tracker can show what gets funded and when work starts.",
      },
    ],
    reference: {
      label: "Participatory Budgeting Project",
      url: "https://www.participatorybudgeting.org/",
      note: "How communities prioritize shared tools and budgets together.",
    },
  },
  "app-governance": {
    articles: [
      {
        id: "art-community-rules",
        title: "How a community can set its own rules",
        source: "Poll Agent",
        readTime: "1 min read",
        summary:
          "Clear rules help people know what to expect and how to ask for a second look.",
        body: "A community can vote on rule changes or ask volunteers to review hard cases. A short public rulebook helps everyone see what is allowed. When a tool flags a post, a person can review the decision if someone asks.",
      },
    ],
    reference: {
      label: "FairVote — Voting Methods",
      url: "https://fairvote.org/",
      note: "Plain-language guides on fair voting and community rules.",
    },
  },
};

export const CARD_COPY = {
  hello: [
    "Welcome to the poll. What do you think?",
    "Glad you're here. Take a look at this poll.",
    "Thanks for stopping by. Tell us what matters to you.",
    "Welcome! Take a moment to read the question.",
    "Hi there. We'd like to hear what you think.",
  ],
  reveal: [
    "You're with {share} of neighbors on {option}.",
    "{share} of voters chose {option}, just like you.",
    "You chose {option}. So did {share} of voters.",
    "Thanks for voting. {share} of voters picked {option}.",
    "Here's how your choice did. {option} was picked by {share} of voters.",
  ],
  next: [
    "Ready for the next poll?",
    "Take a look at the next poll.",
    "See what else neighbors are voting on.",
    "On to the next question?",
    "Share your thoughts on the next poll.",
  ],
} as const;

function pickCopy(
  voterId: string,
  pollId: string,
  slot: keyof typeof CARD_COPY,
) {
  const hash = createHash("sha256")
    .update(JSON.stringify([voterId, pollId, slot]))
    .digest();
  const variants = CARD_COPY[slot];
  return variants[hash.readUInt32BE(0) % variants.length]!;
}

export function getPollCards(pollId: string, voterId: string) {
  const content = Object.hasOwn(POLL_CARD_CONTENT, pollId)
    ? POLL_CARD_CONTENT[pollId]
    : undefined;
  return {
    pollId,
    articles: content?.articles.slice(0, 2) ?? [],
    reference: content?.reference ?? null,
    copy: {
      hello: pickCopy(voterId, pollId, "hello"),
      reveal: pickCopy(voterId, pollId, "reveal"),
      next: pickCopy(voterId, pollId, "next"),
    },
  };
}
