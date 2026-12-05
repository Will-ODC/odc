import { expect, it } from "vitest";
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
});

it("strips bidi, invisible and non-whitespace control characters", () => {
  expect(listExcerpt(`مساحة${bidi} للجميع`)).toBe("مساحة للجميع");
  expect(listExcerpt(`A${invisible}\u0000\u001b\u007f\u009f park`)).toBe(
    "A park",
  );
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

it("bounds the cleaned text to 300 grapheme clusters without splitting emoji sequences", () => {
  const prefix = "a".repeat(299);
  expect(listExcerpt(`${invisible.repeat(300)}${prefix}👩‍🔬🇨🇦`)).toBe(
    `${prefix}👩‍🔬`,
  );
  expect(listExcerpt(`${prefix}🇨🇦🚲`)).toBe(`${prefix}🇨🇦`);
  expect(listExcerpt(`${prefix} 🚲`)).toBe(prefix);
});
