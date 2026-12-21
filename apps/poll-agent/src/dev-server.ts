import pg from "pg";
import { PgPollStore } from "./pg-store.js";
import { resolveAuthConfig } from "./pulse-session.js";
import { buildServer } from "./server.js";
import type { PollStore } from "./store.js";

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw || !/^\d+$/.test(raw.trim())) return fallback;
  const parsed = Number(raw.trim());
  return parsed >= 1 && parsed <= 65535 ? parsed : fallback;
}

const auth = resolveAuthConfig();
const port = parsePort(process.env.POLL_AGENT_PORT, 8081);
const host = process.env.POLL_AGENT_HOST?.trim() || "127.0.0.1";

// Only POLL_AGENT_DATABASE_URL is read — never DATABASE_URL — so the dev
// server cannot accidentally write into Pulse's database. Unset = in-memory.
const databaseUrl = process.env.POLL_AGENT_DATABASE_URL?.trim();
let store: PollStore | undefined;
if (databaseUrl) {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  pool.on("error", () => {
    console.error("Poll Agent PostgreSQL pool lost an idle connection");
  });
  store = await PgPollStore.open(pool);
}

const app = buildServer({ auth, ...(store ? { store } : {}) });
await app.listen({ port, host });

let closing = false;
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  await app.close();
  await store?.close?.();
  process.exit(0);
}
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());

const mode =
  process.env.ON_STEP_API_KEY &&
  (process.env.ON_STEP_AGENT_ID || process.env.ON_STEP_WEBHOOK_ID)
    ? "ll-lamb"
    : process.env.POLL_AGENT_API_KEY
      ? "openai-compat"
      : "mock-llm";
const storage = databaseUrl ? "postgres" : "in-memory";
console.log(
  `Poll Agent API listening on http://${host}:${port} (${mode}, ${storage})`,
);
