import { publicImage } from "../api/pictures.js";

/*
 * A same-origin API path, as the server writes them
 * (`/api/poll-images/<id>/thumb.webp`): no scheme, host or query, and no
 * segment that is empty or starts with a dot (so no `//`, `.` or `..`).
 */
const apiPath = /^\/api(?:\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)+$/;

/**
 * The square picture a list row shows (#427), or `null` for the letter tile.
 *
 * An `upload` or `category` image shows its `thumbUrl`, the server's 256 px
 * centre crop (ADR-0047 D3). A tile, a missing image (older servers) or one
 * whose `thumbUrl` is missing or not a plain API path draws the tile.
 */
export function listThumbnailSrc(image: unknown): string | null {
  if (!publicImage(image) || image.kind === "tile") return null;
  return apiPath.test(image.thumbUrl) ? image.thumbUrl : null;
}
