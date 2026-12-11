import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { CommentSort, PollComment, PollSummary } from "./api.js";
import { getArticlesForPoll, type FeedArticle } from "./feedArticles.js";

const DEFAULT_FRAMING =
  "Goal: collective action — we can agree to disagree and try multiple ideas in parallel, not either/or.";

export type FeedFilter = "all" | "polls" | "comments" | "articles";

type InterleavedItem =
  | { kind: "comment"; comment: PollComment }
  | { kind: "article"; article: FeedArticle }
  | { kind: "poll"; poll: PollSummary };

export interface ConversationFeedProps {
  poll: PollSummary;
  polls?: PollSummary[] | undefined;
  comments: PollComment[];
  sort: CommentSort;
  framing?: string | undefined;
  loading: boolean;
  error?: string | null | undefined;
  onRetry?: (() => void) | undefined;
  onSelectPoll?: ((pollId: string) => void) | undefined;
  onOpenVote?: (() => void) | undefined;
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
  polls = [],
  comments,
  sort,
  framing,
  loading,
  error,
  onRetry,
  onSelectPoll,
  onOpenVote,
  draftFromAgent,
  onChangeSort,
  onPostComment,
}: ConversationFeedProps) {
  const [filter, setFilter] = useState<FeedFilter>("all");
  const [expandedArticleId, setExpandedArticleId] = useState<string | null>(
    null,
  );
  const [text, setText] = useState("");
  const [anonymous, setAnonymous] = useState(false);
  const [authorLabel, setAuthorLabel] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    setText("");
    setFeedback(null);
    setExpandedArticleId(null);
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

  const optionLabelById = useMemo(
    () => new Map(poll.themes.map((t) => [t.optionId, t.label])),
    [poll.themes],
  );

  const articles = useMemo(() => getArticlesForPoll(poll.id), [poll.id]);

  const otherPolls = useMemo(
    () => polls.filter((p) => p.id !== poll.id),
    [polls, poll.id],
  );

  const interleaved = useMemo<InterleavedItem[]>(() => {
    const out: InterleavedItem[] = [];
    const maxLen = Math.max(
      comments.length,
      articles.length,
      otherPolls.length,
    );
    for (let i = 0; i < maxLen; i += 1) {
      const c = comments[i];
      if (c) out.push({ kind: "comment", comment: c });
      // Interleave one article after the first comment (and every 2 comments)
      if (i % 2 === 0) {
        const a = articles[Math.floor(i / 2)];
        if (a) out.push({ kind: "article", article: a });
      }
      // Interleave another poll after the second comment (and every 2 comments)
      if (i % 2 === 1) {
        const p = otherPolls[Math.floor(i / 2)];
        if (p) out.push({ kind: "poll", poll: p });
      }
    }
    // If there are very few comments, still surface at least one article and one poll
    if (comments.length <= 1 && otherPolls[0]) {
      const firstOther = otherPolls[0];
      if (!out.some((x) => x.kind === "poll" && x.poll.id === firstOther.id)) {
        out.push({ kind: "poll", poll: firstOther });
      }
    }
    return out;
  }, [comments, articles, otherPolls]);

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

  function renderActivePollCard() {
    return (
      <article className="feed-card feed-poll-card active">
        <div className="feed-card-meta">
          <span className="feed-type-badge badge-poll">Active poll</span>
          <span className="feed-meta-muted">
            {poll.totalVotes} {poll.totalVotes === 1 ? "vote" : "votes"}
          </span>
        </div>
        <p className="feed-poll-prompt">{poll.prompt}</p>
        {onOpenVote && (
          <div className="feed-card-actions">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onOpenVote}
            >
              Vote on this poll
            </button>
          </div>
        )}
      </article>
    );
  }

  function renderOtherPollCard(item: PollSummary) {
    return (
      <li key={`poll-${item.id}`} className="feed-list-item">
        <button
          type="button"
          className="feed-card feed-poll-card switchable"
          onClick={() => onSelectPoll?.(item.id)}
        >
          <div className="feed-card-meta">
            <span className="feed-type-badge badge-poll">Poll</span>
            <span className="feed-meta-muted">
              {item.totalVotes} {item.totalVotes === 1 ? "vote" : "votes"}
            </span>
          </div>
          <span className="feed-card-title">{item.title}</span>
          <span className="feed-card-snippet">{item.prompt}</span>
        </button>
      </li>
    );
  }

  function renderCommentCard(c: PollComment) {
    const perspective = c.optionId
      ? optionLabelById.get(c.optionId)
      : undefined;
    return (
      <li key={`comment-${c.id}`} className="comment-item">
        <div className="comment-meta">
          <span className="feed-type-badge badge-comment">Comment</span>
          <span className="comment-author">{c.authorLabel}</span>
          {perspective && <span className="comment-tag">{perspective}</span>}
        </div>
        <p className="comment-body">{c.content}</p>
      </li>
    );
  }

  function renderArticleCard(a: FeedArticle) {
    const expanded = expandedArticleId === a.id;
    return (
      <li key={`article-${a.id}`} className="feed-list-item">
        <article className="feed-card feed-article-card">
          <div className="feed-card-meta">
            <span className="feed-type-badge badge-article">Article</span>
            <span className="feed-meta-muted">
              {a.source} · {a.readTime}
            </span>
          </div>
          <h3 className="feed-card-title">{a.title}</h3>
          <p className="feed-card-snippet">{expanded ? a.body : a.summary}</p>
          <div className="feed-card-actions">
            <button
              type="button"
              className="ghost-btn btn-sm"
              aria-expanded={expanded}
              onClick={() => setExpandedArticleId(expanded ? null : a.id)}
            >
              {expanded ? "Show less" : "Read brief"}
            </button>
          </div>
        </article>
      </li>
    );
  }

  const showComments = filter === "all" || filter === "comments";

  return (
    <section
      className="conversation-section"
      aria-label="Community conversation"
    >
      <div className="feed-filter-row" role="group" aria-label="Filter feed">
        {(
          [
            { id: "all", label: "All" },
            { id: "polls", label: "Polls" },
            { id: "comments", label: "Comments" },
            { id: "articles", label: "Articles" },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`sort-pill${filter === tab.id ? " active" : ""}`}
            aria-pressed={filter === tab.id}
            onClick={() => setFilter(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {showComments && (
        <div className="conversation-head">
          <span className="card-eyebrow">
            {filter === "all" ? "Community feed" : "Comments"}
          </span>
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
      )}

      {(filter === "all" || filter === "polls") && renderActivePollCard()}

      {filter === "polls" && (
        <ul className="comment-list">
          {otherPolls.length > 0 ? (
            otherPolls.map((p) => renderOtherPollCard(p))
          ) : (
            <li className="card-summary">No other active polls yet.</li>
          )}
        </ul>
      )}

      {filter === "articles" && (
        <ul className="comment-list">
          {articles.map((a) => renderArticleCard(a))}
        </ul>
      )}

      {showComments && (
        <>
          <p className="framing-note">{framing || DEFAULT_FRAMING}</p>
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
          ) : filter === "comments" ? (
            comments.length === 0 ? (
              <p className="card-summary">
                No perspectives shared yet — start the conversation below.
              </p>
            ) : (
              <ul className="comment-list">
                {comments.map((c) => renderCommentCard(c))}
              </ul>
            )
          ) : (
            <>
              {comments.length === 0 && (
                <p className="card-summary">
                  No perspectives shared yet — start the conversation below.
                </p>
              )}
              {interleaved.length > 0 && (
                <ul className="comment-list">
                  {interleaved.map((item) =>
                    item.kind === "comment"
                      ? renderCommentCard(item.comment)
                      : item.kind === "article"
                        ? renderArticleCard(item.article)
                        : renderOtherPollCard(item.poll),
                  )}
                </ul>
              )}
            </>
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
        </>
      )}
    </section>
  );
}
