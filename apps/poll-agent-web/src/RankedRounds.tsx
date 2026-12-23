import { useState } from "react";
import type { RankedRound, ResultOptionSummary } from "./api.js";
import { ResultBar } from "./ResultBar.js";

export interface RankedRoundsProps {
  /** At least one round. The last one is the final. */
  rounds: readonly RankedRound[];
  options: readonly ResultOptionSummary[];
  tagFor: (optionId: string) => string | null;
}

/** Ranked results, one counting round at a time, opening on the final round. */
export function RankedRounds({ rounds, options, tagFor }: RankedRoundsProps) {
  const last = rounds.length - 1;
  const [picked, setPicked] = useState<number | null>(null);
  // New votes can change how many rounds there are.
  const index = picked === null ? last : Math.min(picked, last);
  const { counts, eliminatedOptionId, winnerOptionId } = rounds[index]!;
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const labelOf = (id: string) =>
    options.find((o) => o.optionId === id)?.label ?? id;

  let note = "No votes are left to count.";
  if (eliminatedOptionId) {
    const fewest = counts[eliminatedOptionId];
    const tied = Object.values(counts).filter((n) => n === fewest).length > 1;
    const out = labelOf(eliminatedOptionId);
    note = fewest
      ? `${out} ${tied ? "tied for" : "has"} the fewest votes, so it is out. Those votes move to each voter's next choice.`
      : `${out} has no votes in this round, so it is out.`;
  } else if (winnerOptionId) {
    note =
      Object.keys(counts).length === 1
        ? `${labelOf(winnerOptionId)} is the last one left.`
        : `${labelOf(winnerOptionId)} has more than half.`;
  }

  return (
    <>
      {last > 0 && (
        <div className="pc-rounds" role="group" aria-label="Counting rounds">
          {rounds.map(({ round }, i) => (
            <button
              key={round}
              type="button"
              aria-pressed={i === index}
              onClick={() => setPicked(i)}
            >
              {i === last ? "Final" : `Round ${round}`}
            </button>
          ))}
        </div>
      )}
      <p className="pc-note" aria-live="polite">
        {note}
      </p>
      {options.map(({ optionId, label }, i) => {
        const count = counts[optionId];
        const pct = total > 0 ? Math.round(((count ?? 0) / total) * 100) : 0;
        const out = rounds.find((r) => r.eliminatedOptionId === optionId);
        return (
          <ResultBar
            key={optionId}
            label={label}
            tag={tagFor(optionId)}
            figure={
              count === undefined && out
                ? `Out in round ${out.round}`
                : `${pct}%`
            }
            pct={pct}
            index={i}
          />
        );
      })}
    </>
  );
}
