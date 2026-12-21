import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  accountRefSchema,
  callbackPath,
  type PulseConfig,
  type PulseCookies,
} from "./pulse-session.js";

export function validateReturnTo(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length > 512 ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.startsWith("/\\") ||
    /\p{Cc}/u.test(value)
  )
    return "/";
  return value;
}

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

async function redeem(
  config: PulseConfig,
  request: typeof fetch,
  code: string,
  state: string,
) {
  try {
    const response = await request(config.apiOrigin + "/api/connect/redeem", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + config.bearer,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ code, state }),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      return;
    }
    const body = (await response.json()) as { accountRef?: unknown };
    return accountRefSchema.safeParse(body?.accountRef).data;
  } catch {
    // Network and parsing errors can contain credentials or response data.
    return;
  }
}

export function registerAuthRoutes(
  app: FastifyInstance,
  config: PulseConfig,
  cookies: PulseCookies,
  request = fetch,
  now = Date.now,
) {
  const starts = new Map<string, number>();
  let resetAt = 0;
  app.register(async (auth) => {
    auth.addHook("onRequest", async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      if (req.method === "POST" && req.headers.origin !== config.origin) {
        return reply.code(403).send({ error: "Origin not allowed" });
      }
    });
    auth.post<{ Body: { returnTo?: unknown } }>(
      "/api/auth/pulse/start",
      async (req, reply) => {
        const time = now();
        if (time >= resetAt) {
          starts.clear();
          resetAt = time + 60_000;
        }
        const count = starts.get(req.ip) ?? 0;
        if (count >= 20)
          return reply.code(429).send({ error: "Too many sign-in attempts" });
        starts.set(req.ip, count + 1);
        const state = randomBytes(32).toString("base64url");
        const returnTo = validateReturnTo(req.body?.returnTo);
        reply.header("Set-Cookie", cookies.connect.set({ state, returnTo }));
        return { url: config.webOrigin + "/connect/poll-agent?state=" + state };
      },
    );

    auth.get<{ Querystring: { code?: unknown; state?: unknown } }>(
      callbackPath,
      { exposeHeadRoute: false },
      async (req, reply) => {
        reply.header("Referrer-Policy", "no-referrer");
        reply.header("Set-Cookie", cookies.connect.clear);
        const pending = cookies.connect.read(req);
        const { code, state } = req.query;
        if (
          pending &&
          typeof code === "string" &&
          code &&
          typeof state === "string" &&
          timingSafeEqual(digest(state), digest(pending.state))
        ) {
          const accountRef = await redeem(config, request, code, state);
          if (accountRef) {
            reply.header("Set-Cookie", cookies.issueSession(accountRef));
            // Serialize Unicode safely and recheck after URL dot-segment normalization.
            const path = new URL(pending.returnTo, config.origin).href.slice(
              config.origin.length,
            );
            return reply.redirect(path.startsWith("//") ? "/" : path, 303);
          }
        }
        return reply.redirect("/?signIn=failed", 303);
      },
    );

    auth.get("/api/auth/me", async (req) => ({
      signedIn: !!cookies.session.read(req),
    }));
    auth.post("/api/auth/sign-out", async (_req, reply) => {
      return reply.header("Set-Cookie", cookies.session.clear).code(204).send();
    });
  });
}
