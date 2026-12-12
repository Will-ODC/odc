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
  endorseComment,
  fetchComments,
  fetchEmbedToken,
  fetchPolls,
  fetchResults,
  postComment,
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
import { EmbedChatPane, preloadOnStepSdk } from "./EmbedChatPane.js";
import { getPollReference } from "./pollReferences.js";
import { QuestionCard, type SaveOutcome } from "./QuestionCard.js";
import { draftForOption } from "./questionAnswer.js";

const EMBED_TOKEN_CACHE_KEY = "odc_poll_agent_embed_token_v1";
const SEEN_INTRO_KEY = "odc_poll_agent_seen_intro_v1";
const EMBED_TOKEN_REFRESH_BUFFER_MS = 5 * 60_000;

function isEmbedTokenFresh(
  token: EmbedTokenResponse | null | undefined,
): token is EmbedTokenResponse & {
  enabled: true;
  embedToken: string;
  appOrigin: string;
} {
  if (!token?.enabled || !token.embedToken || !token.appOrigin) {
    return false;
  }
  if (!token.expiresAt) return true;
  const expiresAtMs = Date.parse(token.expiresAt);
  return (
    Number.isFinite(expiresAtMs) &&
    expiresAtMs - Date.now() > EMBED_TOKEN_REFRESH_BUFFER_MS
  );
}

function readCachedEmbedToken(): EmbedTokenResponse | null {
  try {
    const raw = window.sessionStorage.getItem(EMBED_TOKEN_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as EmbedTokenResponse;
    if (!parsed.expiresAt || !isEmbedTokenFresh(parsed)) {
      window.sessionStorage.removeItem(EMBED_TOKEN_CACHE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeCachedEmbedToken(token: EmbedTokenResponse): void {
  if (!token.enabled || !token.embedToken || !token.appOrigin) return;
  try {
    window.sessionStorage.setItem(EMBED_TOKEN_CACHE_KEY, JSON.stringify(token));
  } catch {
    // Ignore storage errors.
  }
}

function clearCachedEmbedToken(): void {
  try {
    window.sessionStorage.removeItem(EMBED_TOKEN_CACHE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

function hasSeenIntro(): boolean {
  try {
    return window.localStorage.getItem(SEEN_INTRO_KEY) === "1";
  } catch {
    return false;
  }
}

function markSeenIntro(): void {
  try {
    window.localStorage.setItem(SEEN_INTRO_KEY, "1");
  } catch {
    // Ignore storage errors.
  }
}

function pickTrendingPoll(polls: PollSummary[]): PollSummary | null {
  if (polls.length === 0) return null;
  return polls.reduce((best, item) =>
    (item.totalVotes ?? 0) > (best.totalVotes ?? 0) ? item : best,
  );
}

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
  const [suggestedOption, setSuggestedOption] = useState<{
    label: string;
    summary?: string;
  } | null>(null);
  const [questionFocus, setQuestionFocus] = useState(0);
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
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [embedInfo, setEmbedInfo] = useState<EmbedTokenResponse | null>(() =>
    readCachedEmbedToken(),
  );
  const [chatMode, setChatMode] = useState<"builtin" | "embed">(() =>
    readCachedEmbedToken()?.enabled ? "embed" : "builtin",
  );
  const [isFirstVisit, setIsFirstVisit] = useState(false);
  const embedInfoRef = useRef<EmbedTokenResponse | null>(embedInfo);
  embedInfoRef.current = embedInfo;
  const embedFetchRef = useRef<Promise<EmbedTokenResponse> | null>(null);
  const resultsCacheRef = useRef<Map<string, PollResults>>(new Map());
  const commentsCacheRef = useRef<
    Map<
      string,
      { comments: PollComment[]; framing?: string; endorsedIds: string[] }
    >
  >(new Map());
  const initialFirstVisitRef = useRef<boolean | null>(null);
  if (initialFirstVisitRef.current === null) {
    initialFirstVisitRef.current = !hasSeenIntro();
  }
  const resultsReqRef = useRef(0);
  const sessionReqRef = useRef(0);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const feedDrawerRef = useRef<HTMLElement | null>(null);
  const feedPreviousFocusRef = useRef<HTMLElement | null>(null);
  const commentsReqRef = useRef(0);

  // Scroll to the inline Question card and move focus to it. Nothing is
  // saved until the voter taps Lock it in (ADR-0036).
  const focusQuestion = useCallback(() => {
    setFeedDrawerOpen(false);
    setQuestionFocus((n) => n + 1);
  }, []);

  const loadComments = useCallback(
    async (pollId: string, sort: CommentSort) => {
      const reqId = (commentsReqRef.current += 1);
      const cached =
        sort === "balanced" ? commentsCacheRef.current.get(pollId) : undefined;
      if (cached) {
        setComments(cached.comments);
        setCommentFraming(cached.framing);
        setEndorsedCommentIds(new Set(cached.endorsedIds));
        setCommentsLoading(false);
      } else {
        setCommentsLoading(true);
      }
      setCommentsError(null);
      try {
        const res = await fetchComments(pollId, sort);
        if (commentsReqRef.current !== reqId) return;
        setComments(res.comments);
        setCommentFraming(res.framing);
        setEndorsedCommentIds(new Set(res.endorsedCommentIds ?? []));
        if (sort === "balanced") {
          commentsCacheRef.current.set(pollId, {
            comments: res.comments,
            framing: res.framing,
            endorsedIds: res.endorsedCommentIds ?? [],
          });
        }
      } catch (err) {
        if (commentsReqRef.current !== reqId) return;
        if (!cached) setComments([]);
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

  const ensureEmbedToken =
    useCallback(async (): Promise<EmbedTokenResponse> => {
      const existing = embedInfoRef.current;
      if (isEmbedTokenFresh(existing)) {
        preloadOnStepSdk(existing.appOrigin);
        return existing;
      }
      const cached = readCachedEmbedToken();
      if (isEmbedTokenFresh(cached)) {
        preloadOnStepSdk(cached.appOrigin);
        embedInfoRef.current = cached;
        setEmbedInfo(cached);
        return cached;
      }
      if (!embedFetchRef.current) {
        embedFetchRef.current = fetchEmbedToken()
          .then((res) => {
            embedInfoRef.current = res;
            setEmbedInfo(res);
            if (isEmbedTokenFresh(res)) {
              writeCachedEmbedToken(res);
              preloadOnStepSdk(res.appOrigin);
            }
            return res;
          })
          .catch((): EmbedTokenResponse => {
            const fallback: EmbedTokenResponse = { enabled: false };
            embedInfoRef.current = fallback;
            setEmbedInfo(fallback);
            return fallback;
          })
          .finally(() => {
            embedFetchRef.current = null;
          });
      }
      return embedFetchRef.current;
    }, []);

  const openPollSession = useCallback(
    async (pollId: string, opts?: { firstVisit?: boolean }) => {
      const sessionReqId = (sessionReqRef.current += 1);
      const resultsReqId = (resultsReqRef.current += 1);
      setBusy(true);
      setError(null);
      setResults(resultsCacheRef.current.get(pollId) ?? null);
      setDraftBallot(null);
      setSuggestedOption(null);
      setFeedDrawerOpen(false);
      setCommentDraftFromAgent(null);
      setDraft("");
      setIsFirstVisit(Boolean(opts?.firstVisit));
      setActivePollId(pollId);
      setView("poll");
      void loadComments(pollId, "balanced");
      void fetchResults(pollId)
        .then((res) => {
          resultsCacheRef.current.set(pollId, res.results);
          if (resultsReqRef.current === resultsReqId) {
            setResults(res.results);
          }
        })
        .catch(() => {
          // Results graphic is best-effort on load.
        });
      try {
        const [{ session: created }, tokenRes] = await Promise.all([
          startSession(pollId),
          ensureEmbedToken(),
        ]);
        if (sessionReqRef.current !== sessionReqId) return;
        setSession(created);
        if (isEmbedTokenFresh(tokenRes)) {
          setChatMode("embed");
        } else {
          setChatMode("builtin");
        }
      } catch (err) {
        if (sessionReqRef.current !== sessionReqId) return;
        setSession(null);
        setError(
          err instanceof Error ? err.message : "Could not start poll chat.",
        );
      } finally {
        if (sessionReqRef.current === sessionReqId) {
          setBusy(false);
        }
      }
    },
    [ensureEmbedToken, loadComments],
  );

  const loadInitialPolls = useCallback(async () => {
    setLoading(true);
    setError(null);
    const tokenPromise = ensureEmbedToken();
    try {
      const data = await fetchPolls();
      const loaded = Array.isArray(data?.polls) ? data.polls : [];
      setPolls(loaded);
      const trending = pickTrendingPoll(loaded);
      if (trending) {
        const firstVisit = Boolean(initialFirstVisitRef.current);
        if (firstVisit) markSeenIntro();
        await tokenPromise;
        void openPollSession(trending.id, { firstVisit });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load polls.");
    } finally {
      setLoading(false);
    }
  }, [ensureEmbedToken, openPollSession]);

  useEffect(() => {
    if (embedInfo?.enabled && embedInfo.appOrigin) {
      preloadOnStepSdk(embedInfo.appOrigin);
    }
  }, [embedInfo?.enabled, embedInfo?.appOrigin]);

  useEffect(() => {
    void loadInitialPolls();
  }, [loadInitialPolls]);

  useEffect(() => {
    if (!feedDrawerOpen) return;
    feedPreviousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    feedDrawerRef.current?.focus();

    const onKey = (e: globalThis.KeyboardEvent) => {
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
      if (prev && prev.isConnected) {
        prev.focus();
      }
    };
  }, [feedDrawerOpen]);

  useEffect(() => {
    // Scroll only the message list, so the Question card above stays in view.
    const box = messagesEndRef.current?.parentElement;
    if (!box || typeof box.scrollTo !== "function") return;
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.scrollTo({
      top: box.scrollHeight,
      behavior: reduced ? "auto" : "smooth",
    });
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
      if (updated.state === "confirming" && updated.proposal && activePoll) {
        const { proposal } = updated;
        if (proposal.isNewOption) {
          setSuggestedOption({
            label: proposal.optionLabel,
            summary: proposal.summary,
          });
        } else {
          setDraftBallot(
            draftForOption(activePoll.method ?? "single", proposal.optionId),
          );
        }
        focusQuestion();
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

  const handleSelectTrending = async (
    optionId: string,
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!activePoll?.themes.some((t) => t.optionId === optionId)) {
      return { ok: false, error: "Unknown option for this poll" };
    }
    setDraftBallot(draftForOption(activePoll.method ?? "single", optionId));
    focusQuestion();
    return { ok: true };
  };

  const handleAddOption = async (
    label: string,
    summary?: string,
  ): Promise<{ ok: true; optionId: string } | { ok: false; error: string }> => {
    if (!activePollId || busy) {
      return { ok: false, error: "Please wait a moment and try again" };
    }
    setBusy(true);
    try {
      const added = await addPollOption(activePollId, label, summary);
      updatePollThemes(activePollId, added.themes);
      setSuggestedOption(null);
      return { ok: true, optionId: added.option.optionId };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Could not add answer",
      };
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitBallot = async (
    pairs: VotePair[],
  ): Promise<SaveOutcome> => {
    if (!session || busy) {
      return { ok: false, error: "Please wait a moment" };
    }
    setBusy(true);
    try {
      const res = await submitBallot(session.id, pairs);
      setSession(res.session);
      setResults(res.results);
      if (activePollId) {
        resultsCacheRef.current.set(activePollId, res.results);
      }
      setDraftBallot(null);
      if (res.themes && activePollId) {
        updatePollThemes(activePollId, res.themes, res.results.totalVotes);
      }
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error:
          err instanceof Error ? err.message : "Could not record your vote",
      };
    } finally {
      setBusy(false);
    }
  };

  const handleGetResults = async (): Promise<PollResults | null> => {
    if (!activePollId) return null;
    try {
      const res = await fetchResults(activePollId);
      resultsCacheRef.current.set(activePollId, res.results);
      setResults(res.results);
      return res.results;
    } catch {
      return null;
    }
  };

  const handleBridgeProposeBallot = (pairs: VotePair[]) => {
    setDraftBallot(pairs);
    focusQuestion();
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
      commentsCacheRef.current.delete(activePollId);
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
      commentsCacheRef.current.delete(activePollId);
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
    if (!activePollId || !activePoll) {
      return { ok: false, error: "No active poll" };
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
      setDraftBallot(
        draftForOption(activePoll.method ?? "single", added.option.optionId),
      );
      focusQuestion();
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

  const embedReady = isEmbedTokenFresh(embedInfo);
  const pollForEmbed = activePoll ?? polls[0] ?? null;
  const showHome = view === "home";
  const showEmbedPane = !showHome && chatMode === "embed" && embedReady;
  const activeReference = activePoll ? getPollReference(activePoll) : null;
  const matchedResults =
    results && activePoll && results.pollId === activePoll.id ? results : null;
  const briefCounts = matchedResults?.counts?.slice(0, 3) ?? [];
  const briefTotal = matchedResults?.totalVotes ?? 0;

  const query = searchQuery.trim().toLowerCase();
  const filteredPolls = query
    ? polls.filter(
        (p) =>
          p.title.toLowerCase().includes(query) ||
          p.prompt.toLowerCase().includes(query) ||
          p.themes.some((t) => t.label.toLowerCase().includes(query)),
      )
    : polls;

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
      {showHome && (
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

          {filteredPolls.length === 0 ? (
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
              {filteredPolls.map((poll) => (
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
      )}

      <main className="chat-pane" hidden={showHome}>
        <header className="chat-header">
          <div className="header-left">
            <button
              type="button"
              className="back-link"
              onClick={() => {
                setDraftBallot(null);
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
                onClick={focusQuestion}
                disabled={!session}
              >
                {session?.state === "recorded" ? "Vote / Results" : "Vote"}
              </button>
            )}
            {embedReady && (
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

        {activePoll && activeReference && (
          <section
            className="poll-brief-strip"
            aria-label="Poll snapshot and reference"
          >
            <div className="poll-brief-bars">
              {briefCounts.length > 0
                ? briefCounts.map((row) => {
                    const pct =
                      briefTotal > 0
                        ? Math.round((row.count / briefTotal) * 100)
                        : 0;
                    return (
                      <div key={row.optionId} className="poll-brief-bar-item">
                        <span className="poll-brief-bar-label">
                          {row.label}
                        </span>
                        <span
                          className="poll-brief-bar-track"
                          aria-hidden="true"
                        >
                          <span
                            className="poll-brief-bar-fill"
                            style={{ width: `${pct}%` }}
                          />
                        </span>
                        <span className="poll-brief-bar-pct">{pct}%</span>
                      </div>
                    );
                  })
                : activePoll.themes.slice(0, 3).map((theme) => (
                    <span key={theme.optionId} className="theme-chip">
                      {theme.label}
                    </span>
                  ))}
            </div>
            <a
              className="poll-ref-link"
              href={activeReference.url}
              target="_blank"
              rel="noreferrer"
            >
              Learn more: {activeReference.label}{" "}
              <span aria-hidden="true">↗</span>
            </a>
          </section>
        )}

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

        {(activePoll || embedReady) && (
          <div className="poll-workspace">
            {activePoll && (
              <QuestionCard
                poll={activePoll}
                session={session}
                results={matchedResults}
                draftPairs={draftBallot}
                suggestedOption={suggestedOption}
                focusRequest={questionFocus}
                busy={busy}
                onLockIn={handleSubmitBallot}
                onAddOption={handleAddOption}
              />
            )}
            <div className="ai-column">
              {embedReady &&
                embedInfo?.embedToken &&
                embedInfo.appOrigin &&
                pollForEmbed && (
                  <EmbedChatPane
                    poll={pollForEmbed}
                    embedToken={embedInfo.embedToken}
                    appOrigin={embedInfo.appOrigin}
                    results={results}
                    comments={comments}
                    isFirstVisit={isFirstVisit}
                    hidden={!showEmbedPane}
                    onAuthError={() => {
                      clearCachedEmbedToken();
                      embedInfoRef.current = null;
                      setEmbedInfo(null);
                      void ensureEmbedToken();
                    }}
                    onSelectOption={handleSelectTrending}
                    onProposeBallot={handleBridgeProposeBallot}
                    onGetResults={handleGetResults}
                    onGetComments={handleBridgeGetComments}
                    onProposeComment={handleBridgeProposeComment}
                    onAddAndSelectOption={handleBridgeAddAndSelect}
                  />
                )}
              {!showEmbedPane && activePoll && (
                <div className="builtin-chat-card">
                  <section
                    className="messages"
                    aria-label="Poll conversation"
                    aria-live="polite"
                  >
                    {isFirstVisit && (
                      <div className="bubble assistant">
                        <div>
                          Welcome to Online Democracy Commons! Neighbors use
                          this space to discuss local ideas and vote together.
                          Answer the question above, or share your view below.
                        </div>
                      </div>
                    )}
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
                  onOpenVote={focusQuestion}
                  onEndorseComment={handleEndorseComment}
                  draftFromAgent={commentDraftFromAgent}
                  onPostComment={handlePostComment}
                />
              </div>
            </aside>
          </div>
        )}
      </main>
    </div>
  );
}
