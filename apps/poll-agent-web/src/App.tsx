import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  addPollOption,
  checkAccess,
  authChangeKey,
  notifyOtherTabs,
  type Access,
  endorseComment,
  fetchComments,
  fetchMyVote,
  fetchPolls,
  fetchResults,
  postComment,
  sendMessage,
  startSession,
  submitBallot,
  type CommentSort,
  type PollComment,
  type PollResults,
  type PollSession,
  type PollSummary,
  type PollTheme,
  type VotePair,
} from "./api.js";
import { Account } from "./Account.js";
import { CreatePoll } from "./CreatePoll.js";
import { ConversationFeed } from "./ConversationFeed.js";
import { Drawer, PanelToggleIcon } from "./Drawer.js";
import { LeftNav } from "./LeftNav.js";
import {
  EmbedChatPane,
  PollChatSummary,
  QuestionChips,
  type ChatSuggestion,
} from "./EmbedChatPane.js";
import { scrollBehavior } from "./scrollBehavior.js";
import { ArticleCard, FoldedPoll, NextPollCard } from "./PathCards.js";
import { PollCard, type SaveOutcome } from "./PollCard.js";
import { keepOrder } from "./pollThemes.js";
import { UNSURE_ID, draftForOption } from "./questionAnswer.js";
import { useCards } from "./useCards.js";
import { useMyVote } from "./useMyVote.js";
import { useEmbedToken } from "./useEmbedToken.js";

const SEEN_INTRO_KEY = "odc_poll_agent_seen_intro_v1";
const AI_DRAWER_OPEN_KEY = "odc_poll_agent_ai_drawer_open_v1";
const LEFT_NAV_OPEN_KEY = "odc_poll_agent_left_nav_open_v1";
const DESKTOP_DRAWER_MEDIA = "(min-width: 1100px)";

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

function ballotKey(ballot: VotePair[] | null): string {
  return (
    ballot
      ?.map((p) => `${p.optionId}:${p.value}`)
      .sort()
      .join(",") ?? ""
  );
}

function foldedAnswer(
  poll: PollSummary,
  ballot: VotePair[],
  results: PollResults | undefined,
) {
  if (poll.method === "approval" && ballot.length > 1) {
    const byId = new Map(poll.themes.map((t) => [t.optionId, t.label]));
    const picks = ballot.flatMap((p) => byId.get(p.optionId) ?? []);
    if (picks.length) return `You picked ${picks.join(", ")}`;
  }
  const pick = poll.themes.find((t) => t.optionId === ballot[0]?.optionId);
  if (!pick || poll.method === "ranked" || poll.method === "score") {
    return "Your vote is saved.";
  }
  const row = results?.counts.find((c) => c.optionId === pick.optionId);
  const picked = `You picked ${pick.label}`;
  if (!row || !results?.totalVotes || pick.optionId === UNSURE_ID) {
    return picked;
  }
  const share = row.share ?? row.count / results.totalVotes;
  return `${picked} · ${Math.round(share * 100)}% agree`;
}

function readDrawerPreference(key: string): boolean {
  try {
    return window.sessionStorage.getItem(key) !== "0";
  } catch {
    return true;
  }
}

function writeDrawerPreference(key: string, open: boolean): void {
  try {
    window.sessionStorage.setItem(key, open ? "1" : "0");
  } catch {
    // The drawer still works when storage is unavailable.
  }
}

function useDrawerMedia(query: string): boolean {
  const [desktop, setDesktop] = useState(
    () =>
      typeof window !== "undefined" &&
      Boolean(window.matchMedia?.(query).matches),
  );
  useEffect(() => {
    const mql = window.matchMedia?.(query);
    if (!mql) return;
    setDesktop(mql.matches);
    const onChange = (e: MediaQueryListEvent) => setDesktop(e.matches);
    mql.addEventListener?.("change", onChange);
    return () => mql.removeEventListener?.("change", onChange);
  }, [query]);
  return desktop;
}

function AiSparkleIcon() {
  return (
    <svg
      className="drawer-title-icon"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 1.75 9.35 5.65 13.25 7 9.35 8.35 8 12.25 6.65 8.35 2.75 7 6.65 5.65 8 1.75Z" />
      <path d="M12.75 11.25v2M11.75 12.25h2" />
    </svg>
  );
}

export function App() {
  const [access, setAccess] = useState<Access | null>(null);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState(() =>
    new URLSearchParams(location.search).get("signIn") === "failed"
      ? "Sign-in failed. Try again with Pulse."
      : "",
  );
  const current = useRef(new URLSearchParams(location.search).get("poll"));
  useEffect(() => {
    if (access !== null) return;
    let live = true;
    void checkAccess().then((next) => {
      if (!live) return;
      setAccess(next);
    });
    return () => {
      live = false;
    };
  }, [access, revision]);
  useEffect(() => {
    const url = new URL(location.href);
    if (url.searchParams.get("signIn") === "failed") {
      url.searchParams.delete("signIn");
      history.replaceState(history.state, "", url);
    }
    if (location.hash === "#connected") {
      history.replaceState(
        history.state,
        "",
        location.pathname + location.search,
      );
      notifyOtherTabs();
    }
    const changed = (event: StorageEvent) => {
      if (event.key !== authChangeKey) return;
      setNotice("");
      setAccess(null);
      setRevision((previous) => previous + 1);
    };
    window.addEventListener("storage", changed);
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setNotice("");
      setAccess(null);
      setRevision((previous) => previous + 1);
    };
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("storage", changed);
      window.removeEventListener("pageshow", restore);
    };
  }, []);
  useEffect(() => {
    const expire = () => {
      setNotice("Your session ended. Sign in again.");
      setAccess("guest");
    };
    if (access === "member")
      window.addEventListener("poll-agent:signed-out", expire);
    return () => window.removeEventListener("poll-agent:signed-out", expire);
  }, [access]);
  if (access === null)
    return (
      <main className="state-panel" aria-busy="true">
        Checking sign-in…
      </main>
    );
  // Drop all voter-specific data on a session change, including pending edits.
  return (
    <Workspace
      key={access}
      access={access}
      initialPoll={current.current}
      onPollChange={(id) => {
        current.current = id;
      }}
      notice={
        notice === "Sign-in failed. Try again with Pulse." &&
        access === "member"
          ? "Sign-in failed. Your previous session is still active."
          : notice
      }
      onRefresh={(reason?: string) => {
        setNotice(reason ?? "");
        setAccess(null);
      }}
    />
  );
}

const signInRequired = () => ({
  ok: false,
  error: "Sign in to vote or comment.",
});
const refuseWrite = async () => signInRequired();

export function Workspace({
  access = "anonymous",
  initialPoll = null,
  onPollChange,
  notice = "",
  onRefresh = () => {},
}: {
  access?: Access;
  initialPoll?: string | null;
  onPollChange?: (id: string) => void;
  notice?: string;
  onRefresh?: (reason?: string) => void;
}) {
  const readOnly = access === "guest" || access === "unavailable";
  const initialId = useRef(initialPoll);
  const onPollRef = useRef(onPollChange);

  const [polls, setPolls] = useState<PollSummary[]>([]);
  const [view, setView] = useState<"home" | "poll" | "create">("home");
  const [searchQuery, setSearchQuery] = useState("");
  const [activePollId, setActivePollId] = useState<string | null>(null);
  const [session, setSession] = useState<PollSession | null>(null);
  const [results, setResults] = useState<PollResults | null>(null);
  const [draftBallot, setDraftBallot] = useState<VotePair[] | null>(null);
  const [suggestion, setSuggestion] = useState<ChatSuggestion | null>(null);
  /** Poll visits with an answer being added or a comment being posted. */
  const writesRef = useRef<number[]>([]);
  const [suggestedOption, setSuggestedOption] = useState<{
    label: string;
    summary?: string;
  } | null>(null);
  const [questionFocus, setQuestionFocus] = useState(0);
  const guestCard = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!questionFocus) return;
    guestCard.current?.scrollIntoView?.({ block: "start" });
    guestCard.current?.focus();
  }, [questionFocus]);
  const [startEditing, setStartEditing] = useState(false);
  const [thinking, setThinking] = useState(false);
  const activeSession = session?.pollId === activePollId ? session : null;
  const recordedBallot = activeSession?.recordedBallot;
  const myVote = useMyVote(activePollId, activeSession?.id ?? null);
  const [answers, setAnswers] = useState(() => new Map<string, VotePair[]>());
  const rawBallot =
    recordedBallot ??
    myVote ??
    (activePollId ? answers.get(activePollId) : null) ??
    null;
  // Key by poll and ballot contents so equivalent refetches preserve edits.
  const savedBallotKey = `${activePollId ?? ""}\n${ballotKey(rawBallot)}`;
  const savedBallot = useMemo(() => rawBallot, [savedBallotKey]);
  const [pathReady, setPathReady] = useState(false);
  const checkedPathRef = useRef(false);
  const cards = useCards(activePollId);
  const isDesktop = useDrawerMedia(DESKTOP_DRAWER_MEDIA);
  const [railOpen, setRailOpen] = useState(() =>
    readDrawerPreference(LEFT_NAV_OPEN_KEY),
  );
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const navToggleRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (isDesktop) setMobileNavOpen(false);
  }, [isDesktop]);
  const isDesktopRef = useRef(isDesktop);
  isDesktopRef.current = isDesktop;
  const [aiDrawerOpen, setAiDrawerOpen] = useState<boolean>(
    () => isDesktop && readDrawerPreference(AI_DRAWER_OPEN_KEY),
  );
  const aiDrawerRef = useRef<HTMLElement | null>(null);
  const aiEdgeRef = useRef<HTMLButtonElement>(null);
  const [comments, setComments] = useState<PollComment[]>([]);
  const [endorsedCommentIds, setEndorsedCommentIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [endorsingCommentIds, setEndorsingCommentIds] = useState<Set<string>>(
    () => new Set(),
  );
  const endorsingRef = useRef<Set<string>>(new Set());
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [commentDraftFromAgent, setCommentDraftFromAgent] = useState<{
    content: string;
    anonymous?: boolean;
  } | null>(null);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [savingVote, setSavingVote] = useState(false);
  const savingVoteRef = useRef(false);
  const [ballotLookupFailed, setBallotLookupFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const {
    embedInfo,
    embedAuthError,
    embedEnabled,
    embedReady,
    showBuiltinChat,
    embedAttempt,
    ensureEmbedToken,
    handleEmbedReady,
    handleEmbedAuthError,
    retryEmbed,
  } = useEmbedToken();
  const [isFirstVisit, setIsFirstVisit] = useState(false);
  const resultsCacheRef = useRef<Map<string, PollResults>>(new Map());
  const commentsCacheRef = useRef<
    Map<string, { comments: PollComment[]; endorsedIds: string[] }>
  >(new Map());
  const initialFirstVisitRef = useRef<boolean | null>(null);
  if (initialFirstVisitRef.current === null) {
    initialFirstVisitRef.current = !hasSeenIntro();
  }
  const resultsReqRef = useRef(0);
  const sessionReqRef = useRef(0);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const commentsReqRef = useRef(0);
  const conversationRef = useRef<HTMLElement | null>(null);
  const browseHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const browseLinkRef = useRef<HTMLAnchorElement | null>(null);
  const returnToBrowseLinkRef = useRef(false);
  const [revealReply, setRevealReply] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  // Close the modal drawer so the voter can tap an answer on a Pick one poll
  // or use Confirm on other polls.
  const focusQuestion = useCallback(() => {
    if (!isDesktopRef.current) setAiDrawerOpen(false);
    setQuestionFocus((n) => n + 1);
  }, []);

  function openAiDrawer() {
    setAiDrawerOpen(true);
    writeDrawerPreference(AI_DRAWER_OPEN_KEY, true);
  }

  function closeAiDrawer() {
    setAiDrawerOpen(false);
    writeDrawerPreference(AI_DRAWER_OPEN_KEY, false);
  }

  const loadComments = useCallback(
    async (pollId: string, sort: CommentSort) => {
      const reqId = (commentsReqRef.current += 1);
      const cached =
        sort === "balanced" ? commentsCacheRef.current.get(pollId) : undefined;
      if (cached) {
        setComments(cached.comments);
        setEndorsedCommentIds(new Set(cached.endorsedIds));
        setCommentsLoading(false);
      } else {
        setComments([]);
        setEndorsedCommentIds(new Set());
        setCommentsLoading(true);
      }
      setCommentsError(null);
      try {
        const res = await fetchComments(pollId, sort);
        if (commentsReqRef.current !== reqId) return;
        setComments(res.comments);
        setEndorsedCommentIds(new Set(res.endorsedCommentIds ?? []));
        if (sort === "balanced") {
          commentsCacheRef.current.set(pollId, {
            comments: res.comments,
            endorsedIds: res.endorsedCommentIds ?? [],
          });
        }
      } catch (err) {
        if (commentsReqRef.current !== reqId) return;
        if (!cached) setComments([]);
        setCommentsError(
          err instanceof Error ? err.message : "Could not load comments.",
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
                themes: keepOrder(p.themes, themes),
                ...(totalVotes !== undefined ? { totalVotes } : {}),
              }
            : p,
        ),
      );
    },
    [],
  );

  const handleRetryEmbed = useCallback(() => {
    aiDrawerRef.current?.focus({ preventScroll: true });
    retryEmbed();
  }, [retryEmbed]);

  const openPollSession = useCallback(
    async (
      pollId: string,
      opts?: {
        firstVisit?: boolean;
        startEditing?: boolean;
        checkSavedBallot?: boolean;
      },
    ) => {
      if (savingVoteRef.current) return;
      const sessionReqId = (sessionReqRef.current += 1);
      const resultsReqId = (resultsReqRef.current += 1);
      setBusy(true);
      setBallotLookupFailed(false);
      setError(null);
      setResults(resultsCacheRef.current.get(pollId) ?? null);
      setDraftBallot(null);
      setSuggestion(null);
      setSuggestedOption(null);
      setCommentDraftFromAgent(null);
      setDraft("");
      setThinking(false);
      setRevealReply(false);
      setChatError(null);
      setSession(null);
      setStartEditing(Boolean(opts?.startEditing));
      setIsFirstVisit(Boolean(opts?.firstVisit));
      setActivePollId(pollId);
      onPollRef.current?.(pollId);
      setView("poll");
      void loadComments(pollId, "balanced");
      if (readOnly) {
        setBusy(false);
        void ensureEmbedToken();
        return;
      }
      void fetchResults(pollId)
        .then((res) => {
          if (resultsReqRef.current === resultsReqId) {
            resultsCacheRef.current.set(pollId, res.results);
            setResults(res.results);
          }
        })
        .catch(() => {
          // Results graphic is best-effort on load.
        });
      try {
        let created: PollSession | null = null;
        let sessionError: string | null = null;
        try {
          ({ session: created } = await startSession(pollId));
        } catch (err) {
          sessionError =
            err instanceof Error ? err.message : "Could not start poll chat.";
        }
        if (sessionReqRef.current !== sessionReqId) return;
        // Check the voter's cookie before enabling edits on the recovery path.
        if (!created || opts?.checkSavedBallot) {
          const { ballot } = await fetchMyVote(pollId);
          if (sessionReqRef.current !== sessionReqId) return;
          if (ballot?.length) {
            setAnswers((prev) => new Map(prev).set(pollId, ballot));
          }
        }
        setSession(created);
        setError(sessionError);
      } catch {
        if (sessionReqRef.current !== sessionReqId) return;
        setBallotLookupFailed(true);
      } finally {
        if (sessionReqRef.current === sessionReqId) {
          setBusy(false);
          // The poll session establishes the voter cookie before the embed token is minted.
          void ensureEmbedToken();
        }
      }
    },
    [ensureEmbedToken, loadComments, readOnly],
  );

  const loadInitialPolls = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchPolls();
      const loaded = Array.isArray(data?.polls) ? data.polls : [];
      setPolls(loaded);
      const trending =
        loaded.find((p) => p.id === initialId.current) ??
        pickTrendingPoll(loaded);
      if (trending) {
        const firstVisit = Boolean(initialFirstVisitRef.current);
        if (firstVisit) markSeenIntro();
        void openPollSession(trending.id, { firstVisit });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load polls.");
    } finally {
      setLoading(false);
    }
  }, [openPollSession]);

  useEffect(() => {
    void loadInitialPolls();
  }, [loadInitialPolls]);

  // Keeps a returning voter's ballot while a new chat session refetches it.
  useEffect(() => {
    const ballot = recordedBallot ?? myVote;
    if (!activePollId || !ballot?.length) return;
    setAnswers((prev) =>
      prev.get(activePollId) === ballot
        ? prev
        : new Map(prev).set(activePollId, ballot),
    );
  }, [activePollId, recordedBallot, myVote]);

  // The first session establishes the voter cookie for the other polls' ballots.
  useEffect(() => {
    if (!session || checkedPathRef.current) return;
    checkedPathRef.current = true;
    const otherPolls = polls.filter((poll) => poll.id !== session.pollId);
    void Promise.all(
      otherPolls.map(async ({ id }) => {
        const ballot = (await fetchMyVote(id).catch(() => null))?.ballot;
        if (!ballot?.length) return;
        const tally = await fetchResults(id).catch(() => null);
        if (tally) resultsCacheRef.current.set(id, tally.results);
        setAnswers((prev) =>
          prev.has(id) ? prev : new Map(prev).set(id, ballot),
        );
      }),
    ).finally(() => setPathReady(true));
  }, [polls, session]);

  useEffect(() => {
    // Keep chat scrolling inside the drawer.
    const box = messagesEndRef.current?.parentElement;
    if (!box || typeof box.scrollTo !== "function") return;
    box.scrollTo({ top: box.scrollHeight, behavior: scrollBehavior() });
  }, [session?.messages.length, session?.state, thinking, results]);

  // Reveal each suggested reply or send error once.
  useEffect(() => {
    if (!revealReply || thinking) return;
    const items = conversationRef.current?.querySelectorAll(
      ".bubble, [role=alert]",
    );
    items?.[items.length - 1]?.scrollIntoView?.({
      block: "nearest",
      behavior: scrollBehavior(),
    });
    setRevealReply(false);
  }, [revealReply, thinking]);

  // All polls opens at the top with focus on its heading; going back
  // returns focus to the All polls link.
  const shownViewRef = useRef(view);
  useEffect(() => {
    if (shownViewRef.current === view) return;
    shownViewRef.current = view;
    if (view === "home") {
      window.scrollTo({ top: 0 });
      browseHeadingRef.current?.focus();
    } else if (returnToBrowseLinkRef.current) {
      returnToBrowseLinkRef.current = false;
      browseLinkRef.current?.focus();
    }
  }, [view]);

  const activePoll = polls.find((p) => p.id === activePollId) ?? null;

  const askSuggested = (question: string, chip: HTMLButtonElement) => {
    chip.focus();
    void submitMessage(question, true);
  };

  const submitMessage = async (question = draft, reveal = false) => {
    const text = question.trim();
    const current = activeSession;
    if (
      !current ||
      !text ||
      busy ||
      (current.state !== "recorded" && current.turnCount >= current.maxTurns)
    ) {
      return;
    }
    const request = sessionReqRef.current;
    setBusy(true);
    setThinking(true);
    setRevealReply(reveal);
    setChatError(null);
    try {
      // The server closes a chat session when a vote is saved.
      const chat =
        current.state === "recorded"
          ? (await startSession(current.pollId)).session
          : current;
      if (sessionReqRef.current !== request) return;
      setSession(chat);
      const { session: updated } = await sendMessage(chat.id, text);
      if (sessionReqRef.current !== request) return;
      setSession(updated);
      const proposal = updated.state === "confirming" ? updated.proposal : null;
      if (proposal?.isNewOption) {
        suggestOption({
          label: proposal.optionLabel,
          summary: proposal.summary,
        });
        setRevealReply(false);
      } else if (proposal && prefillOption(proposal.optionId)) {
        setRevealReply(false);
      }
      if (question === draft) setDraft("");
    } catch {
      if (sessionReqRef.current === request) {
        setChatError("Couldn't send. Try again.");
        setDraft((previous) => (previous.trim() ? previous : text));
        setRevealReply(true);
      }
    } finally {
      if (sessionReqRef.current === request) {
        setBusy(false);
        setThinking(false);
      }
    }
  };

  const handleNewChat = async () => {
    if (!activeSession || busy) return;
    const request = ++sessionReqRef.current;
    setBusy(true);
    setChatError(null);
    try {
      const { session: created } = await startSession(activeSession.pollId);
      if (sessionReqRef.current !== request) return;
      setSession(created);
      setDraft("");
      setIsFirstVisit(false);
    } catch {
      if (sessionReqRef.current !== request) return;
      setChatError("Couldn't start a new chat. Try again.");
      setRevealReply(true);
    } finally {
      if (sessionReqRef.current === request) setBusy(false);
    }
  };

  // The chat hears what became of its latest suggestion.
  const suggested = (kind: ChatSuggestion["kind"]) =>
    setSuggestion({ kind, outcome: "waiting" });
  const settleSuggestion = (
    kind: ChatSuggestion["kind"],
    outcome: ChatSuggestion["outcome"],
  ) =>
    setSuggestion((now) =>
      now?.kind === kind && now.outcome === "waiting" ? { kind, outcome } : now,
    );

  // The filled-in row scrolls to itself and takes focus.
  const suggestOption = (option: { label: string; summary?: string }) => {
    if (!isDesktopRef.current) setAiDrawerOpen(false);
    setSuggestedOption(option);
    suggested("answer");
  };

  // A new suggestion would be lost under a save that is still running.
  const refuseWhileSaving = (): { ok: false; error: string } | null =>
    savingVoteRef.current || writesRef.current.includes(sessionReqRef.current)
      ? { ok: false, error: "The page is busy. Try again in a moment." }
      : null;

  // Pre-fill one suggested option and focus the card. A score poll cannot be
  // answered by one option, so the voter's taps and focus are left alone.
  const prefillOption = (optionId: string): boolean => {
    const pairs = draftForOption(activePoll?.method ?? "single", optionId);
    if (pairs.length === 0) return false;
    setDraftBallot(pairs);
    suggested("vote");
    focusQuestion();
    return true;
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
    const refused = refuseWhileSaving();
    if (refused) return refused;
    return prefillOption(optionId)
      ? { ok: true }
      : { ok: false, error: "Score polls need a rating for each answer" };
  };

  const handleAddOption = async (
    label: string,
    summary?: string,
  ): Promise<{ ok: true; optionId: string } | { ok: false; error: string }> => {
    if (!activePollId || busy) {
      return { ok: false, error: "Please wait a moment and try again" };
    }
    const sessionReqId = sessionReqRef.current;
    writesRef.current.push(sessionReqId);
    setBusy(true);
    try {
      const added = await addPollOption(activePollId, label, summary);
      updatePollThemes(activePollId, added.themes);
      if (sessionReqRef.current === sessionReqId) {
        setSuggestedOption(null);
        settleSuggestion("answer", "saved");
      }
      return { ok: true, optionId: added.option.optionId };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Could not add answer",
      };
    } finally {
      writesRef.current.splice(writesRef.current.indexOf(sessionReqId), 1);
      if (sessionReqRef.current === sessionReqId) setBusy(false);
    }
  };

  const handleSubmitBallot = async (
    pairs: VotePair[],
  ): Promise<SaveOutcome> => {
    if (!activePollId || busy || savingVoteRef.current || ballotLookupFailed) {
      return { ok: false, error: "Please wait a moment" };
    }
    const pollId = activePollId;
    const sessionReqId = sessionReqRef.current;
    savingVoteRef.current = true;
    setSavingVote(true);
    setBusy(true);
    try {
      let votingSession = activeSession;
      if (!votingSession) {
        votingSession = (await startSession(pollId)).session;
        if (
          sessionReqRef.current !== sessionReqId ||
          votingSession.pollId !== pollId
        ) {
          return { ok: false, error: "Poll changed" };
        }
        setSession(votingSession);
        setError(null);
      }
      const res = await submitBallot(votingSession.id, pairs);
      const ballot = res.session.recordedBallot ?? pairs;
      setAnswers((prev) => new Map(prev).set(pollId, ballot));
      resultsCacheRef.current.set(pollId, res.results);
      if (res.themes) {
        updatePollThemes(pollId, res.themes, res.results.totalVotes);
      }
      if (
        sessionReqRef.current !== sessionReqId ||
        res.session.pollId !== pollId
      ) {
        return { ok: false, error: "Poll changed" };
      }
      resultsReqRef.current += 1;
      setSession(res.session);
      setResults(res.results);
      setDraftBallot(null);
      settleSuggestion("vote", "saved");
      setStartEditing(false);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error:
          err instanceof Error ? err.message : "Could not record your vote",
      };
    } finally {
      savingVoteRef.current = false;
      setSavingVote(false);
      if (sessionReqRef.current === sessionReqId) {
        setBusy(false);
      }
    }
  };

  const handleGetResults = async (): Promise<PollResults | null> => {
    if (!activePollId) return null;
    const request = ++resultsReqRef.current;
    try {
      const res = await fetchResults(activePollId);
      if (resultsReqRef.current === request) {
        resultsCacheRef.current.set(activePollId, res.results);
        setResults(res.results);
      }
      return res.results;
    } catch {
      return null;
    }
  };

  const handleBridgeProposeBallot = (pairs: VotePair[]) => {
    const refused = refuseWhileSaving();
    if (refused) return refused;
    setDraftBallot(pairs);
    suggested("vote");
    focusQuestion();
    return { ok: true };
  };

  const handleEndorseComment = async (commentId: string) => {
    if (!activePollId || endorsingRef.current.has(commentId)) return;
    const sessionReqId = sessionReqRef.current;
    endorsingRef.current.add(commentId);
    setEndorsingCommentIds(new Set(endorsingRef.current));
    try {
      const { comment, endorsed } = await endorseComment(
        activePollId,
        commentId,
      );
      commentsCacheRef.current.delete(activePollId);
      if (sessionReqId !== sessionReqRef.current) return;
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
      if (sessionReqId === sessionReqRef.current) {
        setError(
          err instanceof Error ? err.message : "Could not update upvote.",
        );
      }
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
    const sessionReqId = sessionReqRef.current;
    writesRef.current.push(sessionReqId);
    try {
      const { comment } = await postComment(activePollId, input);
      commentsCacheRef.current.delete(activePollId);
      if (sessionReqId === sessionReqRef.current) {
        setComments((prev) => [
          comment,
          ...prev.filter((c) => c.id !== comment.id),
        ]);
        setCommentDraftFromAgent((draft) =>
          draft === commentDraftFromAgent ? null : draft,
        );
        settleSuggestion("comment", "saved");
      }
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Could not post comment.",
      };
    } finally {
      writesRef.current.splice(writesRef.current.indexOf(sessionReqId), 1);
    }
  };

  const handleBridgeGetComments = async (
    sort: CommentSort = "balanced",
  ): Promise<PollComment[] | null> => {
    if (!activePollId) return null;
    const reqId = commentsReqRef.current;
    try {
      const res = await fetchComments(activePollId, sort);
      if (commentsReqRef.current !== reqId) return null;
      setComments(res.comments);
      setEndorsedCommentIds(new Set(res.endorsedCommentIds ?? []));
      return res.comments;
    } catch {
      return null;
    }
  };

  const handleBridgeProposeComment = (input: {
    content: string;
    anonymous?: boolean;
  }) => {
    const refused = refuseWhileSaving();
    if (refused) return refused;
    setCommentDraftFromAgent(input);
    suggested("comment");
    if (!isDesktopRef.current) setAiDrawerOpen(false);
    return { ok: true };
  };

  const handleBridgeProposeOption = (label: string, summary?: string) => {
    const refused = refuseWhileSaving();
    if (refused) return refused;
    suggestOption({ label, ...(summary ? { summary } : {}) });
    return { ok: true };
  };

  const account = (
    <>
      {notice && (
        <div className="error-banner" role="alert">
          {notice}
        </div>
      )}
      <Account
        access={access}
        pollId={activePollId}
        busy={savingVote}
        onRefresh={onRefresh}
      />
    </>
  );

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
        {account}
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

  const showHome = view === "home";
  const canCreate = access === "member";
  const showCreate = view === "create" && canCreate;
  const showPoll = !showHome && !showCreate;
  const cardContent =
    cards.status === "ready" && cards.cards.pollId === activePollId
      ? cards.cards
      : null;
  const hasVoted = Boolean(savedBallot?.length);
  const article = hasVoted ? cardContent?.articles[0] : undefined;
  const activeIndex = polls.findIndex(({ id }) => id === activePollId);
  const path = [
    ...polls.slice(activeIndex + 1),
    ...polls.slice(0, activeIndex),
  ];
  const nextPoll = path.find(({ id }) => !answers.has(id));
  const answeredCount = polls.filter(({ id }) =>
    id === activePollId ? hasVoted : answers.has(id),
  ).length;
  const dotState = (id: string) => {
    if (id !== activePollId) return answers.has(id) ? "done" : "todo";
    return hasVoted ? "done" : "current";
  };
  const goToPoll = (id: string, edit = false) => {
    if (savingVoteRef.current) return;
    void openPollSession(id, { startEditing: edit });
    focusQuestion();
  };

  const query = searchQuery.trim().toLowerCase();
  const filteredPolls = query
    ? polls.filter(
        (p) =>
          p.title.toLowerCase().includes(query) ||
          p.prompt.toLowerCase().includes(query) ||
          p.themes.some((t) => t.label.toLowerCase().includes(query)),
      )
    : polls;

  const atTurnCap =
    activeSession !== null &&
    activeSession.state !== "recorded" &&
    activeSession.turnCount >= activeSession.maxTurns;
  const inputDisabled = busy || !activeSession || atTurnCap;
  const chatMessages =
    activeSession?.messages.filter(
      (message) => message.content !== activePoll?.prompt,
    ) ?? [];
  const aiAvailable =
    Boolean(activePoll) && showPoll && (!readOnly || embedEnabled);
  const aiOpen = aiAvailable && aiDrawerOpen;
  const navOpen = isDesktop ? railOpen : mobileNavOpen;
  function setNavigationOpen(open: boolean) {
    if (isDesktop) {
      setRailOpen(open);
      writeDrawerPreference(LEFT_NAV_OPEN_KEY, open);
    } else {
      setMobileNavOpen(open);
    }
  }

  const navToggle = (!isDesktop || !railOpen) && (
    <button
      ref={navToggleRef}
      type="button"
      className="panel-toggle left-nav-toggle"
      aria-label="Show navigation"
      title="Show navigation"
      aria-expanded={navOpen}
      aria-controls="left-nav"
      aria-haspopup={isDesktop ? undefined : "dialog"}
      onClick={() => setNavigationOpen(true)}
    >
      <PanelToggleIcon side="left" open={false} />
    </button>
  );
  const aiToggle = aiAvailable && !aiOpen && (
    <button
      ref={aiEdgeRef}
      type="button"
      className="panel-toggle ai-drawer-toggle"
      aria-label="Ask AI"
      title="Ask AI"
      aria-expanded={false}
      aria-controls="ai-drawer"
      aria-haspopup={isDesktop ? undefined : "dialog"}
      onClick={openAiDrawer}
    >
      <PanelToggleIcon side="right" open={false} />
    </button>
  );
  async function openPublishedOrExisting(pollId: string) {
    try {
      const data = await fetchPolls();
      setPolls(data.polls);
    } catch {
      // Keep existing poll list if refresh fails; still navigate to the poll.
    }
    history.replaceState(
      history.state,
      "",
      "/?poll=" + encodeURIComponent(pollId),
    );
    goToPoll(pollId);
  }

  const openCreate = () => {
    if (savingVoteRef.current) return;
    setMobileNavOpen(false);
    setView("create");
  };

  const nav = (
    <LeftNav
      polls={polls}
      activePollId={activePoll?.id ?? null}
      showHome={showHome}
      showCreate={showCreate}
      canCreate={canCreate}
      savingVote={savingVote}
      onHome={() => {
        if (savingVoteRef.current) return;
        setMobileNavOpen(false);
        setView("home");
      }}
      onCreate={openCreate}
      onPoll={(id) => {
        if (savingVoteRef.current) return;
        setMobileNavOpen(false);
        if (id === activePollId) {
          setView("poll");
          focusQuestion();
        } else {
          goToPoll(id);
        }
      }}
    />
  );

  return (
    <div
      className={`layout${aiOpen && isDesktop ? " ai-docked-open" : ""}${isDesktop && railOpen ? " left-nav-docked-open" : ""}`}
    >
      {showPoll && (
        <header className="path-header">
          {navToggle}
          <div className="path-header-inner">
            <span className="brand">Poll Agent</span>
            {polls.length <= 7 ? (
              <div
                className="path-dots"
                role="img"
                aria-label={`${answeredCount} of ${polls.length} polls answered`}
              >
                {polls.map(({ id }) => (
                  <span key={id} data-state={dotState(id)} />
                ))}
              </div>
            ) : (
              <progress
                className="path-progress"
                aria-label="Polls answered"
                value={answeredCount}
                max={polls.length}
              />
            )}
            <a
              ref={browseLinkRef}
              href="#browse"
              aria-disabled={savingVote || undefined}
              onClick={(event) => {
                event.preventDefault();
                if (savingVoteRef.current) return;
                setView("home");
              }}
            >
              ← All polls
            </a>
          </div>
          {aiToggle}
        </header>
      )}
      <Drawer
        id="left-nav"
        side="left"
        title="Navigation"
        closeLabel={isDesktop ? "Hide navigation" : "Close navigation"}
        className={isDesktop ? "left-nav-rail" : "left-nav-drawer"}
        open={navOpen}
        docked={isDesktop}
        onClose={() => setNavigationOpen(false)}
        returnFocusRef={navToggleRef}
      >
        {nav}
      </Drawer>
      {showHome && (
        <main className="home-shell" id="browse">
          {account}
          <header className="home-header">
            <div>
              {activePoll && (
                <button
                  type="button"
                  className="back-link"
                  onClick={() => {
                    returnToBrowseLinkRef.current = true;
                    setView("poll");
                  }}
                >
                  ← Back to poll
                </button>
              )}
              <div className="home-heading">
                {navToggle}
                <div>
                  <h1 className="brand" ref={browseHeadingRef} tabIndex={-1}>
                    Poll Agent
                  </h1>
                  <p className="home-subtitle">
                    Pick an open poll and share your view in your own words.
                  </p>
                </div>
              </div>
            </div>
            <div className="home-actions">
              <input
                type="search"
                className="search-input"
                aria-label="Search open polls"
                placeholder="Search polls…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {canCreate && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={savingVote}
                  onClick={openCreate}
                >
                  Create a poll
                </button>
              )}
            </div>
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
                  disabled={savingVote}
                  onClick={() => goToPoll(poll.id)}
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

      {showCreate && (
        <main className="poll-path create-shell">
          <div className="create-top-bar">
            {navToggle}
            {account}
          </div>
          <CreatePoll
            onCancel={() => setView(activePoll ? "poll" : "home")}
            onOpenExisting={(pollId) => void openPublishedOrExisting(pollId)}
            onPublished={(pollId) => void openPublishedOrExisting(pollId)}
            onSessionChanged={onRefresh}
          />
        </main>
      )}

      <main className="poll-path" hidden={!showPoll}>
        {showPoll && account}
        {(error || ballotLookupFailed) && (
          <div className="error-banner" role="alert">
            <span>
              {ballotLookupFailed
                ? "Could not check your saved vote. Try again."
                : error}
            </span>
            <div className="card-actions">
              {!activeSession && activePoll && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() =>
                    void openPollSession(activePoll.id, {
                      startEditing,
                      checkSavedBallot: ballotLookupFailed,
                    })
                  }
                  disabled={busy}
                >
                  Retry
                </button>
              )}
              {!ballotLookupFailed && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setError(null)}
                >
                  Dismiss
                </button>
              )}
            </div>
          </div>
        )}

        <fieldset disabled={savingVote} className="fieldset-contents">
          {polls.map((poll) => {
            const answer = answers.get(poll.id);
            if (!answer || poll.id === activePollId) return null;
            return (
              <FoldedPoll
                key={poll.id}
                title={poll.title}
                answer={foldedAnswer(
                  poll,
                  answer,
                  resultsCacheRef.current.get(poll.id),
                )}
                onOpen={() => goToPoll(poll.id, true)}
              />
            );
          })}
        </fieldset>
        {activePoll && (
          <>
            {readOnly ? (
              <section
                ref={guestCard}
                tabIndex={-1}
                className="vote-card"
                aria-labelledby="guest-question"
              >
                <p className="pc-top">{activePoll.title}</p>
                <h2 id="guest-question" className="pc-prompt">
                  {activePoll.prompt}
                </h2>
                <ul className="guest-options">
                  {activePoll.themes.map((theme) => (
                    <li key={theme.optionId}>{theme.label}</li>
                  ))}
                </ul>
              </section>
            ) : (
              <PollCard
                key={activePoll.id}
                poll={activePoll}
                savedBallot={savedBallot}
                results={results}
                copy={cardContent?.copy ?? null}
                draftPairs={draftBallot}
                suggestedOption={suggestedOption}
                focusRequest={questionFocus}
                startEditing={startEditing}
                busy={busy || ballotLookupFailed}
                onSaveVote={handleSubmitBallot}
                onClearDraft={(outcome) => {
                  setDraftBallot(null);
                  settleSuggestion("vote", outcome);
                  // Keeping the saved vote can reveal an option added during edits.
                  if (hasVoted) void handleGetResults();
                }}
                onDismissOption={() => {
                  setSuggestedOption(null);
                  settleSuggestion("answer", "dismissed");
                }}
                onAddOption={handleAddOption}
              />
            )}
            {article && <ArticleCard key={article.id} article={article} />}
            {hasVoted && nextPoll && pathReady && (
              <fieldset disabled={savingVote} className="fieldset-contents">
                <NextPollCard
                  title={nextPoll.title}
                  position={polls.indexOf(nextPoll) + 1}
                  total={polls.length}
                  onOpen={() => goToPoll(nextPoll.id)}
                />
              </fieldset>
            )}
            <ConversationFeed
              key={`comments-${activePoll.id}`}
              poll={activePoll}
              comments={comments}
              loading={commentsLoading}
              error={commentsError}
              endorsedIds={endorsedCommentIds}
              endorsingIds={endorsingCommentIds}
              onRetry={() => void loadComments(activePoll.id, "balanced")}
              onEndorseComment={readOnly ? undefined : handleEndorseComment}
              draftFromAgent={commentDraftFromAgent}
              onDismissDraft={() => {
                setCommentDraftFromAgent(null);
                settleSuggestion("comment", "dismissed");
              }}
              onPostComment={readOnly ? undefined : handlePostComment}
            />
          </>
        )}
      </main>
      {activePoll && (
        <Drawer
          id="ai-drawer"
          ref={aiDrawerRef}
          open={aiOpen}
          onClose={closeAiDrawer}
          returnFocusRef={aiEdgeRef}
          closeLabel={isDesktop ? "Minimize AI drawer" : "Close"}
          side="right"
          title="Ask AI"
          titleIcon={<AiSparkleIcon />}
          docked={isDesktop}
          className="ai-drawer"
        >
          <div className="ai-drawer-body">
            <div className="ai-context-bar" title={activePoll.title}>
              <span className="ai-context-label">Topic:</span>{" "}
              <span className="ai-context-title">{activePoll.title}</span>
            </div>
            {(!embedReady || embedAuthError) && (
              <PollChatSummary poll={activePoll} isFirstVisit={isFirstVisit} />
            )}
            {embedAuthError && (
              <div className="error-banner" role="alert">
                <span>{embedAuthError}</span>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={handleRetryEmbed}
                >
                  Retry
                </button>
              </div>
            )}
            {!embedAuthError && embedInfo === null && (
              <div className="embed-loading" role="status">
                Connecting AI assistant…
              </div>
            )}
            {!embedAuthError &&
              embedReady &&
              embedInfo?.embedToken &&
              embedInfo.appOrigin &&
              activePoll && (
                <EmbedChatPane
                  key={embedAttempt}
                  poll={activePoll}
                  embedToken={embedInfo.embedToken}
                  appOrigin={embedInfo.appOrigin}
                  results={hasVoted ? results : null}
                  comments={comments}
                  cards={cardContent}
                  isFirstVisit={isFirstVisit}
                  onReady={handleEmbedReady}
                  onAuthError={handleEmbedAuthError}
                  onTimeoutRetry={handleRetryEmbed}
                  onSelectOption={readOnly ? refuseWrite : handleSelectTrending}
                  onProposeBallot={
                    readOnly ? signInRequired : handleBridgeProposeBallot
                  }
                  onGetResults={hasVoted ? handleGetResults : undefined}
                  onGetComments={handleBridgeGetComments}
                  onProposeComment={
                    readOnly ? signInRequired : handleBridgeProposeComment
                  }
                  onProposeNewOption={
                    readOnly ? signInRequired : handleBridgeProposeOption
                  }
                  suggestion={suggestion}
                />
              )}
            {!readOnly && showBuiltinChat && activePoll && (
              <div className="builtin-chat-card">
                <section
                  ref={conversationRef}
                  className="messages"
                  aria-label="Poll conversation"
                  aria-live="polite"
                >
                  {!isFirstVisit &&
                    chatMessages.length === 0 &&
                    !thinking &&
                    !chatError && (
                      <div className="bubble assistant">
                        Ask a question about this poll, or pick one below.
                      </div>
                    )}
                  {chatMessages.map((msg, idx) => (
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

                  {thinking && (
                    <div className="bubble assistant">Thinking…</div>
                  )}
                  {chatError && (
                    <p className="chat-error" role="alert">
                      {chatError}
                    </p>
                  )}
                  <div ref={messagesEndRef} aria-hidden="true" />
                </section>
                <QuestionChips
                  key={activePoll.id}
                  disabled={!activeSession}
                  ariaDisabled={busy || atTurnCap}
                  hideWhenBlurred={
                    activeSession?.state !== "recorded" &&
                    chatMessages.length > 0
                  }
                  onAsk={askSuggested}
                />

                <form className="composer" onSubmit={handleSubmit}>
                  <button
                    type="button"
                    className="btn btn-secondary new-chat"
                    aria-disabled={!activeSession || busy}
                    onClick={() => void handleNewChat()}
                  >
                    New chat
                  </button>
                  <div className="composer-box">
                    <textarea
                      className="composer-input"
                      rows={2}
                      aria-label="Ask anything about this poll"
                      placeholder={
                        atTurnCap
                          ? "Message limit reached. Vote on the card, or start a new chat."
                          : "Ask anything about this poll"
                      }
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
        </Drawer>
      )}
    </div>
  );
}
