import {
  pathOf,
  routeFrom,
  validConnectState,
  type ReturnTo,
} from "./route.js";

/**
 * Where to come back to after signing in (#353): a question, or the posting
 * form.
 *
 * The confirm offer's Sign in (#480) on a vote card opens `/sign-in?poll=<id>`, and the
 * posting form sends a signed-out person to `/sign-in?next=new`. The emailed
 * link that follows is `/sign-in?token=…` and carries neither: the server
 * builds it, and nothing in the request says where to return. So the sign-in
 * screen remembers the place in this browser, and the redeem screen reads it
 * back - the link is opened in the same browser for the sign-in to
 * mean anything here, since the session cookie lands in that browser.
 *
 * `localStorage`, not `sessionStorage`: the emailed link opens a new tab, which
 * starts with an empty session store. What is kept is an opaque connect state, a public poll id (or
 * "the form") and a time, nothing about the person. It is forgotten once read, and ignored after
 * an hour - a sign-in link lasts 15 minutes, so anything older belongs to a
 * sign-in that did not happen.
 *
 * Every read and write is guarded: storage can be missing, full or refused
 * (private windows, blocked site data), and then sign-in lands where it
 * always has. Losing the way back is a smaller harm than failing to sign in.
 */

const KEY = "pulse.signInReturn";
/** How long a remembered question is honoured. */
export const RETURN_LIFETIME_MS = 60 * 60 * 1000;
/** Longer than any poll id; anything past it was not written by this file. */
const MAX_ID_LENGTH = 200;

/** The bits of `Storage` this needs, so a test can hand in a plain map. */
export type ReturnStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** This browser's `localStorage`, or `null` when the browser will not give it. */
export function browserStore(): ReturnStore | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Remember where to return, or forget any earlier place when there is none:
 * a sign-in started without one should not land where an older, abandoned
 * sign-in pointed.
 */
export function rememberReturn(
  to: ReturnTo | undefined,
  store: ReturnStore | null,
  now: number = Date.now(),
): void {
  if (!store) return;
  try {
    if (to?.kind === "connect" && validConnectState(to.state)) {
      store.setItem(
        KEY,
        JSON.stringify({ kind: "connect", state: to.state, at: now }),
      );
    } else if (to?.kind === "account" || to?.kind === "choosePassword") {
      const path = pathOf(to);
      if (path.length <= MAX_ID_LENGTH * 12) {
        store.setItem(KEY, JSON.stringify({ passwordReturn: path, at: now }));
      } else {
        store.removeItem(KEY);
      }
    } else if (to?.kind === "newPoll") {
      store.setItem(KEY, JSON.stringify({ newPoll: true, at: now }));
    } else if (to?.kind === "newContribution") {
      store.setItem(KEY, JSON.stringify({ newContribution: true, at: now }));
    } else if (to?.kind === "contribution" && to.id.length <= MAX_ID_LENGTH) {
      store.setItem(KEY, JSON.stringify({ contributionId: to.id, at: now }));
    } else if (to?.kind === "profileEditor") {
      store.setItem(KEY, JSON.stringify({ profileEditor: true, at: now }));
    } else if (
      to?.kind === "conversation" &&
      to.pollId.length <= MAX_ID_LENGTH
    ) {
      store.setItem(KEY, JSON.stringify({ pollId: to.pollId, at: now }));
    } else {
      store.removeItem(KEY);
    }
  } catch {
    // Storage refused: sign-in still works, and lands where it always has.
  }
}

/** Read and forget where to return, if it is still good. */
export function takeReturn(
  store: ReturnStore | null,
  now: number = Date.now(),
): ReturnTo | null {
  if (!store) return null;
  try {
    const raw = store.getItem(KEY);
    store.removeItem(KEY);
    if (!raw) return null;
    const kept: unknown = JSON.parse(raw);
    if (typeof kept !== "object" || kept === null || !("at" in kept))
      return null;
    const { at } = kept;
    if (typeof at !== "number" || now - at > RETURN_LIFETIME_MS || at > now)
      return null;
    if ("kind" in kept && kept.kind === "connect")
      return "state" in kept && validConnectState(kept.state)
        ? { kind: "connect", state: kept.state }
        : null;
    if (
      "passwordReturn" in kept &&
      typeof kept.passwordReturn === "string" &&
      kept.passwordReturn.length <= MAX_ID_LENGTH * 12
    ) {
      const to = routeFrom(kept.passwordReturn);
      return to.kind === "account" || to.kind === "choosePassword" ? to : null;
    }
    if ("newPoll" in kept && kept.newPoll === true) return { kind: "newPoll" };
    if ("newContribution" in kept && kept.newContribution === true)
      return { kind: "newContribution" };
    if (
      "contributionId" in kept &&
      typeof kept.contributionId === "string" &&
      kept.contributionId.length > 0 &&
      kept.contributionId.length <= MAX_ID_LENGTH
    )
      return { kind: "contribution", id: kept.contributionId };
    if ("profileEditor" in kept && kept.profileEditor === true)
      return { kind: "profileEditor" };
    if (!("pollId" in kept)) return null;
    const { pollId } = kept;
    if (
      typeof pollId !== "string" ||
      pollId.length === 0 ||
      pollId.length > MAX_ID_LENGTH
    )
      return null;
    return { kind: "conversation", pollId };
  } catch {
    return null;
  }
}

/**
 * Written by the tab that spends an emailed link, so other pulse tabs in this
 * browser hear that someone signed in (#353). A `storage` event reaches every
 * other same-origin tab at once, which a tab switch alone does not: two
 * windows side by side never lose focus to each other. What is written is a
 * time, nothing about the person.
 */
export const SIGNED_IN_KEY = "pulse.signedIn";

export function announceSignIn(
  store: ReturnStore | null,
  now: number = Date.now(),
): void {
  if (!store) return;
  try {
    store.setItem(SIGNED_IN_KEY, String(now));
  } catch {
    // Storage refused: other tabs catch up when they are next looked at.
  }
}
