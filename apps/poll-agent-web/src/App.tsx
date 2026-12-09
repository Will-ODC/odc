import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  confirmProposal,
  fetchPolls,
  sendMessage,
  startSession,
  type PollResults,
  type PollSession,
  type PollSummary,
} from "./api.js";

export function App() {
  const [polls, setPolls] = useState<PollSummary[]>([]);
  const [activePollId, setActivePollId] = useState<string | null>(null);
  const [session, setSession] = useState<PollSession | null>(null);
  const [results, setResults] = useState<PollResults | null>(null);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const openDrawerBtnRef = useRef<HTMLButtonElement | null>(null);
  const closeDrawerBtnRef = useRef<HTMLButtonElement | null>(null);

  const closeDrawer = useCallback((restoreFocus = false) => {
    setDrawerOpen(false);
    if (restoreFocus) {
      openDrawerBtnRef.current?.focus();
    }
  }, []);

  const openPollSession = useCallback(async (pollId: string) => {
    setBusy(true);
    setError(null);
    setResults(null);
    setDraft("");
    setDrawerOpen(false);
    try {
      const { session: created } = await startSession(pollId);
      setActivePollId(pollId);
      setSession(created);
    } catch (err) {
      setActivePollId(pollId);
      setSession(null);
      setError(
        err instanceof Error ? err.message : "Could not start poll chat.",
      );
    } finally {
      setBusy(false);
    }
  }, []);

  const loadInitialPolls = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { polls: loaded } = await fetchPolls();
      setPolls(loaded);
      const first = loaded[0];
      if (first) {
        setActivePollId(first.id);
        const { session: created } = await startSession(first.id);
        setSession(created);
        setResults(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load polls.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInitialPolls();
  }, [loadInitialPolls]);

  useEffect(() => {
    const el = messagesEndRef.current;
    if (!el || typeof el.scrollIntoView !== "function") return;
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "end" });
  }, [session?.messages.length, session?.state, busy, results]);

  useEffect(() => {
    if (!drawerOpen) return;
    closeDrawerBtnRef.current?.focus();
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") closeDrawer(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerOpen, closeDrawer]);

  const activePoll = polls.find((p) => p.id === activePollId) ?? null;

  const submitMessage = async () => {
    const text = draft.trim();
    if (
      !session ||
      !text ||
      busy ||
      session.state === "recorded" ||
      session.turnCount >= session.maxTurns
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { session: updated } = await sendMessage(session.id, text);
      setSession(updated);
      setDraft("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send message.");
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submitMessage();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      void submitMessage();
    }
  };

  const handleConfirm = async (action: "confirm" | "revise") => {
    if (!session || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await confirmProposal(session.id, action);
      setSession(res.session);
      setResults(res.results);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not update your vote.",
      );
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <main className="state-panel" aria-busy="true">
        <h1>Poll Agent</h1>
        <p>Loading polls…</p>
      </main>
    );
  }

  if (polls.length === 0) {
    return (
      <main className="state-panel">
        <h1>Poll Agent</h1>
        {error ? (
          <div className="error-banner" role="alert">
            <span>{error}</span>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void loadInitialPolls()}
            >
              Retry
            </button>
          </div>
        ) : (
          <div>
            <p>No active polls right now.</p>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void loadInitialPolls()}
            >
              Refresh
            </button>
          </div>
        )}
      </main>
    );
  }

  const inputDisabled =
    busy ||
    !session ||
    session.state === "recorded" ||
    session.turnCount >= session.maxTurns;

  const atTurnCap =
    Boolean(session) &&
    session!.state !== "recorded" &&
    session!.turnCount >= session!.maxTurns;

  const composerPlaceholder =
    session?.state === "recorded"
      ? "Vote recorded. Start a new chat to change your vote."
      : atTurnCap
        ? session?.state === "confirming"
          ? `Message limit reached (${session.maxTurns} / ${session.maxTurns}). Confirm your vote above or start a new chat.`
          : `Message limit reached (${session?.maxTurns} / ${session?.maxTurns}). Start a new chat to try again.`
        : "Share your view in your own words…";

  return (
    <div className="layout">
      {drawerOpen && (
        <button
          type="button"
          className="drawer-backdrop"
          aria-label="Close polls menu"
          onClick={() => closeDrawer(true)}
        />
      )}
      <aside
        className={`sidebar${drawerOpen ? " open" : ""}`}
        aria-label="Polls and emerging themes"
      >
        <div className="sidebar-top">
          <h1 className="brand">Poll Agent</h1>
          <button
            ref={closeDrawerBtnRef}
            type="button"
            className="btn btn-secondary mobile-only"
            onClick={() => closeDrawer(true)}
          >
            Close
          </button>
        </div>

        <nav aria-label="Available polls">
          <p className="section-label">Polls</p>
          <ul className="poll-list">
            {polls.map((poll) => (
              <li key={poll.id}>
                <button
                  type="button"
                  className={`poll-item${poll.id === activePollId ? " active" : ""}`}
                  aria-current={poll.id === activePollId ? "true" : undefined}
                  onClick={() => void openPollSession(poll.id)}
                  disabled={busy}
                >
                  {poll.title}
                </button>
              </li>
            ))}
          </ul>
        </nav>

        {activePoll && (
          <section
            className="themes-box"
            aria-label="How others are framing this"
          >
            <p className="section-label">Emerging themes</p>
            <p className="section-sub">
              Categories &amp; how neighbors are framing them
            </p>
            <ul className="theme-list">
              {activePoll.themes.map((theme) => (
                <li key={theme.optionId} className="theme-item">
                  <span className="theme-label">{theme.label}</span>
                  <p className="theme-summary">{theme.summary}</p>
                </li>
              ))}
            </ul>
          </section>
        )}
      </aside>

      <main className="chat-pane">
        <header className="chat-header">
          <div className="header-left">
            <button
              ref={openDrawerBtnRef}
              type="button"
              className="btn btn-secondary mobile-only"
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen(true)}
            >
              Polls
            </button>
            <h2 className="chat-title">{activePoll?.title ?? "Poll"}</h2>
          </div>
          <div className="header-actions">
            {session && (
              <span className="turn-pill">
                {session.turnCount} / {session.maxTurns} messages
              </span>
            )}
            {activePoll && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void openPollSession(activePoll.id)}
                disabled={busy}
              >
                New chat
              </button>
            )}
          </div>
        </header>

        {error && (
          <div className="error-banner" role="alert">
            <span>{error}</span>
            <div className="card-actions">
              {!session && activePoll && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void openPollSession(activePoll.id)}
                  disabled={busy}
                >
                  Retry
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setError(null)}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        <section
          className="messages"
          aria-label="Poll conversation"
          aria-live="polite"
        >
          {session?.messages.map((msg, idx) => (
            <div key={`${msg.role}-${idx}`} className={`bubble ${msg.role}`}>
              {msg.content}
            </div>
          ))}

          {busy && <div className="bubble assistant">Thinking…</div>}

          {session?.state === "confirming" && session.proposal && (
            <div
              className="confirm-card"
              role="region"
              aria-label="Confirm your categorized vote"
            >
              <p className="card-eyebrow">Confirm your vote</p>
              <p className="card-choice">{session.proposal.optionLabel}</p>
              <p className="card-summary">{session.proposal.summary}</p>
              <div className="card-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void handleConfirm("confirm")}
                  disabled={busy}
                >
                  Confirm vote
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void handleConfirm("revise")}
                  disabled={busy}
                >
                  Edit / Clarify
                </button>
              </div>
            </div>
          )}

          {session?.state === "recorded" && results && (
            <div
              className="results-card"
              role="region"
              aria-label="Live poll results"
            >
              <p className="card-eyebrow">
                Live results ({results.totalVotes}{" "}
                {results.totalVotes === 1 ? "vote" : "votes"})
              </p>
              {results.counts.map((item) => {
                const pct =
                  results.totalVotes > 0
                    ? Math.round((item.count / results.totalVotes) * 100)
                    : 0;
                return (
                  <div key={item.optionId} className="result-row">
                    <div className="result-meta">
                      <span>
                        {item.label}
                        {session.recordedOptionId === item.optionId && (
                          <span className="your-vote-tag">Your vote</span>
                        )}
                      </span>
                      <span>
                        {item.count} ({pct}%)
                      </span>
                    </div>
                    <div className="result-bar-track">
                      <div
                        className="result-bar-fill"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
              {activePoll && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void openPollSession(activePoll.id)}
                  disabled={busy}
                >
                  Change vote in new chat
                </button>
              )}
            </div>
          )}
          <div ref={messagesEndRef} aria-hidden="true" />
        </section>

        <form className="composer" onSubmit={handleSubmit}>
          <textarea
            className="composer-input"
            rows={2}
            aria-label="Share your view in your own words"
            placeholder={composerPlaceholder}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={inputDisabled}
          />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={inputDisabled || draft.trim().length === 0}
          >
            Send
          </button>
        </form>
      </main>
    </div>
  );
}
