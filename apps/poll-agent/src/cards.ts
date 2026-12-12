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
        title: "What $180k can pay for at Riverside Park",
        source: "Parks & Rec Brief",
        readTime: "2 min read",
        summary:
          "See what trail lights, splash pad repairs, and a fenced dog park could cost before next month's budget vote.",
        body: "Solar-powered LED lights along the 1.2 km main trail loop would cost about $68k and need little work each year. A fenced dog park would cost $55k–$75k, depending on how well water drains. A new surface and water pipes for the splash pad would cost about $110k or more. The same budget could cover the lights and smaller fixes to grassy areas.",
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
        title: "Who joined neighborhood meetings last quarter?",
        source: "Civic Participation Notes",
        readTime: "2 min read",
        summary:
          "People could leave comments before live votes, and 43% of those who joined took part for the first time.",
        body: "At four neighborhood meetings, people could leave comments before live votes. Of those who joined, 43% took part for the first time. Evening meetings people could join online or in person drew twice as many parents and shift workers as weekday-only meetings. With captions and a summary within 48 hours, people asked fewer repeat questions.",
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
        title: "Bus trips and bike safety on the east–west route",
        source: "Mobility Working Group",
        readTime: "3 min read",
        summary:
          "Buses at rush hour now come every 19 minutes on Oak Ave. Close calls fell by 60% on blocks where new crossings kept bikes apart from cars.",
        body: "Giving buses a green light sooner at six intersections would make the average bus trip 7 minutes shorter and keep curbside loading spots in place. Bike lanes separated from traffic near the school are still what families ask for most to improve safety.",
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
        title: "Park upkeep for benches, restrooms, and trails",
        source: "Public Works Digest",
        readTime: "2 min read",
        summary:
          "Crews plan to get the restrooms ready for winter and level the gravel on the north loop. Volunteer cleanup days start again in April.",
        body: "Crews logged 142 reports about upkeep at Riverside Park over the past six months. Lights that went out and problems with water draining near the south bridge made up half the reports.",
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
          "Different tools can help people before, during, and after a vote.",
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
      note: "Plain-language guides to different ways of voting.",
    },
  },
};

export const CARD_COPY = {
  hello: [
    "Hi. Answer quick polls about your neighborhood, then see what others picked.",
    "This site has short polls about local issues. Pick an answer to see the results.",
    "These polls ask about your community. Vote to see how others answered.",
    "Take a quick poll about a local issue, then see how others voted.",
    "Welcome to the community polls. Answer a question to see the results.",
  ],
  reveal: [
    "You're with {share} of voters on {option}.",
    "{share} of voters also chose {option}.",
    "You picked {option}. So did {share} of voters.",
    "Like you, {share} of voters picked {option}.",
    "{share} of voters share your pick, {option}.",
  ],
  thanks: [
    "Thanks for voting.",
    "Thanks for taking part.",
    "Your vote is in.",
    "Thanks for answering the poll.",
    "Your vote counts.",
  ],
  next: [
    "Ready for the next poll?",
    "Take a look at the next poll.",
    "See what else people are voting on.",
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
      thanks: pickCopy(voterId, pollId, "thanks"),
      next: pickCopy(voterId, pollId, "next"),
    },
  };
}
