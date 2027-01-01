import type { CSSProperties } from "react";

/** One answer's row: its label, a figure, and a bar when there is a share. */
export function ResultBar({
  label,
  tag,
  figure,
  pct,
  index,
}: {
  label: string;
  /** The voter's own pick in words, or null. */
  tag: string | null;
  figure: string;
  /** Bar length, or null for no bar. */
  pct: number | null;
  index: number;
}) {
  return (
    <div
      className={`pc-bar${tag ? " mine" : ""}`}
      style={{ "--i": index } as CSSProperties}
    >
      <span className="pc-bar-meta">
        <span className="pc-bar-label">
          {label}
          {tag && ` · ${tag}`}
        </span>
        <span className="pc-bar-value">{figure}</span>
      </span>
      {pct !== null && (
        <span className="pc-bar-track" aria-hidden="true">
          <span className="pc-bar-fill" style={{ width: `${pct}%` }} />
        </span>
      )}
    </div>
  );
}
