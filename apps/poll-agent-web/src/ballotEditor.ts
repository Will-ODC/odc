import type { PollSummary, VotePair, VotingMethodName } from "./api.js";
import {
  EMPTY_ANSWER,
  UNSURE_ID,
  answerFromPairs,
  answerProblem,
  tapOption,
  tapScore,
  tapUnsureScore,
  type Answer,
} from "./questionAnswer.js";

/** Where the voter is in answering one poll. Holds no saved vote. */
export interface BallotEditorState {
  /** The voter's own taps; null until they touch the card. */
  taps: Answer | null;
  editing: boolean;
  saving: boolean;
  saveError: boolean;
  /** Shown when a tap goes past the poll's limit. */
  limitNote: string | null;
  /** What a chat suggestion replaced, to bring back if it is dismissed. */
  beforeDraft: Pick<BallotEditorState, "taps" | "editing"> | null;
}

/** `shown` is the answer on screen, which the first tap starts from. */
export type BallotEditorAction =
  | { type: "opened"; editing: boolean }
  | { type: "draftChanged"; hasDraft: boolean }
  | { type: "changeVote" }
  | {
      type: "tapped" | "optionAdded";
      method: VotingMethodName;
      maxSelections: number | undefined;
      shown: Answer;
      optionId: string;
    }
  | { type: "rated"; shown: Answer; optionId: string; value: number }
  /** `pick` is set on Pick one polls, where the tap itself is the vote. */
  | { type: "saveStarted"; pick: string | undefined }
  | { type: "saveFailed"; pick: string | undefined }
  /** The vote was saved, or the voter tapped the answer already saved. */
  | { type: "settled" };

export function initialBallotEditor(editing: boolean): BallotEditorState {
  return {
    taps: null,
    editing,
    saving: false,
    saveError: false,
    limitNote: null,
    beforeDraft: null,
  };
}

export function ballotEditorReducer(
  state: BallotEditorState,
  action: BallotEditorAction,
): BallotEditorState {
  switch (action.type) {
    case "opened":
      return { ...state, editing: action.editing };
    case "draftChanged": {
      const { taps, editing, beforeDraft } = state;
      const next = action.hasDraft
        ? {
            taps: null,
            editing: true,
            beforeDraft: beforeDraft ?? { taps, editing },
          }
        : { taps: null, editing, ...beforeDraft, beforeDraft: null };
      return { ...state, ...next, saveError: false, limitNote: null };
    }
    case "changeVote":
      return { ...state, editing: true };
    case "tapped":
    case "optionAdded": {
      const { method, maxSelections, optionId } = action;
      const current = state.taps ?? action.shown;
      const taps =
        method === "score"
          ? tapUnsureScore(current)
          : {
              ...current,
              picked: tapOption(
                method,
                current.picked,
                optionId,
                maxSelections,
              ),
            };
      const limitNote =
        action.type === "tapped"
          ? limitNoteFor(method, current, optionId, maxSelections)
          : state.limitNote;
      return { ...state, taps, editing: true, limitNote };
    }
    case "rated":
      return {
        ...state,
        taps: tapScore(
          state.taps ?? action.shown,
          action.optionId,
          action.value,
        ),
        editing: true,
        limitNote: null,
      };
    case "saveStarted":
      return {
        ...state,
        taps:
          action.pick === undefined
            ? state.taps
            : { ...EMPTY_ANSWER, picked: [action.pick] },
        editing: true,
        saving: true,
        saveError: false,
        limitNote: null,
      };
    case "saveFailed":
      return {
        ...state,
        // A failed Pick one tap must not look chosen, so the card goes back to
        // the chat's suggestion, if any. Other taps are kept.
        taps:
          action.pick === undefined
            ? state.taps
            : state.beforeDraft
              ? null
              : EMPTY_ANSWER,
        saving: false,
        saveError: true,
      };
    case "settled":
      return {
        ...state,
        taps: null,
        editing: false,
        saving: false,
        saveError: false,
        beforeDraft: null,
      };
  }
}

function limitNoteFor(
  method: VotingMethodName,
  answer: Answer,
  optionId: string,
  maxSelections: number | undefined,
): string | null {
  if (
    method !== "approval" ||
    maxSelections === undefined ||
    optionId === UNSURE_ID
  ) {
    return null;
  }
  const sure = answer.picked.filter((id) => id !== UNSURE_ID);
  return !sure.includes(optionId) && sure.length >= maxSelections
    ? `${maxSelections} of ${maxSelections} picked. Untick one to pick another.`
    : null;
}

export interface BallotView {
  /** What the card shows as picked: taps, else a draft, else the saved vote. */
  answer: Answer;
  /** The chat suggested at least one option this poll really has. */
  hasDraft: boolean;
  showResults: boolean;
  /** Pick one polls: an answer is highlighted but is not the saved vote. */
  pendingPick: boolean;
  fromSuggestion: boolean;
  /** Why Confirm is disabled. Always null on Pick one polls. */
  problem: string | null;
}

export function ballotView(
  poll: Pick<PollSummary, "method" | "methodParams" | "themes">,
  state: BallotEditorState,
  savedBallot: readonly VotePair[] | null,
  draftPairs: readonly VotePair[] | null,
): BallotView {
  const method = poll.method ?? "single";
  const saved = savedBallot ?? [];
  const validIds = new Set(poll.themes.map((t) => t.optionId));
  const hasDraft = (draftPairs ?? []).some((p) => validIds.has(p.optionId));
  const answer =
    state.taps ??
    answerFromPairs(
      method,
      hasDraft && draftPairs ? draftPairs : saved,
      validIds,
      poll.methodParams,
    );
  const [picked] = answer.picked;
  return {
    answer,
    hasDraft,
    showResults: saved.length > 0 && !state.editing,
    pendingPick:
      method === "single" &&
      picked !== undefined &&
      picked !== saved[0]?.optionId,
    fromSuggestion:
      state.editing &&
      draftPairs !== null &&
      draftPairs.length > 0 &&
      (method !== "single" || draftPairs[0]?.optionId === picked),
    problem: method === "single" ? null : answerProblem(method, answer),
  };
}
