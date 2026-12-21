export type VotingMethodName = "single" | "approval" | "ranked" | "score";

export interface VotePair {
  optionId: string;
  value: number;
}

export interface MethodParams {
  maxSelections?: number;
  minScore?: number;
  maxScore?: number;
  displayHint?: "list" | "rating_scale";
}

export interface PollTheme {
  optionId: string;
  label: string;
  summary: string;
  rank?: number;
}

export type PollCategory = "community" | "site" | "governance";

export interface PollSummary {
  id: string;
  title: string;
  prompt: string;
  category?: PollCategory;
  method?: VotingMethodName;
  methodParams?: MethodParams;
  optionCount: number;
  totalVotes?: number;
  themes: PollTheme[];
}

export interface ChatAttachment {
  fileId: string;
  name: string;
  mediaType: string;
  url: string;
}

export interface ChatMessage {
  role: "assistant" | "user";
  content: string;
  createdAt: string;
  attachments?: ChatAttachment[];
}

export interface Proposal {
  optionId: string;
  optionLabel: string;
  summary: string;
  isNewOption?: boolean;
}

export interface PollSession {
  id: string;
  pollId: string;
  state: "conversing" | "confirming" | "recorded";
  turnCount: number;
  maxTurns: number;
  messages: ChatMessage[];
  proposal: Proposal | null;
  recordedOptionId: string | null;
  recordedBallot?: VotePair[] | null;
}

export interface ResultOptionSummary {
  optionId: string;
  label: string;
  count: number;
  share?: number;
  average?: number;
  distribution?: Record<number, number>;
}

export interface RankedRound {
  round: number;
  counts: Record<string, number>;
  eliminatedOptionId?: string;
  winnerOptionId?: string;
}

export interface PollResults {
  pollId: string;
  method?: VotingMethodName;
  methodParams?: MethodParams;
  totalVotes: number;
  counts: ResultOptionSummary[];
  methodResults?: {
    kind: VotingMethodName;
    rounds?: RankedRound[];
    winnerOptionId?: string | null;
    minScore?: number;
    maxScore?: number;
  };
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const options: RequestInit = {
    ...init,
    credentials: "same-origin",
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  };
  const isGet = !init?.method || init.method.toUpperCase() === "GET";
  const send = async () => fetch(url, options);
  const res = await send()
    .catch(async (err: unknown) => {
      if (!isGet || !(err instanceof TypeError)) throw err;
      await new Promise((resolve) => setTimeout(resolve, 150));
      return send();
    })
    .catch((err: unknown) => {
      if (!(err instanceof TypeError)) throw err;
      throw new Error(
        "Could not reach the poll server. Check your connection and try again.",
      );
    });
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    if (res.status === 401 && data.error === "sign_in_required") {
      window.dispatchEvent(new Event("poll-agent:signed-out"));
    }
    throw Object.assign(
      new Error(data.error ?? `Request failed (${res.status})`),
      { status: res.status },
    );
  }
  return data;
}

export function fetchPolls(): Promise<{ polls: PollSummary[] }> {
  return requestJson("/api/polls");
}

export function startSession(
  pollId: string,
): Promise<{ session: PollSession }> {
  return requestJson(`/api/polls/${encodeURIComponent(pollId)}/sessions`, {
    method: "POST",
  });
}

export function sendMessage(
  sessionId: string,
  content: string,
): Promise<{ session: PollSession }> {
  return requestJson(
    `/api/sessions/${encodeURIComponent(sessionId)}/messages`,
    {
      method: "POST",
      body: JSON.stringify({ content }),
    },
  );
}

export interface EmbedTokenResponse {
  enabled: boolean;
  embedToken?: string;
  appOrigin?: string;
  expiresAt?: string;
  mode?: "bridge";
}

export async function fetchEmbedToken(options?: {
  refresh?: boolean;
}): Promise<EmbedTokenResponse> {
  if (options?.refresh) {
    try {
      return await requestJson("/api/embed/token?refresh=1", {
        method: "POST",
      });
    } catch (err) {
      if ((err as { status?: number })?.status !== 403) throw err;
    }
  }
  return requestJson("/api/embed/token", { method: "POST" });
}

export function addPollOption(
  pollId: string,
  label: string,
  description?: string,
): Promise<{
  option: PollTheme;
  created: boolean;
  themes: PollTheme[];
}> {
  return requestJson(`/api/polls/${encodeURIComponent(pollId)}/options`, {
    method: "POST",
    body: JSON.stringify(description ? { label, description } : { label }),
  });
}

export function submitBallot(
  sessionId: string,
  pairs: VotePair[],
): Promise<{
  session: PollSession;
  results: PollResults;
  themes?: PollTheme[];
}> {
  return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/ballot`, {
    method: "POST",
    body: JSON.stringify({ pairs }),
  });
}

export function fetchMyVote(
  pollId: string,
): Promise<{ pollId: string; ballot: VotePair[] | null }> {
  return requestJson(`/api/polls/${encodeURIComponent(pollId)}/my-vote`);
}

export interface PollArticle {
  id: string;
  title: string;
  source: string;
  readTime: string;
  summary: string;
  body: string;
  url?: string;
}

/** Short lines of copy for each card slot (`GET /api/polls/:id/cards`). */
export interface CardCopy {
  hello: string;
  reveal: string;
  thanks: string;
  next: string;
}

export interface PollCards {
  pollId: string;
  articles: PollArticle[];
  reference: { label: string; url: string; note: string } | null;
  copy: CardCopy;
}

export function fetchCards(pollId: string): Promise<PollCards> {
  return requestJson(`/api/polls/${encodeURIComponent(pollId)}/cards`);
}

export function fetchResults(
  pollId: string,
): Promise<{ results: PollResults }> {
  return requestJson(`/api/polls/${encodeURIComponent(pollId)}/results`);
}

export type CommentSort = "balanced" | "trending" | "random";

export interface PollComment {
  id: string;
  pollId: string;
  optionId: string | null;
  authorLabel: string;
  anonymous: boolean;
  content: string;
  endorsements: number;
  createdAt: string;
}

export function fetchComments(
  pollId: string,
  sort: CommentSort = "balanced",
): Promise<{
  pollId: string;
  sort: CommentSort;
  framing: string;
  comments: PollComment[];
  endorsedCommentIds?: string[];
}> {
  return requestJson(
    `/api/polls/${encodeURIComponent(pollId)}/comments?sort=${encodeURIComponent(sort)}`,
  );
}

export function postComment(
  pollId: string,
  input: {
    content: string;
    optionId?: string | null;
    anonymous: boolean;
    authorLabel?: string;
  },
): Promise<{ comment: PollComment }> {
  return requestJson(`/api/polls/${encodeURIComponent(pollId)}/comments`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function endorseComment(
  pollId: string,
  commentId: string,
): Promise<{ comment: PollComment; endorsed: boolean }> {
  return requestJson(
    `/api/polls/${encodeURIComponent(pollId)}/comments/${encodeURIComponent(commentId)}/endorse`,
    { method: "POST" },
  );
}

export type Access = "anonymous" | "guest" | "member" | "unavailable";

export async function checkAccess(): Promise<Access> {
  try {
    const me = await requestJson<{ signedIn: boolean }>("/api/auth/me", {
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    if (typeof me.signedIn !== "boolean") return "unavailable";
    return me.signedIn ? "member" : "guest";
  } catch (error) {
    // ADR-0056: only anonymous deployments omit the auth routes.
    return error instanceof Error && "status" in error && error.status === 404
      ? "anonymous"
      : "unavailable";
  }
}

export function startSignIn(pollId: string | null) {
  return requestJson<{ url: string }>("/api/auth/pulse/start", {
    signal: AbortSignal.timeout(10000),
    method: "POST",
    body: JSON.stringify({
      returnTo:
        (pollId ? "/?poll=" + encodeURIComponent(pollId) : "/") + "#connected",
    }),
  });
}

export const authChangeKey = "poll-agent:auth-change";

export function notifyOtherTabs() {
  try {
    localStorage.setItem(authChangeKey, crypto.randomUUID());
  } catch {
    // Browsers may disable storage. Never store credentials or identity here.
  }
}

export async function signOut() {
  await requestJson<void>("/api/auth/sign-out", {
    method: "POST",
    signal: AbortSignal.timeout(10000),
  });
  notifyOtherTabs();
}

export interface PollDraft {
  title: string;
  prompt: string;
  method: VotingMethodName;
  labels: string[];
}

export interface PollMatch {
  id: string;
  prompt: string;
}

export interface CreationApiError extends Error {
  status: number;
  code?: string;
  match?: PollMatch;
}

async function creationPost<T>(url: string, body: object): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw Object.assign(
      new Error(
        "Could not reach the poll server. Check your connection and try again.",
      ),
      { status: 0 },
    );
  }
  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    match?: PollMatch;
  } & T;
  if (!res.ok) {
    if (res.status === 401 && data.error === "sign_in_required") {
      window.dispatchEvent(new Event("poll-agent:signed-out"));
    }
    const err: CreationApiError = Object.assign(
      new Error(data.error ?? `Request failed (${res.status})`),
      {
        status: res.status,
        ...(data.error ? { code: data.error } : {}),
        ...(data.match ? { match: data.match } : {}),
      },
    );
    throw err;
  }
  return data;
}

export function startCreationSession(nonce: string) {
  return creationPost<{ proof: string }>("/api/poll-drafts/session", { nonce });
}

export function generatePollDraft(input: {
  nonce: string;
  proof: string;
  idea: string;
  distinctFrom?: string;
}) {
  return creationPost<{ draft: PollDraft }>("/api/poll-drafts", input);
}

export function publishPollDraft(input: {
  nonce: string;
  proof: string;
  requestId: string;
  draft: PollDraft;
  confirmed: true;
  distinctFrom?: string;
}) {
  return creationPost<{ id: string }>("/api/polls", input);
}
