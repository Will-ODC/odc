const MAX_EXCERPT_GRAPHEMES = 300;
// Default-ignorables cover bidi controls and invisible marks outside \p{Cf}.
// Keep ZWNJ, ZWJ and all variation selectors, and keep emoji tags only in
// complete black-flag tag sequences (captured below). Keep whitespace controls
// as word separators.
const excerptCleanup =
  /(\u{1f3f4}[\u{e0020}-\u{e007e}]+\u{e007f})|(?!\u200c|\u200d|\p{Variation_Selector})\p{Default_Ignorable_Code_Point}|(?!\p{White_Space})\p{Cc}/gu;
const onlyIgnorableOrSpace =
  /^[\p{Default_Ignorable_Code_Point}\p{White_Space}]+$/u;
let graphemeSegmenter: Intl.Segmenter | undefined;

export function listExcerpt(text: string | null | undefined): string | null {
  if (!text) return null;
  const clean = text
    .replace(excerptCleanup, "$1")
    .replace(/\p{White_Space}+/gu, " ")
    .trim();
  if (!clean) return null;

  let excerpt = "";
  if (typeof Intl.Segmenter === "function") {
    graphemeSegmenter ??= new Intl.Segmenter(undefined, {
      granularity: "grapheme",
    });
    let graphemes = 0;
    for (const { segment } of graphemeSegmenter.segment(clean)) {
      excerpt += segment;
      if (++graphemes === MAX_EXCERPT_GRAPHEMES) break;
    }
  } else {
    excerpt = Array.from(clean).slice(0, MAX_EXCERPT_GRAPHEMES).join("");
  }
  const trimmed = excerpt.trimEnd();
  return onlyIgnorableOrSpace.test(trimmed) ? null : trimmed;
}
