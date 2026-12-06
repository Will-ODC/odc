import type { ContributionSummary } from "../api/contributions.js";
import type {
  PollSummary,
  PostingCommunity,
  PublicImage,
} from "../api/types.js";
import { contributionKinds, contributionStatuses } from "./contributions.js";
import { listExcerpt } from "./list-excerpt.js";
import { pathOf } from "./route.js";

export interface BrowseItem {
  key: string;
  kind: "poll" | "contribution";
  title: string;
  excerpt?: string;
  href: string;
  status: string;
  createdAt: string;
  tag?: string;
  /** For the row's thumbnail (#427); `undefined` draws the letter tile. */
  image: PublicImage | undefined;
  /** Whose letter tile the row draws without a picture. */
  community: PostingCommunity;
}

/**
 * The community a poll listing's rows belong to. Poll rows carry no community
 * of their own (the listing is per community), and only General has a known
 * label; any other community is labelled by its ID, as Explore's subtitle is.
 */
export function listedCommunity(id: string): PostingCommunity {
  return { id, label: id === "pulse-general" ? "General" : id };
}

export function browseItems(
  polls: PollSummary[],
  contributions: ContributionSummary[],
  pollCommunity: PostingCommunity,
): BrowseItem[] {
  const items: BrowseItem[] = [
    ...polls.map((poll): BrowseItem => {
      const excerpt = listExcerpt(poll.context);
      return {
        key: `poll:${poll.id}`,
        kind: "poll",
        title: poll.question,
        ...(excerpt === null ? {} : { excerpt }),
        href: pathOf({ kind: "conversation", pollId: poll.id }),
        status: poll.open ? "Open" : "Closed · View results",
        createdAt: poll.createdAt,
        image: poll.image,
        community: pollCommunity,
      };
    }),
    ...contributions.map((item): BrowseItem => {
      const excerpt = listExcerpt(item.description);
      return {
        key: `contribution:${item.id}`,
        kind: "contribution",
        title: item.title,
        ...(excerpt === null ? {} : { excerpt }),
        href: pathOf({ kind: "contribution", id: item.id }),
        status: contributionStatuses[item.status],
        createdAt: item.createdAt,
        tag: `Contribution · ${contributionKinds[item.kind]}`,
        image: item.image,
        community: item.community,
      };
    }),
  ];
  return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
