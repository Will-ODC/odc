import { buildServer } from "./server.js";

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw || !/^\d+$/.test(raw.trim())) return fallback;
  const parsed = Number(raw.trim());
  return parsed >= 1 && parsed <= 65535 ? parsed : fallback;
}

const port = parsePort(process.env.POLL_AGENT_PORT, 8081);
const host = process.env.POLL_AGENT_HOST?.trim() || "127.0.0.1";

const app = buildServer();
await app.listen({ port, host });
const mode =
  process.env.ON_STEP_API_KEY &&
  (process.env.ON_STEP_AGENT_ID || process.env.ON_STEP_WEBHOOK_ID)
    ? "ll-lamb"
    : process.env.POLL_AGENT_API_KEY
      ? "openai-compat"
      : "mock-llm";
console.log(`Poll Agent API listening on http://${host}:${port} (${mode})`);
