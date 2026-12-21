import { pictureChangedMessage, publicImage } from "./pictures.js";
import { ApiError, UNREACHABLE } from "./types.js";
import type {
  Ballot,
  CastOutcome,
  CreationContext,
  Me,
  AccountSession,
  MyVotesPage,
  MemberProfile,
  NewPollRequest,
  PictureChange,
  Poll,
  PollPage,
  ProfileRequest,
  PublicImage,
  PublicMemberProfile,
  PublicVotesPage,
  RemoveVoteOutcome,
  PollAgentInfo,
  PulseApi,
  RequestLinkResult,
  RedeemedVoter,
  Results,
  SuggestResult,
  Suggestion,
} from "./types.js";

/**
 * Talks to the pulse API over the same origin, so the session cookie travels
 * without CORS or SameSite special-casing. In dev, vite proxies /api to the
 * server (see vite.config.ts).
 */
export class HttpPulseApi implements PulseApi {
  readonly #base: string;
  readonly #fetch: typeof fetch;

  /**
   * `doFetch` is the seam. It defaults to the browser's own `fetch` — read at
   * call time, so stubbing the global still works — and lets a caller pass one
   * in instead: a cookie jar in a Node test today, a retry or timeout wrapper
   * later, without either becoming this class's business.
   */
  constructor(
    base = "/api",
    doFetch: typeof fetch = (...args) => globalThis.fetch(...args),
  ) {
    this.#base = base.replace(/\/$/, "");
    this.#fetch = doFetch;
  }

  async pollAgentInfo(): Promise<PollAgentInfo> {
    const body = await this.#send<PollAgentInfo>("GET", "/connect/poll-agent");
    if (body?.enabled === false) return { enabled: false };
    if (
      body?.enabled === true &&
      /^https?:\/\//.test(body.cancelUrl) &&
      new URL(body.cancelUrl).origin + "/" === body.cancelUrl
    )
      return body;
    throw new ApiError(200, "pulse sent a response the app couldn't read.");
  }

  async connectPollAgent(state: string, accountId: string): Promise<string> {
    const body = await this.#send<unknown>(
      "POST",
      "/connect/poll-agent",
      { state },
      undefined,
      { "X-Pulse-Account": accountId },
    );
    const url = stringField(body, "url");
    if (!url || !/^https?:\/\//.test(url))
      throw new ApiError(200, "pulse sent a response the app couldn't read.");
    return url;
  }

  async requestLink(
    email: string,
    proofEmailsOptIn: boolean,
    community?: string,
    intent?: "reset",
  ): Promise<RequestLinkResult> {
    // Anyone with a valid address gets a link (ADR-0030). The one refusal that
    // is really a question — "which community?" (P2) — comes back as an answer;
    // every other refusal throws.
    const body = await this.#send<{ message?: unknown }, ChooseCommunity>(
      "POST",
      "/sign-in",
      {
        email,
        proofEmailsOptIn,
        ...(community === undefined ? {} : { community }),
        ...(intent === undefined ? {} : { intent }),
      },
      chooseCommunity,
    );
    if (body instanceof Answered) return body.value;
    // The server's own "check your email" sentence, carried rather than
    // dropped: the screen that follows should not have to invent copy the
    // API already documents as safe to show.
    return typeof body.message === "string" && body.message !== ""
      ? { status: "sent", message: body.message }
      : { status: "sent" };
  }

  async signInProviders(signal?: AbortSignal): Promise<{ password: boolean }> {
    const body = await this.#send<unknown>(
      "GET",
      "/sign-in/providers",
      undefined,
      undefined,
      {},
      signal,
    );
    const password = (body as { password?: unknown } | null)?.password;
    if (typeof password !== "boolean")
      throw new ApiError(200, "pulse sent a response the app couldn't read.");
    return { password };
  }

  async signInWithPassword(email: string, password: string): Promise<void> {
    const body = await this.#send<unknown>("POST", "/sign-in/password", {
      email,
      password,
    });
    if (stringField(body, "status") !== "signed_in")
      throw new ApiError(200, "pulse sent a response the app couldn't read.");
  }

  async signUp(
    email: string,
    password: string,
    proofEmailsOptIn: boolean,
    community?: string,
  ): Promise<RequestLinkResult> {
    const body = await this.#send<unknown, ChooseCommunity>(
      "POST",
      "/sign-up",
      {
        email,
        password,
        proofEmailsOptIn,
        ...(community === undefined ? {} : { community }),
      },
      chooseCommunity,
    );
    if (body instanceof Answered) return body.value;
    if (stringField(body, "status") !== "sent")
      throw new ApiError(200, "pulse sent a response the app couldn't read.");
    const message = stringField(body, "message");
    return message === undefined
      ? { status: "sent" }
      : { status: "sent", message };
  }

  async checkLink(token: string): Promise<string> {
    // The non-consuming GET. The token rides in the query string, as it does
    // in the emailed link; the server and nginx keep query strings out of logs.
    const body = await this.#send<unknown>(
      "GET",
      `/sign-in/redeem?token=${encodeURIComponent(token)}`,
    );
    const email = stringField(body, "email");
    if (email === undefined)
      throw new ApiError(200, "pulse sent a response the app couldn't read.");
    return email;
  }

  async redeem(token: string): Promise<RedeemedVoter> {
    // The server also reports `firstTime`; nothing in the client's types asks
    // for it yet, so it is read and dropped here rather than half-carried.
    const body = await this.#send<{ voter: Me; password?: unknown }>(
      "POST",
      "/sign-in/redeem",
      {
        token,
      },
    );
    return body.password === "owner"
      ? { ...body.voter, password: "owner" }
      : body.voter;
  }

  async me(): Promise<Me | null> {
    const body = await this.#readAccount();
    return body?.voter ?? null;
  }

  async account(): Promise<AccountSession | null> {
    const body = await this.#readAccount();
    if (!body) return null;
    if (
      !body.voter ||
      typeof body.hasPassword !== "boolean" ||
      typeof body.owner !== "boolean"
    )
      throw new ApiError(200, "pulse sent a response the app couldn't read.");
    return { ...body.voter, hasPassword: body.hasPassword, owner: body.owner };
  }

  async #readAccount(): Promise<{
    voter: Me;
    hasPassword?: boolean;
    owner?: boolean;
  } | null> {
    try {
      return await this.#send<{
        voter: Me;
        hasPassword?: boolean;
        owner?: boolean;
      }>("GET", "/me");
    } catch (err) {
      // Not signed in is an ordinary answer here, not a failure to report.
      if (err instanceof ApiError && err.status === 401) return null;
      throw err;
    }
  }

  async savePassword(password: string): Promise<void> {
    const body = await this.#send<unknown>("POST", "/me/password", {
      password,
    });
    if (stringField(body, "status") !== "saved")
      throw new ApiError(200, "pulse sent a response the app couldn't read.");
  }

  async removePassword(): Promise<void> {
    const body = await this.#send<unknown>("POST", "/me/password/remove");
    if (stringField(body, "status") !== "removed")
      throw new ApiError(200, "pulse sent a response the app couldn't read.");
  }

  async signOut(): Promise<void> {
    await this.#send("POST", "/sign-out");
  }

  async profile(publicId: string): Promise<PublicMemberProfile> {
    return this.#send("GET", `/profiles/${encodeURIComponent(publicId)}`);
  }

  async myProfile(ownerAccountId?: string): Promise<MemberProfile | null> {
    const body = await this.#send<{ profile: MemberProfile | null }>(
      "GET",
      ownerAccountId === undefined
        ? "/me/profile"
        : `/me/profile?ownerAccountId=${encodeURIComponent(ownerAccountId)}`,
    );
    return body.profile;
  }

  async saveProfile(request: ProfileRequest): Promise<MemberProfile> {
    const body = await this.#send<{ profile: MemberProfile }>(
      "PUT",
      "/me/profile",
      request,
    );
    return body.profile;
  }

  async listPolls(community: string, cursor?: string): Promise<PollPage> {
    const query = new URLSearchParams({ community });
    if (cursor !== undefined) query.set("cursor", cursor);
    const body = await this.#send<unknown>(
      "GET",
      `/polls?${query}`,
      undefined,
      undefined,
      {},
      AbortSignal.timeout(10000),
    );
    if (!isPollPage(body))
      throw new ApiError(200, "We couldn't read the questions. Try again.");
    return body;
  }

  async myVotes(cursor?: string): Promise<MyVotesPage> {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    const body = await this.#send<unknown>(
      "GET",
      `/my-votes${query}`,
      undefined,
      undefined,
      {},
      AbortSignal.timeout(10000),
    );
    if (!isMyVotesPage(body))
      throw new ApiError(200, "We couldn't read your votes. Try again.");
    return body;
  }

  async poll(pollId: string, signal?: AbortSignal): Promise<Poll> {
    return this.#send(
      "GET",
      `/polls/${encodeURIComponent(pollId)}`,
      undefined,
      undefined,
      {},
      signal,
    );
  }

  async pollPictureAccess(pollId: string): Promise<boolean> {
    const body = await this.#send<{ canManage?: unknown } | null>(
      "GET",
      `/polls/${encodeURIComponent(pollId)}/image`,
      undefined,
      undefined,
      {},
      AbortSignal.timeout(15_000),
    );
    if (typeof body?.canManage !== "boolean")
      throw new ApiError(200, "pulse sent a response the app couldn't read.");
    return body.canManage;
  }

  async changePollPicture(
    pollId: string,
    change: PictureChange,
  ): Promise<PublicImage> {
    const path = `/polls/${encodeURIComponent(pollId)}/image`;
    const remove = "expectedImageId" in change;
    const body = await this.#send<{ image?: unknown } | null>(
      remove ? "DELETE" : "PUT",
      remove
        ? `${path}?${new URLSearchParams({ expectedImageId: change.expectedImageId })}`
        : path,
      remove ? undefined : change,
      undefined,
      {},
      AbortSignal.timeout(15_000),
    ).catch((error: unknown) => {
      if (error instanceof ApiError) {
        if (error.status === 200) throw unconfirmedPictureChange();
        if (error.code === "image_changed")
          throw new ApiError(
            error.status,
            pictureChangedMessage,
            error.code,
            error.retryAfter,
          );
        if (error.code === "image_unavailable")
          throw new ApiError(
            error.status,
            "This picture is no longer available. Choose it again.",
            error.code,
            error.retryAfter,
          );
      }
      throw error;
    });
    if (!publicImage(body?.image)) throw unconfirmedPictureChange();
    return body.image;
  }

  async myBallot(pollId: string): Promise<Ballot | null> {
    // Bounded like the other reads: a closed poll's results wait on this one,
    // and a reply that never comes must fail rather than hold them (#629).
    const body = await this.#send<{ ballot: Ballot | null }>(
      "GET",
      `/polls/${encodeURIComponent(pollId)}/ballot`,
      undefined,
      undefined,
      {},
      AbortSignal.timeout(10000),
    );
    return body.ballot;
  }

  async suggestions(pollId: string): Promise<Suggestion[]> {
    const body = await this.#send<{ suggestions: Suggestion[] }>(
      "GET",
      `/polls/${encodeURIComponent(pollId)}/suggestions`,
    );
    return body.suggestions;
  }

  async suggest(pollId: string, text: string): Promise<SuggestResult> {
    return this.#send(
      "POST",
      `/polls/${encodeURIComponent(pollId)}/suggestions`,
      { text },
    );
  }

  async results(pollId: string): Promise<Results> {
    return this.#send(
      "GET",
      `/polls/${encodeURIComponent(pollId)}/results`,
      undefined,
      undefined,
      {},
      AbortSignal.timeout(10000),
    );
  }

  async publicVotes(pollId: string, cursor?: string): Promise<PublicVotesPage> {
    const query =
      cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`;
    const body = await this.#send<unknown>(
      "GET",
      `/polls/${encodeURIComponent(pollId)}/public-votes${query}`,
      undefined,
      undefined,
      {},
      AbortSignal.timeout(10000),
    );
    if (!isPublicVotesPage(body))
      throw new ApiError(200, "We couldn't read the public votes. Try again.");
    return body;
  }

  async removeVote(pollId: string): Promise<RemoveVoteOutcome> {
    const body = await this.#send<unknown>(
      "DELETE",
      `/polls/${encodeURIComponent(pollId)}/votes/mine`,
      undefined,
      undefined,
      {},
      AbortSignal.timeout(10000),
    );
    if (!isRemoveVoteOutcome(body))
      throw new ApiError(
        200,
        "We couldn't read the reply. Try removing your vote again.",
      );
    return body;
  }

  async cast(
    pollId: string,
    ballot: Ballot,
    publicVote?: true,
  ): Promise<CastOutcome> {
    const body = await this.#send<unknown>(
      "POST",
      `/polls/${encodeURIComponent(pollId)}/votes`,
      { ballot, ...(publicVote === true ? { publicVote } : {}) },
    );
    // A yes the app cannot read: status 200, so the vote may be stored and
    // the screen asks which answer the server holds (#626).
    if (!isCastOutcome(body))
      throw new ApiError(200, "pulse sent a response the app couldn't read.");
    return body;
  }

  async creationContext(): Promise<CreationContext> {
    return this.#send("GET", "/poll-creation/context");
  }

  async createPoll(key: string, request: NewPollRequest): Promise<Poll> {
    const body = await this.#send<{ poll: Poll }>(
      "POST",
      "/polls",
      request,
      undefined,
      { "idempotency-key": key },
    );
    return body.poll;
  }

  async uploadPicture(file: File, signal: AbortSignal): Promise<string> {
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });

    const mib = file.size / (1024 * 1024);
    const timeout = setTimeout(
      () => controller.abort(),
      Math.min(60_000 + 30_000 * mib, 360_000),
    );
    try {
      const body = await this.#send<{ image?: unknown } | null>(
        "POST",
        "/poll-images",
        file,
        undefined,
        { "content-type": file.type },
        controller.signal,
      );
      const id = stringField(body?.image, "id");
      if (!id || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) {
        throw new ApiError(201, "pulse sent a response the app couldn't read.");
      }
      return id;
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
    }
  }

  /**
   * `answer` is how a caller turns one particular refusal into a result: it
   * sees every non-2xx body and returns a value to resolve with, or undefined
   * to let the refusal throw as usual.
   */
  async #send<T, A = never>(
    method: string,
    path: string,
    body?: unknown,
    answer?: (status: number, parsed: unknown) => A | undefined,
    headers: Record<string, string> = {},
    signal?: AbortSignal,
  ): Promise<T | ([A] extends [never] ? never : Answered<A>)> {
    let response: Response;
    try {
      response = await this.#fetch(this.#base + path, {
        method,
        credentials: "same-origin",
        ...(signal ? { signal } : {}),
        ...(body === undefined
          ? Object.keys(headers).length > 0
            ? { headers }
            : {}
          : {
              headers: { "content-type": "application/json", ...headers },
              body: body instanceof Blob ? body : JSON.stringify(body),
            }),
      });
    } catch {
      // A dropped connection would otherwise reach callers as a bare TypeError,
      // forcing every one of them to handle two error shapes. Status 0 means
      // "the request never got an answer".
      throw new ApiError(0, UNREACHABLE);
    }

    let text: string;
    try {
      text = await response.text();
    } catch {
      // The reply started but was cut off: no complete answer either, so it
      // is the same failure, with the same status and sentence.
      throw new ApiError(0, UNREACHABLE);
    }
    const parsed: unknown = text === "" ? null : safeJson(text);

    if (!response.ok) {
      const answered = answer?.(response.status, parsed);
      if (answered !== undefined) {
        return new Answered(answered) as [A] extends [never]
          ? never
          : Answered<A>;
      }
      throw new ApiError(
        response.status,
        messageFrom(parsed) ?? fallbackMessage(response.status),
        stringField(parsed, "error"),
        retryAfter(response),
      );
    }
    // A 2xx carrying something that isn't JSON — a proxy's HTML error page, say —
    // would otherwise resolve as null and fail much later, inside a screen, as a
    // property access on nothing. Fail here, where the cause is still visible.
    if (text !== "" && parsed === null) {
      throw new ApiError(
        response.status,
        "pulse sent a response the app couldn't read.",
      );
    }
    return parsed as T;
  }
}

/** `Retry-After` as whole seconds; the date form is not sent by pulse. */
function retryAfter(response: Response): number | undefined {
  const value = response.headers?.get("retry-after");
  if (!value || !/^\d+$/.test(value)) return undefined;
  return Number(value);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * The 422 `choose_community` answer to `POST /api/sign-in`, as a result.
 *
 * Read strictly: a list needs at least two distinct, non-empty ids. Missing
 * or duplicate choices cannot be offered to anyone, so it is a response the app
 * could not read rather than a question with no answers.
 */
type ChooseCommunity = Extract<
  RequestLinkResult,
  { status: "choose_community" }
>;

/**
 * A refusal a caller asked to have as a result. Boxed so it can never be
 * mistaken for a success body that happens to share its shape.
 */
class Answered<A> {
  constructor(readonly value: A) {}
}

function chooseCommunity(
  status: number,
  parsed: unknown,
): ChooseCommunity | undefined {
  if (status !== 422 || stringField(parsed, "error") !== "choose_community") {
    return undefined;
  }
  const list = (parsed as { communities?: unknown }).communities;
  const ids = Array.isArray(list)
    ? list.map((entry: unknown) => stringField(entry, "id"))
    : [];
  if (
    ids.length < 2 ||
    ids.some((id) => id === undefined) ||
    new Set(ids).size !== ids.length
  ) {
    throw new ApiError(status, "pulse sent a response the app couldn't read.");
  }
  return {
    status: "choose_community",
    communities: (ids as string[]).map((id) => ({ id })),
  };
}

/** Server errors carry a plain sentence in `message`; show that, never the status. */
function messageFrom(parsed: unknown): string | undefined {
  return stringField(parsed, "message");
}

function unconfirmedPictureChange(): ApiError {
  return new ApiError(
    0,
    "Could not confirm the picture change. Reload and try again.",
  );
}

/**
 * The sentence for a refusal whose body carried none — a proxy's own error page
 * (nginx's 502 or 504), a dropped upstream. The person reads it, so it says what
 * happened and whether to try again; it never shows the status number. Each
 * wording matches what the server itself says for that status, so one failure
 * reads the same whether pulse answered or a proxy did.
 */
function fallbackMessage(status: number): string {
  if (status >= 500) {
    return "Something went wrong. Try again.";
  }
  if (status === 429) {
    return "Too many tries just now. Try again a little later.";
  }
  if (status === 404) return "There is nothing here.";
  // Only a sign-in link answers 410, and a dead link never works again.
  if (status === 410) return "That link no longer works. Ask for a new one.";
  return "That didn't work. Try again.";
}

/** A non-empty string property of a parsed body, or undefined. */
function stringField(parsed: unknown, key: string): string | undefined {
  if (parsed && typeof parsed === "object" && key in parsed) {
    const value = (parsed as Record<string, unknown>)[key];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return undefined;
}

function isPollPage(body: unknown): body is PollPage {
  if (!body || typeof body !== "object") return false;
  const page = body as Record<string, unknown>;
  const date = (v: unknown) =>
    typeof v === "string" && Number.isFinite(Date.parse(v));
  return (
    (page.nextCursor === null ||
      (typeof page.nextCursor === "string" &&
        /^[A-Za-z0-9_-]{1,2048}$/.test(page.nextCursor))) &&
    Array.isArray(page.polls) &&
    page.polls.length <= 100 &&
    page.polls.every((p: unknown) => {
      if (!p || typeof p !== "object") return false;
      const row = p as Record<string, unknown>;
      return (
        typeof row.id === "string" &&
        row.id.length > 0 &&
        typeof row.question === "string" &&
        row.question.length > 0 &&
        (row.context === undefined ||
          row.context === null ||
          typeof row.context === "string") &&
        (row.method === "single" || row.method === "approval") &&
        typeof row.open === "boolean" &&
        date(row.createdAt) &&
        (row.closesAt === null || date(row.closesAt))
      );
    })
  );
}

function isMyVotesPage(body: unknown): body is MyVotesPage {
  if (!body || typeof body !== "object") return false;
  const page = body as Record<string, unknown>;
  return (
    (page.nextCursor === null ||
      (typeof page.nextCursor === "string" &&
        /^[A-Za-z0-9_-]{1,2048}$/.test(page.nextCursor))) &&
    Array.isArray(page.votes) &&
    page.votes.length <= 50 &&
    page.votes.every((vote: unknown) => {
      if (!vote || typeof vote !== "object") return false;
      const row = vote as Record<string, unknown>;
      return (
        typeof row.pollId === "string" &&
        row.pollId.length > 0 &&
        (row.votePrivacy === undefined ||
          row.votePrivacy === "anonymous" ||
          row.votePrivacy === "public") &&
        typeof row.question === "string" &&
        row.question.length > 0 &&
        Array.isArray(row.choices) &&
        row.choices.every((c: unknown) => typeof c === "string") &&
        Array.isArray(row.ballot) &&
        row.ballot.every((n: unknown) => Number.isInteger(n)) &&
        typeof row.castAt === "string" &&
        Number.isFinite(Date.parse(row.castAt)) &&
        (row.closesAt === null ||
          (typeof row.closesAt === "string" &&
            Number.isFinite(Date.parse(row.closesAt)))) &&
        typeof row.open === "boolean"
      );
    })
  );
}

/** The documented `POST /api/polls/:id/votes` 200 bodies, read strictly. */
function isCastOutcome(body: unknown): body is CastOutcome {
  if (!body || typeof body !== "object") return false;
  const outcome = body as Record<string, unknown>;
  if (outcome.status === "closed") return true;
  if (outcome.status !== "counted" && outcome.status !== "changed")
    return false;

  return (
    Array.isArray(outcome.ballot) &&
    outcome.ballot.length > 0 &&
    outcome.ballot.every((n: unknown) => Number.isInteger(n)) &&
    isTally(outcome.results)
  );
}

function isPublicVotesPage(body: unknown): body is PublicVotesPage {
  if (!body || typeof body !== "object") return false;
  const { items, nextCursor } = body as Record<string, unknown>;
  return (
    (nextCursor === null ||
      (typeof nextCursor === "string" && nextCursor.length > 0)) &&
    Array.isArray(items) &&
    items.every((item: unknown) => {
      if (!item || typeof item !== "object") return false;
      const { name, choices } = item as Record<string, unknown>;
      return (
        (name === null || typeof name === "string") &&
        Array.isArray(choices) &&
        choices.every((index: unknown) => Number.isInteger(index))
      );
    })
  );
}

function isRemoveVoteOutcome(body: unknown): body is RemoveVoteOutcome {
  if (!body || typeof body !== "object") return false;
  const { status, results } = body as Record<string, unknown>;
  return (
    status === "closed" ||
    ((status === "removed" || status === "none") && isTally(results))
  );
}

function isTally(results: unknown): results is Results {
  if (!results || typeof results !== "object") return false;
  const tally = results as Record<string, unknown>;
  return (
    typeof tally.pollId === "string" &&
    Array.isArray(tally.choices) &&
    typeof tally.voters === "number" &&
    typeof tally.confirmedVoters === "number"
  );
}
