import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import type { Pool } from "pg";
import { databaseUrl } from "../src/db/config.js";
import { migrate } from "../src/db/migrate.js";
import {
  DEFAULT_PORT,
  buildDevServer as buildUnwrappedDevServer,
  devConfig,
} from "../src/dev-server.js";
import { databaseSkip, throwawaySchema } from "./support/database.js";
import { sendOriginLikeABrowser } from "./support/origin.js";

/**
 * The dev server as the pulse-web client meets it: every POST carries the
 * configured web origin, as a browser page on that origin sends it.
 */
async function buildDevServer(
  ...args: Parameters<typeof buildUnwrappedDevServer>
): ReturnType<typeof buildUnwrappedDevServer> {
  const built = await buildUnwrappedDevServer(...args);
  sendOriginLikeABrowser(built.app, args[0].webOrigin);
  return built;
}

test("defaults to the port the client's dev proxy calls", () => {
  const config = devConfig({});
  assert.equal(config.port, DEFAULT_PORT);
  assert.equal(config.port, 8080);
});

test("refuses a port that is not a port, rather than binding something else", () => {
  assert.throws(() => devConfig({ PULSE_PORT: "abc" }), /PULSE_PORT/);
  assert.throws(() => devConfig({ PULSE_PORT: "0" }), /PULSE_PORT/);
  assert.throws(() => devConfig({ PULSE_PORT: "70000" }), /PULSE_PORT/);
  // An unset variable is not a mistake; an empty one is the same as unset.
  assert.equal(devConfig({ PULSE_PORT: "" }).port, DEFAULT_PORT);
  assert.equal(devConfig({ PULSE_PORT: "9001" }).port, 9001);
});

test("generates a session secret in development and says it did", () => {
  const config = devConfig({});
  assert.equal(config.secretSource, "generated");
  assert.ok(config.secret.length >= 16);
  assert.notEqual(devConfig({}).secret, config.secret);
});

test("generates_a_confirmation_key_of_its_own_never_the_session_secret", () => {
  // ADR-0040: a second secret. Invented here as the session secret is, but
  // from its own random bytes, so the two are never the same value.
  const config = devConfig({});
  assert.equal(config.confirmationKeySource, "generated");
  assert.ok(config.confirmationKey.length >= 32);
  assert.notEqual(config.confirmationKey, config.secret);
  assert.notEqual(devConfig({}).confirmationKey, config.confirmationKey);

  const given = devConfig({
    PULSE_SESSION_SECRET: "a-secret-long-enough-x-x-x-x-x-x",
    PULSE_CONFIRMATION_KEY: "a-confirmation-key-long-enough-0123456789",
  });
  assert.equal(
    given.confirmationKey,
    "a-confirmation-key-long-enough-0123456789",
  );
  assert.equal(given.confirmationKeySource, "env");
});

test("its_server_confirms_a_vote_cast_while_signed_in", async () => {
  const { app, mailer } = await buildDevServer(devConfig({}));
  await app.inject({
    method: "POST",
    url: "/api/sign-in",
    payload: { email: "jo@example.test" },
  });
  const token = new URL(mailer.sent[0]?.body ?? "").searchParams.get("token");
  const redeemed = await app.inject({
    method: "POST",
    url: "/api/sign-in/redeem",
    payload: { token },
  });
  const session = redeemed.cookies.find((c) => c.name === "pulse_session");
  const cast = await app.inject({
    method: "POST",
    url: "/api/polls/ads-free/votes",
    headers: { cookie: `pulse_session=${session?.value as string}` },
    payload: { ballot: [1] },
  });
  assert.equal(cast.json().results.confirmedVoters, 1);
  await app.close();
});

test("its_reset_link_carries_the_password_hint_and_the_owner_is_flagged", async () => {
  // ADR-0052 step 4d wiring: the dev server passes the owner to /api/me and
  // builds the fallback link the client opens "Choose a password" from.
  const { app, mailer } = await buildDevServer(
    devConfig({
      PULSE_PASSWORD_SIGN_IN: "on",
      PULSE_OWNER_EMAIL: "owner@example.test",
    }),
  );
  try {
    const signIn = async (email: string) => {
      await app.inject({
        method: "POST",
        url: "/api/sign-in",
        payload: { email, intent: "reset" },
      });
      const link = new URL(mailer.lastTo(email)?.body ?? "");
      const redeemed = await app.inject({
        method: "POST",
        url: "/api/sign-in/redeem",
        payload: { token: link.searchParams.get("token") },
      });
      const session = redeemed.cookies.find((c) => c.name === "pulse_session");
      const me = await app.inject({
        url: "/api/me",
        headers: { cookie: `pulse_session=${session?.value as string}` },
      });
      return { link, me: me.json() };
    };
    const jo = await signIn("jo@example.test");
    assert.equal(jo.link.pathname, "/sign-in");
    assert.equal(jo.link.searchParams.get("then"), "password");
    assert.equal(jo.me.owner, false);
    assert.equal(jo.me.hasPassword, false);
    const owner = await signIn("owner@example.test");
    assert.equal(owner.link.searchParams.get("then"), null);
    assert.equal(owner.me.owner, true);
  } finally {
    await app.close();
  }
});

test("refuses to start anywhere but development, secret or no secret", () => {
  // Not only "production, and only when the secret is missing": a real secret
  // would not make the cookie Secure, and staging is not development either.
  for (const NODE_ENV of ["production", "staging"]) {
    assert.throws(() => devConfig({ NODE_ENV }), /only in development/);
    assert.throws(
      () =>
        devConfig({
          NODE_ENV,
          PULSE_SESSION_SECRET: "a-secret-long-enough-for-anyone-x",
        }),
      /only in development/,
    );
  }
  // The environments a developer actually runs in are fine.
  for (const NODE_ENV of ["development", "test"]) {
    assert.equal(devConfig({ NODE_ENV }).port, DEFAULT_PORT);
  }
});

test("sends its session cookie without Secure, which is why it is development-only", async () => {
  const { app, mailer } = await buildDevServer(devConfig({}));
  await app.inject({
    method: "POST",
    url: "/api/sign-in",
    payload: { email: "jo@example.test" },
  });
  const token = new URL(mailer.sent[0]?.body ?? "").searchParams.get("token");
  const redeemed = await app.inject({
    method: "POST",
    url: "/api/sign-in/redeem",
    payload: { token },
  });

  assert.equal(redeemed.statusCode, 200);
  const setCookie = redeemed.headers["set-cookie"];
  const header = Array.isArray(setCookie) ? setCookie.join("; ") : setCookie;
  assert.match(String(header), /pulse_session=/);
  assert.doesNotMatch(String(header), /Secure/i);
  await app.close();
});

test("uses the secret it was given rather than one of its own", () => {
  const config = devConfig({
    PULSE_SESSION_SECRET: "a-secret-long-enough-x-x-x-x-x-x",
  });
  assert.equal(config.secret, "a-secret-long-enough-x-x-x-x-x-x");
  assert.equal(config.secretSource, "env");
});

test("holds a secret it was given to the same 32-character floor", () => {
  assert.throws(
    () => devConfig({ PULSE_SESSION_SECRET: "s".repeat(31) }),
    /PULSE_SESSION_SECRET must be at least 32 characters/,
  );
  assert.equal(
    devConfig({ PULSE_SESSION_SECRET: "s".repeat(32) }).secret,
    "s".repeat(32),
  );
  // The generated default clears it with room to spare.
  assert.ok(devConfig({}).secret.length >= 32);
});

test("refuses to build the insecure server outside development too", async () => {
  // The guard has to sit on this function as well: it is exported, it takes any
  // config, and it is the one that sets `secureCookies: false`.
  await assert.rejects(
    () => buildDevServer(devConfig({}), { NODE_ENV: "production" }),
    /only in development/,
  );
});

test("seeds a run of polls and one domain, so the flow works the moment it starts", async () => {
  const { app, mailer } = await buildDevServer(devConfig({}));

  const poll = await app.inject({ method: "GET", url: "/api/polls/ads-free" });
  assert.equal(poll.statusCode, 200);
  // The shape the client's first screen can actually ask: one answer, two
  // sides. A third choice would leave that screen with nowhere to put it.
  assert.equal(poll.json().method, "single");
  // The graph, not a lone poll: each answer names the question it opens.
  assert.deepEqual(poll.json().next, ["pay-for-it", "ads-allowed"]);
  for (const id of poll.json().next) {
    const onward = await app.inject({ method: "GET", url: `/api/polls/${id}` });
    assert.equal(onward.statusCode, 200, `${id} should exist`);
    assert.equal(onward.json().acceptsSuggestions, true);
  }
  assert.deepEqual(poll.json().choices, ["Yes", "No"]);
  // Open when it starts, whenever that is — a seed that had gone stale would
  // open the demo on a poll nobody can answer.
  assert.equal(poll.json().open, true);
  assert.ok(new Date(poll.json().closesAt).getTime() > Date.now());

  const signIn = await app.inject({
    method: "POST",
    url: "/api/sign-in",
    payload: { email: "jo@example.test" },
  });
  assert.equal(signIn.statusCode, 200);
  assert.equal(mailer.sent.length, 1);
  assert.match(mailer.sent[0]?.body ?? "", /sign-in\?token=/);
  await app.close();
});

test("lists every seed in General, and the web dev env points at exactly the four launch ids", async () => {
  const { app } = await buildDevServer(devConfig({}));
  const envFile = readFileSync(
    new URL("../../../pulse-web/.env.development", import.meta.url),
    "utf8",
  );
  const wanted = {
    VITE_PULSE_FIRST_POLL_ID: "launch-voting-page",
    VITE_PULSE_DATA_POLL_ID: "launch-optional-data",
    VITE_PULSE_FUNDING_POLL_ID: "launch-costs",
    VITE_PULSE_REVOTE_POLL_ID: "launch-revote",
  };
  for (const [name, id] of Object.entries(wanted)) {
    assert.match(envFile, new RegExp(`^${name}=${id}$`, "m"));
    const res = await app.inject({ method: "GET", url: `/api/polls/${id}` });
    assert.equal(res.statusCode, 200, `${id} should be seeded`);
    assert.equal(res.json().method, "single");
    assert.equal(res.json().open, true);
  }
  const general = await app.inject({
    url: "/api/polls?community=pulse-general",
  });
  assert.deepEqual(
    general
      .json()
      .polls.map((poll: { id: string }) => poll.id)
      .sort(),
    [...Object.values(wanted), "ads-free", "pay-for-it", "ads-allowed"].sort(),
  );
  await app.close();
});

test("the public-vote demo is available only when requested", async (t) => {
  const config = devConfig({});
  const defaultServer = await buildDevServer(config);
  t.after(() => defaultServer.app.close());
  const demoServer = await buildDevServer(config, {}, { publicVoteDemo: true });
  t.after(() => demoServer.app.close());

  const url = "/api/polls/public-vote-demo";
  const missing = await defaultServer.app.inject({ url });
  assert.equal(missing.statusCode, 404);
  const poll = await demoServer.app.inject({ url });
  assert.equal(poll.statusCode, 200);
  assert.equal(poll.json().votePrivacy, "public");
});

test("the seed has one domain that asks which community, so the picker can be seen", async () => {
  const { app, mailer } = await buildDevServer(devConfig({}));

  const asked = await app.inject({
    method: "POST",
    url: "/api/sign-in",
    payload: { email: "jo@both.example.test" },
  });
  assert.equal(asked.statusCode, 422);
  assert.deepEqual(asked.json().communities, [
    { id: "demo-community" },
    { id: "demo-neighbours" },
  ]);
  assert.equal(mailer.sent.length, 0);

  const picked = await app.inject({
    method: "POST",
    url: "/api/sign-in",
    payload: { email: "jo@both.example.test", community: "demo-neighbours" },
  });
  assert.equal(picked.statusCode, 200);
  assert.equal(mailer.sent.length, 1);
  await app.close();
});

test("sends the link to the client origin it was told about", async () => {
  const { app, mailer } = await buildDevServer(
    devConfig({ PULSE_WEB_ORIGIN: "http://localhost:4321" }),
  );
  await app.inject({
    method: "POST",
    url: "/api/sign-in",
    payload: { email: "jo@example.test" },
  });
  assert.match(
    mailer.sent[0]?.body ?? "",
    /^http:\/\/localhost:4321\/sign-in\?token=/,
  );
  await app.close();
});

test("reads_the_database_url_and_treats_an_empty_one_as_none", () => {
  assert.equal(devConfig({}).databaseUrl, undefined);
  assert.equal(devConfig({ PULSE_DATABASE_URL: "   " }).databaseUrl, undefined);
  assert.equal(
    devConfig({ PULSE_DATABASE_URL: " postgres://pulse@localhost/pulse " })
      .databaseUrl,
    "postgres://pulse@localhost/pulse",
  );
});

test("without_a_database_it_keeps_everything_in_memory", async () => {
  const { app, storage, pool } = await buildDevServer(devConfig({}));
  assert.equal(storage, "memory");
  assert.equal(pool, undefined);
  await app.close();
});

/**
 * A connection string that puts the dev server in a schema of this test's own
 * — the real start-up path, its own pool, migrations and seed, with nothing
 * written anywhere another test or a developer's data could see — and a pool
 * on that schema for the test itself to look through. `appName` tags the dev
 * server's connections, so the test can find them in pg_stat_activity.
 */
async function databaseFor(
  t: TestContext,
  appName?: string,
): Promise<{ url: string; pool: Pool }> {
  const { schema, pool } = await throwawaySchema(t);
  const base = databaseUrl() ?? "";
  const params = [
    `options=${encodeURIComponent(`-c search_path=${schema}`)}`,
    ...(appName ? [`application_name=${encodeURIComponent(appName)}`] : []),
  ];
  const url = `${base}${base.includes("?") ? "&" : "?"}${params.join("&")}`;
  return { url, pool };
}

const SECRET = "a-dev-secret-long-enough-for-anyone";
const CONFIRMATION_KEY = "a-dev-confirmation-key-long-enough-0123456789";

function tokenIn(body: string | undefined): string {
  return new URL(body ?? "").searchParams.get("token") ?? "";
}

test(
  "with_a_database_every_store_keeps_its_rows_across_a_restart",
  { skip: databaseSkip },
  async (t) => {
    // One start, then another on the same database: a vote, a voter, an
    // unused sign-in link and a suggestion from the first are all there for
    // the second. Any one store left in memory loses its part of this.
    const { url, pool } = await databaseFor(t);
    const config = devConfig({
      PULSE_DATABASE_URL: url,
      PULSE_SESSION_SECRET: SECRET,
    });

    const first = await buildDevServer(config);
    assert.equal(first.storage, "postgres");
    const cast = await first.app.inject({
      method: "POST",
      url: "/api/polls/ads-free/votes",
      payload: { ballot: [1] },
    });
    assert.equal(cast.statusCode, 200);
    // Two links: one to redeem now, one to leave unused across the restart.
    for (let link = 0; link < 2; link += 1) {
      await first.app.inject({
        method: "POST",
        url: "/api/sign-in",
        payload: { email: "jo@example.test" },
      });
    }
    const [used, unused] = first.mailer.sent.map((m) => tokenIn(m.body));
    const redeemed = await first.app.inject({
      method: "POST",
      url: "/api/sign-in/redeem",
      payload: { token: used },
    });
    const session = redeemed.cookies.find((c) => c.name === "pulse_session");
    assert.ok(session, "the first start signed jo in");
    const suggested = await first.app.inject({
      method: "POST",
      url: "/api/polls/pay-for-it/suggestions",
      payload: { text: "Charge the members" },
    });
    assert.equal(suggested.statusCode, 200);
    await first.app.close();

    // The seed polls are already there, and writing them twice must not stop
    // the server starting.
    const second = await buildDevServer(config);
    const results = await second.app.inject({
      url: "/api/polls/ads-free/results",
    });
    assert.equal(results.json().voters, 1);
    const me = await second.app.inject({
      url: "/api/me",
      headers: { cookie: `pulse_session=${session.value}` },
    });
    assert.equal(me.statusCode, 200, "the voter was forgotten");
    const later = await second.app.inject({
      method: "POST",
      url: "/api/sign-in/redeem",
      payload: { token: unused },
    });
    assert.equal(later.statusCode, 200, "the unused link was forgotten");
    assert.equal(later.json().firstTime, false);
    const listed = await second.app.inject({
      url: "/api/polls/pay-for-it/suggestions",
    });
    assert.deepEqual(
      listed.json().suggestions.map((s: { text: string }) => s.text),
      ["Charge the members"],
    );
    await second.app.close();

    // And all of it in this test's own schema.
    const { rows } = await pool.query<{ id: string }>(
      "select id from polls order by id",
    );
    assert.deepEqual(
      rows.map((row) => row.id),
      [
        "ads-allowed",
        "ads-free",
        "launch-costs",
        "launch-optional-data",
        "launch-revote",
        "launch-voting-page",
        "pay-for-it",
      ],
    );
  },
);

test(
  "two_servers_starting_on_one_database_both_start",
  { skip: databaseSkip },
  async (t) => {
    // Each sees no seed poll, and one writes it first: the other must take
    // that as done, not fail to start on "poll already exists".
    const { url } = await databaseFor(t);
    const config = devConfig({
      PULSE_DATABASE_URL: url,
      PULSE_SESSION_SECRET: SECRET,
    });
    const both = await Promise.all([
      buildDevServer(config),
      buildDevServer(config),
    ]);
    for (const { app } of both) await app.close();
  },
);

test(
  "a_start_that_fails_closes_the_pool_it_opened",
  { skip: databaseSkip },
  async (t) => {
    // A table in the way, so the first migration fails after the pool is
    // open. Nobody else holds that pool: left open, its connections would
    // keep the process alive.
    const appName = `pulse_failed_start_${randomUUID().slice(0, 8)}`;
    const { url, pool } = await databaseFor(t, appName);
    await pool.query("create table polls (id integer)");
    await assert.rejects(
      buildDevServer(
        devConfig({ PULSE_DATABASE_URL: url, PULSE_SESSION_SECRET: SECRET }),
      ),
    );
    await until(async () => (await connectionsNamed(pool, appName)) === 0);
  },
);

test(
  "a_start_that_fails_after_migrating_closes_its_pool_too",
  { skip: databaseSkip },
  async (t) => {
    // Migrated, but no poll may be written: the seed fails later than the
    // migration above did, after the stores are built on the open pool.
    const appName = `pulse_failed_seed_${randomUUID().slice(0, 8)}`;
    const { url, pool } = await databaseFor(t, appName);
    await migrate(pool);
    await pool.query(
      "alter table polls add constraint no_polls_here check (false)",
    );
    await assert.rejects(
      buildDevServer(
        devConfig({ PULSE_DATABASE_URL: url, PULSE_SESSION_SECRET: SECRET }),
      ),
    );
    await until(async () => (await connectionsNamed(pool, appName)) === 0);
  },
);

test(
  "with_a_database_and_no_session_secret_it_warns_that_restarts_lose_ballots",
  { skip: databaseSkip },
  async (t) => {
    const { url } = await databaseFor(t);
    const warned: string[] = [];
    const generated = await buildDevServer(
      devConfig({ PULSE_DATABASE_URL: url }),
      {},
      { log: (message) => warned.push(message) },
    );
    await generated.app.close();
    assert.match(warned.join("\n"), /PULSE_SESSION_SECRET/);

    const quiet: string[] = [];
    const given = await buildDevServer(
      devConfig({
        PULSE_DATABASE_URL: url,
        PULSE_SESSION_SECRET: SECRET,
        PULSE_CONFIRMATION_KEY: CONFIRMATION_KEY,
      }),
      {},
      { log: (message) => quiet.push(message) },
    );
    await given.app.close();
    assert.deepEqual(quiet, []);
  },
);

test(
  "with_a_database_and_no_confirmation_key_it_warns_that_restarts_recount_confirmations",
  { skip: databaseSkip },
  async (t) => {
    const { url } = await databaseFor(t);
    const warned: string[] = [];
    const generated = await buildDevServer(
      devConfig({ PULSE_DATABASE_URL: url, PULSE_SESSION_SECRET: SECRET }),
      {},
      { log: (message) => warned.push(message) },
    );
    await generated.app.close();
    assert.match(warned.join("\n"), /PULSE_CONFIRMATION_KEY/);
    // The secret was given, so that warning is not among them.
    assert.doesNotMatch(warned.join("\n"), /PULSE_SESSION_SECRET is not/);
  },
);

test(
  "closing_the_server_closes_the_database_pool_it_opened",
  { skip: databaseSkip },
  async (t) => {
    const { app, pool } = await buildDevServer(
      devConfig({ PULSE_DATABASE_URL: (await databaseFor(t)).url }),
    );
    assert.ok(pool, "a database start opens a pool");
    await app.close();
    assert.equal((pool as unknown as { ended: boolean }).ended, true);
  },
);

test(
  "a_failed_idle_database_connection_is_reported_rather_than_a_crash",
  { skip: databaseSkip },
  async (t) => {
    // Unheard, the pool's "error" event is an uncaught exception: a database
    // restart would take the dev server down with it.
    const messages: string[] = [];
    const { app, pool } = await buildDevServer(
      devConfig({ PULSE_DATABASE_URL: (await databaseFor(t)).url }),
      {},
      { log: (message) => messages.push(message) },
    );
    pool?.emit(
      "error",
      new Error("database error for private-person@example.test"),
    );
    assert.match(messages.join("\n"), /"type":"Error"/);
    assert.doesNotMatch(
      messages.join("\n"),
      /private-person@example.test|database error for/,
    );
    await app.close();
  },
);

test(
  "with_a_database_the_allowlist_is_the_table",
  { skip: databaseSkip },
  async (t) => {
    // The start-up writes the demo's domain into the table, so the seeded
    // community is recorded for its addresses; and a domain inserted there by
    // hand counts too, which a list held in memory would not see. Since
    // ADR-0030 everyone signs in, so what the table decides is the community
    // a voter ends up with — and an address it does not list has none.
    const { url, pool } = await databaseFor(t);
    const { app, mailer } = await buildDevServer(
      devConfig({ PULSE_DATABASE_URL: url, PULSE_SESSION_SECRET: SECRET }),
    );
    await pool.query(
      "insert into community (id, label) values ('elsewhere', 'elsewhere')",
    );
    await pool.query(
      "insert into allowed_domain (community, domain, include_subdomains)" +
        " values ('elsewhere', 'other.test', false)",
    );
    const expected: [string, string | null][] = [
      ["jo@example.test", "demo-community"],
      ["sam@other.test", "elsewhere"],
      ["kim@unlisted.test", null],
    ];
    for (const [email, community] of expected) {
      const signIn = await app.inject({
        method: "POST",
        url: "/api/sign-in",
        payload: { email },
      });
      assert.equal(signIn.statusCode, 200, `${email} was not sent a link`);
      const redeemed = await app.inject({
        method: "POST",
        url: "/api/sign-in/redeem",
        payload: { token: tokenIn(mailer.lastTo(email)?.body) },
      });
      assert.equal(redeemed.statusCode, 200, `${email} did not sign in`);
      assert.equal(redeemed.json().voter.community, community, email);
    }
    assert.equal(mailer.sent.length, 3);
    await app.close();
  },
);

/** Open connections the dev server tagged with `appName`. */
async function connectionsNamed(pool: Pool, appName: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    "select count(*)::int as n from pg_stat_activity" +
      " where application_name = $1",
    [appName],
  );
  return rows[0]?.n ?? 0;
}

test("reads_an_optional_owner_email_and_refuses_a_malformed_one", () => {
  assert.equal(devConfig({}).ownerEmail, undefined);
  assert.equal(devConfig({ PULSE_OWNER_EMAIL: "" }).ownerEmail, undefined);
  assert.equal(
    devConfig({ PULSE_OWNER_EMAIL: " Jo@Example.Test " }).ownerEmail,
    "jo@example.test",
  );
  assert.throws(
    () => devConfig({ PULSE_OWNER_EMAIL: "not-an-address" }),
    /PULSE_OWNER_EMAIL/,
  );
});

/** Sign `email` in on a dev server; the session cookie header. */
async function devSignIn(
  app: Awaited<ReturnType<typeof buildDevServer>>["app"],
  mailer: Awaited<ReturnType<typeof buildDevServer>>["mailer"],
  email: string,
): Promise<string> {
  await app.inject({ method: "POST", url: "/api/sign-in", payload: { email } });
  const redeemed = await app.inject({
    method: "POST",
    url: "/api/sign-in/redeem",
    payload: { token: tokenIn(mailer.lastTo(email)?.body) },
  });
  const session = redeemed.cookies.find((c) => c.name === "pulse_session");
  assert.ok(session, `${email} did not sign in`);
  return `pulse_session=${session.value}`;
}

async function devPublishes(url?: string): Promise<void> {
  const config = devConfig({
    PULSE_OWNER_EMAIL: "owner@example.test",
    ...(url === undefined
      ? {}
      : { PULSE_DATABASE_URL: url, PULSE_SESSION_SECRET: SECRET }),
  });
  const { app, mailer } = await buildDevServer(
    config,
    {},
    {
      log: () => undefined,
    },
  );
  try {
    const owner = await devSignIn(app, mailer, "owner@example.test");
    const member = await devSignIn(app, mailer, "jo@example.test");
    const context = await app.inject({
      url: "/api/poll-creation/context",
      headers: { cookie: owner },
    });
    assert.equal(context.json().canPostUnlimited, true);
    const created = await app.inject({
      method: "POST",
      url: "/api/polls",
      headers: {
        cookie: member,
        // The client origin the dev server was told about (its default).
        origin: config.webOrigin,
        "content-type": "application/json",
        "idempotency-key": "1b4e28ba-2fa1-41d2-883f-0016d3cca427",
      },
      payload: {
        question: "Posted in development?",
        choices: ["Yes", "No"],
        method: "approval",
        purposeAcknowledgement: "community-purpose-v1",
      },
    });
    assert.equal(created.statusCode, 201, created.body);
    assert.equal(created.json().poll.community.id, "demo-community");
    // The voting routes read the same storage the creation store wrote.
    const read = await app.inject({
      url: `/api/polls/${created.json().poll.id as string}`,
    });
    assert.equal(read.statusCode, 200);
    assert.equal(read.json().method, "approval");
  } finally {
    await app.close();
  }
}

test("its_server_publishes_a_question_in_memory", async () => {
  await devPublishes();
});

test(
  "its_server_publishes_a_question_in_postgres",
  { skip: databaseSkip },
  async (t) => {
    const { url } = await databaseFor(t);
    await devPublishes(url);
  },
);

async function until(ready: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("dev_config_refuses_a_web_origin_that_is_not_a_bare_origin", () => {
  assert.throws(
    () => devConfig({ PULSE_WEB_ORIGIN: "http://localhost:5173/" }),
    /PULSE_WEB_ORIGIN/,
  );
  assert.throws(
    () => devConfig({ PULSE_WEB_ORIGIN: "localhost:5173" }),
    /PULSE_WEB_ORIGIN/,
  );
  assert.equal(
    devConfig({ PULSE_WEB_ORIGIN: "http://localhost:4000" }).webOrigin,
    "http://localhost:4000",
  );
});

test("unexpected_dev_startup_fault_is_logged_without_personal_message_detail_or_cause", () => {
  // Drive the actual entry point without needing a database or opening a port.
  // A preload replaces only the pool connection and throws the fault it would
  // normally receive from Postgres, before any migration or seed can run.
  const pg = pathToFileURL(createRequire(import.meta.url).resolve("pg")).href;
  const preload = `import pg from ${JSON.stringify(pg)};
    pg.Pool.prototype.connect = async () => {
      throw Object.assign(new Error("startup-fault-message private-person@example.test"), {
        code: "XX000", detail: "private-detail private-person@example.test",
        cause: new Error("private-cause private-person@example.test")
      });
    };`;
  const child = spawnSync(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(preload)}`,
      fileURLToPath(new URL("../src/dev-server.js", import.meta.url)),
    ],
    {
      encoding: "utf8",
      timeout: 10_000,
      env: {
        ...process.env,
        NODE_ENV: "test",
        PULSE_DATABASE_URL: "postgres://test@127.0.0.1:1/test",
        PULSE_SESSION_SECRET: "a-dev-session-secret-long-enough",
        PULSE_CONFIRMATION_KEY: "a-separate-dev-confirmation-key-long-enough",
        PULSE_WEB_ORIGIN: "http://localhost:5173",
      },
    },
  );
  assert.equal(child.status, 1, child.stderr);
  assert.match(child.stderr, /pulse dev could not start/);
  assert.match(child.stderr, /XX000/);
  assert.doesNotMatch(
    child.stdout + child.stderr,
    /private-person@example.test|startup-fault-message|private-detail|private-cause/,
  );
});
