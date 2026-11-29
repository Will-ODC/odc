import { useState } from "react";
import type { PublicImage, PostingCommunity } from "../api/types.js";
import "./ItemPicture.css";

const tileColors = ["var(--tile-1)", "var(--tile-2)", "var(--tile-3)"] as const;

/**
 * The letter tile: a list-row placeholder only (ADR-0050). It is decorative
 * and hidden from screen readers: it only repeats the community name's first
 * letter.
 */
export function CommunityTile({ id, label }: PostingCommunity) {
  const colorIndex = Array.from(id).reduce(
    (hash, character) =>
      (hash * 31 + (character.codePointAt(0) ?? 0)) % tileColors.length,
    0,
  );
  return (
    <span
      className="item-picture item-picture--tile"
      aria-hidden="true"
      style={{ backgroundColor: tileColors[colorIndex] }}
    >
      {Array.from(label)[0]?.toUpperCase()}
    </span>
  );
}

function DisplayImage({
  image,
}: {
  image: Exclude<PublicImage, { kind: "tile" }>;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  const size = image.kind === "upload" ? "upload" : "tile";
  return (
    <img
      className={`item-picture item-picture--${size}`}
      src={image.displayUrl}
      alt={image.alt}
      width={image.width}
      height={image.height}
      onError={() => setFailed(true)}
    />
  );
}

export function ItemPicture({ image }: { image: PublicImage | undefined }) {
  if (!image || image.kind === "tile") return null;
  return <DisplayImage key={image.displayUrl} image={image} />;
}
