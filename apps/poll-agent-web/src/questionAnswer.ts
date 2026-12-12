import type { MethodParams, VotePair, VotingMethodName } from "./api.js";

/** What the voter has tapped on the Question card, before it is saved. */
export interface Answer {
  /** Tapped options, in tap order (the order is the rank for ranked polls). */
  picked: string[];
  /** Score polls only: optionId → tapped score. */
  scores: Record<string, number>;
}

export const EMPTY_ANSWER: Answer = { picked: [], scores: {} };

/**
 * "Other / Unsure" (#835) is an exclusive "I'm not sure" choice: it is never
 * ranked, ticked alongside others, or scored, and picking it clears the rest.
 */
export const UNSURE_ID = "other";

export function isUnsure(answer: Answer): boolean {
  return answer.picked.includes(UNSURE_ID);
}

/** Turn saved or proposed pairs into taps, dropping options the poll lacks. */
export function answerFromPairs(
  method: VotingMethodName,
  pairs: readonly VotePair[],
  validIds: ReadonlySet<string>,
): Answer {
  const kept = pairs.filter((p) => validIds.has(p.optionId));
  if (kept.some((p) => p.optionId === UNSURE_ID)) {
    return { picked: [UNSURE_ID], scores: {} };
  }
  if (method === "score") {
    const scores: Record<string, number> = {};
    for (const p of kept) scores[p.optionId] = p.value;
    return { picked: [], scores };
  }
  const ordered =
    method === "ranked" ? [...kept].sort((a, b) => a.value - b.value) : kept;
  const picked = ordered.map((p) => p.optionId);
  return {
    picked: method === "single" ? picked.slice(0, 1) : picked,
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
    const value = method === "score" ? (params?.minScore ?? 1) : 1;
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

/** Pairs that pre-fill the card when the agent or chat suggests one option. */
export function draftForOption(
  method: VotingMethodName,
  optionId: string,
): VotePair[] {
  return method === "score" && optionId !== UNSURE_ID
    ? []
    : [{ optionId, value: 1 }];
}

/** One short instruction shown above the answers. */
export function methodHint(
  method: VotingMethodName,
  params?: MethodParams,
): string {
  const max = params?.maxSelections;
  switch (method) {
    case "single":
      return "Tap one answer.";
    case "approval":
      return max !== undefined
        ? `Tap up to ${max} answers.`
        : "Tap every answer you like.";
    case "ranked":
      return "Tap answers in order, favorite first. Tap again to undo.";
    case "score":
      return `Rate each answer from ${params?.minScore ?? 1} (worst) to ${params?.maxScore ?? 5} (best).`;
  }
}

/** Why "Lock it in" is disabled, or null when the answer can be saved. */
export function answerProblem(
  method: VotingMethodName,
  answer: Answer,
): string | null {
  if (isUnsure(answer)) return null;
  if (method === "score") {
    return Object.keys(answer.scores).length > 0
      ? null
      : "Rate at least one answer first.";
  }
  if (answer.picked.length > 0) return null;
  return method === "single"
    ? "Pick an answer first."
    : "Pick at least one answer first.";
}

const FACES = ["😞", "🙁", "😐", "🙂", "😄"] as const;

/** A face for a score, spread across the poll's own score range. */
export function scoreFace(value: number, min: number, max: number): string {
  const span = Math.max(1, max - min);
  const idx = Math.round(((value - min) / span) * (FACES.length - 1));
  return FACES[Math.min(FACES.length - 1, Math.max(0, idx))]!;
}
