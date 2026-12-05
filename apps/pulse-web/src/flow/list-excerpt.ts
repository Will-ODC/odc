const MAX_EXCERPT_CODE_POINTS = 300;
// Default-ignorable characters include bidi controls and zero-width format
// characters. Keep whitespace controls so they still separate words.
const invisible =
  /\p{Default_Ignorable_Code_Point}|(?!\p{White_Space})\p{Cc}/gu;

export function listExcerpt(text: string | null | undefined): string | null {
  if (!text) return null;
  const clean = text
    .replace(invisible, "")
    .replace(/\p{White_Space}+/gu, " ")
    .trim();
  if (clean.length <= MAX_EXCERPT_CODE_POINTS) return clean || null;

  let excerpt = "";
  let codePoints = 0;
  for (const character of clean) {
    excerpt += character;
    if (++codePoints === MAX_EXCERPT_CODE_POINTS) break;
  }
  return excerpt.trimEnd();
}
