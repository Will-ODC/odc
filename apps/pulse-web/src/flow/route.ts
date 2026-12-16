/**
 * Which part of pulse a URL points at.
 *
 * Pure on purpose: reading a URL is a decision
 * with edge cases worth testing exhaustively, and none of them need React.
 *
 * There are three places to be, plus one prototype (#228), and the emailed
 * sign-in link is the reason the first two exist.
 * `apps/pulse/src/dev-server.ts` builds that link as
 * `<web origin>/sign-in?token=…`, so the client has to answer that path or the
 * link goes nowhere — which is precisely what it did before this module: the
 * app read `?poll=`, found nothing, and opened the first question as though
 * nobody had clicked anything.
 */
export type Route =
  | { kind: "connect"; state: string }
  | { kind: "about" }
  | { kind: "myVotes" }
  | { kind: "progress" }
  | { kind: "questions" }
  | { kind: "browse"; community: string; filter?: "contributions" }
  /**
   * Asking for a sign-in link. `returnTo` is where to come back to once the
   * emailed link is clicked: the confirm offer's Sign in (#480) on a vote card names
   * its own question (#353), and the posting form names itself. Left out,
   * sign-in lands where it always has.
   */
  | { kind: "signIn"; returnTo?: ReturnTo }
  /** Arrived from the emailed link, holding a token to spend. */
  | { kind: "redeem"; token: string; then?: "password" }
  | { kind: "account" }
  | ChoosePasswordRoute
  /**
   * The chat-voting prototype (#228). Sample data, no server calls; reachable
   * only by typing the path, so nobody arrives in it by accident.
   */
  | { kind: "chatPreview" }
  /** "Why you can trust your vote" (#351). Static copy, no server calls. */
  | { kind: "trust" }
  /** Live conversation page; explicit poll links bypass the browser. */
  | { kind: "conversation"; pollId: string }
  /** Posting a question (ADR-0037). Signed in only; the screen says so. */
  | { kind: "newPoll" }
  | { kind: "newContribution" }
  | { kind: "contribution"; id: string }
  | { kind: "memberProfile"; publicId: string }
  | { kind: "profileEditor" };

/** The places a sign-in can return to. */
export type ReturnTo = Destination | ChoosePasswordRoute;

type ChoosePasswordRoute = {
  kind: "choosePassword";
  destination?: Destination;
};

type Destination = Extract<
  Route,
  {
    kind:
      | "connect"
      | "conversation"
      | "newPoll"
      | "newContribution"
      | "contribution"
      | "profileEditor"
      | "account";
  }
>;

/**
 * The conversation an unrecognised path opens when it carries no `?poll=`.
 * `/` itself, even with an empty `?poll=`, opens the browser.
 *
 * Matches `FIRST_POLL_ID` in the dev server's seed. It is a client-side
 * default rather than a fact about the graph: once questions can be authored
 * and browsed, where to start is a server answer, not a constant.
 */
export const FIRST_POLL_ID = "ads-free";

const CONNECT_PATH = "/connect/poll-agent";
export function validConnectState(state: unknown): state is string {
  return typeof state === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(state);
}
function connectState(params: URLSearchParams) {
  const values = params.getAll("state");
  return values.length === 1 && validConnectState(values[0]) ? values[0] : "";
}

const SIGN_IN_PATH = "/sign-in";
const CHAT_PREVIEW_PATH = "/preview/chat";
export const TRUST_PATH = "/trust";
const NEW_POLL_PATH = "/new";
const PROFILE_EDITOR_PATH = "/profile";
const CHOOSE_PASSWORD_PATH = "/choose-password";

/**
 * A base for parsing, never for navigating.
 *
 * `new URL` refuses a relative string without one, and tests hand this
 * function paths rather than absolute hrefs. Nothing reads the host back, and
 * `.invalid` is reserved by RFC 2606 so a bug that did leak it cannot resolve.
 */
const PARSE_BASE = "http://pulse.invalid";

export function routeFrom(href: string): Route {
  const url = new URL(href, PARSE_BASE);
  /*
   * Trailing slashes are the same place, and so is a different case: a link
   * that gains a slash or gets title-cased on the way through a mail client
   * should still sign the person in. Getting this wrong is the original bug in
   * miniature — an unrecognised path falls through to the run and the token is
   * dropped in silence.
   */
  const path = url.pathname.replace(/\/+$/, "").toLowerCase() || "/";

  if (path === CONNECT_PATH)
    return { kind: "connect", state: connectState(url.searchParams) };
  if (path === SIGN_IN_PATH) {
    const token = url.searchParams.get("token");
    // An empty `?token=` is not a token. Treating it as one would send an
    // obviously-doomed request and answer with the server's "that link is
    // incomplete" where "ask for a link" is the useful screen.
    if (token)
      return url.searchParams.get("then") === "password"
        ? { kind: "redeem", token, then: "password" }
        : { kind: "redeem", token };
    const destination = destinationFrom(url.searchParams);
    const returnTo =
      url.searchParams.get("choose") === "password"
        ? choosePassword(destination)
        : destination;
    return returnTo ? { kind: "signIn", returnTo } : { kind: "signIn" };
  }

  if (path === CHOOSE_PASSWORD_PATH)
    return choosePassword(destinationFrom(url.searchParams));
  if (path === "/account") return { kind: "account" };

  if (path === "/contributions")
    return {
      kind: "browse",
      community: "pulse-general",
      filter: "contributions",
    };
  if (path === "/contributions/new") return { kind: "newContribution" };
  if (path.startsWith("/contributions/")) {
    try {
      return {
        kind: "contribution",
        id: decodeURIComponent(
          url.pathname.replace(/\/+$/, "").slice("/contributions/".length),
        ),
      };
    } catch {
      return {
        kind: "browse",
        community: "pulse-general",
        filter: "contributions",
      };
    }
  }
  if (path === CHAT_PREVIEW_PATH) return { kind: "chatPreview" };
  if (path === TRUST_PATH) return { kind: "trust" };
  if (path === NEW_POLL_PATH) return { kind: "newPoll" };
  if (path === PROFILE_EDITOR_PATH) return { kind: "profileEditor" };
  if (/^\/u\/[^/]+$/.test(path))
    return { kind: "memberProfile", publicId: path.slice(3) };
  if (path === "/my-votes") return { kind: "myVotes" };
  if (path === "/start") return { kind: "progress" };
  if (path === "/questions") return { kind: "questions" };
  if (path === "/about") return { kind: "about" };
  if (path === "/browse" || (path === "/" && !url.searchParams.get("poll")))
    return {
      kind: "browse",
      community: url.searchParams.get("community")?.trim() || "pulse-general",
      ...(url.searchParams.get("filter") === "contributions" &&
      (url.searchParams.get("community")?.trim() || "pulse-general") ===
        "pulse-general"
        ? { filter: "contributions" as const }
        : {}),
    };

  // `?poll=` so a conversation can be started anywhere in the graph without a rebuild.
  return {
    kind: "conversation",
    pollId: url.searchParams.get("poll") || FIRST_POLL_ID,
  };
}

/** The URL a route should show. The inverse of `routeFrom` for every route. */
export function pathOf(route: Route): string {
  switch (route.kind) {
    case "connect":
      return CONNECT_PATH + "?state=" + encodeURIComponent(route.state);
    case "newContribution":
      return "/contributions/new";
    case "contribution":
      return `/contributions/${encodeURIComponent(route.id)}`;
    case "about":
      return "/about";
    case "myVotes":
      return "/my-votes";
    case "progress":
      return "/start";
    case "questions":
      return "/questions";
    case "browse":
      return route.community === "pulse-general"
        ? route.filter === "contributions"
          ? "/?filter=contributions"
          : "/"
        : `/browse?community=${encodeURIComponent(route.community)}`;
    case "signIn":
      if (route.returnTo?.kind === "choosePassword") {
        const params = destinationParams(route.returnTo.destination);
        params.set("choose", "password");
        return `${SIGN_IN_PATH}?${params}`;
      }
      return withDestination(SIGN_IN_PATH, route.returnTo);
    case "redeem":
      return `${SIGN_IN_PATH}?token=${encodeURIComponent(route.token)}${route.then === "password" ? "&then=password" : ""}`;
    case "account":
      return "/account";
    case "choosePassword":
      return withDestination(CHOOSE_PASSWORD_PATH, route.destination);
    case "chatPreview":
      return CHAT_PREVIEW_PATH;
    case "trust":
      return TRUST_PATH;
    case "conversation":
      return `/?poll=${encodeURIComponent(route.pollId)}`;
    case "newPoll":
      return NEW_POLL_PATH;
    case "memberProfile":
      return `/u/${encodeURIComponent(route.publicId)}`;
    case "profileEditor":
      return PROFILE_EDITOR_PATH;
  }
}

export function choosePassword(destination?: Destination): ChoosePasswordRoute {
  return destination
    ? { kind: "choosePassword", destination }
    : { kind: "choosePassword" };
}

function destinationFrom(params: URLSearchParams): Destination | undefined {
  switch (params.get("next")) {
    case "connect": {
      const state = connectState(params);
      return state ? { kind: "connect", state } : undefined;
    }
    case "new":
      return { kind: "newPoll" };
    case "contribution-new":
      return { kind: "newContribution" };
  }
  const id = params.get("contribution");
  if (id) return { kind: "contribution", id };
  switch (params.get("next")) {
    case "profile":
      return { kind: "profileEditor" };
    case "account":
      return { kind: "account" };
  }
  const pollId = params.get("poll");
  return pollId ? { kind: "conversation", pollId } : undefined;
}

function destinationParams(to?: Destination): URLSearchParams {
  switch (to?.kind) {
    case "connect":
      return new URLSearchParams({ next: "connect", state: to.state });
    case "newPoll":
      return new URLSearchParams({ next: "new" });
    case "newContribution":
      return new URLSearchParams({ next: "contribution-new" });
    case "contribution":
      return new URLSearchParams({ contribution: to.id });
    case "profileEditor":
      return new URLSearchParams({ next: "profile" });
    case "account":
      return new URLSearchParams({ next: "account" });
    case "conversation":
      return new URLSearchParams({ poll: to.pollId });
    default:
      return new URLSearchParams();
  }
}

function withDestination(path: string, to?: Destination): string {
  const query = destinationParams(to).toString();
  // Keep the existing encoding of spaces in destination IDs.
  return query ? `${path}?${query.replaceAll("+", "%20")}` : path;
}
