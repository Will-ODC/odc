export interface FeedArticle {
  id: string;
  pollId?: string;
  title: string;
  source: string;
  readTime: string;
  summary: string;
  body: string;
}

export const COMMUNITY_ARTICLES: readonly FeedArticle[] = [
  {
    id: "art-park-budget",
    pollId: "park-upgrade",
    title: "Riverside Park capital budget: what $180k covers",
    source: "Parks & Rec Brief",
    readTime: "2 min read",
    summary:
      "Cost breakdown for solar trail lighting, splash-pad plumbing, and fenced dog-park turf before next month's allocation.",
    body: "Solar LED trail lighting along the 1.2 km main loop is estimated at $68k with minimal annual upkeep. A fenced dog park runs $55k–$75k depending on drainage, while splash-pad resurfacing and water lines start near $110k. Phasing lighting alongside smaller turf upgrades is feasible within one cycle.",
  },
  {
    id: "art-meeting-turnout",
    pollId: "meeting-format",
    title: "How hybrid town halls affected turnout last quarter",
    source: "Civic Participation Notes",
    readTime: "2 min read",
    summary:
      "Evening hybrid sessions doubled attendance from parents and shift workers compared to weekday-only meetings.",
    body: "Across four neighborhood meetings, adding an async comment window before live votes brought in 43% first-time participants. Captioning and a 48-hour summary recap reduced repeat questions during Q&A.",
  },
  {
    id: "art-transit-corridor",
    pollId: "transit-priority",
    title: "East–West corridor ridership & bike-lane safety data",
    source: "Mobility Working Group",
    readTime: "3 min read",
    summary:
      "Peak bus headways slipped to 19 minutes on Oak Ave; protected intersections cut near-misses by 60% in pilot blocks.",
    body: "Signal priority at six intersections would trim average bus trip times by 7 minutes without removing curb loading zones. Protected bike lanes on the school stretch remain the top safety request from families.",
  },
  {
    id: "art-park-maintenance",
    pollId: "park-satisfaction",
    title: "Seasonal maintenance log: benches, restrooms, and trail grading",
    source: "Public Works Digest",
    readTime: "2 min read",
    summary:
      "Restroom winterization and north-loop gravel regrading are scheduled; volunteer cleanup days resume in April.",
    body: "Crews logged 142 service tickets across Riverside Park over the past six months, with lighting outages and drainage near the south bridge accounting for half of all reports.",
  },
];

export function getArticlesForPoll(pollId: string): FeedArticle[] {
  const matching = COMMUNITY_ARTICLES.filter((a) => a.pollId === pollId);
  const others = COMMUNITY_ARTICLES.filter((a) => a.pollId !== pollId);
  return [...matching, ...others];
}
