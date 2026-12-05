const MAX_EXCERPT_GRAPHEMES = 300;
// Default-ignorable characters include bidi controls and zero-width format
// characters (#607). Exempt ZWNJ, ZWJ and variation selectors so multi-codepoint
// emoji and Persian/Indic words stay intact, and keep whitespace controls so
// they still separate words.
const invisible =
  /(?!\u200c|\u200d|\ufe0e|\ufe0f)\p{Default_Ignorable_Code_Point}|(?!\p{White_Space})\p{Cc}/gu;
const onlyIgnorableOrSpace =
  /^[\p{Default_Ignorable_Code_Point}\p{White_Space}]+$/u;
const graphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});

export function listExcerpt(text: string | null | undefined): string | null {
  if (!text) return null;
  const clean = text
    .replace(invisible, "")
    .replace(/\p{White_Space}+/gu, " ")
    .trim();
  if (!clean || onlyIgnorableOrSpace.test(clean)) return null;

  let excerpt = "";
  let graphemes = 0;
  for (const { segment } of graphemeSegmenter.segment(clean)) {
    excerpt += segment;
    if (++graphemes === MAX_EXCERPT_GRAPHEMES) break;
  }
  const trimmed = excerpt.trimEnd();
  return !trimmed || onlyIgnorableOrSpace.test(trimmed) ? null : trimmed;
}
