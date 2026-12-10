import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  addPollOption,
  confirmProposal,
  fetchEmbedToken,
  fetchPolls,
  selectOption,
  sendMessage,
  startSession,
  type EmbedTokenResponse,
  type PollResults,
  type PollSession,
  type PollSummary,
  type PollTheme,
} from "./api.js";
import { EmbedChatPane } from "./EmbedChatPane.js";

export function App() {
  const [polls, setPolls] = useState<PollSummary[]>([]);
  const [view, setView] = useState<"home" | "poll">("home");
  const [searchQuery, setSearchQuery] = useState("");
  const [activePollId, setActivePollId] = useState<string | null>(null);
  const [session, setSession] = useState<PollSession | null>(null);
  const [results, setResults] = useState<PollResults | null>(null);
  const [draft, setDraft] = useState("");
  const [showAddOption, setShowAddOption] = useState(false);
  const [newOptionLabel, setNewOptionLabel] = useState("");
  const [newOptionDesc, setNewOptionDesc] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [embedInfo, setEmbedInfo] = useState<EmbedTokenResponse | null>(null);
  const [chatMode, setChatMode] = useState<"builtin" | "embed">("builtin");
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const openDrawerBtnRef = useRef<HTMLButtonElement | null>(null);
  const closeDrawerBtnRef = useRef<HTMLButtonElement | null>(null);
  const restoreDrawerFocusRef = useRef(false);

  const closeDrawer = useCallback((restoreFocus = false) => {
    restoreDrawerFocusRef.current = restoreFocus;
    setDrawerOpen(false);
  }, []);

  const updatePollThemes = useCallback(
    (pollId: string, themes: PollTheme[], totalVotes?: number) => {
      setPolls((prev) =>
        prev.map((p) =>
          p.id === pollId
            ? {
                ...p,
                optionCount: themes.length,
                themes,
                ...(totalVotes !== undefined ? { totalVotes } : {}),
              }
            : p,
        ),
      );
    },
    [],
  );

  const openPollSession = useCallback(async (pollId: string) => {
    setBusy(true);
    setError(null);
    setResults(null);
    setDraft("");
    setShowAddOption(false);
    setDrawerOpen(false);
    setActivePollId(pollId);
    setView("poll");
    try {
      const { session: created } = await startSession(pollId);
      setSession(created);
      const tokenRes = await fetchEmbedToken().catch(
        (): EmbedTokenResponse => ({ enabled: false }),
      );
      setEmbedInfo(tokenRes);
      if (tokenRes.enabled && tokenRes.embedToken && tokenRes.appOrigin) {
        setChatMode("embed");
      } else {
        setChatMode("builtin");
      }
    } catch (err) {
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
    if (!drawerOpen) {
      if (restoreDrawerFocusRef.current) {
        restoreDrawerFocusRef.current = false;
        openDrawerBtnRef.current?.focus();
      }
      return;
    }
    closeDrawerBtnRef.current?.focus();
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        closeDrawer(true);
        return;
      }
      if (e.key !== "Tab" || !sidebarRef.current) return;
      const focusables = sidebarRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
      );
      if (focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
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
      if (res.themes && activePollId) {
        updatePollThemes(activePollId, res.themes, res.results?.totalVotes);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not update your vote.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSelectTrending = async (
    optionId: string,
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!session) return { ok: false, error: "No active poll session" };
    if (busy) return { ok: false, error: "Another action is in progress" };
    setBusy(true);
    setError(null);
    setDrawerOpen(false);
    try {
      const res = await selectOption(session.id, optionId);
      setSession(res.session);
      if (res.results) setResults(res.results);
      if (res.themes && activePollId) {
        updatePollThemes(activePollId, res.themes, res.results?.totalVotes);
      }
      return { ok: true };
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Could not select that option.";
      setError(message);
      return { ok: false, error: message };
    } finally {
      setBusy(false);
    }
  };

  const handleAddOption = async (event: FormEvent) => {
    event.preventDefault();
    const label = newOptionLabel.trim();
    if (!activePollId || !session || label.length < 2 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const added = await addPollOption(
        activePollId,
        label,
        newOptionDesc.trim() || undefined,
      );
      updatePollThemes(activePollId, added.themes);
      setNewOptionLabel("");
      setNewOptionDesc("");
      setShowAddOption(false);
      const res = await selectOption(session.id, added.option.optionId);
      setSession(res.session);
      if (res.results) setResults(res.results);
      if (res.themes) {
        updatePollThemes(activePollId, res.themes, res.results?.totalVotes);
      }
      setDrawerOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add option.");
    } finally {
      setBusy(false);
    }
  };

  const handleBridgeAddAndSelect = async (
    label: string,
    summary?: string,
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!activePollId || !session) {
      return { ok: false, error: "No active poll session" };
    }
    if (busy) return { ok: false, error: "Another action is in progress" };
    const clean = label.trim();
    if (clean.length < 2 || clean.length > 80) {
      return { ok: false, error: "Option label must be 2 to 80 characters" };
    }
    setBusy(true);
    setError(null);
    try {
      const added = await addPollOption(activePollId, clean, summary);
      updatePollThemes(activePollId, added.themes);
      const res = await selectOption(session.id, added.option.optionId);
      setSession(res.session);
      if (res.results) setResults(res.results);
      if (res.themes) {
        updatePollThemes(activePollId, res.themes, res.results?.totalVotes);
      }
      return { ok: true };
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Could not add option.";
      setError(message);
      return { ok: false, error: message };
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

  if (view === "home") {
    const query = searchQuery.trim().toLowerCase();
    const filtered = query
      ? polls.filter(
          (p) =>
            p.title.toLowerCase().includes(query) ||
            p.prompt.toLowerCase().includes(query) ||
            p.themes.some((t) => t.label.toLowerCase().includes(query)),
        )
      : polls;

    return (
      <main className="home-shell">
        <header className="home-header">
          <div>
            <h1 className="brand">Poll Agent</h1>
            <p className="home-subtitle">
              Pick an open poll and share your view in your own words.
            </p>
          </div>
          <input
            type="search"
            className="search-input"
            aria-label="Search open polls"
            placeholder="Search polls…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </header>

        {filtered.length === 0 ? (
          <div className="state-panel">
            <p>No polls match &ldquo;{searchQuery}&rdquo;.</p>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setSearchQuery("")}
            >
              Clear search
            </button>
          </div>
        ) : (
          <section className="poll-grid" aria-label="Open polls">
            {filtered.map((poll) => (
              <button
                key={poll.id}
                type="button"
                className="poll-card"
                onClick={() => void openPollSession(poll.id)}
              >
                <h2 className="poll-card-title">{poll.title}</h2>
                <p className="poll-card-prompt">{poll.prompt}</p>
                <div className="poll-card-chips">
                  {poll.themes.slice(0, 3).map((theme) => (
                    <span key={theme.optionId} className="theme-chip">
                      {theme.label}
                    </span>
                  ))}
                </div>
                <span className="poll-card-meta">
                  {poll.totalVotes ?? 0}{" "}
                  {(poll.totalVotes ?? 0) === 1 ? "vote" : "votes"} ·{" "}
                  {poll.optionCount} options →
                </span>
              </button>
            ))}
          </section>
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
          ? `Limit reached (${session.maxTurns} / ${session.maxTurns}). Confirm above or start a new chat.`
          : `Limit reached (${session?.maxTurns} / ${session?.maxTurns}). Start a new chat to try again.`
        : "Share your view in your own words…";

  return (
    <div className="layout">
      {drawerOpen && (
        <button
          type="button"
          className="drawer-backdrop"
          tabIndex={-1}
          aria-label="Close polls menu"
          onClick={() => closeDrawer(true)}
        />
      )}
      <aside
        ref={sidebarRef}
        className={`sidebar${drawerOpen ? " open" : ""}`}
        aria-label="Polls and trending options"
      >
        <div className="sidebar-top">
          <button
            type="button"
            className="back-link"
            onClick={() => {
              setDrawerOpen(false);
              setView("home");
            }}
          >
            <span aria-hidden="true">←</span>
            <span>All polls</span>
          </button>
          <span className="sidebar-brand">Poll Agent</span>
          <button
            ref={closeDrawerBtnRef}
            type="button"
            className="ghost-btn mobile-only"
            onClick={() => closeDrawer(true)}
          >
            Close
          </button>
        </div>

        <div className="sidebar-body">
          {activePoll && (
            <section className="rail-section" aria-label="Trending options">
              <div className="section-head">
                <p className="section-label">Trending</p>
                <span className="section-count">
                  {activePoll.themes.length}
                </span>
              </div>
              <ul className="theme-list">
                {activePoll.themes.map((theme, idx) => {
                  const isActive =
                    session?.recordedOptionId === theme.optionId ||
                    session?.proposal?.optionId === theme.optionId;
                  return (
                    <li key={theme.optionId}>
                      <button
                        type="button"
                        className={`theme-item${isActive ? " selected" : ""}`}
                        aria-pressed={isActive}
                        disabled={busy || !session}
                        onClick={() =>
                          void handleSelectTrending(theme.optionId)
                        }
                      >
                        <span className="theme-row">
                          <span className="theme-rank">
                            #{theme.rank ?? idx + 1}
                          </span>
                          <span className="theme-copy">
                            <span className="theme-label">{theme.label}</span>
                            <span className="theme-summary">
                              {theme.summary}
                            </span>
                          </span>
                          <span className="theme-chevron" aria-hidden="true">
                            {isActive ? "✓" : "→"}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>

              <div className="add-option-box">
                {showAddOption ? (
                  <form
                    className="add-option-form"
                    onSubmit={(e) => void handleAddOption(e)}
                  >
                    <input
                      type="text"
                      className="add-option-input"
                      aria-label="New option name"
                      placeholder="New option (2–80 chars)"
                      value={newOptionLabel}
                      onChange={(e) => setNewOptionLabel(e.target.value)}
                      maxLength={80}
                      required
                    />
                    <input
                      type="text"
                      className="add-option-input"
                      aria-label="Short description (optional)"
                      placeholder="Short note (optional)"
                      value={newOptionDesc}
                      onChange={(e) => setNewOptionDesc(e.target.value)}
                      maxLength={200}
                    />
                    <div className="add-option-actions">
                      <button
                        type="submit"
                        className="btn btn-primary btn-sm"
                        disabled={busy || newOptionLabel.trim().length < 2}
                      >
                        Add &amp; select
                      </button>
                      <button
                        type="button"
                        className="ghost-btn btn-sm"
                        onClick={() => setShowAddOption(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : (
                  <button
                    type="button"
                    className="add-option-trigger"
                    disabled={busy || !session}
                    onClick={() => setShowAddOption(true)}
                  >
                    + Add new option
                  </button>
                )}
              </div>
            </section>
          )}
        </div>

        <nav className="sidebar-footer" aria-label="Switch poll">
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
                  <span className="poll-dot" aria-hidden="true" />
                  <span className="poll-item-title">{poll.title}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
      </aside>

      <main className="chat-pane" inert={drawerOpen ? true : undefined}>
        <header className="chat-header">
          <div className="header-left">
            <button
              ref={openDrawerBtnRef}
              type="button"
              className="ghost-btn mobile-only"
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen(true)}
            >
              Options
            </button>
            <h1 className="chat-title">{activePoll?.title ?? "Poll"}</h1>
          </div>
          <div className="header-actions">
            {embedInfo?.enabled &&
              embedInfo.embedToken &&
              embedInfo.appOrigin && (
                <div
                  className="mode-switch"
                  role="group"
                  aria-label="Chat engine mode"
                >
                  <button
                    type="button"
                    className={`mode-pill${chatMode === "embed" ? " active" : ""}`}
                    aria-pressed={chatMode === "embed"}
                    onClick={() => setChatMode("embed")}
                  >
                    LL-Lamb Chat
                  </button>
                  <button
                    type="button"
                    className={`mode-pill${chatMode === "builtin" ? " active" : ""}`}
                    aria-pressed={chatMode === "builtin"}
                    onClick={() => setChatMode("builtin")}
                  >
                    Built-in Chat
                  </button>
                </div>
              )}
            {session && chatMode === "builtin" && (
              <span className="turn-pill">
                {session.turnCount} / {session.maxTurns} messages
              </span>
            )}
            {activePoll && (
              <button
                type="button"
                className="ghost-btn"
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

        {chatMode === "embed" &&
        activePoll &&
        embedInfo?.enabled &&
        embedInfo.embedToken &&
        embedInfo.appOrigin ? (
          <div className="embed-workspace">
            <EmbedChatPane
              poll={activePoll}
              embedToken={embedInfo.embedToken}
              appOrigin={embedInfo.appOrigin}
              onSelectOption={handleSelectTrending}
              onAddAndSelectOption={handleBridgeAddAndSelect}
            />
            {(session?.state === "confirming" && session.proposal) ||
            (session?.state === "recorded" && results) ? (
              <div className="embed-action-tray">
                {session?.state === "confirming" && session.proposal && (
                  <div
                    className="confirm-card"
                    role="region"
                    aria-label="Confirm your categorized vote"
                  >
                    <p className="card-eyebrow">
                      {session.proposal.isNewOption
                        ? "New option · Confirm your vote"
                        : "Confirm your vote"}
                    </p>
                    <p className="card-choice">
                      {session.proposal.optionLabel}
                    </p>
                    <p className="card-summary">{session.proposal.summary}</p>
                    <div className="card-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => void handleConfirm("confirm")}
                        disabled={busy}
                      >
                        {session.proposal.isNewOption
                          ? "Add & confirm vote"
                          : "Confirm vote"}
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
                      const isYourVote =
                        session.recordedOptionId === item.optionId;
                      const rowContent = (
                        <>
                          <span className="result-meta">
                            <span>
                              {item.label}
                              {isYourVote && (
                                <span className="your-vote-tag">Your vote</span>
                              )}
                            </span>
                            <span className="result-meta-right">
                              {item.count} ({pct}%)
                            </span>
                          </span>
                          <span className="result-bar-track">
                            <span
                              className="result-bar-fill"
                              style={{ width: `${pct}%` }}
                            />
                          </span>
                        </>
                      );
                      return isYourVote ? (
                        <div key={item.optionId} className="result-row">
                          {rowContent}
                        </div>
                      ) : (
                        <button
                          key={item.optionId}
                          type="button"
                          className="result-row result-row-selectable"
                          disabled={busy}
                          aria-label={`Switch vote to ${item.label}, ${item.count} ${item.count === 1 ? "vote" : "votes"} (${pct}%)`}
                          onClick={() =>
                            void handleSelectTrending(item.optionId)
                          }
                        >
                          {rowContent}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        ) : (
          <>
            <section
              className="messages"
              aria-label="Poll conversation"
              aria-live="polite"
            >
              {session?.messages.map((msg, idx) => (
                <div
                  key={`${msg.role}-${idx}`}
                  className={`bubble ${msg.role}`}
                >
                  <div>{msg.content}</div>
                  {msg.attachments && msg.attachments.length > 0 && (
                    <div className="bubble-media">
                      {msg.attachments.map((att) =>
                        att.mediaType.startsWith("image/") ? (
                          <img
                            key={att.fileId}
                            className="chat-media-img"
                            src={att.url}
                            alt={att.name}
                          />
                        ) : (
                          <a
                            key={att.fileId}
                            className="chat-media-link"
                            href={att.url}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {att.name}
                          </a>
                        ),
                      )}
                    </div>
                  )}
                </div>
              ))}

              {busy && <div className="bubble assistant">Thinking…</div>}

              {session?.state === "confirming" && session.proposal && (
                <div
                  className="confirm-card"
                  role="region"
                  aria-label="Confirm your categorized vote"
                >
                  <p className="card-eyebrow">
                    {session.proposal.isNewOption
                      ? "New option · Confirm your vote"
                      : "Confirm your vote"}
                  </p>
                  <p className="card-choice">{session.proposal.optionLabel}</p>
                  <p className="card-summary">{session.proposal.summary}</p>
                  <div className="card-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => void handleConfirm("confirm")}
                      disabled={busy}
                    >
                      {session.proposal.isNewOption
                        ? "Add & confirm vote"
                        : "Confirm vote"}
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
                    const isYourVote =
                      session.recordedOptionId === item.optionId;
                    const rowContent = (
                      <>
                        <span className="result-meta">
                          <span>
                            {item.label}
                            {isYourVote && (
                              <span className="your-vote-tag">Your vote</span>
                            )}
                          </span>
                          <span className="result-meta-right">
                            {item.count} ({pct}%)
                          </span>
                        </span>
                        <span className="result-bar-track">
                          <span
                            className="result-bar-fill"
                            style={{ width: `${pct}%` }}
                          />
                        </span>
                      </>
                    );
                    return isYourVote ? (
                      <div key={item.optionId} className="result-row">
                        {rowContent}
                      </div>
                    ) : (
                      <button
                        key={item.optionId}
                        type="button"
                        className="result-row result-row-selectable"
                        disabled={busy}
                        aria-label={`Switch vote to ${item.label}, ${item.count} ${item.count === 1 ? "vote" : "votes"} (${pct}%)`}
                        onClick={() => void handleSelectTrending(item.optionId)}
                      >
                        {rowContent}
                      </button>
                    );
                  })}
                  {activePoll && (
                    <div className="card-actions">
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => void openPollSession(activePoll.id)}
                        disabled={busy}
                      >
                        Change vote in new chat
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => setView("home")}
                      >
                        Browse other polls
                      </button>
                    </div>
                  )}
                </div>
              )}
              <div ref={messagesEndRef} aria-hidden="true" />
            </section>

            <form className="composer" onSubmit={handleSubmit}>
              <div className="composer-box">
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
                  className="btn btn-primary composer-send"
                  disabled={inputDisabled || draft.trim().length === 0}
                >
                  Send
                </button>
              </div>
            </form>
          </>
        )}
      </main>
    </div>
  );
}
