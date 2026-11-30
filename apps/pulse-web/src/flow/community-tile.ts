import type { PostingCommunity } from "../api/types.js";

/** The letter tile's three quiet fills (ADR-0047 section 6, ADR-0050). */
export const tileColors = [
  "var(--tile-1)",
  "var(--tile-2)",
  "var(--tile-3)",
] as const;

export type TileColor = (typeof tileColors)[number];

/**
 * The one copy of the tile's look: a stable hash of the community ID picks
 * the fill, and the label's first letter is drawn on it. The same community
 * always gets the same tile, on every row and every visit.
 */
export function communityTile({ id, label }: PostingCommunity): {
  color: TileColor;
  letter: string;
} {
  const index = Array.from(id).reduce(
    (hash, character) =>
      (hash * 31 + (character.codePointAt(0) ?? 0)) % tileColors.length,
    0,
  );
  return {
    color: tileColors[index] ?? tileColors[0],
    letter: Array.from(label)[0]?.toUpperCase() ?? "",
  };
}
