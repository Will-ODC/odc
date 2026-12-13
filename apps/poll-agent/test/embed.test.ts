import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  buildServer,
  createDefaultEmbedService,
  InMemoryPollStore,
  LlLambEmbedService,
} from "../src/index.js";

const originalFetch = globalThis.fetch;
const cookiesOf = (h: string | string[] | undefined) =>
  (Array.isArray(h) ? h : h ? [h] : []).map((c) => c.split(";")[0] ?? "");
const jsonRes = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
const makeTestEmbed = () =>
  new LlLambEmbedService({
    apiKey: "server-secret",
    baseUrl: "https://ll.lambapi.com",
    appOrigin: "https://ll-lamb.com",
    childAllowance: 1.0,
  });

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
      for (const c of [
        "",
        "poll_embed_session=",
        "poll_voter_id=f; poll_embed_session=f.s",
      ]) {
        const r = await app.inject({
          method: "POST",
          url: "/api/embed/token?refresh=1",
          ...(c ? { headers: { cookie: c } } : {}),
        });
        assert.equal(r.statusCode, 403);
        assert.equal(r.headers["set-cookie"], undefined);
      }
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
      const cookie = cookiesOf(first.headers["set-cookie"]).join("; ");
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
    let failMint = false;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/v1/children"))
        return jsonRes({ id: `child_${++childCreates}` });
      if (url.endsWith("/api/v1/auth/embed-token")) {
        if (failMint) return new Response("down", { status: 503 });
        return jsonRes({
          embed_token: `tok_ref_${++tokenMints}`,
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const embed = makeTestEmbed();
    const origin = "http://127.0.0.1:5174";
    const tokUrl = "/api/embed/token";
    const refUrl = "/api/embed/token?refresh=1";
    const mintUnit = (forceRefresh = false) =>
      embed.mintBridgeToken({
        voterId: "v-unit",
        allowedOrigin: origin,
        forceRefresh,
      });

    // Unit level: forceRefresh bypasses and replaces the cached token while normal calls still hit cache.
    for (const [f, exp] of [
      [false, "tok_ref_1"],
      [false, "tok_ref_1"],
      [true, "tok_ref_2"],
      [false, "tok_ref_2"],
    ] as const) {
      assert.equal((await mintUnit(f)).embedToken, exp);
    }
    assert.equal(tokenMints, 2);
    childCreates = 0;

    const post = (
      s: ReturnType<typeof buildServer>,
      url: string,
      headers: Record<string, string> = { origin },
    ) => s.inject({ method: "POST", url, headers });
    const tok = (r: Awaited<ReturnType<typeof post>>) =>
      (r.json() as { embedToken: string }).embedToken;
    const store = new InMemoryPollStore();
    const secret = "shared-embed-secret";
    const app = buildServer({ embed, store, cookieSecret: secret });
    let embedCookie = "";
    let voterCookie = "";
    let sessionId = "";
    try {
      const badOrigin = await post(app, refUrl, {
        origin: "https://evil.example",
        cookie: "poll_voter_id=forged-id",
      });
      assert.equal(badOrigin.statusCode, 403);
      assert.equal(badOrigin.headers["set-cookie"], undefined);
      assert.equal(badOrigin.json().error, "Origin not allowed for embed");

      for (const bad of [
        "",
        "poll_embed_session=",
        "poll_voter_id=forged-id",
        "poll_voter_id=forged-id; poll_embed_session=forged.sig",
      ]) {
        const denied = await post(
          app,
          refUrl,
          bad ? { origin, cookie: bad } : { origin },
        );
        assert.equal(denied.statusCode, 403);
        assert.equal(denied.headers["set-cookie"], undefined);
      }
      assert.equal(tokenMints, 2);

      const pollSess = await post(app, "/api/polls/park-upgrade/sessions", {});
      assert.equal(pollSess.statusCode, 201);
      voterCookie = cookiesOf(pollSess.headers["set-cookie"])[0] ?? "";
      assert.ok(voterCookie.startsWith("poll_voter_id="));
      sessionId = (pollSess.json() as { session: { id: string } }).session.id;

      // Failed first mint after child creation still sets poll_embed_session; retry reuses the same child.
      failMint = true;
      const failFirst = await post(app, tokUrl, {
        origin,
        cookie: voterCookie,
      });
      assert.equal(failFirst.statusCode, 502);
      const firstCookies = cookiesOf(failFirst.headers["set-cookie"]);
      assert.equal(firstCookies.length, 1);
      embedCookie = firstCookies[0] ?? "";
      assert.ok(embedCookie.startsWith("poll_embed_session="));
      failMint = false;
      const cookie = `${voterCookie}; ${embedCookie}`;

      for (const [url, expected] of [
        [tokUrl, "tok_ref_3"],
        [tokUrl, "tok_ref_3"],
        [refUrl, "tok_ref_4"],
        [`${tokUrl}?refresh=true`, "tok_ref_5"],
        [tokUrl, "tok_ref_5"],
      ] as const) {
        const res = await post(app, url, { origin, cookie });
        assert.equal(res.statusCode, 200);
        assert.equal(res.headers["set-cookie"], undefined);
        assert.equal(tok(res), expected);
      }
      assert.equal(childCreates, 1);
      assert.equal(tokenMints, 5);

      // 3 more force-refreshes across both origins hit the 5-per-window budget; 6th returns 429.
      const alt = "http://localhost:5174";
      for (const o of [origin, alt, alt]) {
        assert.equal(
          (await post(app, refUrl, { origin: o, cookie })).statusCode,
          200,
        );
      }
      const lim = await post(app, refUrl, { origin: alt, cookie });
      assert.equal(lim.statusCode, 429);
      assert.equal(lim.json().error, "Too many embed token refresh requests");
      assert.equal(tokenMints, 8);
    } finally {
      await app.close();
    }

    const both = `${voterCookie}; ${embedCookie}`;
    const prevKey = process.env.ON_STEP_API_KEY;
    const prevSec = process.env.POLL_AGENT_COOKIE_SECRET;
    const extraApps: Array<ReturnType<typeof buildServer>> = [];
    const mk = (cookieSecret?: string) => {
      const s = buildServer({
        embed: makeTestEmbed(),
        store,
        ...(cookieSecret ? { cookieSecret } : {}),
      });
      extraApps.push(s);
      return s;
    };
    const ref = (s: ReturnType<typeof buildServer>, cookie: string) =>
      post(s, refUrl, { origin, cookie });
    const mintCookie = async (s: ReturnType<typeof buildServer>) =>
      cookiesOf((await post(s, tokUrl)).headers["set-cookie"])[0] ?? "";
    try {
      const [appSame, appRot] = [mk(secret), mk("rotated-secret")];
      assert.equal((await ref(appSame, both)).statusCode, 200);

      // Rotated secret: ?refresh=1 -> 403; plain POST recovers with fresh poll_embed_session; poll_voter_id + ballot intact.
      const stale = await ref(appRot, both);
      assert.equal(stale.statusCode, 403);
      assert.equal(stale.headers["set-cookie"], undefined);

      const rec = await post(appRot, tokUrl, { origin, cookie: both });
      assert.equal(rec.statusCode, 200);
      const newC = cookiesOf(rec.headers["set-cookie"]);
      assert.equal(newC.length, 1);
      assert.ok(newC[0]?.startsWith("poll_embed_session="));
      assert.notEqual(newC[0], embedCookie);
      const afterRec = await ref(appRot, `${voterCookie}; ${newC[0]}`);
      assert.equal(afterRec.statusCode, 200);
      const ballot = await appRot.inject({
        method: "POST",
        url: `/api/sessions/${sessionId}/ballot`,
        headers: { cookie: voterCookie },
        payload: { pairs: [{ optionId: "lighting", value: 1 }] },
      });
      assert.equal(ballot.statusCode, 200);

      // Default env signing paths: ON_STEP_API_KEY alone, and POLL_AGENT_COOKIE_SECRET across key rotation.
      delete process.env.POLL_AGENT_COOKIE_SECRET;
      process.env.ON_STEP_API_KEY = "env-key-1";
      const [e1, e2] = [mk(), mk()];
      assert.equal((await ref(e2, await mintCookie(e1))).statusCode, 200);
      process.env.POLL_AGENT_COOKIE_SECRET = "explicit-env-secret";
      const s1 = mk();
      process.env.ON_STEP_API_KEY = "env-key-rotated";
      const s2 = mk();
      assert.equal((await ref(s2, await mintCookie(s1))).statusCode, 200);
    } finally {
      await Promise.all(extraApps.map((s) => s.close()));
      if (prevKey === undefined) delete process.env.ON_STEP_API_KEY;
      else process.env.ON_STEP_API_KEY = prevKey;
      if (prevSec === undefined) delete process.env.POLL_AGENT_COOKIE_SECRET;
      else process.env.POLL_AGENT_COOKIE_SECRET = prevSec;
    }
  });

  it("handles concurrent forceRefresh mints without letting a superseded mint overwrite or evict the replacement", async () => {
    const deferreds: Array<(token: string) => void> = [];
    let tokenMints = 0;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/v1/children")) return jsonRes({ id: "child_c" });
      if (url.endsWith("/api/v1/auth/embed-token")) {
        tokenMints += 1;
        return new Promise<Response>((resolve) => {
          deferreds.push((token) =>
            resolve(
              jsonRes({
                embed_token: token,
                expires_at: new Date(Date.now() + 3_600_000).toISOString(),
              }),
            ),
          );
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const embed = makeTestEmbed();
    const mint = (voterId: string, forceRefresh = false) =>
      embed.mintBridgeToken({
        voterId,
        allowedOrigin: "http://127.0.0.1:5174",
        forceRefresh,
      });
    const flush = () => new Promise<void>((r) => setImmediate(r));

    // Case 1: superseded first mint settles BEFORE the forceRefresh replacement settles.
    const [p1, r1, r2, j1] = [
      mint("v-b"),
      mint("v-b", true),
      mint("v-b", true),
      mint("v-b"),
    ];
    await flush();
    assert.equal(tokenMints, 2);
    assert.equal(deferreds.length, 2);

    deferreds[0]!("tok_stale_before");
    assert.equal((await p1).embedToken, "tok_stale_before");

    // Another plain caller still joins the in-flight replacement (not a 3rd mint or stale cache).
    const j2 = mint("v-b");
    await flush();
    assert.equal(tokenMints, 2);

    deferreds[1]!("tok_fresh_before");
    for (const r of await Promise.all([r1, r2, j1, j2])) {
      assert.equal(r.embedToken, "tok_fresh_before");
    }
    assert.equal((await mint("v-b")).embedToken, "tok_fresh_before");
    assert.equal(tokenMints, 2);

    // Case 2: superseded first mint settles AFTER the forceRefresh replacement settles.
    const [a1, ar, aj] = [mint("v-a"), mint("v-a", true), mint("v-a")];
    await flush();
    assert.equal(tokenMints, 4);
    assert.equal(deferreds.length, 4);

    deferreds[3]!("tok_fresh_after");
    for (const r of await Promise.all([ar, aj])) {
      assert.equal(r.embedToken, "tok_fresh_after");
    }
    deferreds[2]!("tok_stale_after");
    assert.equal((await a1).embedToken, "tok_stale_after");
    assert.equal((await mint("v-a")).embedToken, "tok_fresh_after");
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
