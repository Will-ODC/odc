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
  endorseComment,
  fetchComments,
  fetchEmbedToken,
  fetchPolls,
  fetchResults,
  postComment,
  selectOption,
  sendMessage,
  startSession,
  submitBallot,
  type CommentSort,
  type EmbedTokenResponse,
  type PollComment,
  type PollResults,
  type PollSession,
  type PollSummary,
  type PollTheme,
  type VotePair,
} from "./api.js";
import { ConversationFeed } from "./ConversationFeed.js";
import { EmbedChatPane } from "./EmbedChatPane.js";
import { VotePanel } from "./VotePanel.js";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function handleDialogTabTrap(
  e: globalThis.KeyboardEvent,
  container: HTMLElement | null,
) {
  if (e.key !== "Tab" || !container) return;
  const focusables = Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  );
  if (focusables.length === 0) {
    e.preventDefault();
    container.focus();
    return;
  }
  const first = focusables[0]!;
  const last = focusables[focusables.length - 1]!;
  if (e.shiftKey) {
    if (
      document.activeElement === first ||
      document.activeElement === container
    ) {
      e.preventDefault();
      last.focus();
    }
  } else if (document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

export function App() {
  const [polls, setPolls] = useState<PollSummary[]>([]);
  const [view, setView] = useState<"home" | "poll">("home");
  const [searchQuery, setSearchQuery] = useState("");
  const [activePollId, setActivePollId] = useState<string | null>(null);
  const [session, setSession] = useState<PollSession | null>(null);
  const [results, setResults] = useState<PollResults | null>(null);
  const [draftBallot, setDraftBallot] = useState<VotePair[] | null>(null);
  const [voteModalOpen, setVoteModalOpen] = useState(false);
  const [feedDrawerOpen, setFeedDrawerOpen] = useState(false);
  const [comments, setComments] = useState<PollComment[]>([]);
  const [endorsedCommentIds, setEndorsedCommentIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [endorsingCommentIds, setEndorsingCommentIds] = useState<Set<string>>(
    () => new Set(),
  );
  const endorsingRef = useRef<Set<string>>(new Set());
  const [commentFraming, setCommentFraming] = useState<string | undefined>();
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [commentDraftFromAgent, setCommentDraftFromAgent] = useState<{
    content: string;
    anonymous?: boolean;
  } | null>(null);
  const [draft, setDraft] = useState("");
  const [showAddOption, setShowAddOption] = useState(false);
  const [newOptionLabel, setNewOptionLabel] = useState("");
  const [newOptionDesc, setNewOptionDesc] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [embedInfo, setEmbedInfo] = useState<EmbedTokenResponse | null>(null);
  const [chatMode, setChatMode] = useState<"builtin" | "embed">("builtin");
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const voteModalRef = useRef<HTMLDivElement | null>(null);
  const feedDrawerRef = useRef<HTMLElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const feedPreviousFocusRef = useRef<HTMLElement | null>(null);
  const voteModalOpenRef = useRef(voteModalOpen);
  voteModalOpenRef.current = voteModalOpen;
  const commentsReqRef = useRef(0);

  const openVoteModal = useCallback(() => {
    setFeedDrawerOpen(false);
    setVoteModalOpen(true);
  }, []);

  const closeVoteModal = useCallback(() => {
    setVoteModalOpen(false);
    setShowAddOption(false);
  }, []);

  const loadComments = useCallback(
    async (pollId: string, sort: CommentSort) => {
      const reqId = (commentsReqRef.current += 1);
      setCommentsLoading(true);
      setCommentsError(null);
      try {
        const res = await fetchComments(pollId, sort);
        if (commentsReqRef.current !== reqId) return;
        setComments(res.comments);
        setCommentFraming(res.framing);
        setEndorsedCommentIds(new Set(res.endorsedCommentIds ?? []));
      } catch (err) {
        if (commentsReqRef.current !== reqId) return;
        setComments([]);
        setCommentsError(
          err instanceof Error ? err.message : "Could not load conversation.",
        );
      } finally {
        if (commentsReqRef.current === reqId) {
          setCommentsLoading(false);
        }
      }
    },
    [],
  );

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

  const openPollSession = useCallback(
    async (pollId: string) => {
      setBusy(true);
      setError(null);
      setResults(null);
      setDraftBallot(null);
      setVoteModalOpen(false);
      setFeedDrawerOpen(false);
      setCommentDraftFromAgent(null);
      setDraft("");
      setShowAddOption(false);
      setActivePollId(pollId);
      setView("poll");
      void loadComments(pollId, "balanced");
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
    },
    [loadComments],
  );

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
    if (!voteModalOpen) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    voteModalRef.current?.focus();

    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeVoteModal();
        return;
      }
      handleDialogTabTrap(e, voteModalRef.current);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    };
  }, [voteModalOpen, closeVoteModal]);

  useEffect(() => {
    if (!feedDrawerOpen) return;
    feedPreviousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    feedDrawerRef.current?.focus();

    const onKey = (e: globalThis.KeyboardEvent) => {
      if (voteModalOpenRef.current) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setFeedDrawerOpen(false);
        return;
      }
      handleDialogTabTrap(e, feedDrawerRef.current);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      const prev = feedPreviousFocusRef.current;
      feedPreviousFocusRef.current = null;
      if (!voteModalOpenRef.current && prev && prev.isConnected) {
        prev.focus();
      }
    };
  }, [feedDrawerOpen]);

  useEffect(() => {
    const el = messagesEndRef.current;
    if (!el || typeof el.scrollIntoView !== "function") return;
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "end" });
  }, [session?.messages.length, session?.state, busy, results]);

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
      if (updated.state === "confirming") {
        openVoteModal();
      }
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
    try {
      const res = await selectOption(session.id, optionId);
      setSession(res.session);
      if (res.results) setResults(res.results);
      openVoteModal();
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
      openVoteModal();
      if (res.results) setResults(res.results);
      if (res.themes) {
        updatePollThemes(activePollId, res.themes, res.results?.totalVotes);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add option.");
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitBallot = async (pairs: VotePair[]): Promise<boolean> => {
    if (!session || busy) return false;
    setBusy(true);
    setError(null);
    try {
      const res = await submitBallot(session.id, pairs);
      setSession(res.session);
      setResults(res.results);
      setDraftBallot(null);
      if (res.themes && activePollId) {
        updatePollThemes(activePollId, res.themes, res.results.totalVotes);
      }
      return true;
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not record your vote.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleGetResults = async (): Promise<PollResults | null> => {
    if (!activePollId) return null;
    try {
      const res = await fetchResults(activePollId);
      setResults(res.results);
      return res.results;
    } catch {
      return null;
    }
  };

  const handleBridgeProposeBallot = (pairs: VotePair[]) => {
    setDraftBallot(pairs);
    openVoteModal();
    return { ok: true };
  };

  const handleEndorseComment = async (commentId: string) => {
    if (!activePollId || endorsingRef.current.has(commentId)) return;
    endorsingRef.current.add(commentId);
    setEndorsingCommentIds(new Set(endorsingRef.current));
    try {
      const { comment, endorsed } = await endorseComment(
        activePollId,
        commentId,
      );
      setComments((prev) =>
        prev.map((c) => (c.id === comment.id ? comment : c)),
      );
      setEndorsedCommentIds((prev) => {
        const next = new Set(prev);
        if (endorsed) next.add(comment.id);
        else next.delete(comment.id);
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update upvote.");
    } finally {
      endorsingRef.current.delete(commentId);
      setEndorsingCommentIds(new Set(endorsingRef.current));
    }
  };

  const handlePostComment = async (input: {
    content: string;
    optionId?: string | null;
    anonymous: boolean;
    authorLabel?: string;
  }): Promise<{ ok: boolean; error?: string }> => {
    if (!activePollId) return { ok: false, error: "No active poll" };
    try {
      const { comment } = await postComment(activePollId, input);
      setComments((prev) => [comment, ...prev]);
      setCommentDraftFromAgent(null);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Could not post comment.",
      };
    }
  };

  const handleBridgeGetComments = async (
    sort: CommentSort = "balanced",
  ): Promise<PollComment[] | null> => {
    if (!activePollId) return null;
    try {
      const res = await fetchComments(activePollId, sort);
      setComments(res.comments);
      setCommentFraming(res.framing);
      return res.comments;
    } catch {
      return null;
    }
  };

  const handleBridgeProposeComment = (input: {
    content: string;
    anonymous?: boolean;
  }) => {
    setCommentDraftFromAgent(input);
    setFeedDrawerOpen(true);
    return { ok: true };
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
      openVoteModal();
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
      <main className="chat-pane">
        <header className="chat-header">
          <div className="header-left">
            <button
              type="button"
              className="back-link"
              onClick={() => {
                setDraftBallot(null);
                setVoteModalOpen(false);
                setFeedDrawerOpen(false);
                setCommentDraftFromAgent(null);
                setView("home");
              }}
            >
              <span aria-hidden="true">←</span>
              <span>All polls</span>
            </button>
            {activePoll && (
              <button
                type="button"
                className="ghost-btn btn-sm"
                aria-expanded={feedDrawerOpen}
                aria-controls="community-feed-drawer"
                onClick={() => setFeedDrawerOpen((open) => !open)}
              >
                Feed
              </button>
            )}
            <h1 className="chat-title">{activePoll?.title ?? "Poll"}</h1>
          </div>
          <div className="header-actions">
            {activePoll && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => openVoteModal()}
                disabled={busy || !session}
              >
                {session?.state === "recorded" ? "Vote / Results" : "Vote"}
              </button>
            )}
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

        {error && !voteModalOpen && (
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

        {activePoll && (
          <div className="poll-workspace">
            <div className="ai-column">
              {chatMode === "embed" &&
              embedInfo?.enabled &&
              embedInfo.embedToken &&
              embedInfo.appOrigin ? (
                <EmbedChatPane
                  poll={activePoll}
                  embedToken={embedInfo.embedToken}
                  appOrigin={embedInfo.appOrigin}
                  onSelectOption={handleSelectTrending}
                  onProposeBallot={handleBridgeProposeBallot}
                  onGetResults={handleGetResults}
                  onGetComments={handleBridgeGetComments}
                  onProposeComment={handleBridgeProposeComment}
                  onAddAndSelectOption={handleBridgeAddAndSelect}
                />
              ) : (
                <div className="builtin-chat-card">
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
                </div>
              )}
            </div>
          </div>
        )}

        {activePoll && feedDrawerOpen && (
          <div
            className="feed-drawer-backdrop"
            role="presentation"
            onClick={(e) => {
              if (e.target === e.currentTarget) setFeedDrawerOpen(false);
            }}
          >
            <aside
              id="community-feed-drawer"
              ref={feedDrawerRef}
              className="feed-drawer"
              role="dialog"
              aria-modal="true"
              aria-label="Community feed"
              tabIndex={-1}
            >
              <div className="feed-drawer-head">
                <h2 className="overlay-title">Community feed</h2>
                <button
                  type="button"
                  className="ghost-btn btn-sm"
                  onClick={() => setFeedDrawerOpen(false)}
                >
                  Close
                </button>
              </div>
              <div className="feed-drawer-body">
                <ConversationFeed
                  poll={activePoll}
                  polls={polls}
                  comments={comments}
                  framing={commentFraming}
                  loading={commentsLoading}
                  error={commentsError}
                  endorsedIds={endorsedCommentIds}
                  endorsingIds={endorsingCommentIds}
                  onRetry={() => void loadComments(activePoll.id, "balanced")}
                  onSelectPoll={(pollId) => {
                    setFeedDrawerOpen(false);
                    void openPollSession(pollId);
                  }}
                  onOpenVote={openVoteModal}
                  onEndorseComment={handleEndorseComment}
                  draftFromAgent={commentDraftFromAgent}
                  onPostComment={handlePostComment}
                />
              </div>
            </aside>
          </div>
        )}

        {activePoll && voteModalOpen && (
          <div
            className="vote-modal-backdrop"
            role="presentation"
            onClick={(e) => {
              if (e.target === e.currentTarget) closeVoteModal();
            }}
          >
            <div
              ref={voteModalRef}
              className="vote-modal"
              role="dialog"
              aria-modal="true"
              aria-label={`Vote on ${activePoll.title}`}
              tabIndex={-1}
            >
              <div className="vote-modal-head">
                <h2 className="vote-modal-title">{activePoll.title}</h2>
                <button
                  type="button"
                  className="ghost-btn btn-sm"
                  onClick={closeVoteModal}
                >
                  Close
                </button>
              </div>
              {error && (
                <div className="error-banner" role="alert">
                  <span>{error}</span>
                  <div className="card-actions">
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
              <VotePanel
                poll={activePoll}
                session={session}
                results={results}
                draftPairs={draftBallot}
                busy={busy}
                onSelectSingle={handleSelectTrending}
                onConfirmProposal={handleConfirm}
                onSubmitBallot={handleSubmitBallot}
              />
              <div className="add-option-inline">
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
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
