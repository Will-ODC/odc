import { useEffect, useRef, useState, type FormEvent } from "react";
import type { PollComment, PollSummary } from "./api.js";
import { scrollBehavior } from "./scrollBehavior.js";

export interface ConversationFeedProps {
  poll: PollSummary;
  comments: PollComment[];
  loading: boolean;
  error?: string | null | undefined;
  endorsedIds?: ReadonlySet<string> | undefined;
  endorsingIds?: ReadonlySet<string> | undefined;
  onRetry?: (() => void) | undefined;
  onEndorseComment?: ((commentId: string) => Promise<void> | void) | undefined;
  draftFromAgent?: { content: string; anonymous?: boolean } | null;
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
  loading,
  error,
  endorsedIds,
  endorsingIds,
  onRetry,
  onEndorseComment,
  draftFromAgent,
  onPostComment,
}: ConversationFeedProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  const [anonymous, setAnonymous] = useState(false);
  const [authorLabel, setAuthorLabel] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!draftFromAgent?.content) return;
    setText(draftFromAgent.content);
    if (draftFromAgent.anonymous !== undefined) {
      setAnonymous(draftFromAgent.anonymous);
    }
    setFeedback(null);
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.scrollIntoView?.({
      behavior: scrollBehavior(),
      block: "center",
    });
  }, [draftFromAgent]);

  const optionLabelById = new Map(
    poll.themes.map((theme) => [theme.optionId, theme.label]),
  );
  const pollComments = comments.filter((comment) => comment.pollId === poll.id);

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

  function renderComment(c: PollComment) {
    const perspective = c.optionId
      ? optionLabelById.get(c.optionId)
      : undefined;
    const endorsed = endorsedIds?.has(c.id) ?? false;
    const pendingEndorse = endorsingIds?.has(c.id) ?? false;
    return (
      <li key={`comment-${c.id}`} className="comment-item">
        <div className="comment-meta">
          <div className="comment-byline">
            <span className="comment-author">{c.authorLabel}</span>
            {perspective && <span className="comment-tag">{perspective}</span>}
          </div>
          {onEndorseComment ? (
            <button
              type="button"
              className={`comment-endorse-btn${endorsed ? " active" : ""}`}
              aria-pressed={endorsed}
              aria-label={`Upvote comment by ${c.authorLabel} (${c.endorsements})`}
              disabled={pendingEndorse}
              onClick={() => void onEndorseComment(c.id)}
            >
              <span aria-hidden="true">▲</span>
              <span>{c.endorsements}</span>
            </button>
          ) : (
            <span
              className="comment-endorse-count"
              aria-label={`${c.endorsements} upvotes`}
            >
              ▲ {c.endorsements}
            </span>
          )}
        </div>
        <p className="comment-body">{c.content}</p>
      </li>
    );
  }

  return (
    <section className="conversation-section" aria-label="Comments">
      <h2 className="conversation-title">
        Comments{!loading && !error && ` (${pollComments.length})`}
      </h2>
      <div>
        {loading ? (
          <p className="conversation-status" role="status">
            Loading comments…
          </p>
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
        ) : pollComments.length === 0 ? (
          <p className="conversation-status">
            No comments yet — start the conversation.
          </p>
        ) : null}
        {pollComments.length > 0 && (
          <ul className="comment-list" role="list">
            {pollComments.map(renderComment)}
          </ul>
        )}

        <form className="comment-form" onSubmit={(e) => void handleSubmit(e)}>
          <textarea
            ref={inputRef}
            className="comment-input"
            aria-label="Add your perspective"
            placeholder="Add your perspective…"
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
      </div>
    </section>
  );
}
