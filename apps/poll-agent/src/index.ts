import Fastify, { type FastifyInstance } from "fastify";

export {
  DEFAULT_MAX_TURNS,
  InMemoryPollStore,
  SEEDED_POLLS,
  type ChatMessage,
  type Poll,
  type PollOption,
  type PollResults,
  type PollSession,
  type Proposal,
  type SessionState,
  type UsageStats,
} from "./domain.js";
export {
  createDefaultLlmAdapter,
  MockLlmAdapter,
  OpenAiCompatibleLlmAdapter,
  type LlmAdapter,
  type LlmProposal,
  type LlmTurnResult,
  type OpenAiCompatibleConfig,
} from "./llm.js";

export function buildServer(): FastifyInstance {
  const app = Fastify({ logger: false });

  app.get("/api/health", async () => {
    return { status: "ok", service: "poll-agent" };
  });

  return app;
}
