import { randomUUID } from "node:crypto";
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";
import { z } from "zod";
import { InMemoryPollStore, type PollSession } from "./domain.js";
import { createDefaultLlmAdapter, type LlmAdapter } from "./llm.js";

const MessageBodySchema = z.object({
  content: z.string().trim().min(1).max(1000),
});

const ConfirmBodySchema = z.object({
  action: z.enum(["confirm", "revise"]),
});

const VOTER_COOKIE = "poll_voter_id";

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
  };
}

export interface ServerDeps {
  store?: InMemoryPollStore;
  llm?: LlmAdapter;
  /** Test-only escape hatch; production/dev always use the HttpOnly cookie. */
  allowHeaderVoterId?: boolean;
}

export function buildServer(deps: ServerDeps = {}): FastifyInstance {
  const store = deps.store ?? new InMemoryPollStore();
  const llm = deps.llm ?? createDefaultLlmAdapter();
  const allowHeaderVoterId = deps.allowHeaderVoterId ?? false;
  const inFlightSessions = new Set<string>();
  const app = Fastify({ logger: false });

  app.get("/api/health", async () => {
    return { status: "ok", service: "poll-agent" };
  });

  app.get("/api/polls", async () => {
    return {
      polls: store.listPolls().map((p) => ({
        id: p.id,
        title: p.title,
        prompt: p.prompt,
        optionCount: p.options.length,
        // Per Q-002: subtle preview of explicit categories and example themes.
        themes: p.options.map((o) => ({
          optionId: o.id,
          label: o.label,
          summary: o.description,
        })),
      })),
    };
  });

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

      // Server-side invariant: never trust an LLM-returned optionId without checking poll.options.
      const matchedOption = llmResult.proposal
        ? poll.options.find((opt) => opt.id === llmResult.proposal?.optionId)
        : undefined;

      const assistantReply =
        llmResult.proposal && !matchedOption
          ? "I couldn't match that to a valid poll option yet. Could you clarify your main priority?"
          : llmResult.reply;

      session.messages.push(pendingUserMessage, {
        role: "assistant",
        content: assistantReply,
        createdAt: new Date().toISOString(),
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

      if (matchedOption && llmResult.proposal) {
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

      const updated = store.recordVote(session.id, session.proposal.optionId);
      const results = store.getResults(session.pollId);
      return { session: toPublicSession(updated), results };
    },
  );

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

  return app;
}
