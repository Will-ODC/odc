import { registerConnectRoutes, type ConnectOptions } from "./connect.js";
import { registerContributionRoutes } from "./contributions.js";
import type { ContributionsStore } from "../contributions/store.js";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { logFault } from "../logging.js";
import { BlockList, isIP } from "node:net";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from "fastify";
import type { CreationStore } from "../authoring/store.js";
import type { PollPictureStore } from "../authoring/poll-picture.js";
import { hashToken, type ClaimService } from "../identity/claim.js";
import { InvalidEmailError, parseEmail } from "../identity/email.js";
import {
  createPasswordHasher,
  HashGateFullError,
  type PasswordHasher,
} from "../identity/password.js";
import type {
  PasswordThrottleStore,
  Voter,
  VoterStore,
} from "../identity/store.js";
import type { ConfirmationKey } from "../voting/confirmation.js";
import { publicPoll } from "../voting/public-poll.js";
import { historyPage, parseHistoryQuery } from "../voting/history.js";
import {
  parsePublicVotesQuery,
  PublicVotesCursor,
  publicVotesPage,
} from "../voting/public-list.js";
import { parsePollListQuery, pollListPage } from "../voting/listing.js";
import { isOpen, type Poll } from "../voting/poll.js";
import {
  BallotError,
  UnknownPollError,
  type CastResult,
  type Results,
  type VotingStore,
} from "../voting/store.js";
import {
  PollClosedError,
  SuggestionError,
  type Suggestion,
  type SuggestionStore,
} from "../voting/suggestions.js";
import { registerAccountPasswordRoutes } from "./account-password.js";
import { AddressLimit, type AddressLimitOptions } from "./address-limit.js";
import { registerCreationRoutes } from "./creation.js";
import { registerImageRoutes, type ImageRouteDeps } from "./images.js";
import { registerMcpReads, type McpReadOptions } from "./mcp/route.js";
import { requireWebOrigin } from "./origin.js";
import { recentSignInGuard, type CurrentSession } from "./recent-sign-in.js";
import { notFoundPoll, registerPollPictureRoutes } from "./poll-pictures.js";
import { registerProfileRoutes } from "./profiles.js";
import type { MemberProfileStore } from "../profiles/store.js";
import { cookieNames, SessionSigner, type SessionClaims } from "./session.js";

// Marks a ballot identity so it cannot be mistaken for a voter id.
const BALLOT_PREFIX = "b:";

// The served API is only reached from nginx on its private container network.
// Numeric hop trust is no longer supported by Fastify, and trusting a hop
// without checking the immediate peer lets a direct client forge its IP.
const privateProxies = new BlockList();
privateProxies.addSubnet("10.0.0.0", 8);
privateProxies.addSubnet("172.16.0.0", 12);
privateProxies.addSubnet("192.168.0.0", 16);
privateProxies.addSubnet("fc00::", 7, "ipv6");

export interface ServerDeps {
  connect?: ConnectOptions;
  /** Public-only MCP reads; defaults to this API’s loopback listener. */
  mcp?: McpReadOptions;
  claims: ClaimService;
  voters: VoterStore;
  votes: VotingStore;
  suggestions: SuggestionStore;
  signer: SessionSigner;
  /**
   * Poll creation and posting permission (ADR-0037). Optional so a test or a
   * client test embedding this server need not care: without one, the
   * creation routes answer 503 `creation_unavailable` and nothing is created.
   */
  creation?: CreationStore;
  pollPictures?: PollPictureStore;
  contributions?: ContributionsStore;
  /**
   * Item pictures (ADR-0047, ADR-0049). Optional like `creation`: without one, uploads
   * answer 503 `images_unavailable` and every picture URL is the one 404.
   */
  images?: ImageRouteDeps["images"];
  /** Picture processing and its queue; tests may replace or slow them. */
  imageProcessor?: ImageRouteDeps["processor"];
  imageQueue?: ImageRouteDeps["queue"];
  /** Picture uploads, and picture reads, per client per window. */
  uploadRateLimit?: { max: number; timeWindow: string };
  imageReadRateLimit?: { max: number; timeWindow: string };
  /**
   * The web client's origin, exactly as a browser sends it in `Origin`. Every
   * browser mutation, including voting and suggestions, must come from
   * it. Trusted configuration only — never derived from `Host` or a forwarded
   * header. Without it every one of those is refused, since no origin can
   * match.
   */
  webOrigin?: string;
  /** Opt-in public member profiles. Production and development always provide it. */
  profiles?: MemberProfileStore;
  profileRateLimit?: { max: number; timeWindow: string };
  /**
   * Makes the one-way code a confirmed vote is stored with (ADR-0040).
   *
   * Optional only so that a test, or a client test embedding this server,
   * need not care about confirmation: without one, **no vote is ever
   * confirmed** and every confirmed number reads 0. `main.ts` refuses to
   * start without `PULSE_CONFIRMATION_KEY`, and `dev-server.ts` always passes
   * one, so nothing that serves people runs without it.
   */
  confirmationKey?: ConfirmationKey;
  /** Cookies go out secure everywhere except local development. */
  secureCookies?: boolean;
  /**
   * `PULSE_OWNER_EMAIL`, normalised (ADR-0037). Read here only for the
   * account's own `owner` flag on `/api/me` and the password owner rules
   * (ADR-0052 decision 12); falls back to `passwordSignIn.ownerEmail`.
   */
  ownerEmail?: string;
  passwordSignIn?: {
    ownerEmail?: string;
    hasher?: PasswordHasher;
    throttle: PasswordThrottleStore;
  };
  /** Sign-in attempts allowed per client per window. */
  signInRateLimit?: { max: number; timeWindow: string };
  /** Suggestions allowed per client per window. */
  suggestRateLimit?: { max: number; timeWindow: string };
  /** Poll-creation and posting-permission requests per client per window, per route. */
  creationRateLimit?: { max: number; timeWindow: string };
  /**
   * Public-vote list reads per client address per window, in milliseconds
   * (ADR-0048 decision 7); default 60 a minute. One counter per address,
   * which MCP's `get_public_votes` shares, not a route config.
   */
  publicVotesRateLimit?: AddressLimitOptions;
  /** Overridable so tests get a ballot identity they can predict. */
  newBallotId?: () => string;
  /**
   * Where unplanned faults go. Off by default, which is right for tests and
   * for a dev run that already prints its own banner — but the catch-all
   * handler calls `request.log.error`, so without one of these a 500 is
   * answered and then forgotten by every process that ever serves this app.
   *
   * The pair mirrors Fastify's own API rather than inventing a third spelling:
   * `logger` takes `true` or a config object, `loggerInstance` takes a logger
   * you already built. Fastify refuses both at once, so pass one.
   */
  logger?: FastifyServerOptions["logger"];
  loggerInstance?: FastifyServerOptions["loggerInstance"];
  /**
   * How many proxies sit in front, so `request.ip` is the person and not the
   * proxy.
   *
   * Address-based rate limits key on `request.ip`. Behind a reverse proxy with
   * this unset, every request carries the proxy's address, so one bucket is
   * shared by everyone: the eleventh person to ask for a sign-in link in an
   * hour is told "too many tries", and a single client can lock out the whole
   * deployment.
   *
   * **A hop count, never `true`.** Only private network peers can supply it.
   * `X-Forwarded-For` is a list a client can seed — nginx *appends* its
   * peer to whatever arrived — so trusting the whole chain
   * lets anyone claim any address and defeat the limit they were caught by.
   * Counting hops from the right takes the address the proxy you actually run
   * observed. One nginx in front means `1`.
   */
  trustProxy?: number;
  clock?: () => Date;
}

/**
 * Pulse's HTTP surface. Small on purpose — four things happen in this product:
 * ask for a sign-in link, redeem it, vote, read results.
 *
 * Error bodies are `{ error, message }` where `message` is a plain sentence the
 * UI can show as-is. Nothing here explains how anything is counted.
 */
export async function createServer(deps: ServerDeps): Promise<FastifyInstance> {
  const trustedProxyHops = deps.trustProxy ?? 0;
  const app = Fastify({
    ...(deps.loggerInstance
      ? { loggerInstance: deps.loggerInstance }
      : { logger: deps.logger ?? false }),
    ...(trustedProxyHops === 0
      ? {}
      : {
          trustProxy: (address: string, hop: number) => {
            const family = isIP(address);
            return (
              hop < trustedProxyHops &&
              family !== 0 &&
              privateProxies.check(address, family === 6 ? "ipv6" : "ipv4")
            );
          },
        }),
  });
  const now = deps.clock ?? (() => new Date());
  const secureCookies = deps.secureCookies ?? true;
  const names = cookieNames(secureCookies);
  const cookieOptions = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: secureCookies,
    path: "/",
  };

  // Awaited, not fire-and-forget: a plugin's onRoute hook only sees routes
  // registered after it has loaded, so registering these lazily would leave the
  // rate limit silently switched off.
  await app.register(cookie);
  await app.register(rateLimit, { global: false });

  // One shape for everything that goes wrong, including failures nobody planned
  // for. Fastify's default 500 body has a different shape and carries the raw
  // error message, which is how internal text ends up on a screen.
  app.setErrorHandler((error, request, reply) => {
    // Plugins and the framework signal ordinary refusals by throwing with a
    // status — the rate limiter's 429, a malformed JSON body's 400. Those are
    // answers, not faults, and must keep their status while taking our shape.
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status === 413) {
      return reply.code(413).send({
        error: "body_too_large",
        message: "That request is too large to send.",
      });
    }
    if (status === 429) {
      return reply.code(429).send({
        error: "too_many_requests",
        // No number in the sentence: the window is configurable (an hour by
        // default for sign-in), so naming a minute would be wrong sixty times
        // over for the limit it most often guards.
        message: "Too many tries just now. Try again a little later.",
      });
    }
    if (status >= 400 && status < 500) {
      return reply.code(status).send({
        error: "bad_request",
        message: "That request could not be read.",
      });
    }

    logFault(request.log.error.bind(request.log), error, "request failed");
    return reply.code(500).send({
      error: "server_error",
      message: "Something went wrong. Try again.",
    });
  });
  app.setNotFoundHandler((_request, reply) =>
    reply
      .code(404)
      .send({ error: "not_found", message: "There is nothing here." }),
  );

  /** The signed-in voter and the session's claims, or undefined. */
  const currentSession = async (
    request: FastifyRequest,
  ): Promise<CurrentSession | undefined> => {
    const claims = deps.signer.verify(request.cookies[names.session]);
    if (!claims) return undefined;

    const voter = await deps.voters.byId(claims.voterId);
    if (!voter) return undefined;
    // The shared generation revokes sessions across instances despite clock skew.
    const { generation } = claims;
    if (
      generation === undefined ||
      generation !== (voter.sessionGeneration ?? 0)
    )
      return undefined;
    return { voter, claims: { ...claims, generation } };
  };

  /** The signed-in voter, or undefined. Used where signing in is optional. */
  const currentVoter = async (
    request: FastifyRequest,
  ): Promise<Voter | undefined> => (await currentSession(request))?.voter;

  /** The signed-in voter, or undefined once a 401 has been sent. */
  const requireVoter = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<Voter | undefined> => {
    const voter = await currentVoter(request);
    if (!voter) {
      // A cookie that expired, was signed under a rotated secret, was issued
      // before a sign-out, or names a voter who no longer exists is not an
      // error to explain — it just means signed out.
      await reply
        .code(401)
        .send({ error: "signed_out", message: "Sign in to do that." });
      return undefined;
    }
    return voter;
  };

  /**
   * Who cast a ballot, as far as the ballot cookie is concerned.
   *
   * Deliberately not the signed-in voter. Votes are keyed by this and by nothing
   * else, whether or not the person has ever given an address, which is what lets
   * a vote count the moment it is cast and what keeps the record from holding a
   * connection between an address and an answer. Signing in verifies a person; it
   * is not how their vote is found. A verified vote carries a one-way keyed code
   * (ADR-0040), never the account id or the address.
   *
   * Signed by the session signer, so each cookie is refused in the other's
   * place. This one presented as a session names a voter the store does not
   * have. A session presented as this one carries a generation, which no ballot
   * ever has, and its id lacks the `b:` prefix every ballot has had since the
   * cookie was introduced (#128). Accepting it would file a vote under the
   * account id, beside the answer.
   *
   * The ballot identity this browser holds, or undefined. A validly signed
   * value that is not a ballot — a session copied into the ballot cookie, which
   * carries a generation and no `b:` prefix — is treated as no ballot at all,
   * so a vote is never filed under an account id.
   */
  const heldBallot = (request: FastifyRequest): string | undefined => {
    const held = deps.signer.verify(request.cookies[names.ballot]);
    if (!held || held.generation !== undefined) return undefined;
    if (!held.voterId.startsWith(BALLOT_PREFIX)) return undefined;
    return held.voterId;
  };

  /**
   * The identity this ballot is filed under, minting one if this browser has
   * not voted before. Called only by the two routes that read or write a
   * ballot, so nothing else in the product hands out this cookie.
   */
  const ballotIdentity = (
    request: FastifyRequest,
    reply: FastifyReply,
  ): string => {
    const held = heldBallot(request);
    if (held !== undefined) return held;

    const minted = `${BALLOT_PREFIX}${(deps.newBallotId ?? randomUUID)()}`;
    reply.setCookie(names.ballot, deps.signer.sign(minted), {
      ...cookieOptions,
      maxAge: deps.signer.ttlSeconds,
    });
    return minted;
  };

  // Sign-in, redemption and sign-out check the request origin like the other
  // state-changing routes, before the body is read or any cookie is touched.
  const sameOrigin = requireWebOrigin(deps.webOrigin);

  const noStore = async (_request: FastifyRequest, reply: FastifyReply) => {
    reply.header("Cache-Control", "no-store");
  };

  registerConnectRoutes(app, {
    connect: deps.connect,
    webOrigin: deps.webOrigin,
    voters: deps.voters,
    currentSession,
    now,
    noStore,
  });

  // Confirm only votes held by this browser, without issuing a ballot cookie.
  // The votes store receives one-way codes and a lock key, never an account id.
  const confirmBrowserVotes = async (
    request: FastifyRequest,
    accountId: string,
  ) => {
    const ballot = heldBallot(request);
    const key = deps.confirmationKey;
    if (ballot !== undefined && key) {
      await deps.votes.confirmVotes(ballot, {
        codeFor: (poll) => key.codeFor(accountId, poll),
        lockKey: key.lockKeyFor(accountId),
      });
    }
  };

  const issueSession = (
    reply: FastifyReply,
    voterId: string,
    generation: number,
    preserved?: SessionClaims,
  ) => {
    reply.setCookie(
      names.session,
      deps.signer.sign(voterId, generation, preserved),
      {
        ...cookieOptions,
        ...(preserved
          ? { expires: preserved.expiresAt }
          : { maxAge: deps.signer.ttlSeconds }),
      },
    );
  };

  const signup = deps.passwordSignIn;
  const ownerEmail = deps.ownerEmail ?? signup?.ownerEmail;
  /** Whether this voter holds the owner's address (ADR-0037). */
  const isOwner = async (voterId: string): Promise<boolean> => {
    if (ownerEmail === undefined) return false;
    const owner = await deps.voters.byCredential("email", ownerEmail);
    return owner?.id === voterId;
  };
  const signupOptions = (request: FastifyRequest) =>
    signup && {
      cookie: request.cookies[names.signup],
      ...(ownerEmail === undefined ? {} : { ownerEmail }),
    };

  const requestLink = (passwordHasher?: Pick<PasswordHasher, "hash">) => {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      const body = (request.body ?? {}) as {
        email?: unknown;
        proofEmailsOptIn?: unknown;
        community?: unknown;
        password?: unknown;
        intent?: unknown;
      };
      if (typeof body.email !== "string") {
        return reply
          .code(400)
          .send({ error: "bad_request", message: "Enter your email address." });
      }
      // Anything but a boolean is refused rather than read as false. This is
      // the opt-in for proof-of-action email, and getting it wrong silently
      // would be invisible to both sides.
      if (
        body.proofEmailsOptIn !== undefined &&
        typeof body.proofEmailsOptIn !== "boolean"
      ) {
        return reply.code(400).send({
          error: "bad_request",
          message: "Say yes or no to updates about what happens next.",
        });
      }

      // The pick (P2). Absent means "no pick"; anything present must be a
      // string, and `null` is refused like any other non-string rather than
      // read as absent, so a client bug cannot pass as "I did not choose".
      if (body.community !== undefined && typeof body.community !== "string") {
        return reply.code(400).send({
          error: "bad_request",
          message: "Choose a community from the list.",
        });
      }

      // "Forgot your password, or never set one?" (ADR-0052 decision 8). Only
      // `POST /api/sign-in` reads it; anything but "reset" is refused.
      if (
        !passwordHasher &&
        body.intent !== undefined &&
        body.intent !== "reset"
      ) {
        return reply.code(400).send({
          error: "bad_request",
          message: "That request could not be read.",
        });
      }
      // With the switch off it is accepted and sends the ordinary link.
      const reset =
        !passwordHasher && body.intent === "reset" && signup !== undefined;

      let signupClaim;
      let signupCookie;
      if (passwordHasher) {
        if (typeof body.password !== "string")
          return reply.code(400).send({
            error: "bad_request",
            message: "That request could not be read.",
          });
        signupCookie = randomBytes(32).toString("base64url");
        signupClaim = {
          password: body.password,
          binding: hashToken(signupCookie),
          hasher: passwordHasher,
        };
      }
      const result = await deps.claims.requestLink(body.email, {
        proofEmailsOptIn: body.proofEmailsOptIn === true,
        ...(body.community === undefined ? {} : { community: body.community }),
        ...(signupClaim && { signup: signupClaim }),
        ...(reset && {
          reset: ownerEmail === undefined ? {} : { ownerEmail },
        }),
      });

      if (signupCookie && "expiresAt" in result && result.expiresAt) {
        reply.setCookie(names.signup, signupCookie, {
          ...cookieOptions,
          maxAge: Math.max(
            0,
            Math.floor((result.expiresAt.getTime() - now().getTime()) / 1000),
          ),
        });
      }
      switch (result.status) {
        case "sent":
          return reply.send({
            status: "sent",
            message: signupClaim
              ? "Check your email on this device to confirm your account."
              : "Check your email for a link to sign in.",
          });
        case "password_refused":
          return reply
            .code(422)
            .send({ error: result.rule, message: result.message });
        case "busy":
          return reply.code(503).send({
            error: "busy",
            message: "Too many people are signing in. Try again in a moment.",
          });
        case "invalid_email":
          return reply.code(400).send({
            error: "invalid_email",
            message: "That does not look like an email address.",
          });
        case "choose_community":
          // 422, not 400: nothing in the request is wrong, it is one answer
          // short. The person picks (ADR-0023); nothing was sent and no claim
          // was written, so the same request with `community` is the next
          // step. Objects rather than bare ids so a display name can be added
          // beside `id` later without changing the shape.
          return reply.code(422).send({
            error: "choose_community",
            message:
              "That address can sign in to more than one community. Choose one.",
            communities: result.communities.map((id) => ({ id })),
          });
        case "unknown_community":
          return reply.code(400).send({
            error: "unknown_community",
            message: "That address cannot sign in to that community.",
          });
        case "too_many_requests":
          // This is the address cap, distinct from the client rate limit.
          // For signup, a request still preparing mail can also hold a slot.
          return reply.code(429).send({
            error: "link_already_sent",
            message: "A link is already on its way. Check your email.",
          });
        case "send_failed":
          // 503, not 500: the mail provider is down, which is not a fault in
          // pulse and must not be logged or alerted on as one (ADR-0027). The
          // sentence says the email did not go, because the person's next move
          // is to try again — not to wait for mail that is not coming.
          return reply.code(503).send({
            error: "send_failed",
            message: "We could not send that email just now. Try again.",
          });
      }
    };
  };

  app.post(
    "/api/sign-in",
    {
      onRequest: sameOrigin,
      config: {
        rateLimit: deps.signInRateLimit ?? { max: 10, timeWindow: "1 hour" },
      },
    },
    requestLink(),
  );

  app.get("/api/sign-in/providers", { onRequest: noStore }, async () => ({
    password: signup !== undefined,
  }));

  const hasher = signup && (signup.hasher ?? createPasswordHasher());
  if (signup && hasher) {
    app.post(
      "/api/sign-up",
      {
        onRequest: [noStore, sameOrigin],
        preParsing: requireJson,
        config: { rateLimit: { max: 10, timeWindow: "1 hour" } },
      },
      requestLink(hasher),
    );
    const { throttle } = signup;
    app.post(
      "/api/sign-in/password",
      {
        onRequest: [
          noStore,
          app.rateLimit({
            max: 20,
            timeWindow: "15 minutes",
            onExceeded: (request) => request.log.info("refused:throttled"),
          }),
          sameOrigin,
        ],
        preParsing: requireJson,
      },
      async (request, reply) => {
        const body = (request.body ?? {}) as {
          email?: unknown;
          password?: unknown;
        };
        const { email, password } = body;
        if (typeof email !== "string" || typeof password !== "string") {
          return reply.code(400).send({
            error: "bad_request",
            message: "That request could not be read.",
          });
        }
        let address;
        try {
          address = parseEmail(email);
        } catch (error) {
          if (!(error instanceof InvalidEmailError)) throw error;
          return reply.code(400).send({
            error: "invalid_email",
            message: "That does not look like an email address.",
          });
        }

        const attempt = await throttle.recordAttempt(address, now());
        if (!attempt.allowed) {
          request.log.info("refused:throttled");
          return reply.code(429).send({
            error: "too_many_attempts",
            message:
              "Too many tries. Use 'Forgot your password?' to get an emailed link, or try again later.",
          });
        }

        let result;
        try {
          result = await hasher.withSlot(async (slot) => {
            // byCredential and the throttle key both use comparableAddress.
            const voter = await deps.voters.byCredential(
              "email",
              address.value,
            );
            // Unknown and link-only addresses both run the password lookup.
            const snapshot = await deps.voters.getPasswordWithGeneration(
              voter?.id ?? null,
            );
            const matches = await slot.verify(password, snapshot?.hash ?? null);
            const owner =
              ownerEmail === undefined
                ? undefined
                : await deps.voters.byCredential("email", ownerEmail);
            if (voter && owner?.id === voter.id)
              return { status: "refused:owner" } as const;
            if (!voter || !snapshot || !matches)
              return { status: "refused:invalid" } as const;

            await throttle.clearOnSuccess(address, now());
            if (hasher.needsRehash(snapshot.hash)) {
              // Keep the admitted slot for rehash so it cannot hit a full queue.
              await deps.voters.rehashPassword(
                voter.id,
                snapshot.hash,
                await slot.hash(password),
              );
            }
            return {
              status: "signed_in",
              voter,
              generation: snapshot.sessionGeneration,
            } as const;
          });
        } catch (error) {
          if (!(error instanceof HashGateFullError)) throw error;
          await throttle.refund(address, attempt.reservation);
          request.log.info("refused:busy");
          return reply.code(503).send({
            error: "busy",
            message: "Too many people are signing in. Try again in a moment.",
          });
        }

        if (result.status !== "signed_in") {
          request.log.info(result.status);
          return reply.code(401).send({
            error: "invalid_credentials",
            message:
              "That email and password do not match. If you have just created an account, confirm it from the email we sent first.",
          });
        }

        await confirmBrowserVotes(request, result.voter.id);
        issueSession(reply, result.voter.id, result.generation);
        request.log.info(result.status);
        return reply.send({
          status: result.status,
          voter: publicVoter(result.voter),
          firstTime: false,
        });
      },
    );
  } else {
    for (const path of ["/api/sign-up", "/api/sign-in/password"]) {
      app.post(
        path,
        {
          onRequest: async (request, reply) => {
            await noStore(request, reply);
            reply.callNotFound();
            return reply;
          },
        },
        async () => undefined,
      );
    }
  }

  /**
   * Is this link still good? Answering does NOT consume it.
   *
   * Mail scanners and link prefetchers follow every URL in an email, so a GET
   * that signed you in would be spent before the person ever clicked — and they
   * would then be told the link was already used, indistinguishable from having
   * actually reused it. The click POSTs; this only reports.
   */
  app.get(
    "/api/sign-in/redeem",
    { onRequest: noStore },
    async (request, reply) => {
      const token = (request.query as { token?: unknown }).token;
      if (typeof token !== "string" || token === "") {
        return reply
          .code(400)
          .send({ error: "bad_request", message: "That link is incomplete." });
      }

      const state = await deps.claims.inspect(token, signupOptions(request));
      if (state.status !== "live") return redeemRefusal(reply, state.status);
      return reply.send({ status: "ready", email: state.email });
    },
  );

  /** The click. This is what spends the token and signs someone in. */
  app.post(
    "/api/sign-in/redeem",
    { onRequest: [noStore, sameOrigin] },
    async (request, reply) => {
      const token = (request.body as { token?: unknown } | undefined)?.token;
      if (typeof token !== "string" || token === "") {
        return reply
          .code(400)
          .send({ error: "bad_request", message: "That link is incomplete." });
      }

      const held = signup && deps.signer.verify(request.cookies[names.session]);
      const result = await deps.claims.redeem(token, signupOptions(request));
      if (result.status !== "signed_in")
        return redeemRefusal(reply, result.status);

      await confirmBrowserVotes(request, result.voter.id);

      const generation = result.voter.sessionGeneration ?? 0;
      const preserved =
        result.password === "saved" &&
        !result.firstTime &&
        held?.voterId === result.voter.id &&
        held.generation === generation - 1
          ? held
          : undefined;

      issueSession(reply, result.voter.id, generation, preserved);
      // A confirmation can finish after this browser starts another signup.
      // Let the short-lived binding expire so this response cannot clear it.
      return reply.send({
        status: "signed_in",
        voter: publicVoter(result.voter),
        firstTime: result.firstTime,
        ...(result.password && { password: result.password }),
      });
    },
  );

  /**
   * Sign out everywhere by advancing the shared session generation.
   *
   * The ballot identity goes with it. It has to: the ballot cookie lasts thirty
   * days and is what a ballot is filed under, so a browser that kept it after
   * a sign-out would hand the next person the previous person's ballot to read
   * and to overwrite. On a shared or public machine that is the one way pulse
   * can leak how somebody voted, and it is a wider hole than the per-browser
   * deduplication weakness `API.md` already owns up to.
   *
   * The vote itself is not withdrawn — it stays counted under the identity
   * that cast it. What ends is this browser's ability to see or change it,
   * which is the same thing signing out means for everything else.
   *
   * The cost is real and accepted: signing in again mints a new ballot
   * identity, so the same person voting again after a sign-out is counted
   * twice. Pulse is counted-not-verified and already says deduplication is per
   * browser; being double-counted is a smaller harm than being read.
   *
   * From the web origin this always answers 200, signed in or not. Like the
   * other state-changing routes it checks the request origin first: a missing
   * or foreign `Origin` gets 403 `origin_not_allowed` and nothing is cleared.
   */
  app.post(
    "/api/sign-out",
    { onRequest: sameOrigin },
    async (request, reply) => {
      const voter = await currentVoter(request);
      if (voter) {
        await deps.voters.advanceSessionGeneration(voter.id);
      }
      reply.clearCookie(names.session, cookieOptions);
      reply.clearCookie(names.ballot, cookieOptions);
      return reply.send({ status: "signed_out" });
    },
  );

  /**
   * The signed-in person. `hasPassword` says whether the account holds a
   * password, never its hash or when it was set (ADR-0052 decision 7), and is
   * served whatever the password switch says. `owner` says whether this is
   * the owner's account (ADR-0037), which signs in with an emailed link only
   * (ADR-0052 decision 12), so the client need not guess it.
   */
  app.get("/api/me", { onRequest: noStore }, async (request, reply) => {
    const voter = await requireVoter(request, reply);
    if (!voter) return reply;
    const [password, owner] = await Promise.all([
      deps.voters.getPassword(voter.id),
      isOwner(voter.id),
    ]);
    return reply.send({
      voter: publicVoter(voter),
      hasPassword: password !== undefined,
      owner,
    });
  });

  registerAccountPasswordRoutes(app, {
    voters: deps.voters,
    claims: deps.claims,
    hasher,
    isOwner,
    requireRecentSignIn: recentSignInGuard({ currentSession, now }),
    issueSession,
    noStore,
    sameOrigin,
    requireJson,
    now,
  });

  /**
   * For the two reads whose answer depends on who is asking — the session
   * and the ballot cookie — on every outcome, errors included, so no shared
   * cache or proxy can hand one person's answer to the next (ADR-0048).
   */
  const privateToCookies = async (
    _request: FastifyRequest,
    reply: FastifyReply,
  ) => {
    reply.header("Cache-Control", "private, no-store");
    reply.header("Vary", "Cookie");
  };

  app.get(
    "/api/my-votes",
    { onRequest: privateToCookies },
    async (request, reply) => {
      const query = parseHistoryQuery(request.query);
      if (!query)
        return reply.code(400).send({
          error: "bad_request",
          message: "Choose a valid page of your votes.",
        });
      // Reading history never mints a ballot. This browser's cookie ballots,
      // and the signed-in account's public votes (ADR-0048), which are found
      // by account and never by the cookie; with neither there is nothing.
      const ballot = heldBallot(request);
      const voter = await currentVoter(request);
      if (!ballot && !voter) return reply.send({ votes: [], nextCursor: null });
      // One read: each vote arrives with its poll's question and labels.
      const votes = await deps.votes.voteHistory(
        ballot,
        query.limit,
        query.before,
        voter?.id,
      );
      return reply.send(historyPage(votes, query.limit, now()));
    },
  );

  // Reading a poll or its results needs no session: a signed-in story viewer
  // reads both while moving through the story, and neither reveals anything
  // about a person. Only the two routes that are *about* the signed-in voter —
  // their own ballot, and casting one — require a session.
  app.get("/api/polls", async (request, reply) => {
    const query = parsePollListQuery(request.query);
    if (!query)
      return reply.code(400).send({
        error: "bad_request",
        message: "Choose a community and a valid page of questions.",
      });
    const rows = await deps.votes.listPolls(query);
    return reply.send(pollListPage(rows, query, now()));
  });

  app.get("/api/polls/:id", async (request, reply) => {
    const poll = await deps.votes.getPoll(pollId(request));
    if (!poll) return notFoundPoll(reply);
    // The one allow-listed projection; an authored poll's attribution says
    // anonymous or the chosen name, never who the author's account is.
    return reply.send(publicPoll(poll, now()));
  });

  app.get("/api/polls/:id/results", async (request, reply) => {
    const poll = await deps.votes.getPoll(pollId(request));
    if (!poll) return notFoundPoll(reply);
    return reply.send(withPrivacy(poll, await deps.votes.results(poll.id)));
  });

  /**
   * This browser's ballot on an anonymous poll, filed under the ballot
   * cookie (minted here if absent). On a public-vote poll, the signed-in
   * account's vote from any browser, or null signed out; the ballot cookie
   * is neither read nor minted there (ADR-0048 decision 6).
   */
  app.get(
    "/api/polls/:id/ballot",
    { onRequest: privateToCookies },
    async (request, reply) => {
      const poll = await deps.votes.getPoll(pollId(request));
      if (!poll) return notFoundPoll(reply);
      if (poll.votePrivacy === "public") {
        // No confirmation key needed: no public vote can exist without one.
        const voter = await currentVoter(request);
        const vote = voter
          ? await deps.votes.publicVoteOf(poll.id, voter.id)
          : undefined;
        return reply.send({ ballot: vote ? vote.choices : null });
      }
      const vote = await deps.votes.voteOf(
        poll.id,
        ballotIdentity(request, reply),
      );
      return reply.send({ ballot: vote ? vote.choices : null });
    },
  );

  /**
   * Casting needs no session, on purpose. A vote counts the moment it is made;
   * the address someone gives later verifies that vote, and never gates it.
   *
   * A session, when there is one, makes the vote confirmed (ADR-0040): the
   * store is given the one-way code for this account and poll, never the
   * account id, and the vote replaces the person's ballot on this poll in any
   * other browser (ADR-0046). With no session the vote keeps whatever
   * confirmation it had.
   *
   * A public-vote poll is the exception (ADR-0048 decision 4): it needs a
   * session, and the body's `publicVote: true`, which a client sends only
   * from a card that showed the "Votes are public" notice. A body that says
   * otherwise than the poll is refused before anything else about the voter
   * is read, and a refusal writes nothing and mints no ballot cookie.
   */
  app.post(
    "/api/polls/:id/votes",
    { onRequest: [sameOrigin, requireJson] },
    async (request, reply) => {
      const body = request.body as
        { ballot?: unknown; publicVote?: unknown } | undefined;
      const ballot = body?.ballot;
      // Shape first: the body must carry a list of whole numbers. Whether those
      // numbers are a *valid* answer to this poll is the store's call, below.
      if (
        !Array.isArray(ballot) ||
        !ballot.every((n) => Number.isInteger(n)) ||
        (body?.publicVote !== undefined && body.publicVote !== true)
      ) {
        return reply.code(400).send({
          error: "bad_request",
          message: "A ballot is a list of the choices you picked.",
        });
      }

      try {
        const poll = await deps.votes.getPoll(pollId(request));
        if (!poll) return notFoundPoll(reply);
        if ((body?.publicVote === true) !== (poll.votePrivacy === "public")) {
          return reply.code(409).send({
            error: "vote_privacy_mismatch",
            message:
              "This poll's voting settings changed. Reload the page before you vote.",
          });
        }

        const key = deps.confirmationKey;
        let outcome: CastResult;
        if (poll.votePrivacy === "public") {
          if (!key) return publicVotesUnavailable(reply);
          if (!isOpen(poll, now())) return reply.send({ status: "closed" });
          const voter = await currentVoter(request);
          if (!voter) {
            return reply.code(401).send({
              error: "sign_in_required",
              message:
                "Sign in with your email to vote on this poll. Your vote will be shown with your profile name.",
            });
          }
          outcome = await deps.votes.castPublic(
            poll.id,
            voter.id,
            ballot as number[],
            {
              confirmation: key.codeFor(voter.id, poll.id),
              lockKey: key.lockKeyFor(voter.id),
            },
          );
        } else {
          const voter = key ? await currentVoter(request) : undefined;
          outcome = await deps.votes.castVote(
            poll.id,
            ballotIdentity(request, reply),
            ballot as number[],
            key && voter
              ? {
                  confirmation: key.codeFor(voter.id, poll.id),
                  lockKey: key.lockKeyFor(voter.id),
                }
              : {},
          );
        }
        if (outcome.status === "closed") {
          return reply.send({ status: "closed" });
        }
        // counted | changed — hand back the stored ballot and the fresh tally so
        // the client can show the result without a second round trip.
        const results = await deps.votes.results(poll.id);
        return reply.send({
          status: outcome.status,
          ballot: outcome.vote.choices,
          results: withPrivacy(poll, results),
        });
      } catch (error) {
        if (error instanceof UnknownPollError) return notFoundPoll(reply);
        if (error instanceof BallotError) {
          return reply
            .code(400)
            .send({ error: "bad_ballot", message: error.message });
        }
        throw error;
      }
    },
  );

  /**
   * A public-vote poll's names and answers (ADR-0048 decision 7). No session,
   * no cookie, never cached, and one per-address allowance. The store's page
   * query filters hidden polls itself and answers `undefined` for one, so a
   * hidden poll is a 404 however it races a hide.
   */
  const publicVotesLimit = new AddressLimit(
    deps.publicVotesRateLimit ?? { max: 60, timeWindow: 60_000 },
    now,
  );
  /**
   * MCP's own reads of the list reach this route from loopback, where every
   * AI app would share one bucket; the MCP route counts its real caller
   * itself, in this same counter. Those reads carry this header, a random
   * value made here and never configured, logged or sent anywhere else
   * (ADR-0048 decision 7). Any other value, or none, is counted as usual.
   */
  const internal = {
    name: "x-pulse-internal",
    value: randomBytes(32).toString("base64url"),
  };
  const internalValue = Buffer.from(internal.value);
  const isInternal = (request: FastifyRequest) => {
    const sent = request.headers[internal.name];
    if (typeof sent !== "string") return false;
    const bytes = Buffer.from(sent);
    return (
      bytes.length === internalValue.length &&
      timingSafeEqual(bytes, internalValue)
    );
  };
  const limitPublicVotes = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => {
    if (isInternal(request)) return;
    const verdict = publicVotesLimit.take(request.ip);
    if (verdict.allowed) return;
    reply.header("Retry-After", String(verdict.retryAfterSeconds));
    await reply.code(429).send({
      error: "too_many_requests",
      message: "Too many tries just now. Try again a little later.",
    });
  };
  const listCursor = deps.confirmationKey
    ? new PublicVotesCursor(deps.confirmationKey)
    : undefined;

  app.get(
    "/api/polls/:id/public-votes",
    { onRequest: [noStore, limitPublicVotes] },
    async (request, reply) => {
      const query = parsePublicVotesQuery(request.query);
      if (!query) return badListQuery(reply);
      const poll = await deps.votes.getPoll(pollId(request));
      if (!poll) return notFoundPoll(reply);
      if (poll.votePrivacy !== "public") {
        return reply.code(409).send({
          error: "anonymous_poll",
          message: "This poll's votes are anonymous, so no names are shown.",
        });
      }
      if (!listCursor) {
        return publicVotesUnavailable(
          reply,
          "The votes on this poll cannot be shown just now. Try again later.",
        );
      }
      let after: string | undefined;
      if (query.cursor !== undefined) {
        after = listCursor.open(poll.id, query.cursor);
        if (after === undefined) return badListQuery(reply);
      }
      const entries = await deps.votes.listPublicVotes(
        poll.id,
        query.limit,
        after,
      );
      if (!entries) return notFoundPoll(reply);
      return reply.send(
        publicVotesPage(poll.id, entries, query.limit, listCursor),
      );
    },
  );

  /**
   * Remove the signed-in account's public vote while the poll is open, its
   * answer and its name together (ADR-0048 decision 10). Anonymous polls have
   * no removal: their ballots are found by cookie or code, not by account.
   * No body.
   */
  app.delete(
    "/api/polls/:id/votes/mine",
    { onRequest: sameOrigin },
    async (request, reply) => {
      const poll = await deps.votes.getPoll(pollId(request));
      if (!poll) return notFoundPoll(reply);
      if (poll.votePrivacy !== "public") {
        return reply.code(409).send({
          error: "anonymous_poll",
          message:
            "This poll's votes are anonymous and cannot be removed. You can still change your answer.",
        });
      }
      const key = deps.confirmationKey;
      if (!key) {
        return publicVotesUnavailable(
          reply,
          "Your vote cannot be removed just now. Try again later.",
        );
      }
      const voter = await currentVoter(request);
      if (!voter) {
        return reply.code(401).send({
          error: "sign_in_required",
          message: "Sign in with your email to remove your vote.",
        });
      }
      try {
        const outcome = await deps.votes.removePublicVote(
          poll.id,
          voter.id,
          key.lockKeyFor(voter.id),
        );
        if (outcome.status === "closed") {
          return reply.send({ status: "closed" });
        }
        const results = await deps.votes.results(poll.id);
        return reply.send({
          status: outcome.status,
          results: withPrivacy(poll, results),
        });
      } catch (error) {
        if (error instanceof UnknownPollError) return notFoundPoll(reply);
        throw error;
      }
    },
  );

  app.get("/api/polls/:id/suggestions", async (request, reply) => {
    const poll = await deps.votes.getPoll(pollId(request));
    if (!poll) return notFoundPoll(reply);
    const suggestions = await deps.suggestions.list(poll.id);
    return reply.send({ suggestions: suggestions.map(publicSuggestion) });
  });

  /**
   * Add an option of your own.
   *
   * The answer says whether anyone had already said it and what else came
   * close. That is the whole of the duplicate handling between suggestions:
   * the person is told, and nothing is refused for being similar. Refusing
   * would make people phrase around the check, which is how a list of options
   * turns into a list of synonyms.
   *
   * Repeating one of the poll's own choices is the exception, and answers
   * `on_ballot`. Nothing is added there because a suggestion can never become
   * a choice on this poll, so leaving one would put an unvotable copy of an
   * option under the option itself.
   */
  app.post(
    "/api/polls/:id/suggestions",
    {
      onRequest: [sameOrigin, requireJson],
      config: {
        rateLimit: deps.suggestRateLimit ?? { max: 20, timeWindow: "1 hour" },
      },
    },
    async (request, reply) => {
      const poll = await deps.votes.getPoll(pollId(request));
      if (!poll) return notFoundPoll(reply);
      if (!poll.acceptsSuggestions) {
        return reply.code(409).send({
          error: "no_suggestions",
          message: "This question has a fixed set of answers.",
        });
      }
      const text = (request.body as { text?: unknown } | undefined)?.text;
      if (typeof text !== "string") {
        return reply.code(400).send({
          error: "bad_request",
          message: "Write what you would rather see.",
        });
      }

      try {
        const result = await deps.suggestions.submit(poll, text);
        const related = result.related.map(publicSuggestion);
        if (result.status === "on_ballot") {
          // Not an error: the person said something the poll already offers,
          // and the answer names the choice so the screen can point at it.
          return reply.send({
            status: result.status,
            choice: result.choice,
            related,
          });
        }
        return reply.send({
          status: result.status,
          suggestion: publicSuggestion(result.suggestion),
          related,
        });
      } catch (error) {
        // Closure is the store's rule, not this route's: it is checked where
        // the poll row is held, so a question that shuts mid-request is
        // refused rather than raced past.
        if (error instanceof PollClosedError) {
          return reply
            .code(409)
            .send({ error: "closed", message: "This one has closed." });
        }
        if (error instanceof SuggestionError) {
          return reply
            .code(400)
            .send({ error: "bad_suggestion", message: error.message });
        }
        // The poll was read a moment ago, but a store that keeps its own rows
        // checks again and may not have it: a 404, as it is for a vote.
        if (error instanceof UnknownPollError) return notFoundPoll(reply);
        throw error;
      }
    },
  );

  await registerCreationRoutes(app, {
    creation: deps.creation,
    webOrigin: deps.webOrigin,
    currentVoter,
    publicVotesAvailable: deps.confirmationKey !== undefined,
    ...(deps.creationRateLimit ? { rateLimit: deps.creationRateLimit } : {}),
  });
  await registerImageRoutes(app, {
    images: deps.images,
    webOrigin: deps.webOrigin,
    currentVoter,
    ...(deps.imageProcessor ? { processor: deps.imageProcessor } : {}),
    ...(deps.imageQueue ? { queue: deps.imageQueue } : {}),
    ...(deps.uploadRateLimit ? { uploadRateLimit: deps.uploadRateLimit } : {}),
    ...(deps.imageReadRateLimit
      ? { readRateLimit: deps.imageReadRateLimit }
      : {}),
  });
  await registerPollPictureRoutes(app, {
    pictures: deps.pollPictures,
    webOrigin: deps.webOrigin,
    currentVoter,
  });
  await registerContributionRoutes(app, {
    contributions: deps.contributions,
    profiles: deps.profiles,
    webOrigin: deps.webOrigin,
    currentVoter,
  });
  await registerProfileRoutes(app, {
    profiles: deps.profiles,
    contributions: deps.contributions,
    webOrigin: deps.webOrigin,
    currentVoter,
    ...(deps.profileRateLimit ? { rateLimit: deps.profileRateLimit } : {}),
  });
  registerMcpReads(app, deps.mcp, { publicVotesLimit, internal });
  return app;
}

/** A suggestion as anyone may see it. Who said it is not recorded at all. */
function publicSuggestion(suggestion: Suggestion) {
  return {
    id: suggestion.id,
    text: suggestion.text,
    count: suggestion.count,
  };
}

/** The `:id` path parameter, decoded by Fastify already. */
function pollId(request: FastifyRequest): string {
  return (request.params as { id: string }).id;
}

/** A poll's results as served: the store's numbers and the poll's setting. */
function withPrivacy(poll: Poll, results: Results) {
  return { ...results, votePrivacy: poll.votePrivacy };
}

/**
 * ADR-0048 decision 5: nothing public is written without the key, and the
 * list, whose cursor is sealed with it, is not served either.
 */
function publicVotesUnavailable(
  reply: FastifyReply,
  message = "Voting on this poll is unavailable just now. Try again later.",
) {
  return reply.code(503).send({ error: "public_votes_unavailable", message });
}

function badListQuery(reply: FastifyReply) {
  return reply.code(400).send({
    error: "bad_request",
    message: "Start again from the first page of votes.",
  });
}

/**
 * What a voter is allowed to see about themselves. Never anyone else's.
 * `community` is null for someone whose address matched no community
 * (ADR-0030) — sent as null, not left out, so the shape never varies.
 *
 * `email` is the address of the voter's `email` credential, which the voter
 * store reads back onto `Voter` (ADR-0033), so this shape did not change when
 * the address stopped being the voter's key. Every voter today signs in by
 * email and so has one; a voter with no credential (P10) would send null.
 */
function publicVoter(voter: Voter) {
  return { id: voter.id, email: voter.email, community: voter.community };
}

function redeemRefusal(
  reply: FastifyReply,
  status: "already_used" | "expired" | "unknown_link" | "open_on_signup_device",
) {
  if (status === "open_on_signup_device") {
    return reply.code(409).send({
      error: status,
      message:
        "Open this link on the device and browser you signed up on. If you did not sign up for Pulse, ignore the email.",
    });
  }
  const message =
    status === "already_used"
      ? "That link has already been used. Ask for a new one."
      : status === "expired"
        ? "That link has expired. Ask for a new one."
        : "That link is not one of ours. Ask for a new one.";
  return reply.code(410).send({ error: status, message });
}

/** JSON only, checked before parsing, like the other JSON mutation routes. */
async function requireJson(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const type = request.headers["content-type"]
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (type === "application/json") return;
  await reply.code(400).send({
    error: "bad_request",
    message: "That request could not be read.",
  });
}
