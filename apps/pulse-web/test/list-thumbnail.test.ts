import { describe, expect, it } from "vitest";
import { communityTile, tileColors } from "../src/flow/community-tile.js";
import { listThumbnailSrc } from "../src/flow/list-thumbnail.js";

const upload = (thumbUrl: unknown, kind = "upload") => ({
  kind,
  displayUrl: "/api/poll-images/x/display.webp",
  thumbUrl,
  width: 800,
  height: 600,
  alt: "A ramp",
});

describe("the list thumbnail's picture (#427)", () => {
  it("shows the server's square crop for an upload and a category default", () => {
    const thumb = "/api/poll-images/94cc4bb0-a508-411a/thumb.webp";
    expect(listThumbnailSrc(upload(thumb))).toBe(thumb);
    expect(listThumbnailSrc(upload(thumb, "category"))).toBe(thumb);
  });

  it("draws the tile for a tile, a missing image or a malformed one", () => {
    expect(listThumbnailSrc({ kind: "tile" })).toBeNull();
    expect(listThumbnailSrc(undefined)).toBeNull();
    expect(listThumbnailSrc(null)).toBeNull();
    expect(listThumbnailSrc({ kind: "video" })).toBeNull();
    const noThumb: Record<string, unknown> = upload("/api/x");
    delete noThumb.thumbUrl;
    expect(listThumbnailSrc(noThumb)).toBeNull();
    expect(listThumbnailSrc(upload(42))).toBeNull();
  });

  it.each([
    "",
    "thumb.webp",
    "https://elsewhere.example/thumb.webp",
    "//elsewhere.example/thumb.webp",
    "javascript:alert(1)",
    "/api/../admin",
    "/api//thumb.webp",
    "/api/poll-images/x/thumb.webp?track=1",
    "/other/thumb.webp",
    "/api/poll-images/x/thumb.webp\n",
  ])("draws the tile when thumbUrl is %j", (thumbUrl) => {
    expect(listThumbnailSrc(upload(thumbUrl))).toBeNull();
  });
});

describe("the letter tile (ADR-0047 section 6, ADR-0050)", () => {
  it("draws the label's first letter, upper-cased, astral letters whole", () => {
    expect(communityTile({ id: "park", label: "parks" }).letter).toBe("P");
    expect(communityTile({ id: "x", label: "𝒢arden" }).letter).toBe("𝒢");
    expect(communityTile({ id: "x", label: "" }).letter).toBe("");
  });

  it("keeps each community's colour stable, so tiles never change between visits", () => {
    // Pinned values: the hash is the one ItemPicture drew before #427 and
    // the approved mockup copies. A change here repaints every tile.
    expect(communityTile({ id: "pulse-general", label: "General" }).color).toBe(
      "var(--tile-1)",
    );
    expect(communityTile({ id: "park", label: "Park" }).color).toBe(
      "var(--tile-2)",
    );
    expect(communityTile({ id: "b", label: "b" }).color).toBe("var(--tile-3)");
    const all = new Set(
      ["a", "b", "c", "d", "e", "f"].map(
        (id) => communityTile({ id, label: id }).color,
      ),
    );
    expect([...all].every((color) => tileColors.includes(color))).toBe(true);
    expect(all.size).toBe(3);
  });
});
