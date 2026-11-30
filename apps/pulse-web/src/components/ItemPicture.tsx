import { useState } from "react";
import type { PublicImage } from "../api/types.js";
import "./ItemPicture.css";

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

/**
 * An item page's picture. A tile renders nothing here: the letter tile is a
 * list-row thumbnail only (ADR-0050, `ListThumbnail`).
 */
export function ItemPicture({ image }: { image: PublicImage | undefined }) {
  if (!image || image.kind === "tile") return null;
  return <DisplayImage key={image.displayUrl} image={image} />;
}
