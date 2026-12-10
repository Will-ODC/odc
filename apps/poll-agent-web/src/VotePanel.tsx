import { useEffect, useState } from "react";
import type {
  PollResults,
  PollSession,
  PollSummary,
  VotePair,
  VotingMethodName,
} from "./api.js";

const METHOD_LABEL: Record<VotingMethodName, string> = {
  single: "Pick one",
  approval: "Pick any",
  ranked: "Rank choices",
  score: "Rate 1–5",
};

export interface VotePanelProps {
  poll: PollSummary;
  session: PollSession | null;
  results: PollResults | null;
  draftPairs?: VotePair[] | null;
  busy: boolean;
  onSelectSingle: (optionId: string) => Promise<unknown>;
  onConfirmProposal: (action: "confirm" | "revise") => Promise<unknown>;
  onSubmitBallot: (pairs: VotePair[]) => Promise<boolean>;
}

export function VotePanel({
  poll,
  session,
  results,
  draftPairs,
  busy,
  onSelectSingle,
  onConfirmProposal,
  onSubmitBallot,
}: VotePanelProps) {
  const method: VotingMethodName = poll.method ?? "single";
  const minScore = poll.methodParams?.minScore ?? 1;
  const maxScore = poll.methodParams?.maxScore ?? 5;
  const maxSelections = poll.methodParams?.maxSelections;
  const scoreValues = Array.from(
    { length: maxScore - minScore + 1 },
    (_, i) => minScore + i,
  );
  const controlsDisabled = busy || !session;

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [scores, setScores] = useState<Record<string, number>>({});
  const [editing, setEditing] = useState(false);

  // Sync local draft state when switching polls or receiving an agent-proposed ballot.
  useEffect(() => {
    const validIds = new Set(poll.themes.map((t) => t.optionId));
    const filteredDraft = (draftPairs ?? []).filter((p) =>
      validIds.has(p.optionId),
    );
    const hasDraft = filteredDraft.length > 0;
    setEditing(hasDraft);
    const seed = hasDraft
      ? filteredDraft
      : (session?.recordedBallot ?? []).filter((p) => validIds.has(p.optionId));
    if (seed.length === 0) {
      setSelectedIds([]);
      setScores({});
      return;
    }
    if (method === "score") {
      const next: Record<string, number> = {};
      for (const p of seed) next[p.optionId] = p.value;
      setScores(next);
      setSelectedIds([]);
    } else if (method === "ranked") {
      setSelectedIds(
        [...seed].sort((a, b) => a.value - b.value).map((p) => p.optionId),
      );
      setScores({});
    } else {
      setSelectedIds(seed.map((p) => p.optionId));
      setScores({});
    }
  }, [poll.id, poll.themes, method, draftPairs, session?.recordedBallot]);

  const showResults = session?.state === "recorded" && results && !editing;
  const showConfirm =
    session?.state === "confirming" && session.proposal && method === "single";

  function toggleOption(optionId: string) {
    setSelectedIds((prev) => {
      if (prev.includes(optionId)) {
        return prev.filter((id) => id !== optionId);
      }
      if (maxSelections !== undefined && prev.length >= maxSelections) {
        return prev;
      }
      return [...prev, optionId];
    });
  }

  async function handleCastMulti() {
    let pairs: VotePair[] = [];
    if (method === "approval") {
      pairs = selectedIds.map((optionId) => ({ optionId, value: 1 }));
    } else if (method === "ranked") {
      pairs = selectedIds.map((optionId, idx) => ({
        optionId,
        value: idx + 1,
      }));
    } else if (method === "score") {
      pairs = Object.entries(scores).map(([optionId, value]) => ({
        optionId,
        value,
      }));
    }
    if (pairs.length === 0) return;
    const ok = await onSubmitBallot(pairs);
    if (ok) setEditing(false);
  }

  const canSubmitMulti =
    method === "score"
      ? Object.keys(scores).length > 0
      : selectedIds.length > 0;

  const methodBadge =
    method === "score"
      ? `Rate ${minScore}–${maxScore}`
      : maxSelections !== undefined &&
          (method === "approval" || method === "ranked")
        ? `${METHOD_LABEL[method]} (up to ${maxSelections})`
        : METHOD_LABEL[method];

  return (
    <aside className="vote-panel" aria-label="Vote and live results">
      <div className="vote-panel-head">
        <span className="card-eyebrow">{showResults ? "Results" : "Vote"}</span>
        <span className="method-tag">{methodBadge}</span>
      </div>

      {showConfirm && session.proposal && (
        <div
          className="confirm-card"
          role="region"
          aria-label="Confirm your categorized vote"
        >
          <p className="card-eyebrow">
            {session.proposal.isNewOption
              ? "New option · Confirm"
              : "Confirm your vote"}
          </p>
          <p className="card-choice">{session.proposal.optionLabel}</p>
          <p className="card-summary">{session.proposal.summary}</p>
          <div className="card-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void onConfirmProposal("confirm")}
              disabled={busy}
            >
              {session.proposal.isNewOption ? "Add & confirm" : "Confirm vote"}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void onConfirmProposal("revise")}
              disabled={busy}
            >
              Edit
            </button>
          </div>
        </div>
      )}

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
              method === "single" && session.recordedOptionId === item.optionId;
            const metaText =
              method === "score"
                ? `${(item.average ?? 0).toFixed(1)} / ${maxScore}`
                : `${item.count} (${pct}%)`;
            const content = (
              <>
                <span className="result-meta">
                  <span>
                    {item.label}
                    {isYourVote && (
                      <span className="your-vote-tag">Your vote</span>
                    )}
                  </span>
                  <span className="result-meta-right">{metaText}</span>
                </span>
                <span className="result-bar-track">
                  <span
                    className="result-bar-fill"
                    style={{ width: `${pct}%` }}
                  />
                </span>
              </>
            );
            return method === "single" && !isYourVote ? (
              <button
                key={item.optionId}
                type="button"
                className="result-row result-row-selectable"
                disabled={busy}
                aria-label={`Switch vote to ${item.label}, ${item.count} ${item.count === 1 ? "vote" : "votes"} (${pct}%)`}
                onClick={() => void onSelectSingle(item.optionId)}
              >
                {content}
              </button>
            ) : (
              <div key={item.optionId} className="result-row">
                {content}
              </div>
            );
          })}
          {method !== "single" && (
            <div className="card-actions">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => setEditing(true)}
              >
                Change vote
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="ballot-list">
          {poll.themes.length === 0 ? (
            <p className="card-summary">
              No options yet. Suggest one in chat or from the sidebar.
            </p>
          ) : (
            poll.themes.map((opt) => {
              if (method === "single") {
                return (
                  <button
                    key={opt.optionId}
                    type="button"
                    className="ballot-option"
                    disabled={controlsDisabled}
                    onClick={() => void onSelectSingle(opt.optionId)}
                  >
                    <span>{opt.label}</span>
                  </button>
                );
              }
              if (method === "approval" || method === "ranked") {
                const rankIdx = selectedIds.indexOf(opt.optionId);
                const checked = rankIdx >= 0;
                return (
                  <button
                    key={opt.optionId}
                    type="button"
                    className={`ballot-option${checked ? " selected" : ""}`}
                    aria-pressed={checked}
                    disabled={controlsDisabled}
                    onClick={() => toggleOption(opt.optionId)}
                  >
                    <span>{opt.label}</span>
                    {checked && (
                      <span
                        className="ballot-badge"
                        aria-hidden={method === "approval" ? "true" : undefined}
                      >
                        {method === "ranked" ? `#${rankIdx + 1}` : "✓"}
                      </span>
                    )}
                  </button>
                );
              }
              const currentScore = scores[opt.optionId];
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
                        className={`score-btn${currentScore === val ? " selected" : ""}`}
                        aria-pressed={currentScore === val}
                        disabled={controlsDisabled}
                        onClick={() =>
                          setScores((prev) => ({
                            ...prev,
                            [opt.optionId]: val,
                          }))
                        }
                      >
                        {val}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })
          )}
          {method !== "single" && poll.themes.length > 0 && (
            <button
              type="button"
              className="btn btn-primary ballot-submit"
              disabled={controlsDisabled || !canSubmitMulti}
              onClick={() => void handleCastMulti()}
            >
              Cast vote
            </button>
          )}
        </div>
      )}
    </aside>
  );
}
