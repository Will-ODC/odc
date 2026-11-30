import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * The approved #427 sizes (docs/mockups/pulse-list-thumbnails-v1.html), held
 * by the rules that draw them: jsdom lays nothing out. Checked in Chromium at
 * 1280 and 375 px when built.
 */
const read = (file: string) =>
  readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const PHONE = "@media (max-width: 699px)";

/** The body of the first `selector {` rule in `css`. */
function rule(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start));
}
const beforePhone = (css: string) => css.slice(0, css.indexOf(PHONE));
const phone = (css: string) => css.slice(css.indexOf(PHONE));

describe("list thumbnail sizes (#427)", () => {
  it("is 64 px with a 24 px letter from 700 px up, 48 px with a 20 px letter on a phone", () => {
    const tokens = read("styles/tokens.css");
    const desktop = rule(beforePhone(tokens), ":root");
    expect(desktop).toContain("--list-thumb-size: calc(var(--step) * 8);");
    expect(desktop).toContain("--list-thumb-letter: 24px;");
    expect(desktop).toContain("--step: 8px;");
    const small = rule(phone(tokens), ":root");
    expect(small).toContain("--list-thumb-size: calc(var(--step) * 6);");
    expect(small).toContain("--list-thumb-letter: 20px;");
  });

  it("puts the square first in each row, top-aligned, 16 px from the text, 12 px on a phone", () => {
    const css = read("screens/Browse.css");
    const row = rule(beforePhone(css), "\n.browse__list li");
    expect(row).toContain("display: grid;");
    expect(row).toContain(
      "grid-template-columns: var(--list-thumb-size) minmax(0, 1fr);",
    );
    expect(row).toContain("column-gap: calc(var(--step) * 2);");
    expect(row).toContain("align-items: start;");
    // Long titles wrap in their column instead of pushing it wider.
    expect(rule(css, "\n.browse__text")).toContain("min-width: 0;");
    expect(rule(phone(css), ".browse__list li")).toContain(
      "column-gap: calc(var(--step) * 1.5);",
    );
  });

  it("draws a fixed square with an 8 px radius, a line border and the hover gray while loading", () => {
    const css = read("components/ListThumbnail.css");
    const square = rule(css, "\n.list-thumb");
    for (const declaration of [
      "box-sizing: border-box;",
      "inline-size: var(--list-thumb-size);",
      "block-size: var(--list-thumb-size);",
      "overflow: hidden;",
      "border: var(--hairline) solid var(--line);",
      "border-radius: var(--r-control);",
      "background: var(--hover);",
      "font-size: var(--list-thumb-letter);",
    ])
      expect(square).toContain(declaration);
    const picture = rule(css, "\n.list-thumb__picture");
    expect(picture).toContain("inline-size: 100%;");
    expect(picture).toContain("block-size: 100%;");
    expect(picture).toContain("object-fit: cover;");
    // The tile fills the same square, so a failed picture changes nothing.
    const tile = rule(read("components/CommunityTile.css"), ".community-tile");
    expect(tile).toContain("inline-size: 100%;");
    expect(tile).toContain("block-size: 100%;");
  });
});
