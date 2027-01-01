import type {
  MethodParams,
  PollResults,
  VotePair,
  VotingMethodName,
} from "./api.js";
import { UNSURE_ID, ordinal, scoreRange } from "./questionAnswer.js";
import { RankedRounds } from "./RankedRounds.js";
import { ResultBar } from "./ResultBar.js";
import { ScoreSpread } from "./ScoreSpread.js";

export interface ResultBarsProps {
  method: VotingMethodName;
  params: MethodParams | undefined;
  results: PollResults;
  /** The voter's own saved ballot, to highlight their picks. */
  ballot: readonly VotePair[];
}

/** Results that grow from zero, with the voter's own pick highlighted. */
export function ResultBars({
  method,
  params,
  results,
  ballot,
}: ResultBarsProps) {
  const winnerId = results.methodResults?.winnerOptionId;
  const winner = results.counts.find((c) => c.optionId === winnerId)?.label;
  const rounds = results.methodResults?.rounds ?? [];
  const tagFor = (optionId: string) => {
    const mine = ballot.find((p) => p.optionId === optionId);
    if (!mine) return null;
    return method === "ranked" && optionId !== UNSURE_ID
      ? `your ${ordinal(mine.value)}`
      : "your pick";
  };
  return (
    <div className="pc-results" role="region" aria-label="Poll results">
      {winner && <p className="pc-note">Winner so far: {winner}.</p>}
      {method === "ranked" && rounds.length > 0 ? (
        <RankedRounds
          rounds={rounds}
          options={results.counts}
          totalVotes={results.totalVotes}
          tagFor={tagFor}
        />
      ) : (
        results.counts.map((item, i) => {
          if (method === "score" && item.optionId !== UNSURE_ID) {
            return (
              <ScoreSpread
                key={item.optionId}
                item={item}
                range={scoreRange(params)}
                mine={ballot.find((p) => p.optionId === item.optionId)?.value}
              />
            );
          }
          const pct =
            results.totalVotes > 0
              ? Math.round((item.count / results.totalVotes) * 100)
              : 0;
          return (
            <ResultBar
              key={item.optionId}
              label={item.label}
              tag={tagFor(item.optionId)}
              figure={method === "score" ? `${item.count} not sure` : `${pct}%`}
              pct={method === "score" ? null : pct}
              index={i}
            />
          );
        })
      )}
    </div>
  );
}
