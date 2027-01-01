import { describe, expect, it } from "vitest";
import type { VotePair, VotingMethodName } from "../src/api.js";
import {
  ballotEditorReducer,
  ballotView,
  initialBallotEditor,
  type BallotEditorState,
} from "../src/ballotEditor.js";
import { EMPTY_ANSWER, UNSURE_ID } from "../src/questionAnswer.js";

const picked = (...ids: string[]) => ({ picked: ids, scores: {} });
const state = (over: Partial<BallotEditorState> = {}): BallotEditorState => ({
  ...initialBallotEditor(false),
  ...over,
});
const tap = (
  from: BallotEditorState,
  optionId: string,
  {
    type = "tapped" as "tapped" | "optionAdded",
    method = "approval" as VotingMethodName,
    maxSelections = undefined as number | undefined,
    shown = EMPTY_ANSWER,
  } = {},
) =>
  ballotEditorReducer(from, { type, method, maxSelections, shown, optionId });

describe("ballotEditorReducer: tapping", () => {
  it("starts the first tap from the answer on screen, then keeps its own taps", () => {
    const one = tap(state(), "b", { shown: picked("a") });
    expect(one).toEqual(state({ taps: picked("a", "b"), editing: true }));
    const two = tap(one, "c", { shown: picked("z") });
    expect(two.taps).toEqual(picked("a", "b", "c"));
  });

  it("explains a tap past the limit and clears the note on the next good tap", () => {
    const full = state({ taps: picked("a", "b") });
    const over = tap(full, "c", { maxSelections: 2 });
    expect(over.taps).toEqual(picked("a", "b"));
    expect(over.limitNote).toBe("2 of 2 picked. Untick one to pick another.");
    const undone = tap(over, "a", { maxSelections: 2 });
    expect(undone.taps).toEqual(picked("b"));
    expect(undone.limitNote).toBeNull();
    const unsure = tap(over, UNSURE_ID, { maxSelections: 2 });
    expect(unsure.taps).toEqual(picked(UNSURE_ID));
    expect(unsure.limitNote).toBeNull();
  });

  it("does not count Other / Unsure toward the limit", () => {
    const next = tap(state({ taps: picked(UNSURE_ID) }), "a", {
      maxSelections: 1,
    });
    expect(next.taps).toEqual(picked("a"));
    expect(next.limitNote).toBeNull();
  });

  it("shows the limit note on approval polls only", () => {
    const next = tap(state({ taps: picked("a") }), "b", {
      method: "ranked",
      maxSelections: 1,
    });
    expect(next.limitNote).toBeNull();
  });

  it("ticks an added option, or says why it cannot", () => {
    const next = tap(state({ limitNote: "note" }), "new", {
      type: "optionAdded",
      shown: picked("a"),
    });
    expect(next).toEqual(state({ taps: picked("a", "new"), editing: true }));
    const full = tap(state(), "new", {
      type: "optionAdded",
      maxSelections: 1,
      shown: picked("a"),
    });
    expect(full.taps).toEqual(picked("a"));
    expect(full.limitNote).toBe("1 of 1 picked. Untick one to pick another.");
  });

  it("rates from the answer on screen, and Other / Unsure clears ratings", () => {
    const rated = ballotEditorReducer(state({ limitNote: "note" }), {
      type: "rated",
      shown: { picked: [], scores: { a: 2 } },
      optionId: "b",
      value: 5,
    });
    expect(rated).toEqual(
      state({ taps: { picked: [], scores: { a: 2, b: 5 } }, editing: true }),
    );
    const again = ballotEditorReducer(rated, {
      type: "rated",
      shown: EMPTY_ANSWER,
      optionId: "a",
      value: 4,
    });
    expect(again.taps).toEqual({ picked: [], scores: { a: 4, b: 5 } });
    expect(tap(rated, UNSURE_ID, { method: "score" }).taps).toEqual(
      picked(UNSURE_ID),
    );
  });
});

describe("ballotEditorReducer: drafts and saving", () => {
  const messy = state({
    taps: picked("a"),
    saveError: true,
    limitNote: "note",
  });

  it("a new draft replaces taps and messages, and opens the editor", () => {
    expect(
      ballotEditorReducer(messy, { type: "draftChanged", hasDraft: true }),
    ).toEqual(
      state({
        editing: true,
        beforeDraft: { taps: picked("a"), editing: false },
      }),
    );
  });

  it("losing an unsaved draft brings back what the card showed before it", () => {
    const draft = (from: BallotEditorState, hasDraft: boolean) =>
      ballotEditorReducer(from, { type: "draftChanged", hasDraft });
    const before = state({ taps: picked("a"), editing: true });
    const edited = tap(draft(draft(before, true), true), "c", {
      shown: picked("b"),
    });
    expect(draft(edited, false)).toEqual(before);
    const save = (from: BallotEditorState, pick: string | undefined) =>
      ballotEditorReducer(from, { type: "saveStarted", pick });
    for (const pick of [undefined, "b"]) {
      const failed = ballotEditorReducer(save(draft(before, true), pick), {
        type: "saveFailed",
        pick,
      });
      // Pick one: the suggestion is highlighted again, not the failed tap.
      expect(failed.taps).toBeNull();
      expect(draft(failed, false)).toEqual(before);
    }
    const saved = ballotEditorReducer(save(draft(before, true), undefined), {
      type: "settled",
    });
    expect(draft(saved, false)).toEqual(state());
  });

  it.each([true, false])("losing the draft leaves editing at %s", (editing) => {
    expect(
      ballotEditorReducer(
        { ...messy, editing },
        { type: "draftChanged", hasDraft: false },
      ),
    ).toEqual(state({ editing }));
  });

  it("a draft arriving mid-save does not end the save", () => {
    const next = ballotEditorReducer(state({ saving: true }), {
      type: "draftChanged",
      hasDraft: true,
    });
    expect(next.saving).toBe(true);
  });

  it("opens and closes on request, keeping taps", () => {
    const open = ballotEditorReducer(messy, { type: "changeVote" });
    expect(open).toEqual({ ...messy, editing: true });
    expect(
      ballotEditorReducer(open, { type: "opened", editing: false }),
    ).toEqual(messy);
  });

  it("Pick one: highlights the tap while saving, and drops it on failure", () => {
    const saving = ballotEditorReducer(messy, {
      type: "saveStarted",
      pick: "b",
    });
    expect(saving).toEqual(
      state({
        taps: picked("b"),
        editing: true,
        saving: true,
      }),
    );
    const failed = ballotEditorReducer(saving, {
      type: "saveFailed",
      pick: "b",
    });
    expect(failed).toEqual({
      ...saving,
      taps: EMPTY_ANSWER,
      saving: false,
      saveError: true,
    });
  });

  it("other polls: keeps the taps through a failed save, then settles", () => {
    const saving = ballotEditorReducer(messy, {
      type: "saveStarted",
      pick: undefined,
    });
    expect(saving).toMatchObject({ taps: picked("a"), saveError: false });
    const failed = ballotEditorReducer(saving, {
      type: "saveFailed",
      pick: undefined,
    });
    expect(failed).toMatchObject({
      taps: picked("a"),
      editing: true,
      saving: false,
      saveError: true,
    });
    expect(ballotEditorReducer(failed, { type: "settled" })).toEqual(state());
  });
});

describe("ballotView", () => {
  const themes = ["a", "b", UNSURE_ID].map((optionId) => ({
    optionId,
    label: optionId,
    summary: "",
  }));
  const pair = (optionId: string, value = 1): VotePair => ({ optionId, value });
  const view = (
    method: VotingMethodName,
    editor: Partial<BallotEditorState>,
    saved: VotePair[] | null,
    draft: VotePair[] | null,
  ) => ballotView({ method, themes }, state(editor), saved, draft);

  it("prefers taps, then a usable draft, then the saved vote", () => {
    const saved = [pair("a")];
    const draft = [pair("gone"), pair("b")];
    expect(
      view("approval", { taps: picked("a", "b") }, saved, draft).answer,
    ).toEqual(picked("a", "b"));
    expect(view("approval", {}, saved, draft)).toMatchObject({
      answer: picked("b"),
      hasDraft: true,
    });
    expect(view("approval", {}, saved, [pair("gone")])).toMatchObject({
      answer: picked("a"),
      hasDraft: false,
    });
    expect(view("approval", {}, null, null).answer).toEqual(EMPTY_ANSWER);
  });

  it("shows results only for a saved vote that is not being edited", () => {
    expect(view("single", {}, [pair("a")], null).showResults).toBe(true);
    expect(
      view("single", { editing: true }, [pair("a")], null).showResults,
    ).toBe(false);
    expect(view("single", {}, [], null).showResults).toBe(false);
  });

  it("marks a Pick one highlight as pending until it is the saved vote", () => {
    expect(view("single", {}, null, [pair("b")]).pendingPick).toBe(true);
    expect(view("single", {}, [pair("b")], [pair("b")]).pendingPick).toBe(
      false,
    );
    expect(view("single", {}, null, null).pendingPick).toBe(false);
    expect(view("approval", {}, null, [pair("b")]).pendingPick).toBe(false);
  });

  it("credits the chat only while its suggestion is what is being edited", () => {
    const draft = [pair("b")];
    const from = (method: VotingMethodName, editor: object) =>
      view(method, editor, null, draft).fromSuggestion;
    expect(from("single", { editing: true })).toBe(true);
    expect(from("single", { editing: false })).toBe(false);
    expect(from("single", { editing: true, taps: picked("a") })).toBe(false);
    expect(from("ranked", { editing: true, taps: picked("a") })).toBe(true);
    expect(view("ranked", { editing: true }, null, []).fromSuggestion).toBe(
      false,
    );
  });

  it("blocks Confirm on an empty answer, but never on Pick one", () => {
    expect(view("single", {}, null, null).problem).toBeNull();
    expect(view("ranked", {}, null, null).problem).toBe(
      "Pick an answer to confirm.",
    );
    expect(view("ranked", {}, null, [pair("b")]).problem).toBeNull();
  });
});
