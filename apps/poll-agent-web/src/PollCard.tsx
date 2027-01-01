import {
  useEffect,
  useId,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { AddAnswer, type AddOutcome } from "./AddAnswer.js";
import type {
  CardCopy,
  PollResults,
  PollSummary,
  PollTheme,
  VotePair,
  VotingMethodName,
} from "./api.js";
import {
  ballotEditorReducer,
  ballotView,
  initialBallotEditor,
} from "./ballotEditor.js";
import { resultLine } from "./cardCopy.js";
import {
  UNSURE_ID,
  answerStatus,
  faceMouth,
  METHOD_LABEL,
  methodHint,
  ordinal,
  pairsFromAnswer,
  scoreRange,
} from "./questionAnswer.js";
import { ResultBars } from "./ResultBars.js";

export type SaveOutcome = { ok: true } | { ok: false; error: string };

export interface PollCardProps {
  poll: PollSummary;
  /** The voter's saved ballot (this session's, or a returning voter's). */
  savedBallot: VotePair[] | null;
  /** Live results for this poll, shown once the ballot is saved. */
  results: PollResults | null;
  /** Lines from `GET /api/polls/:id/cards`; null while loading or on error. */
  copy: CardCopy | null;
  /** Pairs suggested by the chat or the agent for the voter to review. */
  draftPairs: VotePair[] | null;
  /** A new answer suggested by the chat, pre-filled in the add row. */
  suggestedOption: { label: string; summary?: string } | null;
  /** Bump to scroll to the card and move focus to it. */
  focusRequest: number;
  startEditing: boolean;
  busy: boolean;
  onSaveVote: (pairs: VotePair[]) => Promise<SaveOutcome>;
  /** The voter dismissed the suggested vote, or it was their saved vote. */
  onClearDraft: (outcome: "saved" | "dismissed") => void;
  onDismissOption: () => void;
  onAddOption: (label: string, summary?: string) => Promise<AddOutcome>;
}

/** Arrow keys on a rating scale, as steps along it. */
const ARROW_STEPS: Record<string, number> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

/** Focus target for the Confirm button. No option id contains "#". */
const CONFIRM = "#confirm";

const CHECK = (
  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
    <path d="M3.5 8.5l3 3 6-7" className="line" strokeWidth="2" />
  </svg>
);

/**
 * The inline poll card saves on a tile tap for single picks and on Confirm
 * for other methods. Chat suggestions only fill the draft (ADR-0036).
 */
export function PollCard({
  poll,
  savedBallot,
  results,
  copy,
  draftPairs,
  suggestedOption,
  focusRequest,
  startEditing,
  busy,
  onSaveVote,
  onClearDraft,
  onDismissOption,
  onAddOption,
}: PollCardProps) {
  const method: VotingMethodName = poll.method ?? "single";
  const params = poll.methodParams;
  const [minScore, maxScore] = scoreRange(params);
  const maxSelections = params?.maxSelections;
  const ids = useId();
  const sectionRef = useRef<HTMLElement | null>(null);
  const [editor, dispatch] = useReducer(
    ballotEditorReducer,
    startEditing,
    initialBallotEditor,
  );
  const { saving, saveError, limitNote } = editor;
  const saveInFlight = useRef(false);
  const [focusNext, setFocusNext] = useState<string | null>(null);

  // A saved ballot can arrive late. It seeds an untouched card, but never
  // replaces taps the voter has already made.
  const {
    answer,
    hasDraft,
    showResults,
    pendingPick,
    fromSuggestion,
    problem,
  } = ballotView(poll, editor, savedBallot, draftPairs);

  useEffect(() => {
    dispatch({ type: "opened", editing: startEditing });
  }, [poll.id, startEditing]);

  useEffect(() => {
    dispatch({ type: "draftChanged", hasDraft });
  }, [poll.id, method, params, draftPairs, hasDraft, startEditing]);

  useEffect(() => {
    const el = sectionRef.current;
    if (focusRequest === 0 || !el) return;
    el.scrollIntoView?.({ block: "start" });
    el.focus();
  }, [focusRequest]);

  // Move focus after a render: "ticked" (first ticked answer), CONFIRM or an
  // option id.
  useEffect(() => {
    const root = sectionRef.current;
    if (!focusNext || !root) return;
    const tiles = Array.from(
      root.querySelectorAll<HTMLElement>(".pc-answers button"),
    );
    const target =
      focusNext === "ticked"
        ? (tiles.find((b) =>
            b.matches("[aria-checked=true],[aria-pressed=true]"),
          ) ?? tiles[0])
        : focusNext === CONFIRM
          ? root.querySelector<HTMLElement>(".pc-lock")
          : tiles.find((b) => b.dataset.option === focusNext);
    target?.focus();
    setFocusNext(null);
  }, [focusNext]);

  const ballot = savedBallot ?? [];
  const savedOptionId = ballot[0]?.optionId;
  const shownResults = results?.pollId === poll.id ? results : null;
  const choices = poll.themes.filter((t) => t.optionId !== UNSURE_ID);
  const unsure = poll.themes.find((t) => t.optionId === UNSURE_ID);
  const status = saving
    ? "Saving your vote…"
    : busy
      ? "Getting the question ready…"
      : (limitNote ??
        problem ??
        answerStatus(
          method,
          answer,
          (id) => poll.themes.find((t) => t.optionId === id)?.label ?? id,
          choices.length,
          savedOptionId,
        ));
  const hint = methodHint(method, params, poll.prompt);
  const hintId = pendingPick ? `${ids}-why` : `${ids}-hint`;
  const describedBy = fromSuggestion ? `${hintId} ${ids}-note` : hintId;
  const controlsDisabled = busy || saving;
  const total = shownResults?.totalVotes ?? poll.totalVotes ?? 0;

  async function saveVote(pairs: VotePair[]) {
    if (controlsDisabled || saveInFlight.current) return;
    const pick = method === "single" ? pairs[0]?.optionId : undefined;
    if (pick !== undefined && pick === savedOptionId) {
      const same = draftPairs?.[0]?.optionId === pick;
      onClearDraft(same ? "saved" : "dismissed");
      dispatch({ type: "settled" });
      sectionRef.current?.focus();
      return;
    }
    saveInFlight.current = true;
    dispatch({ type: "saveStarted", pick });
    const outcome = await onSaveVote(pairs);
    saveInFlight.current = false;
    // The voter may have moved on, such as to write a comment.
    const at = document.activeElement;
    const movedOn =
      at !== null && at !== document.body && !sectionRef.current?.contains(at);
    if (outcome.ok) {
      dispatch({ type: "settled" });
      if (!movedOn) sectionRef.current?.focus();
    } else {
      dispatch({ type: "saveFailed", pick });
      // The "New answer" fields stay open during a save. Keep typing there.
      if (!movedOn && !at?.matches("input")) setFocusNext(pick ?? CONFIRM);
    }
  }

  function pickOption(type: "tapped" | "optionAdded", optionId: string) {
    dispatch({ type, method, maxSelections, shown: answer, optionId });
  }

  function added(optionId: string) {
    if (method === "score") dispatch({ type: "changeVote" });
    else pickOption("optionAdded", optionId);
    setFocusNext(optionId);
  }

  function tapTile(optionId: string) {
    if (method === "single") {
      void saveVote([{ optionId, value: 1 }]);
      return;
    }
    pickOption("tapped", optionId);
  }

  function tile(opt: PollTheme) {
    const isOther = opt.optionId === UNSURE_ID;
    const rank = answer.picked.indexOf(opt.optionId);
    const on = rank >= 0;
    const ranked = method === "ranked" && !isOther;
    const next = answer.picked.filter((id) => id !== UNSURE_ID).length + 1;
    const picked = method === "single" ? savedOptionId === opt.optionId : on;
    const pending = method === "single" && on && !picked;
    const a11y =
      method === "single" || method === "ranked"
        ? { "aria-pressed": picked }
        : { role: "checkbox", "aria-checked": picked };
    const sub = isOther
      ? "Picking this clears the others."
      : ranked
        ? on
          ? `Your ${ordinal(rank + 1)} choice`
          : `Tap to make it ${ordinal(next)}`
        : opt.summary || null;
    const mark = picked ? (ranked ? rank + 1 : CHECK) : null;
    return (
      <button
        key={opt.optionId}
        type="button"
        data-option={opt.optionId}
        className={`pc-tile${isOther ? " pc-unsure" : ""}${pending ? " pc-pending" : ""}`}
        {...a11y}
        disabled={controlsDisabled}
        onClick={() => tapTile(opt.optionId)}
      >
        <span className="pc-tile-head">
          {opt.label}
          {mark !== null && (
            <span className="pc-mark" aria-hidden="true">
              {mark}
            </span>
          )}
        </span>
        {sub && <span className="pc-tile-sub">{sub}</span>}
      </button>
    );
  }

  function scoreRow(opt: PollTheme) {
    const current = answer.scores[opt.optionId];
    const values = Array.from(
      { length: maxScore - minScore + 1 },
      (_, i) => minScore + i,
    );
    const rate = (value: number) =>
      dispatch({
        type: "rated",
        shown: answer,
        optionId: opt.optionId,
        value,
      });
    function onArrow(event: KeyboardEvent<HTMLElement>) {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const step = ARROW_STEPS[event.key];
      if (step === undefined || controlsDisabled || values.length < 2) return;
      event.preventDefault();
      const faces = Array.from(
        event.currentTarget.querySelectorAll<HTMLElement>("[role=radio]"),
      );
      const from = faces.indexOf(event.target as HTMLElement);
      const to = (from + step + values.length) % values.length;
      faces[to]?.focus();
      // Rating the current value again would clear it.
      if (values[to] !== current) rate(values[to]!);
    }
    return (
      <div key={opt.optionId} className="pc-score-row">
        <b>{opt.label}</b>
        <div
          className="pc-score-scale"
          role="radiogroup"
          aria-label={`Rate ${opt.label}`}
          onKeyDown={onArrow}
        >
          {values.map((val) => (
            <button
              key={val}
              type="button"
              className="pc-face"
              role="radio"
              aria-checked={current === val}
              aria-label={`${val} out of ${maxScore}`}
              // One tab stop per scale: the rating, else the first face.
              tabIndex={val === (current ?? minScore) ? 0 : -1}
              data-option={
                val === (current ?? minScore) ? opt.optionId : undefined
              }
              disabled={controlsDisabled}
              onClick={() => rate(val)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" className="line">
                <circle cx="12" cy="12" r="10" />
                <circle cx="8.5" cy="10" r="1.2" className="dot" />
                <circle cx="15.5" cy="10" r="1.2" className="dot" />
                <path d={faceMouth(val, minScore, maxScore)} />
              </svg>
              <span aria-hidden="true">{val}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  const addAnswer = (
    <AddAnswer
      // One row in both views, so "Change my vote" keeps what was typed.
      key="add-answer"
      suggestion={suggestedOption}
      resetKey={poll.id}
      disabled={controlsDisabled}
      onAdd={onAddOption}
      onAdded={added}
      onClosed={() => {
        if (suggestedOption) onDismissOption();
        sectionRef.current?.focus();
      }}
    />
  );

  return (
    <section
      ref={sectionRef}
      className="vote-card"
      aria-labelledby={`${ids}-q`}
      tabIndex={-1}
    >
      <p className="pc-top">
        <span>
          {poll.title} · {METHOD_LABEL[method]}
        </span>
        <span>
          {ballot.length > 0
            ? `${total} ${total === 1 ? "vote" : "votes"}`
            : "Results after you vote"}
        </span>
      </p>
      <h2 id={`${ids}-q`} className="pc-prompt">
        {poll.prompt}
      </h2>

      {showResults ? (
        <>
          {copy && (
            <p className="pc-reveal">
              {resultLine(copy, method, ballot, shownResults)}
            </p>
          )}
          {shownResults ? (
            <ResultBars
              method={method}
              params={params}
              results={shownResults}
              ballot={ballot}
            />
          ) : (
            <p className="pc-note">Loading results…</p>
          )}
          <button
            type="button"
            className="btn btn-secondary pc-change"
            disabled={busy}
            onClick={() => {
              dispatch({ type: "changeVote" });
              setFocusNext("ticked");
            }}
          >
            Change my vote
          </button>
          {suggestedOption && addAnswer}
        </>
      ) : (
        <>
          {!pendingPick && (
            <p id={`${ids}-hint`} className="pc-note">
              {hint}
            </p>
          )}
          {fromSuggestion && (
            <div className="chat-note">
              <span id={`${ids}-note`}>
                We filled this in from the chat.
                {method !== "single"
                  ? " Change anything, then tap Confirm."
                  : pendingPick
                    ? " Tap it to vote."
                    : " This is already your vote."}
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                aria-label="Dismiss the suggested vote"
                disabled={controlsDisabled}
                onClick={() => {
                  onClearDraft("dismissed");
                  sectionRef.current?.focus();
                }}
              >
                Dismiss
              </button>
            </div>
          )}
          <div
            className={`pc-answers${method === "score" ? " scores" : ""}`}
            role="group"
            aria-labelledby={`${ids}-q`}
            aria-describedby={describedBy}
          >
            {poll.themes.length === 0 && (
              <p className="pc-note">
                No answers yet. Add one below to get started.
              </p>
            )}
            {choices.map((opt) =>
              method === "score" ? scoreRow(opt) : tile(opt),
            )}
            {unsure && tile(unsure)}
          </div>

          {addAnswer}

          {saveError && (
            <p className="pc-error" role="alert">
              Your vote didn&apos;t save. Check your connection and{" "}
              {method === "single"
                ? "tap an answer again."
                : "tap Confirm again."}
            </p>
          )}
          {method !== "single" && (
            <button
              type="button"
              className="pc-lock"
              disabled={controlsDisabled || problem !== null}
              aria-describedby={`${ids}-why`}
              onClick={() =>
                void saveVote(pairsFromAnswer(method, answer, params))
              }
            >
              Confirm
            </button>
          )}
          <p id={`${ids}-why`} className="pc-status" aria-live="polite">
            {status}
          </p>
        </>
      )}
    </section>
  );
}
