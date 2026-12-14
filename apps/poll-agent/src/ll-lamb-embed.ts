import { randomBytes } from "node:crypto";

export interface EmbedServiceConfig {
  apiKey: string;
  baseUrl: string;
  appOrigin: string;
  childAllowance: number;
  pinnedModel?: string | undefined;
}

export interface EmbedTokenResult {
  embedToken: string;
  appOrigin: string;
  expiresAt: string;
  mode: "bridge";
}

export interface EmbedService {
  mintBridgeToken(input: {
    voterId: string;
    allowedOrigin: string;
    forceRefresh?: boolean;
  }): Promise<EmbedTokenResult>;
}

const DEFAULT_EMBED_MODEL = "carbon";
const TOKEN_CACHE_REFRESH_BUFFER_MS = 5 * 60_000;
const FORCE_REFRESH_WINDOW_MS = 5 * 60_000;
const MAX_FORCE_REFRESHES_PER_WINDOW = 5;

export class EmbedRefreshRateLimitError extends Error {
  constructor() {
    super("Too many embed token refresh requests");
    this.name = "EmbedRefreshRateLimitError";
  }
}

export class LlLambEmbedService implements EmbedService {
  // Maps voterId -> in-flight or settled child_id promise so concurrent requests never create duplicate children.
  private readonly childPromises = new Map<string, Promise<string>>();
  // Caches minted 24h bridge tokens per (voterId, allowedOrigin) to avoid slow upstream re-mints on page reload.
  private readonly tokenCache = new Map<
    string,
    { result: EmbedTokenResult; expiresAtMs: number }
  >();
  private readonly tokenPromises = new Map<
    string,
    { promise: Promise<EmbedTokenResult>; forceRefresh: boolean }
  >();
  private readonly refreshTimestamps = new Map<string, number[]>();

  constructor(private readonly config: EmbedServiceConfig) {}

  private getOrCreateChildId(voterId: string): Promise<string> {
    const existing = this.childPromises.get(voterId);
    if (existing) return existing;

    const pending = (async () => {
      const suffix = randomBytes(6).toString("hex");
      const username = `poll_voter_${suffix}`;
      const password = randomBytes(18).toString("base64url");
      const base = this.config.baseUrl.replace(/\/$/, "");

      const res = await fetch(`${base}/api/v1/children`, {
        method: "POST",
        signal: AbortSignal.timeout(30_000),
        headers: {
          "X-API-Key": this.config.apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          username,
          password,
          full_name: `Poll Voter ${suffix}`,
          initial_allowance: this.config.childAllowance,
        }),
      });
      if (!res.ok) {
        throw new Error(`LL-Lamb child creation failed (${res.status})`);
      }
      const body = (await res.json()) as { id?: string };
      if (!body.id) {
        throw new Error("LL-Lamb child response missing id");
      }
      return body.id;
    })().catch((err) => {
      this.childPromises.delete(voterId);
      throw err;
    });

    this.childPromises.set(voterId, pending);
    return pending;
  }

  async mintBridgeToken(input: {
    voterId: string;
    allowedOrigin: string;
    forceRefresh?: boolean;
  }): Promise<EmbedTokenResult> {
    const cacheKey = `${input.voterId}\0${input.allowedOrigin}`;
    if (input.forceRefresh) {
      const inFlight = this.tokenPromises.get(cacheKey);
      if (inFlight?.forceRefresh) return inFlight.promise;
      const now = Date.now();
      const recent = (this.refreshTimestamps.get(input.voterId) ?? []).filter(
        (ts) => now - ts < FORCE_REFRESH_WINDOW_MS,
      );
      if (recent.length >= MAX_FORCE_REFRESHES_PER_WINDOW) {
        this.refreshTimestamps.set(input.voterId, recent);
        throw new EmbedRefreshRateLimitError();
      }
      recent.push(now);
      this.refreshTimestamps.set(input.voterId, recent);
      this.tokenCache.delete(cacheKey);
    } else {
      const cached = this.tokenCache.get(cacheKey);
      if (cached) {
        if (cached.expiresAtMs - Date.now() > TOKEN_CACHE_REFRESH_BUFFER_MS) {
          return cached.result;
        }
        this.tokenCache.delete(cacheKey);
      }

      const inFlight = this.tokenPromises.get(cacheKey);
      if (inFlight) return inFlight.promise;
    }

    const entry = {
      promise: null as unknown as Promise<EmbedTokenResult>,
      forceRefresh: Boolean(input.forceRefresh),
    };
    const pending = this.fetchBridgeToken(input)
      .then((result) => {
        const expiresAtMs = Date.parse(result.expiresAt);
        if (
          Number.isFinite(expiresAtMs) &&
          expiresAtMs - Date.now() > TOKEN_CACHE_REFRESH_BUFFER_MS &&
          this.tokenPromises.get(cacheKey) === entry
        ) {
          this.tokenCache.set(cacheKey, { result, expiresAtMs });
        }
        return result;
      })
      .finally(() => {
        if (this.tokenPromises.get(cacheKey) === entry) {
          this.tokenPromises.delete(cacheKey);
        }
      });

    entry.promise = pending;
    this.tokenPromises.set(cacheKey, entry);
    return pending;
  }

  private async fetchBridgeToken(input: {
    voterId: string;
    allowedOrigin: string;
  }): Promise<EmbedTokenResult> {
    const childId = await this.getOrCreateChildId(input.voterId);
    const base = this.config.baseUrl.replace(/\/$/, "");

    const pinnedModel = this.config.pinnedModel?.trim();
    const embedConfig: Record<string, unknown> = {
      mode: "bridge",
      allowed_origins: [input.allowedOrigin],
      ui: {
        ...(pinnedModel ? { model_picker: false } : {}),
        file_upload: false,
        voice: false,
        session_history: false,
        welcome: {
          tagline: "",
          suggestions: [],
        },
      },
      ...(pinnedModel ? { allowed_models: [pinnedModel] } : {}),
    };

    const res = await fetch(`${base}/api/v1/auth/embed-token`, {
      method: "POST",
      signal: AbortSignal.timeout(30_000),
      headers: {
        "X-API-Key": this.config.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        child_id: childId,
        expires_in_hours: 24,
        config: embedConfig,
      }),
    });
    if (!res.ok) {
      throw new Error(`LL-Lamb embed token mint failed (${res.status})`);
    }
    const body = (await res.json()) as {
      embed_token?: string;
      expires_at?: string;
    };
    if (!body.embed_token) {
      throw new Error("LL-Lamb embed token response missing embed_token");
    }
    return {
      embedToken: body.embed_token,
      appOrigin: this.config.appOrigin.replace(/\/$/, ""),
      expiresAt:
        body.expires_at ?? new Date(Date.now() + 86_400_000).toISOString(),
      mode: "bridge",
    };
  }
}

export function createDefaultEmbedService(
  env: NodeJS.ProcessEnv = process.env,
): EmbedService | null {
  const apiKey = env.ON_STEP_API_KEY?.trim();
  if (!apiKey) return null;
  const rawAllowance = Number(env.ON_STEP_CHILD_ALLOWANCE ?? 1.0);
  const childAllowance =
    Number.isFinite(rawAllowance) && rawAllowance >= 0 ? rawAllowance : 1.0;
  const rawPinnedModel = env.ON_STEP_EMBED_MODEL?.trim();
  const pinnedModel =
    rawPinnedModel && rawPinnedModel.toLowerCase() === "none"
      ? undefined
      : rawPinnedModel || DEFAULT_EMBED_MODEL;
  return new LlLambEmbedService({
    apiKey,
    baseUrl: env.ON_STEP_BASE_URL?.trim() || "https://ll.lambapi.com",
    appOrigin: env.ON_STEP_APP_ORIGIN?.trim() || "https://ll-lamb.com",
    childAllowance,
    pinnedModel,
  });
}
