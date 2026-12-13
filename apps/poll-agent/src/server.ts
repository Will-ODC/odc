import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";
import { z } from "zod";
import { getPollCards } from "./cards.js";
import {
  COLLECTIVE_ACTION_FRAMING,
  DefaultModerationService,
  type CommentSort,
  type ModerationService,
} from "./comments.js";
import { InMemoryPollStore, type PollSession } from "./domain.js";
import {
  createDefaultEmbedService,
  EmbedRefreshRateLimitError,
  type EmbedService,
} from "./ll-lamb-embed.js";
import { createDefaultLlmAdapter, type LlmAdapter } from "./llm.js";
import { handleMcpRequest } from "./mcp.js";

const MessageBodySchema = z.object({
  content: z.string().trim().min(1).max(1000),
});

const ConfirmBodySchema = z.object({
  action: z.enum(["confirm", "revise"]),
});

const AddOptionBodySchema = z.object({
  label: z.string().trim().min(2).max(80),
  description: z.string().trim().max(200).optional(),
});

const SelectOptionBodySchema = z.object({
  optionId: z.string().trim().min(1).max(80),
});

const BallotBodySchema = z.object({
  pairs: z
    .array(
      z.object({
        optionId: z.string().trim().min(1).max(80),
        value: z.number().int(),
      }),
    )
    .min(1)
    .max(100),
});

const CommentSortSchema = z.enum(["balanced", "trending", "random"]);

const CreateCommentBodySchema = z.object({
  content: z.string().trim().min(3).max(600),
  optionId: z.string().trim().min(1).max(80).nullable().optional(),
  anonymous: z.boolean().optional(),
  authorLabel: z.string().trim().min(1).max(40).optional(),
});

const VOTER_COOKIE = "poll_voter_id";
const EMBED_SESSION_COOKIE = "poll_embed_session";

function parseCookies(header: string | undefined): Record<string, string> {
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      // Ignore malformed percent-encoding instead of failing the request.
    }
  }
  return result;
}

function readCallerVoterId(
  req: FastifyRequest,
  allowHeaderVoterId: boolean,
): string | undefined {
  if (allowHeaderVoterId) {
    const headerVoter = req.headers["x-voter-id"];
    if (typeof headerVoter === "string" && headerVoter.trim().length > 0) {
      return headerVoter.trim();
    }
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[VOTER_COOKIE];
}

function readEmbedSessionToken(req: FastifyRequest): string | undefined {
  return parseCookies(req.headers.cookie)[EMBED_SESSION_COOKIE];
}

function signEmbedId(embedId: string, secret: string): string {
  return `${embedId}.${createHmac("sha256", secret).update(embedId).digest("base64url")}`;
}

function verifyEmbedSessionCookie(
  raw: string | undefined,
  secret: string,
): string | null {
  if (!raw) return null;
  const parts = raw.split(".");
  if (parts.length !== 2) return null;
  const [embedId, sig] = parts;
  if (!embedId || !sig || !/^[a-zA-Z0-9_-]{8,64}$/.test(embedId)) return null;
  const a = Buffer.from(raw, "utf8");
  const b = Buffer.from(signEmbedId(embedId, secret), "utf8");
  return a.length === b.length && timingSafeEqual(a, b) ? embedId : null;
}

function getOrAssignVoterId(
  req: FastifyRequest,
  reply: FastifyReply,
  allowHeaderVoterId: boolean,
): string {
  const existing = readCallerVoterId(req, allowHeaderVoterId);
  if (existing) return existing;

  const fresh = randomUUID();
  reply.header(
    "Set-Cookie",
    `${VOTER_COOKIE}=${encodeURIComponent(fresh)}; Path=/; HttpOnly; SameSite=Lax`,
  );
  return fresh;
}

function toPublicSession(session: PollSession) {
  // Per Q-004: voters use our API credits, so token/cost usage stays server-side only.
  return {
    id: session.id,
    pollId: session.pollId,
    state: session.state,
    turnCount: session.turnCount,
    maxTurns: session.maxTurns,
    messages: session.messages,
    proposal: session.proposal,
    recordedOptionId: session.recordedOptionId,
    recordedBallot: session.recordedBallot,
  };
}

const DEFAULT_ALLOWED_EMBED_ORIGINS = [
  "http://127.0.0.1:5174",
  "http://localhost:5174",
];

function resolveAllowedEmbedOrigins(
  custom: string[] | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Set<string> {
  if (custom && custom.length > 0) return new Set(custom);
  const raw = env.POLL_AGENT_ALLOWED_ORIGINS?.trim();
  if (raw) {
    const parsed = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parsed.length > 0) return new Set(parsed);
  }
  return new Set(DEFAULT_ALLOWED_EMBED_ORIGINS);
}

export interface ServerDeps {
  store?: InMemoryPollStore;
  llm?: LlmAdapter;
  embed?: EmbedService | null;
  moderation?: ModerationService;
  allowedEmbedOrigins?: string[];
  cookieSecret?: string;
  /** Test-only escape hatch; production/dev always use the HttpOnly cookie. */
  allowHeaderVoterId?: boolean;
}

export function buildServer(deps: ServerDeps = {}): FastifyInstance {
  const store = deps.store ?? new InMemoryPollStore();
  const llm = deps.llm ?? createDefaultLlmAdapter();
  const embed =
    deps.embed !== undefined ? deps.embed : createDefaultEmbedService();
  const moderation = deps.moderation ?? new DefaultModerationService();
  const allowedEmbedOrigins = resolveAllowedEmbedOrigins(
    deps.allowedEmbedOrigins,
  );
  const allowHeaderVoterId = deps.allowHeaderVoterId ?? false;
  const cookieSecret =
    deps.cookieSecret?.trim() ||
    process.env.POLL_AGENT_COOKIE_SECRET?.trim() ||
    (process.env.ON_STEP_API_KEY?.trim()
      ? createHmac("sha256", "odc-poll-agent-embed-session-v1")
          .update(process.env.ON_STEP_API_KEY.trim())
          .digest("hex")
      : randomBytes(32).toString("hex"));
  const inFlightSessions = new Set<string>();
  const app = Fastify({ logger: false });

  app.get("/api/health", async () => {
    return { status: "ok", service: "poll-agent" };
  });

  app.post<{ Querystring: { refresh?: unknown } }>(
    "/api/embed/token",
    async (req, reply) => {
      const rawOrigin =
        typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
      const candidateOrigin =
        rawOrigin ||
        (allowedEmbedOrigins.values().next().value ?? "http://127.0.0.1:5174");
      if (!allowedEmbedOrigins.has(candidateOrigin)) {
        return reply.code(403).send({ error: "Origin not allowed for embed" });
      }
      const rawRefresh =
        typeof req.query.refresh === "string"
          ? req.query.refresh.trim().toLowerCase()
          : "";
      const forceRefresh = rawRefresh === "1" || rawRefresh === "true";
      const verifiedEmbedId = verifyEmbedSessionCookie(
        readEmbedSessionToken(req),
        cookieSecret,
      );
      if (forceRefresh && !verifiedEmbedId) {
        return reply.code(403).send({
          error: "Valid embed session required to refresh embed token",
        });
      }
      if (!embed) {
        return { enabled: false };
      }
      const isFresh = !verifiedEmbedId;
      const embedId = verifiedEmbedId ?? randomUUID();
      try {
        const minted = await embed.mintBridgeToken({
          voterId: embedId,
          allowedOrigin: candidateOrigin,
          forceRefresh,
        });
        if (isFresh) {
          reply.header(
            "Set-Cookie",
            `${EMBED_SESSION_COOKIE}=${signEmbedId(embedId, cookieSecret)}; Path=/; HttpOnly; SameSite=Lax`,
          );
        }
        return { enabled: true, ...minted };
      } catch (err) {
        if (err instanceof EmbedRefreshRateLimitError) {
          return reply.code(429).send({ error: err.message });
        }
        const statusMatch =
          err instanceof Error ? /\((\d{3})\)/.exec(err.message) : null;
        const suffix = statusMatch ? ` (upstream HTTP ${statusMatch[1]})` : "";
        console.error(`[poll-agent] embed token mint failed${suffix}`);
        return reply
          .code(502)
          .send({ error: "Could not initialize embedded LL-Lamb chat" });
      }
    },
  );

  app.get("/api/polls", async () => {
    return {
      polls: store.listPolls().map((p) => {
        const trending = store.getTrendingThemes(p.id);
        return {
          id: p.id,
          title: p.title,
          prompt: p.prompt,
          category: p.category ?? "community",
          method: p.method,
          ...(p.methodParams ? { methodParams: p.methodParams } : {}),
          optionCount: p.options.length,
          totalVotes: trending?.totalVotes ?? 0,
          themes: trending?.themes ?? [],
        };
      }),
    };
  });

  app.post<{ Params: { pollId: string } }>(
    "/api/polls/:pollId/options",
    async (req, reply) => {
      if (!store.getPoll(req.params.pollId)) {
        return reply.code(404).send({ error: "Poll not found" });
      }
      const parsed = AddOptionBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: "Option label must be 2 to 80 characters" });
      }
      const added = store.addOption(req.params.pollId, {
        label: parsed.data.label,
        ...(parsed.data.description !== undefined
          ? { description: parsed.data.description }
          : {}),
      });
      if (!added) {
        return reply.code(404).send({ error: "Poll not found" });
      }
      const trending = store.getTrendingThemes(req.params.pollId);
      return reply.code(added.created ? 201 : 200).send({
        option: {
          optionId: added.option.id,
          label: added.option.label,
          summary: added.option.description,
        },
        created: added.created,
        themes: trending?.themes ?? [],
      });
    },
  );

  app.post<{ Params: { pollId: string } }>(
    "/api/polls/:pollId/sessions",
    async (req, reply) => {
      // Check poll existence before assigning a voter cookie.
      if (!store.getPoll(req.params.pollId)) {
        return reply.code(404).send({ error: "Poll not found" });
      }
      const voterId = getOrAssignVoterId(req, reply, allowHeaderVoterId);
      const session = store.createSession(req.params.pollId, voterId);
      if (!session) {
        return reply.code(404).send({ error: "Poll not found" });
      }
      return reply.code(201).send({ session: toPublicSession(session) });
    },
  );

  app.get<{ Params: { sessionId: string } }>(
    "/api/sessions/:sessionId",
    async (req, reply) => {
      const session = store.getSession(req.params.sessionId);
      if (!session) {
        return reply.code(404).send({ error: "Session not found" });
      }
      if (readCallerVoterId(req, allowHeaderVoterId) !== session.voterId) {
        return reply.code(403).send({ error: "Forbidden" });
      }
      return { session: toPublicSession(session) };
    },
  );

  app.post<{ Params: { sessionId: string } }>(
    "/api/sessions/:sessionId/messages",
    async (req, reply) => {
      const session = store.getSession(req.params.sessionId);
      if (!session) {
        return reply.code(404).send({ error: "Session not found" });
      }
      if (readCallerVoterId(req, allowHeaderVoterId) !== session.voterId) {
        return reply.code(403).send({ error: "Forbidden" });
      }
      if (session.state === "recorded") {
        return reply
          .code(409)
          .send({ error: "Vote already recorded for this session" });
      }
      if (inFlightSessions.has(session.id)) {
        return reply
          .code(409)
          .send({ error: "Another message is already in progress" });
      }
      if (session.turnCount >= session.maxTurns) {
        return reply
          .code(429)
          .send({ error: "Message limit reached for this session" });
      }

      const parsed = MessageBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: "Message content must be 1 to 1000 characters" });
      }

      const poll = store.getPoll(session.pollId);
      if (!poll) {
        return reply.code(404).send({ error: "Poll not found" });
      }

      const pendingUserMessage = {
        role: "user" as const,
        content: parsed.data.content,
        createdAt: new Date().toISOString(),
      };

      inFlightSessions.add(session.id);
      let llmResult;
      try {
        llmResult = await llm.categorizeTurn({
          poll,
          messages: [...session.messages, pendingUserMessage],
        });
      } catch {
        return reply.code(502).send({
          error: "Poll assistant temporarily unavailable; please retry",
        });
      } finally {
        inFlightSessions.delete(session.id);
      }

      const afterAwait = store.getSession(session.id);
      if (!afterAwait || afterAwait.state === "recorded") {
        return reply
          .code(409)
          .send({ error: "Vote already recorded for this session" });
      }

      // Server-side invariant: never trust an LLM-returned optionId without checking poll.options
      // (or allowing explicit "__new__" with a valid newOptionLabel).
      const isNewProposal =
        llmResult.proposal?.optionId === "__new__" &&
        typeof llmResult.proposal.newOptionLabel === "string" &&
        llmResult.proposal.newOptionLabel.trim().length >= 2 &&
        llmResult.proposal.newOptionLabel.trim().length <= 80;
      const matchedOption =
        !isNewProposal && llmResult.proposal
          ? poll.options.find((opt) => opt.id === llmResult.proposal?.optionId)
          : undefined;

      const assistantReply =
        llmResult.proposal && !matchedOption && !isNewProposal
          ? "I couldn't match that to a valid poll option yet. Could you clarify your main priority?"
          : llmResult.reply;

      session.messages.push(pendingUserMessage, {
        role: "assistant",
        content: assistantReply,
        createdAt: new Date().toISOString(),
        ...(llmResult.attachments && llmResult.attachments.length > 0
          ? { attachments: llmResult.attachments }
          : {}),
      });
      session.turnCount += 1;

      session.usage = {
        inputTokens: session.usage.inputTokens + llmResult.usage.inputTokens,
        outputTokens: session.usage.outputTokens + llmResult.usage.outputTokens,
        estimatedCostUsd: Number(
          (
            session.usage.estimatedCostUsd + llmResult.usage.estimatedCostUsd
          ).toFixed(6),
        ),
        model: llmResult.usage.model,
      };

      if (isNewProposal && llmResult.proposal?.newOptionLabel) {
        session.proposal = {
          optionId: "__new__",
          optionLabel: llmResult.proposal.newOptionLabel.trim(),
          summary: llmResult.proposal.summary,
          isNewOption: true,
        };
        session.state = "confirming";
      } else if (matchedOption && llmResult.proposal) {
        session.proposal = {
          optionId: matchedOption.id,
          optionLabel: matchedOption.label,
          summary: llmResult.proposal.summary,
        };
        session.state = "confirming";
      } else {
        session.proposal = null;
        session.state = "conversing";
      }

      return { session: toPublicSession(session) };
    },
  );

  app.post<{ Params: { sessionId: string } }>(
    "/api/sessions/:sessionId/confirm",
    async (req, reply) => {
      const session = store.getSession(req.params.sessionId);
      if (!session) {
        return reply.code(404).send({ error: "Session not found" });
      }
      if (readCallerVoterId(req, allowHeaderVoterId) !== session.voterId) {
        return reply.code(403).send({ error: "Forbidden" });
      }
      if (inFlightSessions.has(session.id)) {
        return reply
          .code(409)
          .send({ error: "Wait for the current reply before confirming" });
      }

      const parsed = ConfirmBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: 'Action must be "confirm" or "revise"' });
      }

      if (session.state !== "confirming" || !session.proposal) {
        return reply
          .code(409)
          .send({ error: "No pending category proposal to confirm" });
      }

      if (parsed.data.action === "revise") {
        session.proposal = null;
        session.state = "conversing";
        session.messages.push({
          role: "assistant",
          content:
            "No problem — tell me what I missed so I can categorize your view accurately.",
          createdAt: new Date().toISOString(),
        });
        return { session: toPublicSession(session), results: null };
      }

      let optionIdToRecord = session.proposal.optionId;
      if (session.proposal.isNewOption) {
        const added = store.addOption(session.pollId, {
          label: session.proposal.optionLabel,
          description: session.proposal.summary,
        });
        if (!added) {
          return reply.code(404).send({ error: "Poll not found" });
        }
        optionIdToRecord = added.option.id;
      }

      let updated;
      try {
        updated = store.recordVote(session.id, optionIdToRecord);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Invalid ballot for this poll";
        return reply.code(400).send({ error: message });
      }
      const results = store.getResults(session.pollId);
      const trending = store.getTrendingThemes(session.pollId);
      return {
        session: toPublicSession(updated),
        results,
        themes: trending?.themes ?? [],
      };
    },
  );

  app.post<{ Params: { sessionId: string } }>(
    "/api/sessions/:sessionId/select",
    async (req, reply) => {
      const session = store.getSession(req.params.sessionId);
      if (!session) {
        return reply.code(404).send({ error: "Session not found" });
      }
      if (readCallerVoterId(req, allowHeaderVoterId) !== session.voterId) {
        return reply.code(403).send({ error: "Forbidden" });
      }
      if (inFlightSessions.has(session.id)) {
        return reply
          .code(409)
          .send({ error: "Another message is already in progress" });
      }
      const parsed = SelectOptionBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "Valid optionId is required" });
      }
      const poll = store.getPoll(session.pollId);
      if (!poll) {
        return reply.code(404).send({ error: "Poll not found" });
      }
      const option = poll.options.find(
        (opt) => opt.id === parsed.data.optionId,
      );
      if (!option) {
        return reply.code(400).send({ error: "Option not found on this poll" });
      }

      // Per Q-012 (Decided): once results are shown (recorded), picking another option switches the vote immediately.
      if (session.state === "recorded") {
        let updated;
        try {
          updated = store.recordVote(session.id, option.id);
        } catch (err) {
          const message =
            err instanceof Error ? err.message : "Invalid ballot for this poll";
          return reply.code(400).send({ error: message });
        }
        const results = store.getResults(session.pollId);
        const trending = store.getTrendingThemes(session.pollId);
        return {
          session: toPublicSession(updated),
          results,
          themes: trending?.themes ?? [],
        };
      }

      session.proposal = {
        optionId: option.id,
        optionLabel: option.label,
        summary: `Selected directly: ${option.description}`,
      };
      session.state = "confirming";
      return { session: toPublicSession(session), results: null };
    },
  );

  app.post<{ Params: { sessionId: string } }>(
    "/api/sessions/:sessionId/ballot",
    async (req, reply) => {
      const session = store.getSession(req.params.sessionId);
      if (!session) {
        return reply.code(404).send({ error: "Session not found" });
      }
      if (readCallerVoterId(req, allowHeaderVoterId) !== session.voterId) {
        return reply.code(403).send({ error: "Forbidden" });
      }
      if (inFlightSessions.has(session.id)) {
        return reply
          .code(409)
          .send({ error: "Another message is already in progress" });
      }
      const parsed = BallotBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: "Ballot must include at least one { optionId, value } pair",
        });
      }
      if (!store.getPoll(session.pollId)) {
        return reply.code(404).send({ error: "Poll not found" });
      }
      try {
        const updated = store.recordBallot(session.id, parsed.data.pairs);
        const results = store.getResults(session.pollId);
        const trending = store.getTrendingThemes(session.pollId);
        return {
          session: toPublicSession(updated),
          results,
          themes: trending?.themes ?? [],
        };
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Invalid ballot for this poll";
        return reply.code(400).send({ error: message });
      }
    },
  );

  app.get<{ Params: { pollId: string } }>(
    "/api/polls/:pollId/cards",
    async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      const poll = store.getPoll(req.params.pollId);
      if (!poll) {
        return reply.code(404).send({ error: "Poll not found" });
      }
      const voterId = readCallerVoterId(req, allowHeaderVoterId) ?? "";
      return getPollCards(poll.id, voterId);
    },
  );

  app.get<{ Params: { pollId: string } }>(
    "/api/polls/:pollId/my-vote",
    async (req, reply) => {
      const poll = store.getPoll(req.params.pollId);
      if (!poll) {
        return reply.code(404).send({ error: "Poll not found" });
      }
      reply.header("Cache-Control", "no-store");
      const voterId = readCallerVoterId(req, allowHeaderVoterId);
      const ballot = voterId ? store.getVoterBallot(poll.id, voterId) : null;
      return { pollId: poll.id, method: poll.method, ballot };
    },
  );

  app.get<{
    Params: { pollId: string };
    Querystring: { sort?: unknown };
  }>("/api/polls/:pollId/comments", async (req, reply) => {
    const rawSort =
      req.query.sort === undefined
        ? "balanced"
        : typeof req.query.sort === "string"
          ? req.query.sort.trim() || "balanced"
          : null;
    const parsedSort = CommentSortSchema.safeParse(rawSort);
    if (!parsedSort.success) {
      return reply
        .code(400)
        .send({ error: "sort must be balanced, trending, or random" });
    }
    const sort: CommentSort = parsedSort.data;
    const comments = store.listComments(req.params.pollId, sort);
    if (!comments) {
      return reply.code(404).send({ error: "Poll not found" });
    }
    const voterId = readCallerVoterId(req, allowHeaderVoterId);
    const endorsedCommentIds = voterId
      ? store.getEndorsedCommentIds(req.params.pollId, voterId)
      : [];
    reply.header("Cache-Control", "no-store");
    return {
      pollId: req.params.pollId,
      sort,
      framing: COLLECTIVE_ACTION_FRAMING,
      comments,
      endorsedCommentIds,
    };
  });

  app.post<{ Params: { pollId: string } }>(
    "/api/polls/:pollId/comments",
    async (req, reply) => {
      const poll = store.getPoll(req.params.pollId);
      if (!poll) {
        return reply.code(404).send({ error: "Poll not found" });
      }
      const parsed = CreateCommentBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error:
            "Invalid comment payload (comment must be 3 to 600 characters)",
        });
      }
      if (
        parsed.data.optionId &&
        !poll.options.some((opt) => opt.id === parsed.data.optionId)
      ) {
        return reply.code(400).send({ error: "Option not found on this poll" });
      }
      const anonymous = parsed.data.anonymous ?? false;
      const textToScreen =
        !anonymous && parsed.data.authorLabel
          ? `${parsed.data.authorLabel}\n${parsed.data.content}`
          : parsed.data.content;
      let decision;
      try {
        decision = await moderation.screenComment(textToScreen);
      } catch {
        return reply.code(503).send({
          error: "Moderation service temporarily unavailable; please retry",
        });
      }
      if (!decision.allowed) {
        return reply.code(422).send({
          error: decision.reason,
          category: decision.category,
        });
      }
      const comment = store.addComment(poll.id, {
        content: parsed.data.content,
        optionId: parsed.data.optionId ?? null,
        anonymous,
        ...(parsed.data.authorLabel !== undefined
          ? { authorLabel: parsed.data.authorLabel }
          : {}),
      });
      return reply.code(201).send({ comment });
    },
  );

  app.post<{ Params: { pollId: string; commentId: string } }>(
    "/api/polls/:pollId/comments/:commentId/endorse",
    async (req, reply) => {
      if (!store.getPoll(req.params.pollId)) {
        return reply.code(404).send({ error: "Poll not found" });
      }
      if (!store.hasComment(req.params.pollId, req.params.commentId)) {
        return reply.code(404).send({ error: "Comment not found" });
      }
      const voterId = getOrAssignVoterId(req, reply, allowHeaderVoterId);
      const updated = store.endorseComment(
        req.params.pollId,
        req.params.commentId,
        voterId,
      );
      if (!updated) {
        return reply.code(404).send({ error: "Comment not found" });
      }
      return updated;
    },
  );

  app.post("/api/mcp", async (req, reply) => {
    const rawOrigin =
      typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    if (rawOrigin && !allowedEmbedOrigins.has(rawOrigin)) {
      return reply.code(403).send({ error: "Origin not allowed for MCP" });
    }
    const outcome = handleMcpRequest(req.body, store);
    if (outcome.body === undefined) {
      return reply.code(outcome.statusCode).send();
    }
    return reply.code(outcome.statusCode).send(outcome.body);
  });

  app.get<{ Params: { pollId: string } }>(
    "/api/polls/:pollId/results",
    async (req, reply) => {
      const results = store.getResults(req.params.pollId);
      if (!results) {
        return reply.code(404).send({ error: "Poll not found" });
      }
      return { results };
    },
  );

  // Server-side media proxy for LL-Lamb generated_file attachments so X-API-Key never reaches browsers.
  app.get<{ Params: { fileId: string } }>(
    "/api/media/:fileId",
    async (req, reply) => {
      const apiKey = process.env.ON_STEP_API_KEY?.trim();
      if (!apiKey) {
        return reply.code(404).send({ error: "Media proxy not configured" });
      }
      const fileId = req.params.fileId.trim();
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(fileId)) {
        return reply.code(400).send({ error: "Invalid file id" });
      }
      const baseUrl = (
        process.env.ON_STEP_BASE_URL?.trim() || "https://ll.lambapi.com"
      ).replace(/\/$/, "");
      try {
        const upstream = await fetch(
          `${baseUrl}/api/v1/files/${encodeURIComponent(fileId)}`,
          {
            headers: { "X-API-Key": apiKey },
            signal: AbortSignal.timeout(30_000),
          },
        );
        if (!upstream.ok) {
          return reply.code(upstream.status).send({ error: "Media not found" });
        }
        const contentType =
          upstream.headers.get("content-type") ?? "application/octet-stream";
        const buf = Buffer.from(await upstream.arrayBuffer());
        return reply
          .header("Content-Type", contentType)
          .header("X-Content-Type-Options", "nosniff")
          .header("Content-Security-Policy", "default-src 'none'; sandbox")
          .header("Cache-Control", "private, max-age=300")
          .send(buf);
      } catch {
        return reply.code(502).send({ error: "Could not load media" });
      }
    },
  );

  return app;
}
