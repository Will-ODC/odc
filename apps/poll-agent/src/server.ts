import { createHmac, randomBytes, randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { getPollCards } from "./cards.js";
import {
  COLLECTIVE_ACTION_FRAMING,
  DefaultModerationService,
  type CommentSort,
  type ModerationService,
} from "./comments.js";
import {
  InMemoryPollStore,
  PollValidationError,
  type PollSession,
} from "./domain.js";
import {
  EMBED_SESSION_COOKIE,
  getOrAssignVoterId,
  readCallerVoterId,
  readEmbedSessionToken,
  resolveAllowedEmbedOrigins,
  signEmbedId,
  verifyEmbedSessionCookie,
} from "./http-auth.js";
import {
  createDefaultEmbedService,
  EmbedRefreshRateLimitError,
  type EmbedService,
} from "./ll-lamb-embed.js";
import { createDefaultLlmAdapter, type LlmAdapter } from "./llm.js";
import { handleMcpRequest } from "./mcp.js";
import type { PollStore } from "./store.js";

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

/** Ballot rejections become 400s; storage failures propagate as 500s. */
function ballotErrorMessage(err: unknown): string {
  if (err instanceof PollValidationError) return err.message;
  throw err;
}

export interface ServerDeps {
  store?: PollStore;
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
  // Never echo internal (e.g. database) error text to clients; 4xx keep
  // Fastify's default body.
  app.setErrorHandler((err: { statusCode?: number }, _req, reply) => {
    if ((err.statusCode ?? 500) < 500) return reply.send(err);
    return reply.code(500).send({ error: "Internal server error" });
  });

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
      if (isFresh) {
        reply.header(
          "Set-Cookie",
          `${EMBED_SESSION_COOKIE}=${signEmbedId(embedId, cookieSecret)}; Path=/; HttpOnly; SameSite=Lax`,
        );
      }
      try {
        const minted = await embed.mintBridgeToken({
          voterId: embedId,
          allowedOrigin: candidateOrigin,
          forceRefresh,
        });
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
      polls: await Promise.all(
        (await store.listPolls()).map(async (p) => {
          const trending = await store.getTrendingThemes(p.id);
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
      ),
    };
  });

  app.post<{ Params: { pollId: string } }>(
    "/api/polls/:pollId/options",
    async (req, reply) => {
      if (!(await store.getPoll(req.params.pollId))) {
        return reply.code(404).send({ error: "Poll not found" });
      }
      const parsed = AddOptionBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: "Option label must be 2 to 80 characters" });
      }
      const added = await store.addOption(req.params.pollId, {
        label: parsed.data.label,
        ...(parsed.data.description !== undefined
          ? { description: parsed.data.description }
          : {}),
      });
      if (!added) {
        return reply.code(404).send({ error: "Poll not found" });
      }
      const trending = await store.getTrendingThemes(req.params.pollId);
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
      if (!(await store.getPoll(req.params.pollId))) {
        return reply.code(404).send({ error: "Poll not found" });
      }
      const voterId = getOrAssignVoterId(req, reply, allowHeaderVoterId);
      const session = await store.createSession(req.params.pollId, voterId);
      if (!session) {
        return reply.code(404).send({ error: "Poll not found" });
      }
      return reply.code(201).send({ session: toPublicSession(session) });
    },
  );

  app.get<{ Params: { sessionId: string } }>(
    "/api/sessions/:sessionId",
    async (req, reply) => {
      const session = await store.getSession(req.params.sessionId);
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
      const session = await store.getSession(req.params.sessionId);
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

      inFlightSessions.add(session.id);
      try {
        const poll = await store.getPoll(session.pollId);
        if (!poll) {
          return reply.code(404).send({ error: "Poll not found" });
        }

        const pendingUserMessage = {
          role: "user" as const,
          content: parsed.data.content,
          createdAt: new Date().toISOString(),
        };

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
        }

        const afterAwait = await store.getSession(session.id);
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
            ? poll.options.find(
                (opt) => opt.id === llmResult.proposal?.optionId,
              )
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
          outputTokens:
            session.usage.outputTokens + llmResult.usage.outputTokens,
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
      } finally {
        inFlightSessions.delete(session.id);
      }
    },
  );

  app.post<{ Params: { sessionId: string } }>(
    "/api/sessions/:sessionId/confirm",
    async (req, reply) => {
      const session = await store.getSession(req.params.sessionId);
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

      inFlightSessions.add(session.id);
      try {
        let optionIdToRecord = session.proposal.optionId;
        if (session.proposal.isNewOption) {
          const added = await store.addOption(session.pollId, {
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
          updated = await store.recordVote(session.id, optionIdToRecord);
        } catch (err) {
          const message = ballotErrorMessage(err);
          return reply.code(400).send({ error: message });
        }
        const results = await store.getResults(session.pollId);
        const trending = await store.getTrendingThemes(session.pollId);
        return {
          session: toPublicSession(updated),
          results,
          themes: trending?.themes ?? [],
        };
      } finally {
        inFlightSessions.delete(session.id);
      }
    },
  );

  app.post<{ Params: { sessionId: string } }>(
    "/api/sessions/:sessionId/select",
    async (req, reply) => {
      const session = await store.getSession(req.params.sessionId);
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
      inFlightSessions.add(session.id);
      try {
        const poll = await store.getPoll(session.pollId);
        if (!poll) {
          return reply.code(404).send({ error: "Poll not found" });
        }
        const option = poll.options.find(
          (opt) => opt.id === parsed.data.optionId,
        );
        if (!option) {
          return reply
            .code(400)
            .send({ error: "Option not found on this poll" });
        }

        // Per Q-012 (Decided): once results are shown (recorded), picking another option switches the vote immediately.
        if (session.state === "recorded") {
          let updated;
          try {
            updated = await store.recordVote(session.id, option.id);
          } catch (err) {
            const message = ballotErrorMessage(err);
            return reply.code(400).send({ error: message });
          }
          const results = await store.getResults(session.pollId);
          const trending = await store.getTrendingThemes(session.pollId);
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
      } finally {
        inFlightSessions.delete(session.id);
      }
    },
  );

  app.post<{ Params: { sessionId: string } }>(
    "/api/sessions/:sessionId/ballot",
    async (req, reply) => {
      const session = await store.getSession(req.params.sessionId);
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
      inFlightSessions.add(session.id);
      try {
        if (!(await store.getPoll(session.pollId))) {
          return reply.code(404).send({ error: "Poll not found" });
        }
        try {
          const updated = await store.recordBallot(
            session.id,
            parsed.data.pairs,
          );
          const results = await store.getResults(session.pollId);
          const trending = await store.getTrendingThemes(session.pollId);
          return {
            session: toPublicSession(updated),
            results,
            themes: trending?.themes ?? [],
          };
        } catch (err) {
          const message = ballotErrorMessage(err);
          return reply.code(400).send({ error: message });
        }
      } finally {
        inFlightSessions.delete(session.id);
      }
    },
  );

  app.get<{ Params: { pollId: string } }>(
    "/api/polls/:pollId/cards",
    async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      const poll = await store.getPoll(req.params.pollId);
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
      const poll = await store.getPoll(req.params.pollId);
      if (!poll) {
        return reply.code(404).send({ error: "Poll not found" });
      }
      reply.header("Cache-Control", "no-store");
      const voterId = readCallerVoterId(req, allowHeaderVoterId);
      const ballot = voterId
        ? await store.getVoterBallot(poll.id, voterId)
        : null;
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
    const comments = await store.listComments(req.params.pollId, sort);
    if (!comments) {
      return reply.code(404).send({ error: "Poll not found" });
    }
    const voterId = readCallerVoterId(req, allowHeaderVoterId);
    const endorsedCommentIds = voterId
      ? await store.getEndorsedCommentIds(req.params.pollId, voterId)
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
      const poll = await store.getPoll(req.params.pollId);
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
      const comment = await store.addComment(poll.id, {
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
      if (!(await store.getPoll(req.params.pollId))) {
        return reply.code(404).send({ error: "Poll not found" });
      }
      if (!(await store.hasComment(req.params.pollId, req.params.commentId))) {
        return reply.code(404).send({ error: "Comment not found" });
      }
      const voterId = getOrAssignVoterId(req, reply, allowHeaderVoterId);
      const updated = await store.endorseComment(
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
    const outcome = await handleMcpRequest(req.body, store);
    if (outcome.body === undefined) {
      return reply.code(outcome.statusCode).send();
    }
    return reply.code(outcome.statusCode).send(outcome.body);
  });

  app.get<{ Params: { pollId: string } }>(
    "/api/polls/:pollId/results",
    async (req, reply) => {
      const results = await store.getResults(req.params.pollId);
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
