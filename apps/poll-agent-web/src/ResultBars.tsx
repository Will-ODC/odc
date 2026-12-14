import type { CSSProperties } from "react";
import type {
  MethodParams,
  PollResults,
  VotePair,
  VotingMethodName,
} from "./api.js";
import { UNSURE_ID, ordinal, scoreRange } from "./questionAnswer.js";

export interface ResultBarsProps {
  method: VotingMethodName;
  params: MethodParams | undefined;
  results: PollResults;
  /** The voter's own saved ballot, to highlight their picks. */
  ballot: readonly VotePair[];
}

/** Results bars that grow from zero, with the voter's own pick highlighted. */
export function ResultBars({
  method,
  params,
  results,
  ballot,
}: ResultBarsProps) {
  const [min, max] = scoreRange(params);
  const winnerId = results.methodResults?.winnerOptionId;
  const winner = results.counts.find((c) => c.optionId === winnerId)?.label;
  return (
    <div className="pc-results" role="region" aria-label="Poll results">
      {winner && <p className="pc-note">Winner so far: {winner}.</p>}
      {results.counts.map((item, i) => {
        const mine = ballot.find((p) => p.optionId === item.optionId);
        const scored = method === "score" && item.optionId !== UNSURE_ID;
        const rated = scored && item.count > 0 && item.average !== undefined;
        const pct = scored
          ? rated
            ? Math.round(((item.average! - min) / (max - min || 1)) * 100)
            : 0
          : results.totalVotes > 0
            ? Math.round((item.count / results.totalVotes) * 100)
            : 0;
        const tag = !mine
          ? null
          : method === "ranked" && item.optionId !== UNSURE_ID
            ? `your ${ordinal(mine.value)}`
            : scored
              ? `you gave ${mine.value}`
              : "your pick";
        const meta = scored
          ? rated
            ? `${item.average!.toFixed(1)} / ${max}`
            : "No ratings yet"
          : method === "score"
            ? `${item.count} not sure`
            : `${pct}%`;
        return (
          <div
            key={item.optionId}
            className={`pc-bar${mine ? " mine" : ""}`}
            style={{ "--i": i } as CSSProperties}
          >
            <span className="pc-bar-meta">
              <span className="pc-bar-label">
                {item.label}
                {tag && ` · ${tag}`}
              </span>
              <span className="pc-bar-value">{meta}</span>
            </span>
            {(method !== "score" || rated) && (
              <span className="pc-bar-track" aria-hidden="true">
                <span className="pc-bar-fill" style={{ width: `${pct}%` }} />
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
