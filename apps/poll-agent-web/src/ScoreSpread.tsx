import type { ResultOptionSummary } from "./api.js";

export interface ScoreSpreadProps {
  item: ResultOptionSummary;
  /** Lowest and highest score of the poll. */
  range: readonly [number, number];
  /** The voter's own score. */
  mine: number | undefined;
}

/** One rated answer: its average, and how many people gave each score. */
export function ScoreSpread({ item, range, mine }: ScoreSpreadProps) {
  const [min, max] = range;
  const rated = item.count > 0 && item.average !== undefined;
  const columns = Array.from({ length: max - min + 1 }, (_, i) => ({
    score: min + i,
    people: item.distribution?.[min + i] ?? 0,
  }));
  const most = Math.max(1, ...columns.map((c) => c.people));
  return (
    <div className={`pc-bar${mine === undefined ? "" : " mine"}`}>
      <span className="pc-bar-meta">
        <span className="pc-bar-label">
          {item.label}
          {mine !== undefined && ` · you gave ${mine}`}
        </span>
        <span className="pc-bar-value">
          {rated ? `${item.average!.toFixed(1)} / ${max}` : "No ratings yet"}
        </span>
      </span>
      {rated && (
        <div
          className="pc-spread"
          role="img"
          aria-label={`${item.label}, people per score. ${columns
            .map((c) => `${c.score}: ${c.people}`)
            .join(", ")}.`}
        >
          {columns.map(({ score, people }) => (
            <span
              key={score}
              className={`pc-spread-col${score === mine ? " mine" : ""}`}
            >
              <span>{people}</span>
              <span className="pc-spread-well">
                <span
                  className="pc-spread-bar"
                  style={{ height: `${Math.round((people / most) * 100)}%` }}
                />
              </span>
              <span>{score}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
