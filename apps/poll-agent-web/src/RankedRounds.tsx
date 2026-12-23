import { useState } from "react";
import type { RankedRound, ResultOptionSummary } from "./api.js";
import { ResultBar } from "./ResultBar.js";

export interface RankedRoundsProps {
  /** At least one round. The last one is the final. */
  rounds: readonly RankedRound[];
  options: readonly ResultOptionSummary[];
  /** Everyone who voted, including votes that have left the count. */
  totalVotes: number;
  tagFor: (optionId: string) => string | null;
}

const votesIn = (round: RankedRound) =>
  Object.values(round.counts).reduce((sum, n) => sum + n, 0);
const votes = (n: number) => `${n} ${n === 1 ? "vote" : "votes"}`;

/** Where an eliminated answer's votes went, judged by the next round's total. */
function movedNote(out: number, left: number): string {
  if (left <= 0) {
    return out === 1
      ? "That vote moves to the voter's next choice."
      : `Those ${out} votes move to the voters' next choices.`;
  }
  if (left >= out) {
    return out === 1
      ? "That vote has no next choice, so it leaves the count."
      : `Those ${out} votes have no next choice, so they leave the count.`;
  }
  const moved = out - left;
  return `${votes(moved)} ${moved === 1 ? "moves" : "move"} to a next choice and ${left} ${left === 1 ? "leaves" : "leave"} the count.`;
}

function roundNote(
  round: RankedRound,
  next: RankedRound | undefined,
  labelOf: (optionId: string) => string,
): string {
  const { counts, eliminatedOptionId, winnerOptionId } = round;
  if (eliminatedOptionId) {
    const out = labelOf(eliminatedOptionId);
    const fewest = counts[eliminatedOptionId] ?? 0;
    const tied = Object.values(counts).filter((n) => n === fewest).length > 1;
    const why = `${fewest === 0 ? "has no" : tied ? "tied for the fewest" : "has the fewest"} votes`;
    // The server drops the last of the tied answers.
    const goes = tied ? "and the one listed last goes out" : "so it is out";
    const left = votesIn(round) - (next ? votesIn(next) : 0);
    return `${out} ${why}, ${goes}.${fewest === 0 ? "" : ` ${movedNote(fewest, left)}`}`;
  }
  if (!winnerOptionId) return "No votes are left to count.";
  const winner = labelOf(winnerOptionId);
  return Object.keys(counts).length === 1
    ? `${winner} is the last one left.`
    : `${winner} has more than half of the votes still counting.`;
}

/** Ranked results, one counting round at a time, opening on the final round. */
export function RankedRounds({
  rounds,
  options,
  totalVotes,
  tagFor,
}: RankedRoundsProps) {
  const last = rounds.length - 1;
  // null follows the final round, since new votes can change how many there are.
  const [picked, setPicked] = useState<number | null>(null);
  const index = Math.min(picked ?? last, last);
  const round = rounds[index]!;
  const total = votesIn(round);
  const labelOf = (id: string) =>
    options.find((o) => o.optionId === id)?.label ?? id;

  return (
    <>
      {last > 0 && (
        <div className="pc-rounds" role="group" aria-label="Counting rounds">
          {rounds.map(({ round: number }, i) => (
            <button
              key={number}
              type="button"
              aria-pressed={i === index}
              onClick={() => setPicked(i === last ? null : i)}
            >
              {i === last ? "Final" : `Round ${number}`}
            </button>
          ))}
        </div>
      )}
      <p className="pc-note" aria-live="polite">
        {roundNote(round, rounds[index + 1], labelOf)}
      </p>
      <p className="pc-note">
        {total} of {votes(totalVotes)} still counting.
      </p>
      {options.map(({ optionId, label }, i) => {
        const count = round.counts[optionId];
        const out = rounds.find((r) => r.eliminatedOptionId === optionId);
        const pct = total > 0 ? Math.round(((count ?? 0) / total) * 100) : 0;
        return (
          <ResultBar
            key={optionId}
            label={label}
            tag={tagFor(optionId)}
            figure={
              count === undefined && out
                ? `Out in round ${out.round}`
                : `${votes(count ?? 0)} · ${pct}%`
            }
            pct={pct}
            index={i}
          />
        );
      })}
    </>
  );
}
