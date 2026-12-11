import { useEffect, useState, type FormEvent } from "react";
import type { CommentSort, PollComment, PollSummary } from "./api.js";

const DEFAULT_FRAMING =
  "Goal: collective action — we can agree to disagree and try multiple ideas in parallel, not either/or.";

export interface ConversationFeedProps {
  poll: PollSummary;
  comments: PollComment[];
  sort: CommentSort;
  framing?: string | undefined;
  loading: boolean;
  error?: string | null | undefined;
  onRetry?: (() => void) | undefined;
  draftFromAgent?: { content: string; anonymous?: boolean } | null;
  onChangeSort: (sort: CommentSort) => void;
  onPostComment: (input: {
    content: string;
    optionId?: string | null;
    anonymous: boolean;
    authorLabel?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
}

export function ConversationFeed({
  poll,
  comments,
  sort,
  framing,
  loading,
  error,
  onRetry,
  draftFromAgent,
  onChangeSort,
  onPostComment,
}: ConversationFeedProps) {
  const [text, setText] = useState("");
  const [anonymous, setAnonymous] = useState(false);
  const [authorLabel, setAuthorLabel] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    setText("");
    setFeedback(null);
  }, [poll.id]);

  useEffect(() => {
    if (draftFromAgent?.content) {
      setText(draftFromAgent.content);
      if (draftFromAgent.anonymous !== undefined) {
        setAnonymous(draftFromAgent.anonymous);
      }
      setFeedback(null);
    }
  }, [draftFromAgent]);

  const optionLabelById = new Map(
    poll.themes.map((t) => [t.optionId, t.label]),
  );

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const clean = text.trim();
    if (clean.length < 3 || submitting) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await onPostComment({
        content: clean,
        anonymous,
        ...(!anonymous && authorLabel.trim()
          ? { authorLabel: authorLabel.trim() }
          : {}),
      });
      if (res.ok) {
        setText("");
      } else {
        setFeedback(res.error ?? "Could not post comment.");
      }
    } catch (err) {
      setFeedback(
        err instanceof Error ? err.message : "Could not post comment.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      className="conversation-section"
      aria-label="Community conversation"
    >
      <p className="framing-note">{framing || DEFAULT_FRAMING}</p>

      <div className="conversation-head">
        <span className="card-eyebrow">Conversation</span>
        <div
          className="sort-group"
          role="group"
          aria-label="Order conversation"
        >
          {(["balanced", "trending", "random"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              className={`sort-pill${sort === mode ? " active" : ""}`}
              aria-pressed={sort === mode}
              onClick={() => onChangeSort(mode)}
            >
              {mode === "balanced"
                ? "Balanced"
                : mode === "trending"
                  ? "Trending"
                  : "Random"}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <p className="card-summary">Loading conversation…</p>
      ) : error ? (
        <div className="error-banner" role="alert">
          <span>{error}</span>
          {onRetry && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onRetry}
            >
              Retry
            </button>
          )}
        </div>
      ) : comments.length === 0 ? (
        <p className="card-summary">
          No perspectives shared yet — start the conversation below.
        </p>
      ) : (
        <ul className="comment-list">
          {comments.map((c) => {
            const perspective = c.optionId
              ? optionLabelById.get(c.optionId)
              : undefined;
            return (
              <li key={c.id} className="comment-item">
                <div className="comment-meta">
                  <span className="comment-author">{c.authorLabel}</span>
                  {perspective && (
                    <span className="comment-tag">{perspective}</span>
                  )}
                </div>
                <p className="comment-body">{c.content}</p>
              </li>
            );
          })}
        </ul>
      )}

      <form className="comment-form" onSubmit={(e) => void handleSubmit(e)}>
        <textarea
          className="comment-input"
          aria-label="Add your perspective"
          placeholder="Add your perspective (screened for abuse/harm before posting)…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={600}
          rows={2}
          disabled={submitting}
        />
        {feedback && (
          <p className="comment-error" role="alert">
            {feedback}
          </p>
        )}
        <div className="comment-controls">
          <label className="anon-toggle">
            <input
              type="checkbox"
              checked={anonymous}
              onChange={(e) => setAnonymous(e.target.checked)}
              disabled={submitting}
            />
            <span>Post anonymously</span>
          </label>
          {!anonymous && (
            <input
              type="text"
              className="author-input"
              aria-label="Display name (optional)"
              placeholder="Name (optional)"
              value={authorLabel}
              onChange={(e) => setAuthorLabel(e.target.value)}
              maxLength={40}
              disabled={submitting}
            />
          )}
          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting || text.trim().length < 3}
          >
            {submitting ? "Posting…" : "Post"}
          </button>
        </div>
      </form>
    </section>
  );
}
