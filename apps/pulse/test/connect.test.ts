import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { test, type TestContext } from "node:test";
import { connectConfig } from "../src/connect/config.js";
import { InMemoryConnectStore } from "../src/connect/store.js";
import { createPostgresStores } from "../src/db/postgres-stores.js";
import { createServer } from "../src/http/server.js";
import { cookieNames, SessionSigner } from "../src/http/session.js";
import {
  DomainAllowlist,
  StaticDomainSource,
} from "../src/identity/allowlist.js";
import { ClaimService } from "../src/identity/claim.js";
import { ConsoleMailer } from "../src/identity/mailer.js";
import {
  InMemoryClaimStore,
  InMemoryVoterStore,
} from "../src/identity/store.js";
import { InMemoryVotingStore } from "../src/voting/store.js";
import { InMemorySuggestionStore } from "../src/voting/suggestions.js";
import { atBarrier } from "./support/barrier.js";
import { databaseSkip, migratedSchema } from "./support/database.js";

const env = {
  PULSE_CONNECT_POLL_AGENT_SECRET: "test-bearer",
  PULSE_CONNECT_REF_SECRET: "test-ref",
  POLL_AGENT_CALLBACK_URL: "https://agent.test:8443/api/auth/pulse/callback",
};
const config = connectConfig(env)!;
const origin = "https://pulse.test";
const path = "/api/connect/poll-agent";
const state = "State_-01";
const authorization = "Bearer test-bearer";
const hash = (text: string) => createHash("sha256").update(text).digest();
const start = new Date("2021-01-01T00:00:00.123Z");

async function setup(
  t: TestContext,
  mode: "off" | "memory" | "postgres" = "memory",
  redeemPerMinute = 10000,
) {
  let time = start;
  const clock = () => time;
  const pool = mode === "postgres" ? await migratedSchema(t) : undefined;
  const stores = pool && createPostgresStores(pool, { creation: {} });
  const voters = stores?.voters ?? new InMemoryVoterStore();
  const store = stores?.connectCodes ?? new InMemoryConnectStore();
  const signer = new SessionSigner(
    "a-test-session-secret-of-sufficient-length",
    { clock },
  );
  const app = await createServer({
    clock,
    signer,
    voters,
    webOrigin: origin,
    votes: new InMemoryVotingStore(clock),
    suggestions: new InMemorySuggestionStore(),
    claims: new ClaimService({
      membership: new DomainAllowlist(new StaticDomainSource([])),
      voters,
      claims: new InMemoryClaimStore(),
      mailer: new ConsoleMailer(() => {}),
      linkFor: () => origin,
    }),
    ...(mode !== "off" && { connect: { ...config, store, redeemPerMinute } }),
  });
  t.after(() => app.close());
  for (const id of ["one", "two"])
    await voters.create(
      {
        id,
        community: null,
        assurance: "email",
        claimedAt: start,
        proofEmailsOptIn: false,
      },
      { kind: "email", value: id + "@example.test", verifiedAt: start },
    );
  const cookie = (id: string) =>
    cookieNames(true).session + "=" + signer.sign(id, 0);
  const post = (
    value: unknown = state,
    id = "one",
    remoteAddress = "127.0.0.1",
  ) =>
    app.inject({
      method: "POST",
      url: path,
      headers: { origin, cookie: cookie(id) },
      payload: { state: value },
      remoteAddress,
    });
  async function mint() {
    const res = await post();
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["cache-control"], "no-store");
    const url = new URL(res.json().url);
    const code = url.searchParams.get("code")!;
    assert.match(code, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(
      url.href,
      config.callbackUrl + "?code=" + code + "&state=" + state,
    );
    return code;
  }
  const redeem = (
    code: string,
    value = state,
    auth = authorization,
    remoteAddress = "127.0.0.1",
  ) =>
    app.inject({
      method: "POST",
      url: "/api/connect/redeem",
      headers: { authorization: auth },
      payload: { code, state: value },
      remoteAddress,
    });
  return {
    app,
    post,
    mint,
    redeem,
    store,
    pool,
    voters,
    cookie,
    advance: (ms: number) => {
      time = new Date(start.getTime() + ms);
    },
  };
}

test("connect requires all settings and a fixed callback", () => {
  for (const key of Object.keys(env))
    assert.equal(connectConfig({ ...env, [key]: " " }), undefined);
  for (const url of [
    "javascript:alert(1)",
    "https:missing-slashes",
    "https://user@host/path",
    "https://host/?code=x",
    "https://host/#x",
  ])
    assert.throws(
      () => connectConfig({ ...env, POLL_AGENT_CALLBACK_URL: url }),
      /POLL_AGENT_CALLBACK_URL/,
    );
  assert.throws(
    () => connectConfig({ ...env, PULSE_CONNECT_REF_SECRET: config.bearer }),
    /separate/,
  );
});

test("off by default, even before Origin, bearer and body parsing", async (t) => {
  const { app } = await setup(t, "off");
  const info = await app.inject(path);
  assert.deepEqual(info.json(), { enabled: false });
  assert.equal(info.headers["cache-control"], "no-store");
  for (const url of [path, "/api/connect/redeem"]) {
    const res = await app.inject({
      method: "POST",
      url,
      headers: { "content-type": "application/json" },
      payload: "{",
    });
    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.json(), { error: "not_found" });
    assert.equal(res.headers["cache-control"], "no-store");
  }
});

test("only the configured origin and a current account can authorize a bounded state", async (t) => {
  const { app, post, cookie } = await setup(t);
  assert.deepEqual((await app.inject(path)).json(), {
    enabled: true,
    cancelUrl: "https://agent.test:8443/",
  });
  for (const headers of [{}, { origin: "https://other.test" }]) {
    const res = await app.inject({
      method: "POST",
      url: path,
      headers: { ...headers, cookie: cookie("one") },
      payload: { state },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.headers["cache-control"], "no-store");
  }
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: path,
        headers: { origin },
        payload: { state },
      })
    ).statusCode,
    401,
  );
  const switched = await app.inject({
    method: "POST",
    url: path,
    headers: { origin, cookie: cookie("two"), "x-pulse-account": "one" },
    payload: { state },
  });
  assert.equal(switched.statusCode, 409);
  assert.equal(switched.json().error, "account_changed");
  for (const value of ["", "a/b", "a=", "a".repeat(129), null, 42])
    assert.equal((await post(value)).statusCode, 400);
  assert.equal((await post("a".repeat(128))).statusCode, 200);
});

for (const mode of ["memory", "postgres"] as const) {
  const options = { skip: mode === "postgres" && databaseSkip };
  test(
    mode +
      " binds the code to app and state, authenticates first and returns only a stable reference",
    options,
    async (t) => {
      const { mint, redeem, store, app, pool } = await setup(t, mode);
      const code = await mint();
      if (pool)
        assert.deepEqual(
          (await pool.query("select * from connect_code")).rows,
          [
            {
              code_hash: hash(code),
              state_hash: hash(state),
              app: "poll-agent",
              voter_id: "one",
              session_generation: "0",
              created_at: start,
              expires_at: new Date(+start + 60000),
            },
          ],
        );
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: "/api/connect/redeem",
            headers: { "content-type": "application/json" },
            payload: "{",
          })
        ).statusCode,
        401,
      );
      assert.equal((await redeem(code, state, "Bearer wrong")).statusCode, 401);
      const otherCode = "y".repeat(43);
      await store.mint({
        codeHash: hash(otherCode),
        app: "other",
        stateHash: hash(state),
        voterId: "one",
        generation: 0,
        createdAt: start,
        expiresAt: new Date(+start + 60_000),
      });
      for (const res of [
        await redeem(otherCode),
        await redeem(code, "wrong"),
        await redeem("z".repeat(43)),
      ]) {
        assert.equal(res.statusCode, 400);
        assert.deepEqual(res.json(), { error: "invalid_code" });
      }
      const accountRef = createHmac("sha256", env.PULSE_CONNECT_REF_SECRET)
        .update("odc-connect:v1:poll-agent:one")
        .digest("base64url");
      for (const token of [code, await mint()]) {
        const res = await redeem(token);
        assert.equal(res.statusCode, 200);
        assert.equal(res.headers["cache-control"], "no-store");
        assert.deepEqual(res.json(), { accountRef });
        const again = await redeem(token);
        assert.equal(again.statusCode, 400);
        assert.deepEqual(again.json(), { error: "invalid_code" });
      }
    },
  );
  test(
    mode +
      " expires at exactly 60 seconds, purges and refuses revoked generations",
    options,
    async (t) => {
      const { mint, redeem, advance, voters, post, pool } = await setup(
        t,
        mode,
      );
      const first = await mint(),
        second = await mint();
      advance(59999);
      assert.equal((await redeem(first)).statusCode, 200);
      advance(60000);
      const expired = await redeem(second);
      const code = await mint();
      if (pool)
        assert.equal(
          (await pool.query("select * from connect_code")).rowCount,
          1,
        );
      await voters.advanceSessionGeneration("one");
      assert.equal((await post()).statusCode, 401);
      for (const res of [expired, await redeem(code)]) {
        assert.equal(res.statusCode, 400);
        assert.equal(res.headers["cache-control"], "no-store");
        assert.deepEqual(res.json(), { error: "invalid_code" });
      }
    },
  );
}

test("account, failed address and global authenticated limits are independent", async (t) => {
  const { post, mint, redeem, advance } = await setup(t, "memory", 2);
  const code = await mint();
  for (let i = 1; i < 10; i++) assert.equal((await post()).statusCode, 200);
  assert.equal((await post(state, "one", "127.0.0.2")).statusCode, 429);
  assert.equal((await post(state, "two")).statusCode, 200);
  for (let i = 0; i < 20; i++)
    assert.equal((await redeem(code, state, "bad")).statusCode, 401);
  assert.equal((await redeem(code, state, "bad")).statusCode, 429);
  assert.equal((await redeem(code, state, "bad", "127.0.0.2")).statusCode, 401);
  assert.equal((await redeem(code)).statusCode, 200);
  assert.equal((await redeem(code)).statusCode, 400);
  assert.equal(
    (await redeem(code, state, authorization, "127.0.0.2")).statusCode,
    429,
  );
  advance(60000);
  assert.equal((await redeem(await mint())).statusCode, 200);
});

test(
  "only one overlapping PostgreSQL redemption succeeds",
  { skip: databaseSkip },
  async (t) => {
    const { mint, redeem, pool } = await setup(t, "postgres");
    const code = await mint();
    const results = await atBarrier(
      pool!,
      "select code_hash from connect_code where code_hash=$1 for update",
      [hash(code)],
      2,
      () => Promise.all([redeem(code), redeem(code)]),
      /delete from connect_code/i,
    );
    assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 400]);
    assert.deepEqual(results.find((r) => r.statusCode === 400)!.json(), {
      error: "invalid_code",
    });
  },
);
