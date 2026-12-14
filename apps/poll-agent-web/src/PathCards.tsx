import type { PollArticle } from "./api.js";

/** One answered poll, folded to a single row that reopens it. */
export function FoldedPoll({
  title,
  answer,
  onOpen,
}: {
  title: string;
  answer: string;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className="folded-poll"
      aria-label={`${title}, ${answer}, Change`}
      onClick={onOpen}
    >
      <span className="folded-check" aria-hidden="true">
        <svg viewBox="0 0 12 12" width="12" height="12">
          <path d="M2.5 6.5l2.5 2.5 4.5-5" />
        </svg>
      </span>
      <span className="folded-title">{title}</span>
      <span className="folded-answer">{answer}</span>
      <span className="folded-change">Change</span>
    </button>
  );
}

/** The article shown after a vote; it opens in place to its full text. */
export function ArticleCard({ article }: { article: PollArticle }) {
  return (
    <details className="path-article">
      <summary>
        <span className="article-thumb" aria-hidden="true">
          <svg viewBox="0 0 72 48" width="72" height="48">
            <path className="hill" d="M0 48V30q18-14 36-4t36-6v28z" />
            <rect className="trunk" x="44" y="14" width="3" height="20" />
            <circle className="crown" cx="45.5" cy="12" r="8" />
          </svg>
        </span>
        <span className="path-card-text">
          <span className="path-kicker">
            {article.source} · {article.readTime}
          </span>
          <span className="article-title">{article.title}</span>
          <span className="article-summary">{article.summary}</span>
        </span>
      </summary>
      <p>{article.body}</p>
      {article.url && <a href={article.url}>Read at source</a>}
    </details>
  );
}

/** Moves the voter on to the next unanswered poll on the path. */
export function NextPollCard({
  title,
  position,
  total,
  onOpen,
}: {
  title: string;
  /** 1-based place of the poll on the path. */
  position: number;
  total: number;
  onOpen: () => void;
}) {
  return (
    <button type="button" className="path-next" onClick={onOpen}>
      <span className="path-card-text">
        <span className="path-kicker">
          Next poll · {position} of {total}
        </span>
        <span className="path-next-title">{title}</span>
      </span>
      <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
        <path d="M7 4l6 6-6 6" />
      </svg>
    </button>
  );
}
