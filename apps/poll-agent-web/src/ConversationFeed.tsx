import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { PollComment, PollSummary } from "./api.js";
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
  framing?: string | undefined;
  loading: boolean;
  error?: string | null | undefined;
  endorsedIds?: ReadonlySet<string> | undefined;
  endorsingIds?: ReadonlySet<string> | undefined;
  onRetry?: (() => void) | undefined;
  onSelectPoll?: ((pollId: string) => void) | undefined;
  onOpenVote?: (() => void) | undefined;
  onEndorseComment?: ((commentId: string) => Promise<void> | void) | undefined;
  draftFromAgent?: { content: string; anonymous?: boolean } | null;
  onPostComment: (input: {
    content: string;
    optionId?: string | null;
    anonymous: boolean;
    authorLabel?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
}

function pollBadgeLabel(category: PollSummary["category"], active: boolean) {
  if (active) {
    if (category === "site") return "Active · Site poll";
    if (category === "governance") return "Active · Governance";
    return "Active poll";
  }
  if (category === "site") return "Site poll";
  if (category === "governance") return "Governance";
  return "Poll";
}

export function ConversationFeed({
  poll,
  polls = [],
  comments,
  framing,
  loading,
  error,
  endorsedIds,
  endorsingIds,
  onRetry,
  onSelectPoll,
  onOpenVote,
  onEndorseComment,
  draftFromAgent,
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
    let ci = 0;
    let ai = 0;
    let pi = 0;
    while (
      ci < comments.length ||
      ai < articles.length ||
      pi < otherPolls.length
    ) {
      if (ci < comments.length) {
        out.push({ kind: "comment", comment: comments[ci]! });
        ci += 1;
      }
      if (ai < articles.length) {
        out.push({ kind: "article", article: articles[ai]! });
        ai += 1;
      }
      if (ci < comments.length) {
        out.push({ kind: "comment", comment: comments[ci]! });
        ci += 1;
      }
      if (pi < otherPolls.length) {
        out.push({ kind: "poll", poll: otherPolls[pi]! });
        pi += 1;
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
    const votes = poll.totalVotes ?? 0;
    return (
      <article className="feed-card feed-poll-card active">
        <div className="feed-card-meta">
          <span className="feed-type-badge badge-poll">
            {pollBadgeLabel(poll.category, true)}
          </span>
          <span className="feed-meta-muted">
            {votes} {votes === 1 ? "vote" : "votes"}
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
    const votes = item.totalVotes ?? 0;
    return (
      <li key={`poll-${item.id}`} className="feed-list-item">
        <button
          type="button"
          className="feed-card feed-poll-card switchable"
          onClick={() => onSelectPoll?.(item.id)}
        >
          <span className="feed-card-meta">
            <span className="feed-type-badge badge-poll">
              {pollBadgeLabel(item.category, false)}
            </span>
            <span className="feed-meta-muted">
              {votes} {votes === 1 ? "vote" : "votes"}
            </span>
          </span>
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
    const endorsed = endorsedIds?.has(c.id) ?? false;
    const pendingEndorse = endorsingIds?.has(c.id) ?? false;
    return (
      <li key={`comment-${c.id}`} className="comment-item">
        <div className="comment-meta">
          <span className="feed-type-badge badge-comment">Comment</span>
          <span className="comment-author">{c.authorLabel}</span>
          {perspective && <span className="comment-tag">{perspective}</span>}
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
