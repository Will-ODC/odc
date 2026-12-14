import { useEffect, useId, useRef, useState } from "react";
import { AddAnswer, type AddOutcome } from "./AddAnswer.js";
import type {
  CardCopy,
  PollResults,
  PollSummary,
  PollTheme,
  VotePair,
  VotingMethodName,
} from "./api.js";
import { resultLine } from "./cardCopy.js";
import {
  EMPTY_ANSWER,
  UNSURE_ID,
  answerFromPairs,
  answerProblem,
  answerStatus,
  faceMouth,
  METHOD_LABEL,
  methodHint,
  ordinal,
  pairsFromAnswer,
  scoreRange,
  tapOption,
  tapScore,
  tapUnsureScore,
  type Answer,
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
  onClearDraft: () => void;
  onAddOption: (label: string, summary?: string) => Promise<AddOutcome>;
}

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
  onAddOption,
}: PollCardProps) {
  const method: VotingMethodName = poll.method ?? "single";
  const params = poll.methodParams;
  const [minScore, maxScore] = scoreRange(params);
  const maxSelections = params?.maxSelections;
  const ids = useId();
  const sectionRef = useRef<HTMLElement | null>(null);
  const [taps, setTaps] = useState<Answer | null>(null);
  const [editing, setEditing] = useState(startEditing);
  const [saveError, setSaveError] = useState(false);
  const [saving, setSaving] = useState(false);
  const saveInFlight = useRef(false);
  const [limitNote, setLimitNote] = useState<string | null>(null);
  const [focusNext, setFocusNext] = useState<string | null>(null);

  // A saved ballot can arrive late. Seed an untouched draft from it, but
  // keep any taps the voter has already made.
  const validIds = new Set(poll.themes.map((t) => t.optionId));
  const draft = (draftPairs ?? []).filter((p) => validIds.has(p.optionId));
  const hasDraft = draft.length > 0;
  const answer =
    taps ??
    answerFromPairs(
      method,
      hasDraft ? draft : (savedBallot ?? []),
      validIds,
      params,
    );

  useEffect(() => {
    setEditing(startEditing);
  }, [poll.id, startEditing]);

  useEffect(() => {
    if (hasDraft) setEditing(true);
    setSaveError(false);
    setLimitNote(null);
    setTaps(null);
  }, [poll.id, method, params, draftPairs, hasDraft, startEditing]);

  useEffect(() => {
    const el = sectionRef.current;
    if (focusRequest === 0 || !el) return;
    el.scrollIntoView?.({ block: "start" });
    el.focus();
  }, [focusRequest]);

  // Move focus after a render: "ticked" (first ticked answer) or an option id.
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
        : tiles.find((b) => b.dataset.option === focusNext);
    target?.focus();
    setFocusNext(null);
  }, [focusNext]);

  const ballot = savedBallot ?? [];
  const savedOptionId = ballot[0]?.optionId;
  const pendingSinglePick =
    method === "single" &&
    answer.picked.length > 0 &&
    answer.picked[0] !== savedOptionId;
  const showResults = ballot.length > 0 && !editing;
  const shownResults = results?.pollId === poll.id ? results : null;
  const choices = poll.themes.filter((t) => t.optionId !== UNSURE_ID);
  const unsure = poll.themes.find((t) => t.optionId === UNSURE_ID);
  const problem = method !== "single" ? answerProblem(method, answer) : null;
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
  const fromSuggestion =
    editing &&
    (draftPairs?.length ?? 0) > 0 &&
    (method !== "single" || draftPairs?.[0]?.optionId === answer.picked[0]);
  const hint = methodHint(method, params, poll.prompt);
  const hintId = pendingSinglePick ? `${ids}-why` : `${ids}-hint`;
  const describedBy = fromSuggestion ? `${hintId} ${ids}-note` : hintId;
  const controlsDisabled = busy || saving;
  const total = shownResults?.totalVotes ?? poll.totalVotes ?? 0;

  async function saveVote(pairs: VotePair[]) {
    if (controlsDisabled || saveInFlight.current) return;
    setSaveError(false);
    const singleOption = method === "single" ? pairs[0]?.optionId : undefined;
    if (singleOption !== undefined) {
      if (savedBallot?.[0]?.optionId === singleOption) {
        onClearDraft();
        setTaps(null);
        setEditing(false);
        sectionRef.current?.focus();
        return;
      }
      setTaps({ ...EMPTY_ANSWER, picked: [singleOption] });
    }
    setEditing(true);
    saveInFlight.current = true;
    setSaving(true);
    const outcome = await onSaveVote(pairs);
    saveInFlight.current = false;
    setSaving(false);
    if (outcome.ok) {
      setTaps(null);
      setEditing(false);
      sectionRef.current?.focus();
    } else {
      if (singleOption !== undefined) {
        setTaps(EMPTY_ANSWER);
        setFocusNext(singleOption);
      }
      setSaveError(true);
    }
  }

  function pickOption(optionId: string) {
    setEditing(true);
    setTaps((prev) => {
      const current = prev ?? answer;
      if (method === "score") return tapUnsureScore(current);
      return {
        ...current,
        picked: tapOption(method, current.picked, optionId, maxSelections),
      };
    });
  }

  function added(optionId: string) {
    if (method !== "score") pickOption(optionId);
    setFocusNext(optionId);
  }

  function tapTile(optionId: string) {
    if (method === "single") {
      void saveVote([{ optionId, value: 1 }]);
      return;
    }
    const sure = answer.picked.filter((id) => id !== UNSURE_ID);
    const atLimit =
      method === "approval" &&
      maxSelections !== undefined &&
      optionId !== UNSURE_ID &&
      !sure.includes(optionId) &&
      sure.length >= maxSelections;
    setLimitNote(
      atLimit
        ? `${maxSelections} of ${maxSelections} picked. Untick one to pick another.`
        : null,
    );
    pickOption(optionId);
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
    return (
      <div key={opt.optionId} className="pc-score-row">
        <b>{opt.label}</b>
        <div
          className="pc-score-scale"
          role="radiogroup"
          aria-label={`Rate ${opt.label}`}
        >
          {values.map((val) => (
            <button
              key={val}
              type="button"
              className="pc-face"
              role="radio"
              aria-checked={current === val}
              aria-label={`${val} out of ${maxScore}`}
              disabled={controlsDisabled}
              onClick={() => {
                setLimitNote(null);
                setEditing(true);
                setTaps((prev) => tapScore(prev ?? answer, opt.optionId, val));
              }}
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
          {showResults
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
              setEditing(true);
              setFocusNext("ticked");
            }}
          >
            Change my vote
          </button>
        </>
      ) : (
        <>
          {!pendingSinglePick && (
            <p id={`${ids}-hint`} className="pc-note">
              {hint}
            </p>
          )}
          {fromSuggestion && (
            <p id={`${ids}-note`} className="pc-note">
              We filled this in from the chat.
              {method !== "single" && " Change anything, then tap Confirm."}
            </p>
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

          <AddAnswer
            suggestion={suggestedOption}
            resetKey={poll.id}
            disabled={controlsDisabled}
            onAdd={onAddOption}
            onAdded={added}
          />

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
