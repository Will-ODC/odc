import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { PollComment, PollSummary } from "./api.js";
import { scrollBehavior } from "./scrollBehavior.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const shortCommentDate = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
});
const fullCommentDate = new Intl.DateTimeFormat("en", {
  dateStyle: "full",
  timeStyle: "long",
});

function formatCommentAge(date: Date, now: number) {
  const age = now - date.getTime();
  if (age < -MINUTE || age >= 7 * DAY) return shortCommentDate.format(date);
  if (age < MINUTE) return "Just now";
  if (age < HOUR) return `${Math.floor(age / MINUTE)}m ago`;
  if (age < DAY) return `${Math.floor(age / HOUR)}h ago`;
  return `${Math.floor(age / DAY)}d ago`;
}

const COMMENT_PREVIEW_CHARACTERS = 240;
const COMMENT_PREVIEW_LINES = 4;

function getCommentPreview(content: string) {
  const lines = content.split(/\r\n?|\n/);
  const firstLines = lines.slice(0, COMMENT_PREVIEW_LINES).join("\n");
  const characters = Array.from(firstLines);
  if (characters.length <= COMMENT_PREVIEW_CHARACTERS) {
    return lines.length > COMMENT_PREVIEW_LINES ? firstLines.trimEnd() : null;
  }

  const excerpt = characters.slice(0, COMMENT_PREVIEW_CHARACTERS).join("");
  if (/\S/u.test(characters[COMMENT_PREVIEW_CHARACTERS] ?? "")) {
    const wholeWords = excerpt.replace(/\S+$/, "").trimEnd();
    if (wholeWords) return wholeWords;
  }
  return excerpt.trimEnd();
}

function CommentBody({ content }: { content: string }) {
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  const preview = getCommentPreview(content);
  const text = preview !== null && !expanded ? `${preview}…` : content;

  return (
    <p className="comment-body">
      <span id={bodyId}>{text}</span>
      {preview !== null && (
        <button
          type="button"
          className="comment-toggle"
          aria-controls={bodyId}
          aria-expanded={expanded}
          onClick={() => setExpanded((previous) => !previous)}
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      )}
    </p>
  );
}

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
  onDismissDraft?: (() => void) | undefined;
  onPostComment:
    | undefined
    | ((input: {
        content: string;
        optionId?: string | null;
        anonymous: boolean;
        authorLabel?: string;
      }) => Promise<{ ok: boolean; error?: string }>);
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
  onDismissDraft,
  onPostComment,
}: ConversationFeedProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // What a chat draft replaced, to bring back if it is dismissed.
  const beforeDraft = useRef<{ text: string; anonymous: boolean } | null>(null);
  const [text, setText] = useState("");
  const [anonymous, setAnonymous] = useState(false);
  const [authorLabel, setAuthorLabel] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), MINUTE);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (!draftFromAgent?.content) {
      beforeDraft.current = null;
      return;
    }
    beforeDraft.current ??= { text, anonymous };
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
    if (!onPostComment || clean.length < 3 || submitting) return;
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
    const date = c.createdAt ? new Date(c.createdAt) : null;
    const timestamp = date && Number.isFinite(date.getTime()) ? date : null;
    return (
      <li key={`comment-${c.id}`} className="comment-item">
        <div className="comment-meta">
          <div className="comment-byline">
            <span className="comment-author">{c.authorLabel}</span>
            {perspective && <span className="comment-tag">{perspective}</span>}
            {timestamp && (
              <time
                className="comment-time"
                dateTime={c.createdAt}
                title={fullCommentDate.format(timestamp)}
              >
                {formatCommentAge(timestamp, now)}
              </time>
            )}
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
        <CommentBody content={c.content} />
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
            {onPostComment
              ? "No comments yet — start the conversation."
              : "No comments yet."}
          </p>
        ) : null}
        {pollComments.length > 0 && (
          <ul className="comment-list" role="list">
            {pollComments.map(renderComment)}
          </ul>
        )}

        {onPostComment && (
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
            {draftFromAgent && (
              <div className="chat-note">
                <span>We filled this in from the chat.</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  aria-label="Dismiss the suggested comment"
                  disabled={submitting}
                  onClick={() => {
                    setText(beforeDraft.current?.text ?? "");
                    setAnonymous(beforeDraft.current?.anonymous ?? false);
                    setFeedback(null);
                    onDismissDraft?.();
                    inputRef.current?.focus();
                  }}
                >
                  Dismiss
                </button>
              </div>
            )}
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
        )}
      </div>
    </section>
  );
}
