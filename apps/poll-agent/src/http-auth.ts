import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";

const VOTER_COOKIE = "poll_voter_id";
export const EMBED_SESSION_COOKIE = "poll_embed_session";

export function parseCookies(
  header: string | undefined,
): Record<string, string> {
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

export interface CallerIdentityResolver {
  /** Read the current voter without creating an identity. */
  readVoterId(req: FastifyRequest): string | undefined;
  /** Identity eligible for gated writes, without assigning a cookie. */
  requireVoterId(req: FastifyRequest): string | undefined;
}

export interface AnonymousIdentityResolver extends CallerIdentityResolver {
  /** Resolve a voter for a route that may assign a new identity. */
  getOrAssignVoterId(req: FastifyRequest, reply: FastifyReply): string;
}

export function createCookieCallerIdentityResolver(
  allowHeaderVoterId = false,
): AnonymousIdentityResolver {
  function readVoterId(req: FastifyRequest): string | undefined {
    if (allowHeaderVoterId) {
      const headerVoter = req.headers["x-voter-id"];
      if (typeof headerVoter === "string" && headerVoter.trim().length > 0) {
        return headerVoter.trim();
      }
    }
    // An unsigned legacy cookie must never select a Pulse account.
    const voter = parseCookies(req.headers.cookie)[VOTER_COOKIE];
    return voter?.startsWith("pulse:") ? undefined : voter;
  }

  return {
    readVoterId,
    requireVoterId: readVoterId,
    getOrAssignVoterId(req, reply) {
      const existing = readVoterId(req);
      if (existing) return existing;

      const fresh = randomUUID();
      reply.header(
        "Set-Cookie",
        `${VOTER_COOKIE}=${encodeURIComponent(fresh)}; Path=/; HttpOnly; SameSite=Lax`,
      );
      return fresh;
    },
  };
}

export function readEmbedSessionToken(req: FastifyRequest): string | undefined {
  return parseCookies(req.headers.cookie)[EMBED_SESSION_COOKIE];
}

export function signEmbedId(embedId: string, secret: string): string {
  return `${embedId}.${createHmac("sha256", secret).update(embedId).digest("base64url")}`;
}

export function verifyEmbedSessionCookie(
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

const DEFAULT_ALLOWED_EMBED_ORIGINS = [
  "http://127.0.0.1:5174",
  "http://localhost:5174",
];

export function resolveAllowedEmbedOrigins(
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
