import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import {
  createCookieCallerIdentityResolver,
  parseCookies,
  type CallerIdentityResolver,
} from "./http-auth.js";

export const callbackPath = "/api/auth/pulse/callback";

export function resolveAuthConfig(env: NodeJS.ProcessEnv = process.env) {
  const production = env.NODE_ENV === "production";
  const mode =
    env.POLL_AGENT_AUTH_MODE?.trim() ?? (production ? undefined : "anonymous");
  if (mode === "anonymous") return null;
  if (mode !== "pulse")
    throw new Error("Set POLL_AGENT_AUTH_MODE to pulse or anonymous");

  function required(key: string) {
    const value = env[key]?.trim();
    if (!value) throw new Error(`Missing ${key} for Pulse sign-in`);
    return value;
  }
  function endpoint(key: string, path = "") {
    const value = required(key);
    const url = new URL(value);
    const expected = path ? url.origin + path : url.origin;
    const normalized = path ? value : value.replace(/\/$/, "");
    if (
      !["https:", "http:"].includes(url.protocol) ||
      normalized !== expected ||
      (production && key !== "PULSE_API_ORIGIN" && url.protocol !== "https:")
    ) {
      throw new Error(`Invalid ${key}`);
    }
    return url;
  }
  const secret = required("POLL_AGENT_SESSION_SECRET");
  if (secret === env.POLL_AGENT_COOKIE_SECRET?.trim()) {
    throw new Error(
      "POLL_AGENT_SESSION_SECRET must differ from POLL_AGENT_COOKIE_SECRET",
    );
  }
  const callback = endpoint("POLL_AGENT_CALLBACK_URL", callbackPath);
  return {
    secret,
    secure: callback.protocol === "https:",
    origin: callback.origin,
    webOrigin: endpoint("PULSE_WEB_ORIGIN").origin,
    apiOrigin: endpoint("PULSE_API_ORIGIN").origin,
    bearer: required("PULSE_CONNECT_POLL_AGENT_SECRET"),
  };
}
export type PulseConfig = NonNullable<ReturnType<typeof resolveAuthConfig>>;

export const accountRefSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const connect = z.object({
  state: z.string(),
  returnTo: z.string(),
  exp: z.number(),
});
const session = z.object({
  accountRef: accountRefSchema,
  iat: z.number(),
  exp: z.number(),
});

export function createPulseCookies(
  { secret, secure }: Pick<PulseConfig, "secret" | "secure">,
  now = Date.now,
) {
  function cookie<T extends { exp: number }>(
    kind: string,
    seconds: number,
    schema: z.ZodType<T>,
  ) {
    const name = `${secure ? "__Host-" : ""}poll_agent_${kind}`;
    const attributes = `Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
    function sign(payload: string) {
      return createHmac("sha256", secret)
        .update(`poll-agent:${kind}:v1:${payload}`)
        .digest("base64url");
    }
    return {
      set(data: Omit<T, "exp">, issuedAt = now()) {
        const payload = Buffer.from(
          JSON.stringify({ ...data, exp: issuedAt + seconds * 1000 }),
        ).toString("base64url");
        return `${name}=${payload}.${sign(payload)}; ${attributes}; Max-Age=${seconds}`;
      },
      clear: `${name}=; ${attributes}; Max-Age=0`,
      read(req: FastifyRequest): T | undefined {
        const raw = parseCookies(req.headers.cookie)[name];
        if (!raw) return;
        const [payload, mac, ...extra] = raw.split(".");
        if (!payload || !mac || extra.length) return;
        const actual = Buffer.from(mac);
        const expected = Buffer.from(sign(payload));
        if (
          actual.length !== expected.length ||
          !timingSafeEqual(actual, expected)
        )
          return;
        const result = schema.safeParse(
          JSON.parse(Buffer.from(payload, "base64url").toString()),
        );
        if (result.success && result.data.exp > now()) return result.data;
      },
    };
  }
  return {
    connect: cookie("connect", 600, connect),
    session: cookie("session", 14 * 86400, session),
    issueSession(accountRef: string) {
      const iat = now();
      return this.session.set({ accountRef, iat }, iat);
    },
  };
}

export type PulseCookies = ReturnType<typeof createPulseCookies>;

export function createPulseSessionCallerIdentityResolver(
  cookies: PulseCookies,
  allowHeaderVoterId = false,
): CallerIdentityResolver {
  const anonymous = createCookieCallerIdentityResolver(allowHeaderVoterId);
  function readVoterId(req: FastifyRequest) {
    const header = req.headers["x-voter-id"];
    if (allowHeaderVoterId && typeof header === "string" && header.trim())
      return header.trim();
    const session = cookies.session.read(req);
    return session ? "pulse:" + session.accountRef : undefined;
  }
  return {
    readVoterId,
    requireVoterId: readVoterId,
    // Only ungated routes use this compatibility path until PR 3.
    getOrAssignVoterId(req, reply) {
      return readVoterId(req) ?? anonymous.getOrAssignVoterId(req, reply);
    },
  };
}
