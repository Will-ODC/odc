import type { PollSummary } from "./api.js";

export interface PollReference {
  label: string;
  url: string;
  note: string;
}

const POLL_REFERENCES: Record<string, PollReference> = {
  "park-upgrade": {
    label: "Parks for People (Trust for Public Land)",
    url: "https://www.tpl.org/our-work/parks-for-people",
    note: "How neighborhood park upgrades improve safety and daily use.",
  },
  "meeting-format": {
    label: "Participedia — Public Meetings",
    url: "https://participedia.net/",
    note: "Examples of how communities run open, accessible meetings.",
  },
  "transit-priority": {
    label: "NACTO Urban Street Design Guide",
    url: "https://nacto.org/publication/urban-street-design-guide/",
    note: "Simple visual guides on bus lanes, bikeways, and street space.",
  },
  "park-satisfaction": {
    label: "Strong Towns — Neighborhood Investments",
    url: "https://www.strongtowns.org/",
    note: "Practical ideas for maintaining trails, parks, and libraries.",
  },
  "site-roadmap": {
    label: "Participatory Budgeting Project",
    url: "https://www.participatorybudgeting.org/",
    note: "How communities prioritize shared tools and budgets together.",
  },
  "app-governance": {
    label: "FairVote — Voting Methods",
    url: "https://fairvote.org/",
    note: "Plain-language guides on fair voting and community rules.",
  },
};

const DEFAULT_REFERENCE: PollReference = {
  label: "Participedia — Community Voting",
  url: "https://participedia.net/",
  note: "Real-world examples of neighbors making decisions together.",
};

export function getPollReference(poll: PollSummary): PollReference {
  return POLL_REFERENCES[poll.id] ?? DEFAULT_REFERENCE;
}
