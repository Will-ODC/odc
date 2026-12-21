import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import type { FastifyRequest } from "fastify";
import { validateReturnTo } from "../src/auth-routes.js";
import { createCookieCallerIdentityResolver } from "../src/http-auth.js";
import {
  callbackPath,
  createPulseCookies,
  createPulseSessionCallerIdentityResolver,
  resolveAuthConfig,
} from "../src/pulse-session.js";
import { InMemoryPollStore, MockLlmAdapter } from "../src/index.js";
import { buildServer } from "../src/server.js";

const origin = "https://poll.example";
const settings = {
  POLL_AGENT_SESSION_SECRET: "session-key",
  PULSE_WEB_ORIGIN: "https://pulse.example",
  PULSE_API_ORIGIN: "http://pulse.internal",
  PULSE_CONNECT_POLL_AGENT_SECRET: "redeem-key",
  POLL_AGENT_CALLBACK_URL: origin + callbackPath,
};
const production = {
  NODE_ENV: "production",
  POLL_AGENT_AUTH_MODE: "pulse",
  ...settings,
};
const auth = resolveAuthConfig(production)!;
const accountRef = "a".repeat(43);
const startUrl = "/api/auth/pulse/start";
const signOut = "/api/auth/sign-out";
const me = "/api/auth/me";
const connectName = "__Host-poll_agent_connect";
const sessionName = "__Host-poll_agent_session";
const code = "c".repeat(43);

it("requires an explicit production mode and independent session key", () => {
  assert.equal(resolveAuthConfig({}), null);
  assert.equal(
    resolveAuthConfig({ ...production, POLL_AGENT_AUTH_MODE: "anonymous" }),
    null,
  );
  for (const mode of ["", "typo", undefined]) {
    assert.throws(
      () => resolveAuthConfig({ ...production, POLL_AGENT_AUTH_MODE: mode }),
      /POLL_AGENT_AUTH_MODE/,
    );
  }
  assert.throws(
    () =>
      resolveAuthConfig({
        ...production,
        POLL_AGENT_COOKIE_SECRET: auth.secret,
      }),
    /POLL_AGENT_SESSION_SECRET/,
  );
  assert.throws(
    () =>
      resolveAuthConfig({
        ...production,
        POLL_AGENT_CALLBACK_URL: "http://localhost" + callbackPath,
      }),
    /CALLBACK/,
  );
  assert.throws(
    () =>
      resolveAuthConfig({
        ...production,
        PULSE_WEB_ORIGIN: "https://pulse.example/path",
      }),
    /WEB_ORIGIN/,
  );
});
for (const key of Object.keys(settings)) {
  it("refuses production startup without " + key, () => {
    assert.throws(
      () =>
        resolveAuthConfig({
          ...production,
          [key]: "  ",
          ON_STEP_API_KEY: "unused",
          POLL_AGENT_COOKIE_SECRET: "embed",
        }),
      new RegExp(key),
    );
  });
}

it("accepts only bounded local paths", () => {
  for (const path of [
    "//evil",
    "/\\evil",
    "/\t/evil",
    "/\u007f",
    "/\u0000",
    "https://evil",
    "a",
    "/" + "a".repeat(512),
    null,
    42,
    {},
  ]) {
    assert.equal(validateReturnTo(path), "/");
  }
  const limit = "/" + "a".repeat(511);
  assert.equal(validateReturnTo(limit), limit);
});

it("requires an unexpired signed session even with a legacy cookie, forged prefix or test header", () => {
  let time = 1000;
  const cookies = createPulseCookies(
    { secret: "local", secure: false },
    () => time,
  );
  const resolver = createPulseSessionCallerIdentityResolver(cookies);
  const session = cookies.issueSession(accountRef).split(";")[0]!;
  assert.match(session, /^poll_agent_session=/);
  const payload = session.split("=")[1]!.split(".")[0]!;
  assert.deepEqual(JSON.parse(Buffer.from(payload, "base64url").toString()), {
    accountRef,
    iat: time,
    exp: time + 14 * 86400000,
  });
  const request = (cookie: string) =>
    ({
      headers: { cookie, "x-voter-id": "override" },
    }) as unknown as FastifyRequest;
  const req = request(session);
  assert.equal(resolver.readVoterId(req), "pulse:" + accountRef);
  assert.equal(resolver.requireVoterId(req), "pulse:" + accountRef);
  assert.equal(
    createPulseSessionCallerIdentityResolver(cookies, true).requireVoterId(req),
    "override",
  );
  const anonymous = createCookieCallerIdentityResolver();
  assert.equal(
    anonymous.requireVoterId(request("poll_voter_id=legacy")),
    "legacy",
  );
  assert.equal(
    anonymous.requireVoterId(request("poll_voter_id=pulse%3A" + accountRef)),
    undefined,
  );
  for (const raw of [
    "",
    "poll_voter_id=legacy",
    session + "a",
    session.replace(/=./, "=Z"),
    cookies.connect
      .set({ state: "x", returnTo: "/" })
      .replace("_connect", "_session"),
  ]) {
    assert.equal(resolver.requireVoterId(request(raw)), undefined);
  }
  time += 14 * 86400000;
  assert.equal(resolver.requireVoterId(req), undefined);
  assert.equal(resolver.readVoterId(req), undefined);
});

function fixture(
  t: TestContext,
  fetcher: typeof fetch = async () => Response.json({ accountRef }),
) {
  let time = 1_000_000;
  const calls: Parameters<typeof fetch>[] = [];
  const app = buildServer({
    auth,
    now: () => time,
    pulseFetch: async (...args) => {
      calls.push(args);
      return fetcher(...args);
    },
  });
  t.after(() => app.close());
  async function start(returnTo: unknown = "/poll?a=1#vote") {
    const result = await app.inject({
      method: "POST",
      url: startUrl,
      headers: { origin },
      payload: { returnTo },
    });
    assert.equal(result.statusCode, 200);
    const { url } = result.json<{ url: string }>();
    const state = new URL(url).searchParams.get("state")!;
    assert.match(state, /^[\w-]{43}$/);
    assert.equal(url, auth.webOrigin + "/connect/poll-agent?state=" + state);
    const cookie = result.cookies[0]!;
    assert.equal(cookie.name, connectName);
    assert.equal(cookie.maxAge, 600);
    assert.equal(cookie.secure, true);
    assert.equal(cookie.httpOnly, true);
    assert.equal(cookie.sameSite, "Lax");
    assert.equal(cookie.path, "/");
    return { state, cookie: connectName + "=" + cookie.value };
  }
  async function callback(
    { state, cookie }: { state: string; cookie: string },
    sentCode = code,
  ) {
    const result = await app.inject({
      url: callbackPath,
      query: { code: sentCode, state },
      headers: { cookie },
    });
    assert.equal(result.statusCode, 303);
    assert.equal(result.cookies[0]?.name, connectName);
    assert.equal(result.cookies[0]?.maxAge, 0);
    return result;
  }
  return {
    app,
    start,
    callback,
    calls,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

it("redeems server-side, redirects, reports only sign-in status and clears the session", async (t) => {
  const { app, start, callback, calls, advance } = fixture(t);
  const pending = await start();
  const result = await callback(pending);
  assert.equal(result.headers.location, "/poll?a=1#vote");
  assert.equal(result.headers["referrer-policy"], "no-referrer");
  assert.equal(calls.length, 1);
  const [url, options] = calls[0]!;
  assert.equal(url, "http://pulse.internal/api/connect/redeem");
  assert.equal(options?.method, "POST");
  assert.equal(options?.redirect, "error");
  assert.deepEqual(options?.headers, {
    Authorization: "Bearer redeem-key",
    "Content-Type": "application/json",
  });
  assert.deepEqual(JSON.parse(String(options?.body)), {
    code,
    state: pending.state,
  });
  const session = result.cookies[1]!;
  assert.equal(session.name, sessionName);
  assert.equal(session.maxAge, 14 * 86400);
  for (const cookie of result.cookies) {
    assert.equal(cookie.secure, true);
    assert.equal(cookie.httpOnly, true);
    assert.equal(cookie.sameSite, "Lax");
    assert.equal(cookie.path, "/");
    assert.equal(cookie.domain, undefined);
  }
  const cookie = sessionName + "=" + session.value;
  async function check(raw: string, signedIn: boolean) {
    const res = await app.inject({ url: me, headers: { cookie: raw } });
    assert.equal(res.headers["cache-control"], "no-store");
    assert.deepEqual(res.json(), { signedIn });
  }
  await check(cookie, true);
  await check(cookie + "x", false);
  await check("poll_voter_id=pulse%3A" + accountRef, false);
  const out = await app.inject({
    method: "POST",
    url: signOut,
    headers: { origin, cookie },
  });
  assert.equal(out.statusCode, 204);
  assert.equal(out.cookies[0]?.name, sessionName);
  assert.equal(out.cookies[0]?.maxAge, 0);
  await check(sessionName + "=" + out.cookies[0]?.value, false);
  advance(14 * 86400000);
  await check(cookie, false);
});

const pollId = "park-upgrade";
const pollPath = "/api/polls/" + pollId;
const voterId = "pulse:" + accountRef;
const legacy = "poll_voter_id=legacy";
function signedCookie(ref = accountRef) {
  return (
    createPulseCookies(auth).issueSession(ref).split(";")[0]! + "; " + legacy
  );
}

function writeFixture(t: TestContext) {
  const store = new InMemoryPollStore();
  const app = buildServer({
    auth,
    store,
    llm: new MockLlmAdapter(),
    embed: {
      async mintBridgeToken() {
        return {
          embedToken: "token",
          appOrigin: origin,
          expiresAt: "later",
          mode: "bridge",
        };
      },
    },
  });
  t.after(() => app.close());
  function post(url: string, payload: object, cookie = "") {
    return app.inject({ method: "POST", url, payload, headers: { cookie } });
  }
  return { app, store, post };
}

it("stops accepting a callback session at expiry even with a legacy cookie", async (t) => {
  const { app, start, callback, advance } = fixture(t);
  const signed = (await callback(await start())).cookies[1]!;
  const headers = { cookie: sessionName + "=" + signed.value + "; " + legacy };
  const create = () =>
    app.inject({ method: "POST", url: pollPath + "/sessions", headers });
  assert.equal((await create()).statusCode, 201);
  advance(14 * 86400000);
  const expired = await create();
  assert.equal(expired.statusCode, 401);
  assert.deepEqual(expired.json(), { error: "sign_in_required" });
  assert.equal(expired.headers["set-cookie"], undefined);
});

it("requires sign-in on every write before session lookup or validation", async (t) => {
  const { post } = writeFixture(t);
  for (const url of [
    pollPath + "/sessions",
    pollPath + "/options",
    pollPath + "/comments",
    pollPath + "/comments/c-park-1/endorse",
    ...["messages", "select", "confirm", "ballot"].map(
      (action) => "/api/sessions/missing/" + action,
    ),
  ]) {
    for (const cookie of ["", legacy, sessionName + "=invalid; " + legacy]) {
      const r = await post(url, {}, cookie);
      assert.equal(r.statusCode, 401, url);
      assert.deepEqual(r.json(), { error: "sign_in_required" });
      assert.equal(r.headers["set-cookie"], undefined);
    }
  }
});

it("uses the signed-in owner for session writes and ballot replacement", async (t) => {
  const { app, store, post } = writeFixture(t);
  const cookie = signedCookie();
  const other = signedCookie("b".repeat(43));
  const created = await post(pollPath + "/sessions", {}, cookie);
  assert.equal(created.statusCode, 201);
  assert.equal(created.headers["set-cookie"], undefined);
  const id = created.json<{ session: { id: string } }>().session.id;
  assert.equal(store.getSession(id)?.voterId, voterId);
  const url = "/api/sessions/" + id;
  for (const denied of [other, legacy, "poll_voter_id=pulse%3A" + accountRef]) {
    assert.equal(
      (await app.inject({ url, headers: { cookie: denied } })).statusCode,
      403,
    );
  }
  assert.equal(
    (await app.inject({ url, headers: { cookie } })).statusCode,
    200,
  );
  const pairs = [{ optionId: "playground", value: 1 }];
  for (const [action, body] of [
    ["messages", { content: "Better lighting" }],
    ["select", { optionId: "lighting" }],
    ["confirm", { action: "confirm" }],
    ["ballot", { pairs }],
  ] as const) {
    const path = url + "/" + action;
    assert.equal((await post(path, body, other)).statusCode, 403);
    assert.equal((await post(path, body, cookie)).statusCode, 200, action);
    if (action === "confirm")
      assert.deepEqual(store.getVoterBallot(pollId, voterId), [
        { optionId: "lighting", value: 1 },
      ]);
  }
  assert.deepEqual(store.getVoterBallot(pollId, voterId), pairs);
  assert.equal(store.getVoterBallot(pollId, "legacy"), null);
  assert.equal(
    (await post(pollPath + "/options", { label: "New benches" }, cookie))
      .statusCode,
    201,
  );
});

it("attributes comments and endorsements without exposing the voter", async (t) => {
  const { store, post, app } = writeFixture(t);
  const add = t.mock.method(store, "addComment");
  const url = pollPath + "/comments";
  const cookie = signedCookie();
  const posted = await post(
    url,
    { content: "Please add benches.", anonymous: true },
    cookie,
  );
  assert.equal(posted.statusCode, 201);
  assert.equal(add.mock.calls[0]?.arguments[1].voterId, voterId);
  const id = posted.json<{ comment: { id: string } }>().comment.id;
  const endorsed = await post(url + "/" + id + "/endorse", {}, cookie);
  assert.equal(endorsed.statusCode, 200);
  assert.deepEqual(store.getEndorsedCommentIds(pollId, voterId), [id]);
  const listed = await app.inject({ url, headers: { cookie } });
  assert.deepEqual(listed.json().endorsedCommentIds, [id]);
  for (const r of [posted, endorsed, listed])
    assert.ok(!r.body.includes(accountRef));
});

it("keeps public reads anonymous even with a legacy ballot and allows embed chat", async (t) => {
  const { app, store, post } = writeFixture(t);
  const session = store.createSession(pollId, "legacy")!;
  store.recordVote(session.id, "lighting");
  store.endorseComment(pollId, "c-park-1", "legacy");
  store.createPoll({
    ...store.getPoll(pollId)!,
    id: "created",
    createdBy: voterId,
  });
  for (const url of [
    "/api/polls",
    ...["results", "cards", "comments", "my-vote"].map(
      (path) => pollPath + "/" + path,
    ),
  ]) {
    const r = await app.inject({ url, headers: { cookie: legacy } });
    assert.equal(r.statusCode, 200);
    assert.equal(r.headers["set-cookie"], undefined);
    assert.ok(!r.body.includes(accountRef));
    if (url.endsWith("my-vote")) assert.equal(r.json().ballot, null);
    if (url.endsWith("comments"))
      assert.deepEqual(r.json().endorsedCommentIds, []);
    if (url.endsWith("results")) assert.equal(r.json().results.totalVotes, 1);
  }
  const embed = await post("/api/embed/token", {});
  assert.equal(embed.statusCode, 200);
  assert.equal(embed.json().embedToken, "token");
  assert.deepEqual(
    embed.cookies.map((c) => c.name),
    ["poll_embed_session"],
  );
});

it("gates only MCP add_option and keeps creator IDs out of read tools", async (t) => {
  const { post, store } = writeFixture(t);
  store.createPoll({
    ...store.getPoll(pollId)!,
    id: "created",
    createdBy: voterId,
  });
  const call = (name: string, args: object, cookie = legacy) =>
    post(
      "/api/mcp",
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      },
      cookie,
    );
  for (const name of [
    "list_polls",
    "get_poll",
    "get_results",
    "get_comments",
  ]) {
    const r = await call(
      name,
      name === "list_polls" ? {} : { pollId: "created" },
    );
    assert.equal(r.statusCode, 200);
    assert.ok(r.json().result.structuredContent);
    assert.equal(r.json().result.isError, undefined);
    assert.ok(!r.body.includes(accountRef));
  }
  const args = { pollId, label: "More trees" };
  const denied = await call("add_option", args);
  assert.equal(denied.statusCode, 401);
  assert.deepEqual(denied.json(), { error: "sign_in_required" });
  const added = await call("add_option", args, signedCookie());
  assert.equal(added.statusCode, 200);
  assert.equal(added.json().result.structuredContent.created, true);
});

it("never redirects off-site, including after normalization", async (t) => {
  const { start, callback } = fixture(t);
  for (const path of [
    "//evil",
    "/\\evil",
    "/a/..//evil",
    "/\n/evil",
    "/" + "x".repeat(512),
  ]) {
    assert.equal((await callback(await start(path))).headers.location, "/");
  }
});

it("clears missing, tampered, mismatched or expired state without contacting Pulse", async (t) => {
  const { start, callback, calls, advance } = fixture(t);
  const pending = await start();
  const other = await start();
  assert.notEqual(other.state, pending.state);
  for (const input of [
    { ...pending, cookie: "" },
    { ...pending, cookie: pending.cookie + "x" },
    { ...pending, state: other.state },
    { ...pending, state: "x" },
  ]) {
    assert.equal((await callback(input)).headers.location, "/?signIn=failed");
  }
  assert.equal(
    (await callback(pending, "")).headers.location,
    "/?signIn=failed",
  );
  advance(600000);
  assert.equal((await callback(pending)).headers.location, "/?signIn=failed");
  assert.equal(calls.length, 0);
});

for (const status of [201, 400, 500, 200]) {
  it(
    "fails closed on " +
      status +
      " with " +
      (status === 200 ? "invalid accountRef" : "non-success status"),
    async (t) => {
      const { start, callback } = fixture(t, async () =>
        Response.json(
          { accountRef: status === 200 ? "invalid" : accountRef },
          { status },
        ),
      );
      const result = await callback(await start());
      assert.equal(result.headers.location, "/?signIn=failed");
      assert.equal(result.cookies.length, 1);
    },
  );
}

it("handles a five-second redeem timeout without exposing the error", async (t) => {
  const timeout = t.mock.method(AbortSignal, "timeout", () =>
    AbortSignal.abort(new Error(code)),
  );
  const { start, callback } = fixture(t, async (_url, options) => {
    options?.signal?.throwIfAborted();
    return Response.json({ accountRef });
  });
  const result = await callback(await start());
  assert.deepEqual(timeout.mock.calls[0]?.arguments, [5000]);
  assert.equal(result.headers.location, "/?signIn=failed");
  assert.equal(result.cookies.length, 1);
  assert.equal(result.body, "");
});

it("rejects missing or foreign origins before setting or clearing cookies", async (t) => {
  const { app } = fixture(t);
  for (const url of [startUrl, signOut]) {
    for (const origin of [undefined, "https://evil.example", "null"]) {
      const res = await app.inject({
        method: "POST",
        url,
        headers: origin ? { origin } : {},
      });
      assert.equal(res.statusCode, 403);
      assert.equal(res.cookies.length, 0);
    }
  }
});

it("limits starts per address and resets after a minute", async (t) => {
  const { app, start, advance } = fixture(t);
  for (let i = 0; i < 20; i++) await start();
  const request = {
    method: "POST",
    url: startUrl,
    headers: { origin },
  } as const;
  assert.equal((await app.inject(request)).statusCode, 429);
  assert.equal(
    (await app.inject({ ...request, remoteAddress: "192.0.2.1" })).statusCode,
    200,
  );
  advance(60000);
  await start();
});

it("leaves auth endpoints disabled in anonymous mode", async (t) => {
  const app = buildServer({ auth: null });
  t.after(() => app.close());
  for (const url of [me, callbackPath, startUrl, signOut]) {
    const res = await app.inject({
      url,
      method: url === me || url === callbackPath ? "GET" : "POST",
    });
    assert.equal(res.statusCode, 404);
  }
});

it("uses unprefixed cookies without Secure on the local HTTP callback", async (t) => {
  const origin = "http://127.0.0.1:5174";
  const auth = resolveAuthConfig({
    ...settings,
    POLL_AGENT_AUTH_MODE: "pulse",
    POLL_AGENT_CALLBACK_URL: origin + callbackPath,
  });
  const app = buildServer({
    auth,
    pulseFetch: async () => Response.json({ accountRef }),
  });
  t.after(() => app.close());
  const start = await app.inject({
    method: "POST",
    url: startUrl,
    headers: { origin },
  });
  const connect = start.cookies[0]!;
  assert.equal(connect.name, "poll_agent_connect");
  assert.ok(!connect.secure);
  const state = new URL(start.json<{ url: string }>().url).searchParams.get(
    "state",
  )!;
  const result = await app.inject({
    url: callbackPath,
    query: { state, code },
    cookies: { [connect.name]: connect.value },
  });
  assert.equal(result.headers.location, "/");
  assert.equal(result.cookies[1]?.name, "poll_agent_session");
  assert.ok(!result.cookies[1]?.secure);
});

it("treats a malformed Pulse response as a failed sign-in", async (t) => {
  const { start, callback } = fixture(t, async () => new Response("not JSON"));
  const result = await callback(await start());
  assert.equal(result.headers.location, "/?signIn=failed");
  assert.equal(result.cookies.length, 1);
});
