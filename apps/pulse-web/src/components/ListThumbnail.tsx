import { useState } from "react";
import type { PostingCommunity, PublicImage } from "../api/types.js";
import { listThumbnailSrc } from "../flow/list-thumbnail.js";
import { CommunityTile } from "./CommunityTile.js";
import "./ListThumbnail.css";

function Picture({
  src,
  community,
}: {
  src: string;
  community: PostingCommunity;
}) {
  const [failed, setFailed] = useState(false);
  // A picture that fails to load shows the tile in its place (#427, option A).
  if (failed) return <CommunityTile {...community} />;
  return (
    <img
      className="list-thumb__picture"
      src={src}
      alt=""
      width={256}
      height={256}
      onError={() => setFailed(true)}
    />
  );
}

/**
 * The square beside a list row's title (#427): the item's picture, or its
 * community's letter tile. Decorative: the row's link already names the item,
 * so the picture adds nothing to what a screen reader hears. The square's
 * size is fixed, so loading or failing never moves the title.
 */
export function ListThumbnail({
  image,
  community,
}: {
  image: PublicImage | undefined;
  community: PostingCommunity;
}) {
  const src = listThumbnailSrc(image);
  return (
    <span className="list-thumb">
      {src === null ? (
        <CommunityTile {...community} />
      ) : (
        <Picture key={src} src={src} community={community} />
      )}
    </span>
  );
}
