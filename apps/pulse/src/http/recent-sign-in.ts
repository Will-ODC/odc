import type { FastifyReply, FastifyRequest } from "fastify";
import type { Voter } from "../identity/store.js";
import type { SessionClaims } from "./session.js";

/**
 * How recently a session must have been issued for the routes that change how
 * an account signs in: a password set, change or removal (ADR-0052 decision 7)
 * and, when ADR-0051 step 5 lands, Connect, Disconnect and adding an email
 * (ADR-0051 decision 6). Ten minutes.
 */
export const RECENT_SIGN_IN_MS = 10 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 60 * 1000;

/**
 * Whether a session issued at `issuedAt` still counts as a recent sign-in at
 * `now`: issued less than ten minutes ago. Only a completed sign-in (link
 * redeem, password sign-in, and later a provider callback) issues a newer
 * time; a session re-issued after a password or credential change keeps its
 * original one, so those changes can never freshen it.
 *
 * Allow up to 60 seconds for another instance's clock running fast.
 */
export function isRecentSignIn(issuedAt: Date, now: Date): boolean {
  const age = now.getTime() - issuedAt.getTime();
  return age >= -MAX_CLOCK_SKEW_MS && age < RECENT_SIGN_IN_MS;
}

/** A signed-in session whose generation is current, and who it is for. */
export interface CurrentSession {
  voter: Voter;
  claims: SessionClaims & { generation: number };
}

/**
 * Builds the guard those routes share. It answers 401 `signed_out` without a
 * current session and 403 `reauth_required` with `message` when the session is
 * outside the recent sign-in window, so the client restarts sign-in; otherwise it
 * hands back the session, whose claims a route re-issues the cookie with.
 */
export function recentSignInGuard(deps: {
  currentSession: (
    request: FastifyRequest,
  ) => Promise<CurrentSession | undefined>;
  now: () => Date;
}) {
  return async (
    request: FastifyRequest,
    reply: FastifyReply,
    message: string,
  ): Promise<CurrentSession | undefined> => {
    const session = await deps.currentSession(request);
    if (!session) {
      await reply
        .code(401)
        .send({ error: "signed_out", message: "Sign in to do that." });
      return undefined;
    }
    if (!isRecentSignIn(session.claims.issuedAt, deps.now())) {
      await reply.code(403).send({ error: "reauth_required", message });
      return undefined;
    }
    return session;
  };
}
