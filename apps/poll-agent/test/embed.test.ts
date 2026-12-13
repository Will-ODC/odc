import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  buildServer,
  createDefaultEmbedService,
  LlLambEmbedService,
} from "../src/index.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("LL-Lamb Embed Bridge (/api/embed/token)", () => {
  it("returns enabled: false when ON_STEP_API_KEY is not configured", async () => {
    const app = buildServer({ embed: null });
    try {
      const res = await app.inject({ method: "POST", url: "/api/embed/token" });
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.json(), { enabled: false });
      const noSessRefresh = await app.inject({
        method: "POST",
        url: "/api/embed/token?refresh=1",
      });
      assert.equal(noSessRefresh.statusCode, 403);
    } finally {
      await app.close();
    }
  });

  it("lazily creates a child account per voter and mints Bridge tokens with allowed_origins", async () => {
    let childCreates = 0;
    let tokenMints = 0;
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = String(input);
      if (url.endsWith("/api/v1/children")) {
        childCreates += 1;
        return new Response(JSON.stringify({ id: "child_abc" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/v1/auth/embed-token")) {
        tokenMints += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          child_id?: string;
          config?: {
            mode?: string;
            allowed_origins?: string[];
            allowed_models?: string[];
            ui?: {
              model_picker?: boolean;
              file_upload?: boolean;
              voice?: boolean;
              session_history?: boolean;
              welcome?: { tagline?: string; suggestions?: string[] };
            };
          };
        };
        assert.equal(body.child_id, "child_abc");
        assert.equal(body.config?.mode, "bridge");
        assert.deepEqual(body.config?.allowed_origins, [
          "http://127.0.0.1:5174",
        ]);
        // Without a pinned model, model_picker must not be false (LL-Lamb rejects with 422).
        assert.equal(body.config?.allowed_models, undefined);
        assert.equal(body.config?.ui?.model_picker, undefined);
        assert.equal(body.config?.ui?.file_upload, false);
        assert.equal(body.config?.ui?.voice, false);
        assert.equal(body.config?.ui?.session_history, false);
        assert.deepEqual(body.config?.ui?.welcome, {
          tagline: "",
          suggestions: [],
        });
        return new Response(
          JSON.stringify({
            embed_token: `tok_${tokenMints}`,
            expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const embed = new LlLambEmbedService({
      apiKey: "server-secret",
      baseUrl: "https://ll.lambapi.com",
      appOrigin: "https://ll-lamb.com",
      childAllowance: 0.5,
    });
    const app = buildServer({ embed });
    try {
      const first = await app.inject({
        method: "POST",
        url: "/api/embed/token",
        headers: { origin: "http://127.0.0.1:5174" },
      });
      assert.equal(first.statusCode, 200);
      const cookie = String(first.headers["set-cookie"]).split(";")[0] ?? "";
      const body1 = first.json() as {
        enabled: boolean;
        embedToken: string;
        appOrigin: string;
        mode: string;
      };
      assert.equal(body1.enabled, true);
      assert.equal(body1.embedToken, "tok_1");
      assert.equal(body1.appOrigin, "https://ll-lamb.com");
      assert.equal(body1.mode, "bridge");

      // Second page load for same voter + origin reuses both child_abc and the cached bridge token.
      const second = await app.inject({
        method: "POST",
        url: "/api/embed/token",
        headers: { origin: "http://127.0.0.1:5174", cookie },
      });
      assert.equal(second.statusCode, 200);
      assert.equal(
        (second.json() as { embedToken: string }).embedToken,
        "tok_1",
      );
      assert.equal(childCreates, 1);
      assert.equal(tokenMints, 1);

      // Untrusted origin is rejected with 403.
      const badOrigin = await app.inject({
        method: "POST",
        url: "/api/embed/token",
        headers: { origin: "https://evil.example", cookie },
      });
      assert.equal(badOrigin.statusCode, 403);
    } finally {
      await app.close();
    }
  });

  it("pins allowed_models and hides model_picker when pinnedModel is configured", async () => {
    let capturedConfig: Record<string, unknown> | undefined;
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = String(input);
      if (url.endsWith("/api/v1/children")) {
        return new Response(JSON.stringify({ id: "child_pinned" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/v1/auth/embed-token")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          config?: Record<string, unknown>;
        };
        capturedConfig = body.config;
        return new Response(
          JSON.stringify({
            embed_token: "tok_pinned",
            expires_at: "2026-12-09T22:00:00Z",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const embed = new LlLambEmbedService({
      apiKey: "server-secret",
      baseUrl: "https://ll.lambapi.com",
      appOrigin: "https://ll-lamb.com",
      childAllowance: 1.0,
      pinnedModel: "gemini-2.5-flash",
    });
    const result = await embed.mintBridgeToken({
      voterId: "voter-pinned",
      allowedOrigin: "http://127.0.0.1:5174",
    });
    assert.equal(result.embedToken, "tok_pinned");
    assert.deepEqual(capturedConfig?.allowed_models, ["gemini-2.5-flash"]);
    assert.deepEqual(capturedConfig?.ui, {
      model_picker: false,
      file_upload: false,
      voice: false,
      session_history: false,
      welcome: {
        tagline: "",
        suggestions: [],
      },
    });
  });

  it("defaults createDefaultEmbedService to pinning carbon and supports ON_STEP_EMBED_MODEL=none", async () => {
    const capturedConfigs: Array<Record<string, unknown> | undefined> = [];
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = String(input);
      if (url.endsWith("/api/v1/children")) {
        return new Response(JSON.stringify({ id: "child_default" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/v1/auth/embed-token")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          config?: Record<string, unknown>;
        };
        capturedConfigs.push(body.config);
        return new Response(
          JSON.stringify({
            embed_token: `tok_def_${capturedConfigs.length}`,
            expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const defaultSvc = createDefaultEmbedService({
      ON_STEP_API_KEY: "secret",
    });
    assert.ok(defaultSvc);
    await defaultSvc.mintBridgeToken({
      voterId: "v-default",
      allowedOrigin: "http://127.0.0.1:5174",
    });
    assert.deepEqual(capturedConfigs[0]?.allowed_models, ["carbon"]);
    assert.equal(
      (capturedConfigs[0]?.ui as { model_picker?: boolean } | undefined)
        ?.model_picker,
      false,
    );

    const unpinnedSvc = createDefaultEmbedService({
      ON_STEP_API_KEY: "secret",
      ON_STEP_EMBED_MODEL: "none",
    });
    assert.ok(unpinnedSvc);
    await unpinnedSvc.mintBridgeToken({
      voterId: "v-unpinned",
      allowedOrigin: "http://127.0.0.1:5174",
    });
    assert.equal(capturedConfigs[1]?.allowed_models, undefined);
    assert.equal(
      (capturedConfigs[1]?.ui as { model_picker?: boolean } | undefined)
        ?.model_picker,
      undefined,
    );
  });

  it("deduplicates concurrent token mints, refreshes near-expired entries, isolates origins, and recovers after failure", async () => {
    let mintCalls = 0;
    let shouldFail = false;
    let nextExpiresMs = 3_600_000;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/v1/children")) {
        return new Response(JSON.stringify({ id: "child_edge" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/v1/auth/embed-token")) {
        mintCalls += 1;
        if (shouldFail) {
          return new Response("upstream error", { status: 503 });
        }
        return new Response(
          JSON.stringify({
            embed_token: `tok_edge_${mintCalls}`,
            expires_at: new Date(Date.now() + nextExpiresMs).toISOString(),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const embed = new LlLambEmbedService({
      apiKey: "server-secret",
      baseUrl: "https://ll.lambapi.com",
      appOrigin: "https://ll-lamb.com",
      childAllowance: 1.0,
    });

    // (a) Concurrent in-flight deduplication for same voter + origin.
    const [r1, r2] = await Promise.all([
      embed.mintBridgeToken({
        voterId: "v1",
        allowedOrigin: "http://127.0.0.1:5174",
      }),
      embed.mintBridgeToken({
        voterId: "v1",
        allowedOrigin: "http://127.0.0.1:5174",
      }),
    ]);
    assert.equal(r1.embedToken, "tok_edge_1");
    assert.equal(r2.embedToken, "tok_edge_1");
    assert.equal(mintCalls, 1);

    // (c) Cache isolation across distinct allowedOrigins for same voter.
    const otherOrigin = await embed.mintBridgeToken({
      voterId: "v1",
      allowedOrigin: "http://localhost:5174",
    });
    assert.equal(otherOrigin.embedToken, "tok_edge_2");
    assert.equal(mintCalls, 2);

    // (b) Near-expired token (within 5-minute buffer) is not reused and refreshes.
    nextExpiresMs = 60_000;
    const shortLived = await embed.mintBridgeToken({
      voterId: "v-short",
      allowedOrigin: "http://127.0.0.1:5174",
    });
    assert.equal(shortLived.embedToken, "tok_edge_3");
    nextExpiresMs = 3_600_000;
    const refreshed = await embed.mintBridgeToken({
      voterId: "v-short",
      allowedOrigin: "http://127.0.0.1:5174",
    });
    assert.equal(refreshed.embedToken, "tok_edge_4");
    assert.equal(mintCalls, 4);

    // (d) Recovery after an upstream mint failure.
    shouldFail = true;
    await assert.rejects(() =>
      embed.mintBridgeToken({
        voterId: "v-recover",
        allowedOrigin: "http://127.0.0.1:5174",
      }),
    );
    shouldFail = false;
    const recovered = await embed.mintBridgeToken({
      voterId: "v-recover",
      allowedOrigin: "http://127.0.0.1:5174",
    });
    assert.equal(recovered.embedToken, "tok_edge_6");
  });

  it("invalidates cached tokens when forceRefresh is true and via POST /api/embed/token?refresh=1|true", async () => {
    let childCreates = 0;
    let tokenMints = 0;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/v1/children")) {
        childCreates += 1;
        return new Response(JSON.stringify({ id: `child_${childCreates}` }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/v1/auth/embed-token")) {
        tokenMints += 1;
        return new Response(
          JSON.stringify({
            embed_token: `tok_ref_${tokenMints}`,
            expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const embed = new LlLambEmbedService({
      apiKey: "server-secret",
      baseUrl: "https://ll.lambapi.com",
      appOrigin: "https://ll-lamb.com",
      childAllowance: 1.0,
    });

    // Unit level: forceRefresh bypasses and replaces the cached token while normal calls still hit cache.
    const u1 = await embed.mintBridgeToken({
      voterId: "v-unit",
      allowedOrigin: "http://127.0.0.1:5174",
    });
    const u2 = await embed.mintBridgeToken({
      voterId: "v-unit",
      allowedOrigin: "http://127.0.0.1:5174",
    });
    assert.equal(u1.embedToken, "tok_ref_1");
    assert.equal(u2.embedToken, "tok_ref_1");
    assert.equal(tokenMints, 1);

    const u3 = await embed.mintBridgeToken({
      voterId: "v-unit",
      allowedOrigin: "http://127.0.0.1:5174",
      forceRefresh: true,
    });
    assert.equal(u3.embedToken, "tok_ref_2");
    assert.equal(tokenMints, 2);

    const u4 = await embed.mintBridgeToken({
      voterId: "v-unit",
      allowedOrigin: "http://127.0.0.1:5174",
    });
    assert.equal(u4.embedToken, "tok_ref_2");
    assert.equal(tokenMints, 2);

    // HTTP level: ?refresh=1 without cookie returns 403; with cookie ?refresh=1|true bypass cache and rate-limit at 5.
    const origin = "http://127.0.0.1:5174";
    const post = (
      srv: ReturnType<typeof buildServer>,
      url: string,
      headers: Record<string, string> = { origin },
    ) => srv.inject({ method: "POST", url, headers });
    const tok = (res: Awaited<ReturnType<typeof post>>) =>
      (res.json() as { embedToken: string }).embedToken;
    const app = buildServer({ embed });
    let cookie = "";
    try {
      const noCookie = await post(app, "/api/embed/token?refresh=1");
      assert.equal(noCookie.statusCode, 403);
      assert.equal(noCookie.headers["set-cookie"], undefined);
      assert.deepEqual(noCookie.json(), {
        error: "Voter session required to refresh embed token",
      });
      const forgedSession = await post(
        app,
        "/api/polls/park-upgrade/sessions",
        { cookie: "poll_voter_id=forged-id" },
      );
      assert.equal(forgedSession.statusCode, 201);
      const forgedRefresh = await post(app, "/api/embed/token?refresh=1", {
        origin,
        cookie: "poll_voter_id=forged-id",
      });
      assert.equal(forgedRefresh.statusCode, 403);
      assert.match(
        String(forgedRefresh.headers["set-cookie"]),
        /poll_voter_id=;.*Max-Age=0/,
      );
      assert.equal(tokenMints, 2);

      const first = await post(app, "/api/embed/token");
      assert.equal(first.statusCode, 200);
      cookie = String(first.headers["set-cookie"]).split(";")[0] ?? "";
      assert.equal(tok(first), "tok_ref_3");

      const cached = await post(app, "/api/embed/token", { origin, cookie });
      assert.equal(cached.statusCode, 200);
      assert.equal(tok(cached), "tok_ref_3");

      const r1 = await post(app, "/api/embed/token?refresh=1", {
        origin,
        cookie,
      });
      assert.equal(r1.statusCode, 200);
      assert.equal(tok(r1), "tok_ref_4");

      const rTrue = await post(app, "/api/embed/token?refresh=true", {
        origin,
        cookie,
      });
      assert.equal(rTrue.statusCode, 200);
      assert.equal(tok(rTrue), "tok_ref_5");

      const cached2 = await post(app, "/api/embed/token", { origin, cookie });
      assert.equal(cached2.statusCode, 200);
      assert.equal(tok(cached2), "tok_ref_5");
      assert.equal(childCreates, 2);
      assert.equal(tokenMints, 5);

      // 3 more force-refreshes across both allowed origins share the 5-per-window voter budget; the 6th returns 429 without minting.
      for (const o of [
        origin,
        "http://localhost:5174",
        "http://localhost:5174",
      ]) {
        const extra = await post(app, "/api/embed/token?refresh=1", {
          origin: o,
          cookie,
        });
        assert.equal(extra.statusCode, 200);
      }
      const limited = await post(app, "/api/embed/token?refresh=1", {
        origin: "http://localhost:5174",
        cookie,
      });
      assert.equal(limited.statusCode, 429);
      assert.deepEqual(limited.json(), {
        error: "Too many embed token refresh requests",
      });
      assert.equal(tokenMints, 8);
    } finally {
      await app.close();
    }

    // Restart recovery: stale cookie from instance 1 is cleared on 403, plain POST re-issues, next refresh=1 succeeds.
    const app2 = buildServer({ embed });
    try {
      const stale = await post(app2, "/api/embed/token?refresh=1", {
        origin,
        cookie,
      });
      assert.equal(stale.statusCode, 403);
      assert.match(
        String(stale.headers["set-cookie"]),
        /poll_voter_id=;.*Max-Age=0/,
      );
      const reissued = await post(app2, "/api/embed/token");
      assert.equal(reissued.statusCode, 200);
      const cookie2 =
        String(reissued.headers["set-cookie"]).split(";")[0] ?? "";
      assert.notEqual(cookie2, cookie);
      const afterRestart = await post(app2, "/api/embed/token?refresh=1", {
        origin,
        cookie: cookie2,
      });
      assert.equal(afterRestart.statusCode, 200);
    } finally {
      await app2.close();
    }
  });

  it("handles concurrent forceRefresh mints without letting a superseded mint overwrite or evict the replacement", async () => {
    const deferreds: Array<(token: string) => void> = [];
    let tokenMints = 0;

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/v1/children")) {
        return new Response(JSON.stringify({ id: "child_concurrent" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/v1/auth/embed-token")) {
        tokenMints += 1;
        return new Promise<Response>((resolve) => {
          deferreds.push((token: string) => {
            resolve(
              new Response(
                JSON.stringify({
                  embed_token: token,
                  expires_at: new Date(Date.now() + 3_600_000).toISOString(),
                }),
                {
                  status: 200,
                  headers: { "Content-Type": "application/json" },
                },
              ),
            );
          });
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const embed = new LlLambEmbedService({
      apiKey: "server-secret",
      baseUrl: "https://ll.lambapi.com",
      appOrigin: "https://ll-lamb.com",
      childAllowance: 1.0,
    });
    const flush = () => new Promise<void>((r) => setImmediate(r));

    // Case 1: superseded first mint settles BEFORE the forceRefresh replacement settles.
    const origin = "http://127.0.0.1:5174";
    const beforePlain1 = embed.mintBridgeToken({
      voterId: "v-race-before",
      allowedOrigin: origin,
    });
    const beforeRefresh = embed.mintBridgeToken({
      voterId: "v-race-before",
      allowedOrigin: origin,
      forceRefresh: true,
    });
    const beforeRefreshCoalesced = embed.mintBridgeToken({
      voterId: "v-race-before",
      allowedOrigin: origin,
      forceRefresh: true,
    });
    const beforeJoiner = embed.mintBridgeToken({
      voterId: "v-race-before",
      allowedOrigin: origin,
    });
    await flush();
    assert.equal(tokenMints, 2);
    assert.equal(deferreds.length, 2);

    // Resolve superseded first mint before replacement settles.
    deferreds[0]!("tok_stale_before");
    assert.equal((await beforePlain1).embedToken, "tok_stale_before");

    // Another plain caller must still join the in-flight replacement (not trigger a 3rd mint or read stale cache).
    const beforeJoiner2 = embed.mintBridgeToken({
      voterId: "v-race-before",
      allowedOrigin: origin,
    });
    await flush();
    assert.equal(tokenMints, 2);

    deferreds[1]!("tok_fresh_before");
    const [rRefresh1, rRefreshCoalesced, rJoin1, rJoin2] = await Promise.all([
      beforeRefresh,
      beforeRefreshCoalesced,
      beforeJoiner,
      beforeJoiner2,
    ]);
    assert.equal(rRefresh1.embedToken, "tok_fresh_before");
    assert.equal(rRefreshCoalesced.embedToken, "tok_fresh_before");
    assert.equal(rJoin1.embedToken, "tok_fresh_before");
    assert.equal(rJoin2.embedToken, "tok_fresh_before");

    const cachedBefore = await embed.mintBridgeToken({
      voterId: "v-race-before",
      allowedOrigin: origin,
    });
    assert.equal(cachedBefore.embedToken, "tok_fresh_before");
    assert.equal(tokenMints, 2);

    // Case 2: superseded first mint settles AFTER the forceRefresh replacement settles.
    const afterPlain1 = embed.mintBridgeToken({
      voterId: "v-race-after",
      allowedOrigin: origin,
    });
    const afterRefresh = embed.mintBridgeToken({
      voterId: "v-race-after",
      allowedOrigin: origin,
      forceRefresh: true,
    });
    const afterJoiner = embed.mintBridgeToken({
      voterId: "v-race-after",
      allowedOrigin: origin,
    });
    await flush();
    assert.equal(tokenMints, 4);
    assert.equal(deferreds.length, 4);

    // Resolve replacement first, then resolve the superseded first mint afterwards.
    deferreds[3]!("tok_fresh_after");
    const [rRefresh2, rJoinAfter] = await Promise.all([
      afterRefresh,
      afterJoiner,
    ]);
    assert.equal(rRefresh2.embedToken, "tok_fresh_after");
    assert.equal(rJoinAfter.embedToken, "tok_fresh_after");

    deferreds[2]!("tok_stale_after");
    assert.equal((await afterPlain1).embedToken, "tok_stale_after");

    // Cache must still serve the replacement token without re-minting.
    const cachedAfter = await embed.mintBridgeToken({
      voterId: "v-race-after",
      allowedOrigin: origin,
    });
    assert.equal(cachedAfter.embedToken, "tok_fresh_after");
    assert.equal(tokenMints, 4);
  });

  it("returns 502 on upstream embed error and proxies /api/media/:fileId with nosniff + sandbox CSP", async () => {
    globalThis.fetch = (async () =>
      new Response("down", { status: 503 })) as typeof fetch;
    const failingEmbed = new LlLambEmbedService({
      apiKey: "server-secret",
      baseUrl: "https://ll.lambapi.com",
      appOrigin: "https://ll-lamb.com",
      childAllowance: 1,
    });
    const app = buildServer({ embed: failingEmbed });
    const prevKey = process.env.ON_STEP_API_KEY;
    try {
      const failRes = await app.inject({
        method: "POST",
        url: "/api/embed/token",
        headers: { origin: "http://127.0.0.1:5174" },
      });
      assert.equal(failRes.statusCode, 502);

      delete process.env.ON_STEP_API_KEY;
      const unconfigured = await app.inject({
        method: "GET",
        url: "/api/media/file_1",
      });
      assert.equal(unconfigured.statusCode, 404);

      process.env.ON_STEP_API_KEY = "secret-key";
      const badId = await app.inject({
        method: "GET",
        url: "/api/media/bad%20id!",
      });
      assert.equal(badId.statusCode, 400);

      globalThis.fetch = (async () =>
        new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        })) as typeof fetch;
      const okMedia = await app.inject({
        method: "GET",
        url: "/api/media/file_png_1",
      });
      assert.equal(okMedia.statusCode, 200);
      assert.equal(okMedia.headers["content-type"], "image/png");
      assert.equal(okMedia.headers["x-content-type-options"], "nosniff");
      assert.equal(
        okMedia.headers["content-security-policy"],
        "default-src 'none'; sandbox",
      );
      assert.equal(okMedia.headers["x-api-key"], undefined);

      // Select error coverage (400 unknown option, 403 wrong voter, 404 unknown session).
      const missingSel = await app.inject({
        method: "POST",
        url: "/api/sessions/nope/select",
        payload: { optionId: "lighting" },
      });
      assert.equal(missingSel.statusCode, 404);

      const created = await app.inject({
        method: "POST",
        url: "/api/polls/park-upgrade/sessions",
      });
      const cookie = String(created.headers["set-cookie"]).split(";")[0] ?? "";
      const { session } = created.json() as { session: { id: string } };

      const wrongVoter = await app.inject({
        method: "POST",
        url: `/api/sessions/${session.id}/select`,
        headers: { cookie: "poll_voter_id=other" },
        payload: { optionId: "lighting" },
      });
      assert.equal(wrongVoter.statusCode, 403);

      const badOpt = await app.inject({
        method: "POST",
        url: `/api/sessions/${session.id}/select`,
        headers: { cookie },
        payload: { optionId: "does-not-exist" },
      });
      assert.equal(badOpt.statusCode, 400);
    } finally {
      if (prevKey === undefined) delete process.env.ON_STEP_API_KEY;
      else process.env.ON_STEP_API_KEY = prevKey;
      await app.close();
    }
  });
});
