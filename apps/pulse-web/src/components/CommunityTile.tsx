import type { PostingCommunity } from "../api/types.js";
import { communityTile } from "../flow/community-tile.js";
import "./CommunityTile.css";

/**
 * The letter tile: a list-row placeholder only (ADR-0050). It is decorative
 * and hidden from screen readers: it only repeats the community name's first
 * letter. It fills the box it is put in.
 */
export function CommunityTile(community: PostingCommunity) {
  const { color, letter } = communityTile(community);
  return (
    <span
      className="community-tile"
      aria-hidden="true"
      style={{ backgroundColor: color }}
    >
      {letter}
    </span>
  );
}
