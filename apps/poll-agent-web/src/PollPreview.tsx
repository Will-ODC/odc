import { useId, useState } from "react";
import type { VotingMethodName } from "./api.js";

interface PollPreviewProps {
  method: VotingMethodName;
  prompt: string;
  labels: string[];
}

export function PollPreview({ method, prompt, labels }: PollPreviewProps) {
  const groupName = useId();
  const resetKey = `${method}:${labels.length}`;
  const [prevResetKey, setPrevResetKey] = useState(resetKey);
  const [values, setValues] = useState<number[]>([]);
  const [order, setOrder] = useState<number[]>(() => labels.map((_, i) => i));
  const [unsure, setUnsure] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  // Reset only the trial ballot during render when format or choice count changes.
  if (resetKey !== prevResetKey) {
    setPrevResetKey(resetKey);
    setValues([]);
    setOrder(labels.map((_, i) => i));
    setUnsure(false);
    setAnnouncement("");
  }

  function move(from: number, to: number) {
    if (
      from === to ||
      from < 0 ||
      from >= order.length ||
      to < 0 ||
      to >= order.length
    ) {
      return;
    }
    const next = [...order];
    const [item] = next.splice(from, 1);
    if (item === undefined) return;
    next.splice(to, 0, item);
    setUnsure(false);
    setOrder(next);
    setAnnouncement(`${labels[item] ?? "Choice"} moved to position ${to + 1}`);
  }

  function choose(index: number, value: number) {
    if (value > 0) setUnsure(false);
    const next = method === "single" ? [] : [...values];
    next[index] = value;
    setValues(next);
  }

  function toggleUnsure(checked: boolean) {
    setValues([]);
    setUnsure(checked);
    setAnnouncement(checked ? "Selected Other / Unsure" : "");
  }

  return (
    <section aria-label="Trial ballot preview" className="create-preview">
      <div className="create-preview-head">
        <h3>Try your poll</h3>
        <span className="create-preview-note">
          Practice only. No votes are saved.
        </span>
      </div>
      <fieldset className="create-preview-fieldset">
        <legend className="create-preview-prompt">
          {prompt || "Your poll question"}
        </legend>
        {method === "ranked" ? (
          <div className="create-preview-list">
            <p className="create-hint">
              Drag answers or use the arrows to rank your favorites first.
            </p>
            {order.map((idx, pos) => {
              const text = labels[idx] || `Choice ${idx + 1}`;
              return (
                <div
                  key={idx}
                  className="create-choice-row"
                  draggable
                  onDragStart={(e) =>
                    e.dataTransfer.setData(
                      "application/x-poll-choice",
                      String(pos),
                    )
                  }
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const from = e.dataTransfer.getData(
                      "application/x-poll-choice",
                    );
                    const idxFrom = Number(from);
                    if (from !== "" && !Number.isNaN(idxFrom))
                      move(idxFrom, pos);
                  }}
                >
                  <span className="create-choice-label">
                    {unsure ? "" : `${pos + 1}. `}
                    {text}
                  </span>
                  <span className="create-rank-actions">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      aria-label={`Move ${text} up`}
                      disabled={pos === 0}
                      onClick={() => move(pos, pos - 1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      aria-label={`Move ${text} down`}
                      disabled={pos === order.length - 1}
                      onClick={() => move(pos, pos + 1)}
                    >
                      ↓
                    </button>
                  </span>
                </div>
              );
            })}
            <span className="sr-only" role="status" aria-live="polite">
              {announcement}
            </span>
          </div>
        ) : (
          <div className="create-preview-list">
            {labels.map((label, i) => {
              const text = label || `Choice ${i + 1}`;
              return (
                <label key={i} className="create-choice-row">
                  {method === "score" ? (
                    <>
                      <span className="create-choice-label">{text}</span>
                      <select
                        aria-label={`Rate ${text} from 1 to 5`}
                        value={values[i] ?? 0}
                        onChange={(e) => choose(i, Number(e.target.value))}
                      >
                        <option value={0}>Rate 1–5</option>
                        {[1, 2, 3, 4, 5].map((score) => (
                          <option key={score} value={score}>
                            {score}
                          </option>
                        ))}
                      </select>
                    </>
                  ) : (
                    <>
                      <input
                        type={method === "single" ? "radio" : "checkbox"}
                        name={groupName}
                        checked={Boolean(values[i])}
                        onChange={(e) => choose(i, e.target.checked ? 1 : 0)}
                      />
                      <span className="create-choice-label">{text}</span>
                    </>
                  )}
                </label>
              );
            })}
          </div>
        )}
        <label className="create-choice-row create-choice-unsure">
          <input
            type={method === "single" ? "radio" : "checkbox"}
            name={groupName}
            checked={unsure}
            onChange={(e) => toggleUnsure(e.target.checked)}
          />
          <span className="create-choice-label">Other / Unsure</span>
        </label>
      </fieldset>
    </section>
  );
}
