import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type {
  PollResults,
  PollSession,
  PollSummary,
  VotePair,
  VotingMethodName,
} from "./api.js";
import {
  EMPTY_ANSWER,
  UNSURE_ID,
  isUnsure,
  answerFromPairs,
  answerProblem,
  methodHint,
  pairsFromAnswer,
  scoreFace,
  tapOption,
  tapScore,
  tapUnsureScore,
  type Answer,
} from "./questionAnswer.js";

export type SaveOutcome = { ok: true } | { ok: false; error: string };

export interface QuestionCardProps {
  poll: PollSummary;
  session: PollSession | null;
  results: PollResults | null;
  /** Pairs suggested by the chat or the agent; the voter still taps Lock it in. */
  draftPairs: VotePair[] | null;
  /** A new answer suggested by the chat, pre-filled in the add row. */
  suggestedOption: { label: string; summary?: string } | null;
  /** Bump to scroll to the card and move focus to it. */
  focusRequest: number;
  busy: boolean;
  onLockIn: (pairs: VotePair[]) => Promise<SaveOutcome>;
  onAddOption: (
    label: string,
    summary?: string,
  ) => Promise<{ ok: true; optionId: string } | { ok: false; error: string }>;
}

export function QuestionCard({
  poll,
  session,
  results,
  draftPairs,
  suggestedOption,
  focusRequest,
  busy,
  onLockIn,
  onAddOption,
}: QuestionCardProps) {
  const method: VotingMethodName = poll.method ?? "single";
  const minScore = poll.methodParams?.minScore ?? 1;
  const maxScore = poll.methodParams?.maxScore ?? 5;
  const maxSelections = poll.methodParams?.maxSelections;
  const scoreValues = Array.from(
    { length: maxScore - minScore + 1 },
    (_, i) => minScore + i,
  );
  const ids = useId();
  const sectionRef = useRef<HTMLElement | null>(null);
  const themesRef = useRef(poll.themes);
  themesRef.current = poll.themes;

  const [answer, setAnswer] = useState<Answer>(EMPTY_ANSWER);
  const [editing, setEditing] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const [newNote, setNewNote] = useState("");
  const [addError, setAddError] = useState<string | null>(null);

  // Seed the taps from a suggestion, else from the saved ballot. Added options
  // update poll.themes; that must not wipe taps, so themes are read by ref.
  useEffect(() => {
    const validIds = new Set(themesRef.current.map((t) => t.optionId));
    const draft = (draftPairs ?? []).filter((p) => validIds.has(p.optionId));
    setEditing(draft.length > 0);
    setSaveError(null);
    setAnswer(
      answerFromPairs(
        method,
        draft.length > 0 ? draft : (session?.recordedBallot ?? []),
        validIds,
      ),
    );
  }, [poll.id, method, draftPairs, session?.recordedBallot]);

  useEffect(() => {
    if (!suggestedOption) return;
    setAddOpen(true);
    setNewLabel(suggestedOption.label);
    setNewNote(suggestedOption.summary ?? "");
  }, [suggestedOption]);

  useEffect(() => {
    if (focusRequest === 0) return;
    const el = sectionRef.current;
    if (!el) return;
    if (typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "start" });
    }
    el.focus();
  }, [focusRequest]);

  useEffect(() => {
    setAddOpen(false);
    setNewLabel("");
    setNewNote("");
    setAddError(null);
  }, [poll.id]);

  const showResults =
    session?.state === "recorded" && results !== null && !editing;
  const problem = session
    ? answerProblem(method, answer)
    : "Getting the question ready…";
  const fromSuggestion = editing && (draftPairs?.length ?? 0) > 0;

  async function lockIn() {
    if (problem || busy) return;
    setSaveError(null);
    setSaving(true);
    const outcome = await onLockIn(
      pairsFromAnswer(method, answer, poll.methodParams),
    );
    setSaving(false);
    if (outcome.ok) {
      setEditing(false);
      sectionRef.current?.focus();
    } else {
      setSaveError(outcome.error);
    }
  }

  async function addAnswer(event: FormEvent) {
    event.preventDefault();
    const label = newLabel.trim();
    if (label.length < 2 || busy) return;
    setAddError(null);
    const res = await onAddOption(label, newNote.trim() || undefined);
    if (!res.ok) {
      setAddError(res.error);
      return;
    }
    setAddOpen(false);
    setNewLabel("");
    setNewNote("");
    if (method !== "score") {
      setAnswer((prev) => ({
        ...prev,
        picked: tapOption(method, prev.picked, res.optionId, maxSelections),
      }));
    }
  }

  const controlsDisabled = busy || !session;
  const choices = poll.themes.filter((t) => t.optionId !== UNSURE_ID);
  const unsure = poll.themes.find((t) => t.optionId === UNSURE_ID);

  return (
    <section
      ref={sectionRef}
      className="vote-panel"
      aria-labelledby={`${ids}-q`}
      tabIndex={-1}
    >
      <p className="card-eyebrow">
        {showResults ? "Your answer is in" : "Question"}
      </p>
      <h2 id={`${ids}-q`} className="question-prompt">
        {poll.prompt}
      </h2>

      {showResults ? (
        <div
          className="results-card"
          role="region"
          aria-label="Live poll results"
        >
          <p className="card-eyebrow">
            {results.totalVotes} {results.totalVotes === 1 ? "vote" : "votes"}
            {results.methodResults?.winnerOptionId && (
              <span className="your-vote-tag">
                Winner:{" "}
                {results.counts.find(
                  (c) => c.optionId === results.methodResults?.winnerOptionId,
                )?.label ?? results.methodResults.winnerOptionId}
              </span>
            )}
          </p>
          {results.counts.map((item) => {
            const pct =
              method === "score"
                ? Math.round(((item.average ?? 0) / maxScore) * 100)
                : results.totalVotes > 0
                  ? Math.round((item.count / results.totalVotes) * 100)
                  : 0;
            const isYourVote =
              method !== "score" &&
              (session.recordedBallot?.some(
                (p) => p.optionId === item.optionId,
              ) ??
                session.recordedOptionId === item.optionId);
            return (
              <div key={item.optionId} className="result-row">
                <span className="result-meta">
                  <span>
                    {item.label}
                    {isYourVote && (
                      <span className="your-vote-tag">Your vote</span>
                    )}
                  </span>
                  <span className="result-meta-right">
                    {method === "score"
                      ? `${(item.average ?? 0).toFixed(1)} / ${maxScore}`
                      : `${item.count} (${pct}%)`}
                  </span>
                </span>
                <span className="result-bar-track">
                  <span
                    className="result-bar-fill"
                    style={{ width: `${pct}%` }}
                  />
                </span>
              </div>
            );
          })}
          <div className="card-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => setEditing(true)}
            >
              Change my answer
            </button>
          </div>
        </div>
      ) : (
        <>
          <p id={`${ids}-hint`} className="card-summary question-hint">
            {methodHint(method, poll.methodParams)}
          </p>
          {fromSuggestion && (
            <p className="question-note">
              We filled this in from the chat. Change anything, then tap Lock it
              in.
            </p>
          )}
          <div
            className="ballot-list"
            role="group"
            aria-labelledby={`${ids}-q`}
            aria-describedby={`${ids}-hint`}
          >
            {poll.themes.length === 0 && (
              <p className="card-summary">
                No answers yet. Add one below to get started.
              </p>
            )}
            {choices.map((opt) => {
              if (method === "score") {
                const current = answer.scores[opt.optionId];
                return (
                  <div key={opt.optionId} className="score-row">
                    <span className="score-label">{opt.label}</span>
                    <div
                      className="score-scale"
                      role="group"
                      aria-label={`Rate ${opt.label}`}
                    >
                      {scoreValues.map((val) => (
                        <button
                          key={val}
                          type="button"
                          className={`score-btn${current === val ? " selected" : ""}`}
                          aria-pressed={current === val}
                          aria-label={`${val} out of ${maxScore}`}
                          disabled={controlsDisabled}
                          onClick={() =>
                            setAnswer((prev) =>
                              tapScore(prev, opt.optionId, val),
                            )
                          }
                        >
                          <span className="score-face" aria-hidden="true">
                            {scoreFace(val, minScore, maxScore)}
                          </span>
                          <span aria-hidden="true">{val}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                );
              }
              const rankIdx = answer.picked.indexOf(opt.optionId);
              const picked = rankIdx >= 0;
              return (
                <button
                  key={opt.optionId}
                  type="button"
                  className={`ballot-option${picked ? " selected" : ""}`}
                  aria-pressed={picked}
                  disabled={controlsDisabled}
                  onClick={() =>
                    setAnswer((prev) => ({
                      ...prev,
                      picked: tapOption(
                        method,
                        prev.picked,
                        opt.optionId,
                        maxSelections,
                      ),
                    }))
                  }
                >
                  <span>{opt.label}</span>
                  {picked && (
                    <span className="ballot-badge">
                      {method === "ranked" ? (
                        `#${rankIdx + 1}`
                      ) : (
                        <span aria-hidden="true">✓</span>
                      )}
                    </span>
                  )}
                </button>
              );
            })}
            {unsure && (
              <button
                type="button"
                className={`ballot-option ballot-unsure${isUnsure(answer) ? " selected" : ""}`}
                aria-pressed={isUnsure(answer)}
                disabled={controlsDisabled}
                onClick={() =>
                  setAnswer((prev) =>
                    method === "score"
                      ? tapUnsureScore(prev)
                      : {
                          ...prev,
                          picked: tapOption(method, prev.picked, UNSURE_ID),
                        },
                  )
                }
              >
                <span>{unsure.label}</span>
                {isUnsure(answer) && (
                  <span className="ballot-badge" aria-hidden="true">
                    ✓
                  </span>
                )}
              </button>
            )}
          </div>

          <div>
            {addOpen ? (
              <form
                className="add-option-form"
                onSubmit={(e) => void addAnswer(e)}
              >
                <input
                  type="text"
                  className="add-option-input"
                  aria-label="New answer"
                  placeholder="Your answer (2–80 letters)"
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  maxLength={80}
                  required
                />
                <input
                  type="text"
                  className="add-option-input"
                  aria-label="Short note (optional)"
                  placeholder="Short note (optional)"
                  value={newNote}
                  onChange={(e) => setNewNote(e.target.value)}
                  maxLength={200}
                />
                {addError && (
                  <p className="question-error" role="alert">
                    Not added: {addError}
                  </p>
                )}
                <div className="add-option-actions">
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={controlsDisabled || newLabel.trim().length < 2}
                  >
                    Add
                  </button>
                  <button
                    type="button"
                    className="ghost-btn btn-sm"
                    onClick={() => {
                      setAddOpen(false);
                      setAddError(null);
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <button
                type="button"
                className="add-option-trigger"
                disabled={controlsDisabled}
                onClick={() => setAddOpen(true)}
              >
                + Add an answer
              </button>
            )}
          </div>

          {saveError && (
            <p className="question-error" role="alert">
              Not saved: {saveError.replace(/\.$/, "")}. Your taps are still
              here. Tap Lock it in to try again.
            </p>
          )}
          <button
            type="button"
            className="btn btn-primary ballot-submit"
            disabled={controlsDisabled || problem !== null}
            aria-describedby={problem ? `${ids}-why` : undefined}
            onClick={() => void lockIn()}
          >
            {saving ? "Saving…" : "Lock it in"}
          </button>
          {problem && (
            <p id={`${ids}-why`} className="question-reason">
              {problem}
            </p>
          )}
        </>
      )}
    </section>
  );
}
