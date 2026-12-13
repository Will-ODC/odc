import type { MethodParams, VotePair, VotingMethodName } from "./api.js";

/** What the voter has tapped on the Question card, before it is saved. */
export interface Answer {
  /** Tapped options, in tap order (the order is the rank for ranked polls). */
  picked: string[];
  /** Score polls only: optionId → tapped score. */
  scores: Record<string, number>;
}

export const EMPTY_ANSWER: Answer = { picked: [], scores: {} };

/** How each voting method is named on the card. */
export const METHOD_LABEL: Record<VotingMethodName, string> = {
  single: "Pick one",
  approval: "Pick any",
  ranked: "Rank them",
  score: "Rate each",
};

/**
 * "Other / Unsure" (#835) is an exclusive "I'm not sure" choice: it is never
 * ranked, ticked alongside others, or scored, and picking it clears the rest.
 */
export const UNSURE_ID = "other";

export function isUnsure(answer: Answer): boolean {
  return answer.picked.includes(UNSURE_ID);
}

export function scoreRange(params?: MethodParams): [number, number] {
  return [params?.minScore ?? 1, params?.maxScore ?? 5];
}

/**
 * Turn saved or proposed pairs into taps, dropping options the poll lacks,
 * scores outside the poll's range, and picks past maxSelections.
 */
export function answerFromPairs(
  method: VotingMethodName,
  pairs: readonly VotePair[],
  validIds: ReadonlySet<string>,
  params?: MethodParams,
): Answer {
  const kept = pairs.filter((p) => validIds.has(p.optionId));
  if (kept.some((p) => p.optionId === UNSURE_ID)) {
    return { picked: [UNSURE_ID], scores: {} };
  }
  if (method === "score") {
    const [min, max] = scoreRange(params);
    const scores: Record<string, number> = {};
    for (const p of kept) {
      if (p.value >= min && p.value <= max) scores[p.optionId] = p.value;
    }
    return { picked: [], scores };
  }
  const ordered =
    method === "ranked" ? [...kept].sort((a, b) => a.value - b.value) : kept;
  const limit = method === "single" ? 1 : params?.maxSelections;
  return {
    picked: ordered.map((p) => p.optionId).slice(0, limit),
    scores: {},
  };
}

/** The ballot pairs `POST /api/sessions/:id/ballot` expects for these taps. */
export function pairsFromAnswer(
  method: VotingMethodName,
  answer: Answer,
  params?: MethodParams,
): VotePair[] {
  if (isUnsure(answer)) {
    const value = method === "score" ? scoreRange(params)[0] : 1;
    return [{ optionId: UNSURE_ID, value }];
  }
  if (method === "score") {
    return Object.entries(answer.scores).map(([optionId, value]) => ({
      optionId,
      value,
    }));
  }
  return answer.picked.map((optionId, idx) => ({
    optionId,
    value: method === "ranked" ? idx + 1 : 1,
  }));
}

/** A single tap on an option row (not used for score polls). */
export function tapOption(
  method: VotingMethodName,
  picked: readonly string[],
  optionId: string,
  maxSelections?: number,
): string[] {
  if (method === "single") return [optionId];
  if (optionId === UNSURE_ID) {
    return picked.includes(UNSURE_ID) ? [] : [UNSURE_ID];
  }
  const sure = picked.filter((id) => id !== UNSURE_ID);
  if (sure.includes(optionId)) return sure.filter((id) => id !== optionId);
  if (maxSelections !== undefined && sure.length >= maxSelections) return sure;
  return [...sure, optionId];
}

/** A tap on a score face: the same face twice clears that rating. */
export function tapScore(
  answer: Answer,
  optionId: string,
  value: number,
): Answer {
  const scores = { ...answer.scores };
  if (scores[optionId] === value) delete scores[optionId];
  else scores[optionId] = value;
  return { picked: [], scores };
}

/** A tap on "Other / Unsure" for a score poll: it replaces every rating. */
export function tapUnsureScore(answer: Answer): Answer {
  return isUnsure(answer) ? EMPTY_ANSWER : { picked: [UNSURE_ID], scores: {} };
}

/**
 * Pairs that pre-fill the card when the agent or chat suggests one option.
 * Empty for a score poll: one option cannot stand for a rating of each.
 */
export function draftForOption(
  method: VotingMethodName,
  optionId: string,
): VotePair[] {
  return method === "score" && optionId !== UNSURE_ID
    ? []
    : [{ optionId, value: 1 }];
}

/** One short instruction above the answers. */
export function methodHint(
  method: VotingMethodName,
  params: MethodParams | undefined,
  prompt: string,
): string {
  const [min, max] = scoreRange(params);
  switch (method) {
    case "single":
      return "Tap an answer to vote.";
    case "approval":
      return params?.maxSelections !== undefined
        ? `Tap up to ${params.maxSelections}.`
        : "Tap every one you'd be happy with.";
    case "ranked":
      return "Tap your favorite first, then your next. Tap again to take one off.";
    case "score":
      // The poll's own words win when its question already explains the scale.
      return /\d\s*=/.test(prompt)
        ? "Rate each one: tap a face."
        : `Rate each one from ${min} (lowest) to ${max} (highest).`;
  }
}

/** Why Confirm is disabled, or null when the answer can be saved. */
export function answerProblem(
  method: VotingMethodName,
  answer: Answer,
): string | null {
  if (isUnsure(answer)) return null;
  if (method === "score") {
    return Object.keys(answer.scores).length > 0
      ? null
      : "Rate at least one to confirm.";
  }
  return answer.picked.length > 0 ? null : "Pick an answer to confirm.";
}

/** The status line once the answer can be saved. */
export function answerStatus(
  method: VotingMethodName,
  answer: Answer,
  labelOf: (optionId: string) => string,
  total: number,
  savedOptionId: string | undefined,
): string | null {
  if (method === "single") {
    const [picked] = answer.picked;
    if (!picked) return null;
    if (picked !== savedOptionId) return `Tap ${labelOf(picked)} to vote.`;
    return isUnsure(answer)
      ? "Not sure — that's fine."
      : `You picked ${labelOf(picked)}.`;
  }
  if (isUnsure(answer)) return "Not sure — that's fine.";
  if (method === "score") {
    return `${Object.keys(answer.scores).length} of ${total} rated.`;
  }
  return `${answer.picked.length} picked.`;
}

export function ordinal(n: number): string {
  const tens = n % 100;
  const suffix =
    tens >= 11 && tens <= 13
      ? "th"
      : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix}`;
}

/** SVG mouth paths, frown to smile, for one-colour line faces. */
const MOUTHS = [
  "M8 17q4-4 8 0",
  "M8 16.5q4-2 8 0",
  "M8.5 16h7",
  "M8 15q4 2 8 0",
  "M7.5 14.5q4.5 4 9 0",
] as const;

/** The mouth for a score, spread across the poll's own score range. */
export function faceMouth(value: number, min: number, max: number): string {
  const span = Math.max(1, max - min);
  const idx = Math.round(((value - min) / span) * (MOUTHS.length - 1));
  return MOUTHS[Math.min(MOUTHS.length - 1, Math.max(0, idx))]!;
}
