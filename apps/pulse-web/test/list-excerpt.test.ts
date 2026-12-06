import { expect, it, vi } from "vitest";
import { listExcerpt } from "../src/flow/list-excerpt.js";

const bidi =
  "\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069";
const invisible = "\u00ad\u034f\u200b\u2060\ufeff";

it("keeps ordinary text, literal markup, joined emoji and ZWNJ words", () => {
  expect(listExcerpt("A park for everyone.")).toBe("A park for everyone.");
  expect(listExcerpt("<b>Park</b> [map](/park)")).toBe(
    "<b>Park</b> [map](/park)",
  );
  expect(listExcerpt("👩‍🔬 🏳️‍🌈 ❤️ می‌خواهم")).toBe("👩‍🔬 🏳️‍🌈 ❤️ می‌خواهم");
});

it("collapses line breaks and Unicode whitespace", () => {
  expect(listExcerpt(" \tA\r\n park\u00a0\u0085\u2028for everyone.  ")).toBe(
    "A park for everyone.",
  );
  expect(listExcerpt("A\nB\tC\rD")).toBe("A B C D");
});

it("strips bidi, invisible and non-whitespace control characters", () => {
  expect(listExcerpt(`مساحة${bidi} للجميع`)).toBe("مساحة للجميع");
  expect(listExcerpt(`A${invisible}\u0000\u001b\u007f\u009f park`)).toBe(
    "A park",
  );
});

it("keeps variation selectors attached to visible characters", () => {
  expect(listExcerpt("葛\u{e0100} ❤\ufe0e ⊊\ufe00 ᠠ\u180b")).toBe(
    "葛\u{e0100} ❤\ufe0e ⊊\ufe00 ᠠ\u180b",
  );
});

it("preserves a complete emoji tag flag", () => {
  const england =
    "\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}";
  expect(listExcerpt(`Flag ${england}`)).toBe(`Flag ${england}`);
});

it("strips stray and unterminated emoji tags", () => {
  expect(listExcerpt("A\u{e0067} B\u{e007f} 🏴\u{e0067}")).toBe("A B 🏴");
});

it.each([
  undefined,
  null,
  "",
  " \r\n\u00a0",
  bidi,
  invisible,
  "\u200c\u200d\ufe0e\ufe0f",
  " \u200b \u202e \u200d \u200c \ufe0f ",
])("omits empty excerpts for %j", (input) => {
  expect(listExcerpt(input)).toBeNull();
});

it("omits an invisible prefix when the first visible character is beyond the limit", () => {
  expect(listExcerpt(`${" \u200d".repeat(300)}A`)).toBeNull();
});

it("bounds the cleaned text to 300 grapheme clusters without splitting emoji sequences", () => {
  const prefix = "a".repeat(299);
  expect(listExcerpt(`${invisible.repeat(300)}${prefix}👩‍🔬🇨🇦`)).toBe(
    `${prefix}👩‍🔬`,
  );
  expect(listExcerpt(`${prefix}🇨🇦🚲`)).toBe(`${prefix}🇨🇦`);
  expect(listExcerpt(`${prefix} 🚲`)).toBe(prefix);
});

it("loads and cuts at 300 code points without Intl.Segmenter", async () => {
  const prefix = "a".repeat(299);
  vi.resetModules();
  vi.stubGlobal(
    "Intl",
    Object.create(Intl, { Segmenter: { value: undefined } }),
  );
  try {
    const { listExcerpt: fallbackExcerpt } =
      await import("../src/flow/list-excerpt.js");
    expect(fallbackExcerpt(`${prefix}🚲b`)).toBe(`${prefix}🚲`);
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});
