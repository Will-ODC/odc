import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  DEFAULT_TRUSTED_PROXY_HOPS,
  MAX_TRUSTED_PROXY_HOPS,
  SERVED_LOGGER,
  buildServer as buildUnwrappedServer,
  serveConfig,
  stopOnSignals,
  type ServeConfig,
} from "../src/main.js";
import { MailSendError } from "../src/identity/mailer.js";
import { ResendMailer } from "../src/identity/resend-mailer.js";
import { PostgresClaimStore, allowDomain } from "../src/identity/pg-store.js";
import { LINK_TTL_MS, USED_CLAIM_MARGIN_MS } from "../src/identity/claim.js";
import { migrate } from "../src/db/migrate.js";
import { ConfirmationKey } from "../src/voting/confirmation.js";
import { PostgresVotingStore } from "../src/voting/pg-store.js";
import { databaseSkip, throwawaySchema } from "./support/database.js";
import { sendOriginLikeABrowser } from "./support/origin.js";

/**
 * The served server as the pulse-web client meets it: every POST carries the
 * configured web origin, as a browser page on that origin sends it.
 */
async function buildServer(
  ...args: Parameters<typeof buildUnwrappedServer>
): ReturnType<typeof buildUnwrappedServer> {
  const built = await buildUnwrappedServer(...args);
  sendOriginLikeABrowser(built.app, args[0].webOrigin);
  return built;
}

/** Everything a served pulse refuses to start without. */
const COMPLETE: NodeJS.ProcessEnv = {
  PULSE_SESSION_SECRET: "a-secret-that-is-long-enough-x-x",
  PULSE_CONFIRMATION_KEY: "a-confirmation-key-that-is-long-enough-1234",
  PULSE_DATABASE_URL: "postgres://pulse:pulse@127.0.0.1:5433/pulse_test",
  PULSE_WEB_ORIGIN: "https://pulse.example.org",
  PULSE_RESEND_API_KEY: "re_test_key",
  PULSE_MAIL_FROM: "pulse <sign-in@pulse.example.org>",
};

function without(...names: string[]): NodeJS.ProcessEnv {
  const env = { ...COMPLETE };
  for (const name of names) delete env[name];
  return env;
}

test("a_complete_environment_is_read_into_a_configuration", () => {
  const config = serveConfig(COMPLETE);

  assert.equal(config.port, DEFAULT_PORT);
  assert.equal(config.host, DEFAULT_HOST);
  assert.equal(config.secret, "a-secret-that-is-long-enough-x-x");
  assert.equal(config.webOrigin, "https://pulse.example.org");
  assert.equal(config.databaseUrl, COMPLETE["PULSE_DATABASE_URL"]);
  // The real provider is wired. `not instanceof ConsoleMailer` was the first
  // version of this and any object at all passes it.
  assert.ok(config.mailer instanceof ResendMailer);
});

test("password_signup_requires_the_exact_on_switch", () => {
  for (const value of ["", "off", "true", "ON"]) {
    assert.equal(
      serveConfig({ ...COMPLETE, PULSE_PASSWORD_SIGN_IN: value })
        .passwordSignIn,
      undefined,
    );
  }
  assert.equal(serveConfig(COMPLETE).passwordSignIn, undefined);
  assert.equal(
    serveConfig({ ...COMPLETE, PULSE_PASSWORD_SIGN_IN: "on" }).passwordSignIn,
    true,
  );
});

test("the_trusted_proxy_hops_default_to_one_nginx", () => {
  assert.equal(DEFAULT_TRUSTED_PROXY_HOPS, 1);
  assert.equal(serveConfig(COMPLETE).trustedProxyHops, 1);
  assert.equal(
    serveConfig({ ...COMPLETE, PULSE_TRUSTED_PROXY_HOPS: "  " })
      .trustedProxyHops,
    1,
  );
});

test("a_host_edge_in_front_of_nginx_sets_two_hops", () => {
  assert.equal(
    serveConfig({ ...COMPLETE, PULSE_TRUSTED_PROXY_HOPS: "2" })
      .trustedProxyHops,
    2,
  );
});

test("a_hop_count_that_is_not_a_small_whole_number_stops_the_start", () => {
  // Coercing would hide the mistake: too few hops put every visitor in one
  // rate-limit bucket, too many let a client choose its own address.
  for (const raw of [
    "two",
    "1.5",
    "-1",
    "0",
    "0x2",
    "2e0",
    String(MAX_TRUSTED_PROXY_HOPS + 1),
    "true",
  ]) {
    assert.throws(
      () => serveConfig({ ...COMPLETE, PULSE_TRUSTED_PROXY_HOPS: raw }),
      /PULSE_TRUSTED_PROXY_HOPS must be a whole number from 1 to \d+/,
      `"${raw}" must be refused`,
    );
  }
});

test("every_value_the_dev_server_may_invent_is_refused_here", () => {
  // Each of these has a default, a fallback or a generator in `dev-server.ts`.
  // A served pulse taking any of them would be the quiet failure: a secret
  // nobody chose, votes kept in memory, or sign-in links printed to a log.
  for (const name of [
    "PULSE_SESSION_SECRET",
    "PULSE_DATABASE_URL",
    "PULSE_WEB_ORIGIN",
    "PULSE_RESEND_API_KEY",
    "PULSE_CONFIRMATION_KEY",
  ]) {
    assert.throws(
      () => serveConfig(without(name)),
      new RegExp(name),
      `${name} must be required`,
    );
  }
});

test("an_empty_value_is_as_missing_as_an_unset_one", () => {
  // `FOO=` in a shell, a blank secret in a deployment UI, and an unset
  // variable all mean the same thing to the person who typed them.
  for (const name of [
    "PULSE_SESSION_SECRET",
    "PULSE_DATABASE_URL",
    "PULSE_WEB_ORIGIN",
    "PULSE_RESEND_API_KEY",
    "PULSE_CONFIRMATION_KEY",
  ]) {
    assert.throws(
      () => serveConfig({ ...COMPLETE, [name]: "   " }),
      new RegExp(name),
      `a blank ${name} must be refused`,
    );
  }
});

test("everything_missing_is_named_at_once_rather_than_one_per_restart", () => {
  // Reporting the first missing variable only would make configuring a new
  // deployment a sequence of failed boots, each revealing one more thing.
  let error: unknown;
  try {
    serveConfig({});
  } catch (thrown) {
    error = thrown;
  }
  assert.ok(error instanceof Error, "an empty environment must be refused");

  for (const name of [
    "PULSE_SESSION_SECRET",
    "PULSE_DATABASE_URL",
    "PULSE_WEB_ORIGIN",
    "PULSE_RESEND_API_KEY",
    "PULSE_CONFIRMATION_KEY",
  ]) {
    assert.match(error.message, new RegExp(name));
  }
});

test("the_confirmation_key_is_read_and_is_not_the_session_secret", () => {
  // ADR-0040: a second secret, never derived from the first. The same value in
  // both is refused, and so is one too short to keep the code one-way — and
  // neither refusal prints the value it refused.
  assert.equal(
    serveConfig(COMPLETE).confirmationKey,
    COMPLETE["PULSE_CONFIRMATION_KEY"],
  );

  const same = "the-same-value-for-both-of-them-0123456789";
  assert.throws(
    () =>
      serveConfig({
        ...COMPLETE,
        PULSE_SESSION_SECRET: same,
        PULSE_CONFIRMATION_KEY: same,
      }),
    (error: Error) =>
      /PULSE_CONFIRMATION_KEY/.test(error.message) &&
      !error.message.includes(same),
  );

  const short = "short-key-0123456789";
  assert.throws(
    () => serveConfig({ ...COMPLETE, PULSE_CONFIRMATION_KEY: short }),
    (error: Error) =>
      /PULSE_CONFIRMATION_KEY/.test(error.message) &&
      /at least 32/.test(error.message) &&
      !error.message.includes(short),
  );
});

test("a_session_secret_under_32_characters_is_refused_at_startup", () => {
  // 31 is refused with a sentence naming the variable and how to make one;
  // the value itself is never echoed back.
  const short = "s".repeat(31);
  assert.throws(
    () => serveConfig({ ...COMPLETE, PULSE_SESSION_SECRET: short }),
    (error: Error) =>
      /PULSE_SESSION_SECRET must be at least 32 characters/.test(
        error.message,
      ) &&
      /openssl rand -base64 48/.test(error.message) &&
      !error.message.includes(short),
  );
  // Measured after trimming, as every value here is: padding does not count.
  assert.throws(
    () => serveConfig({ ...COMPLETE, PULSE_SESSION_SECRET: ` ${short} ` }),
    /PULSE_SESSION_SECRET must be at least 32 characters/,
  );
  const exact = "s".repeat(32);
  assert.equal(
    serveConfig({ ...COMPLETE, PULSE_SESSION_SECRET: exact }).secret,
    exact,
  );
});

test("a_mail_key_without_a_sender_is_still_the_mailers_own_refusal", () => {
  // `resendConfig` throws its own, more specific error for this. It must not
  // be swallowed into "PULSE_RESEND_API_KEY is not set", which is false and
  // sends whoever reads it to check the one variable that IS set.
  assert.throws(
    () => serveConfig(without("PULSE_MAIL_FROM")),
    /PULSE_MAIL_FROM/,
  );
});

test("the_web_origin_must_be_an_origin_and_nothing_more", () => {
  // `linkFor` concatenates `/sign-in?token=…` onto this. A trailing slash or a
  // path makes every emailed link 404, and the first person to find out is
  // holding one that does not work.
  for (const bad of [
    "https://pulse.example.org/",
    "https://pulse.example.org/app",
    "pulse.example.org",
    "ftp://pulse.example.org",
    "not a url",
  ]) {
    assert.throws(
      () => serveConfig({ ...COMPLETE, PULSE_WEB_ORIGIN: bad }),
      /PULSE_WEB_ORIGIN/,
      `"${bad}" must be refused`,
    );
  }
});

test("the_web_origin_is_https_or_plain_http_only_on_loopback_because_MCP_trusts_it", () => {
  // MCP's one trusted origin is this one (ADR-0048 decision 11), and MCP
  // refuses plaintext off loopback, so the start says so naming the variable.
  for (const bad of ["http://pulse.example.org", "http://192.168.1.5:8080"]) {
    assert.throws(
      () => serveConfig({ ...COMPLETE, PULSE_WEB_ORIGIN: bad }),
      /PULSE_WEB_ORIGIN must be https:\/\//,
      `"${bad}" must be refused`,
    );
  }
  for (const good of [
    "https://pulse.example.org",
    "http://127.0.0.1:8080",
    "http://localhost:8080",
    "http://[::1]:8080",
  ]) {
    assert.equal(
      serveConfig({ ...COMPLETE, PULSE_WEB_ORIGIN: good }).webOrigin,
      good,
    );
  }
});

test("a_port_is_a_port_or_the_start_fails", () => {
  assert.equal(serveConfig({ ...COMPLETE, PULSE_PORT: "3000" }).port, 3000);
  assert.equal(serveConfig({ ...COMPLETE, PULSE_PORT: "" }).port, DEFAULT_PORT);

  // Coercion is the trap: Number("") is 0, which binds a random port nothing
  // routes to, and Number("abc") is NaN, which surfaces much later.
  for (const bad of ["0", "abc", "-1", "70000", "8080.5"]) {
    assert.throws(
      () => serveConfig({ ...COMPLETE, PULSE_PORT: bad }),
      /PULSE_PORT/,
      `"${bad}" must be refused`,
    );
  }
});

test("the_default_host_is_reachable_from_outside_a_container", () => {
  // Loopback is `dev-server`'s default and is wrong here: a published port
  // reaches the process only if it listens on the container's own interface,
  // and bound to loopback the failure reads as the app being down.
  assert.equal(serveConfig(COMPLETE).host, "0.0.0.0");
  assert.equal(
    serveConfig({ ...COMPLETE, PULSE_HOST: "127.0.0.1" }).host,
    "127.0.0.1",
  );
});

test("a_schema_is_carried_through_when_one_is_named", () => {
  assert.equal(serveConfig(COMPLETE).schema, undefined);
  assert.equal(
    serveConfig({ ...COMPLETE, PULSE_DATABASE_SCHEMA: "pulse" }).schema,
    "pulse",
  );
});

/** Drive `stopOnSignals` with `process.exit` and the listeners replaced. */
async function underSignals(
  emit: (signal: "SIGTERM" | "SIGINT") => void,
  options: { closeError?: unknown; log?: (message: string) => void } = {},
): Promise<{ closes: number; exits: number[] }> {
  let closes = 0;
  const app = {
    close: async () => {
      closes += 1;
      if (options.closeError !== undefined) throw options.closeError;
    },
  };
  const exits: number[] = [];
  const realExit = process.exit;
  // @ts-expect-error — replaced for the duration of this call only.
  process.exit = (code?: number) => {
    exits.push(code ?? 0);
  };

  try {
    // @ts-expect-error — only `close` is used.
    stopOnSignals(app, { log: options.log ?? (() => undefined) });
    emit("SIGTERM");
    emit("SIGINT");
    // Let the close promise and its `then` settle.
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    process.exit = realExit;
    process.removeAllListeners("SIGTERM");
    process.removeAllListeners("SIGINT");
  }
  return { closes, exits };
}

test("each_stop_signal_on_its_own_drains_rather_than_dying", async () => {
  // One assertion per signal, because a test that emits both is satisfied by
  // either: dropping SIGTERM — the one a container runtime actually sends, and
  // the whole reason this function exists — left the earlier version green.
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    const { closes, exits } = await underSignals((s) => {
      if (s === signal) process.emit(s);
    });
    assert.equal(closes, 1, `${signal} must drain`);
    assert.deepEqual(exits, [0], `${signal} must exit cleanly`);
  }
});

test("a_second_stop_signal_does_not_start_a_second_close", async () => {
  // Closing twice races the onClose hook that ends the pool.
  //
  // It must be two DIFFERENT signals. `process.once` already removes the
  // listener after the first call, so emitting SIGTERM twice exercises node
  // and not this code. SIGTERM then SIGINT is the realistic case: a runtime
  // sends SIGTERM, and somebody impatient at a terminal sends SIGINT while it
  // is still draining.
  const { closes, exits } = await underSignals((s) => process.emit(s));

  assert.equal(closes, 1);
  assert.deepEqual(exits, [0]);
});

test("a_failed_shutdown_logs_only_kind_and_SQLSTATE_without_personal_error_fields", async () => {
  const logs: string[] = [];
  const closeError = Object.assign(
    new Error("close-fault-message private-person@example.test"),
    {
      code: "08006",
      detail: "private-detail private-person@example.test",
      cause: new Error("private-cause private-person@example.test"),
    },
  );
  const result = await underSignals(
    (signal) => {
      if (signal === "SIGTERM") process.emit(signal);
    },
    {
      closeError,
      log: (message) => logs.push(message),
    },
  );
  assert.equal(result.closes, 1);
  assert.deepEqual(result.exits, [1]);
  const failure = logs.find((message) => /did not stop cleanly/.test(message));
  assert.ok(failure);
  assert.match(failure, /"type":"Error"/);
  assert.match(failure, /"code":"08006"/);
  assert.doesNotMatch(
    logs.join("\n"),
    /private-person@example.test|close-fault-message|private-detail|private-cause/,
  );
});

test("the_served_log_never_writes_down_a_sign_in_token", () => {
  // `GET /api/sign-in/redeem?token=…` carries the token in the query string,
  // and Fastify's default serializer logs the whole URL — so the default writes
  // a live credential for every sign-in. It stays live for its full 15 minutes:
  // that GET does not consume the token, because mail scanners follow links.
  //
  // This is the failure `serveConfig` refuses `ConsoleMailer` for, reached by
  // another door.
  const logged = SERVED_LOGGER.serializers.req({
    method: "GET",
    url: "/api/sign-in/redeem?token=SECRET-MAGIC-TOKEN-123",
  });

  assert.equal(logged.url, "/api/sign-in/redeem");
  assert.doesNotMatch(JSON.stringify(logged), /SECRET-MAGIC-TOKEN-123/);
  assert.doesNotMatch(JSON.stringify(logged), /token/);
  // The path is still there: a log that names no route is not a log.
  assert.equal(logged.method, "GET");
});

/** A served configuration pointed at a throwaway schema, with a silent mailer. */
function servedConfig(schema: string): ServeConfig {
  return {
    port: 0,
    trustedProxyHops: 1,
    host: "127.0.0.1",
    secret: "a-secret-that-is-long-enough-x-x",
    confirmationKey: "a-confirmation-key-that-is-long-enough-1234",
    databaseUrl: process.env["PULSE_DATABASE_URL"] as string,
    webOrigin: "https://pulse.example.org",
    schema,
    mailer: {
      sendClaimLink: async () => undefined,
      sendAccountNotice: async () => undefined,
      sendProofOfAction: async () => undefined,
    },
  };
}

/**
 * The real production wiring, against a real database.
 *
 * `serveConfig` above is argument-checking; this is the half that could be
 * wired to the wrong store, skip its migrations, or answer with cookies a
 * browser would drop. It drives the built server through `app.inject()` — no
 * port, no container — with a stub mailer in place of the provider.
 */
test(
  "the_served_wiring_migrates_its_database_and_signs_somebody_in",
  {
    skip: databaseSkip,
  },
  async (t) => {
    const { schema } = await throwawaySchema(t);
    const sent: { to: string; link: string }[] = [];

    const config: ServeConfig = {
      port: 0,
      trustedProxyHops: 1,
      host: "127.0.0.1",
      secret: "a-secret-that-is-long-enough-x-x",
      confirmationKey: "a-confirmation-key-that-is-long-enough-1234",
      databaseUrl: process.env["PULSE_DATABASE_URL"] as string,
      webOrigin: "https://pulse.example.org",
      schema,
      mailer: {
        sendClaimLink: async (to, link) => {
          sent.push({ to, link });
        },
        sendAccountNotice: async () => undefined,
        sendProofOfAction: async () => undefined,
      },
    };

    // No migration was run on this schema: buildServer owes that itself, because
    // nothing else runs before a container's first request.
    const { app, pool } = await buildServer(config, { log: () => undefined });
    t.after(async () => {
      await app.close();
    });

    // In the schema it was given, not wherever the connection happens to
    // point. Without this the tables could land in `public` and every
    // assertion below would still pass — while a deployment sharing one
    // database with something else had quietly written over it.
    const tables = await pool.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = $1",
      [schema],
    );
    const names = tables.rows.map((row) => row.table_name);
    assert.ok(
      names.includes("polls"),
      `polls not in ${schema}: ${String(names)}`,
    );
    assert.ok(
      names.includes("voter"),
      `voter not in ${schema}: ${String(names)}`,
    );

    // The allowlist is rows: this is the insert `CLAUDE.md` promises, so the
    // voter below is recorded as a member of a community. Without it they
    // would still sign in, with community null (ADR-0030).
    await allowDomain(pool, {
      community: "example-community",
      domain: "example.org",
    });

    const asked = await app.inject({
      method: "POST",
      url: "/api/sign-in",
      payload: { email: "ada@example.org" },
    });
    assert.equal(asked.statusCode, 200);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.to, "ada@example.org");
    // The link points at the configured client origin, not at the API.
    assert.ok(
      sent[0]?.link.startsWith("https://pulse.example.org/sign-in?token="),
      `link was ${sent[0]?.link}`,
    );

    const token = new URL(sent[0].link).searchParams.get("token");
    const clicked = await app.inject({
      method: "POST",
      url: "/api/sign-in/redeem",
      payload: { token },
    });
    assert.equal(clicked.statusCode, 200);
    assert.equal(clicked.json().voter.email, "ada@example.org");
    assert.equal(clicked.json().voter.community, "example-community");

    // Secure, because this one is served over https and a cookie without it is
    // readable by anyone on the path. `dev-server` is the only thing that turns
    // this off, and only because local development is plain http.
    const cookie = clicked.headers["set-cookie"];
    const header = Array.isArray(cookie) ? cookie.join(";") : String(cookie);
    assert.match(header, /Secure/);
    assert.match(header, /HttpOnly/);

    // The served wiring confirms a signed-in vote with the configured key
    // (ADR-0040): the stored code is that key's code for this account and
    // poll, and no account id sits beside the answer.
    await new PostgresVotingStore(pool).createPoll({
      id: "served",
      question: "Q",
      choices: ["A", "B"],
      method: "single",
    });
    const session = clicked.cookies.find(
      (c) => c.name === "__Host-pulse_session",
    );
    const cast = await app.inject({
      method: "POST",
      url: "/api/polls/served/votes",
      headers: { cookie: `__Host-pulse_session=${session?.value as string}` },
      payload: { ballot: [1] },
    });
    assert.equal(cast.statusCode, 200);
    assert.equal(cast.json().results.confirmedVoters, 1);
    const stored = await pool.query<{ voter_id: string; confirmation: string }>(
      "select voter_id, confirmation from vote where poll_id = 'served'",
    );
    const voterId = clicked.json().voter.id as string;
    assert.equal(
      stored.rows[0]?.confirmation,
      new ConfirmationKey(config.confirmationKey).codeFor(voterId, "served"),
    );
    assert.notEqual(stored.rows[0]?.voter_id, voterId);
  },
);

test(
  "the_served_server_trusts_the_configured_proxy_hops",
  { skip: databaseSkip },
  async (t) => {
    // serveConfig's value has to reach the server: two hops behind a host
    // edge take the client the edge observed, not the edge (#549).
    const { schema } = await throwawaySchema(t);
    const chain = {
      method: "GET" as const,
      url: "/test/ip",
      remoteAddress: "172.20.0.4", // nginx, the API's peer
      headers: { "x-forwarded-for": "203.0.113.10, 198.51.100.20, 10.0.0.7" },
    };
    const ipWith = async (hops: number) => {
      const { app } = await buildServer(
        { ...servedConfig(schema), trustedProxyHops: hops },
        { log: () => undefined },
      );
      t.after(async () => app.close());
      app.get("/test/ip", (request) => ({ ip: request.ip }));
      return (await app.inject(chain)).json();
    };
    assert.deepEqual(await ipWith(2), { ip: "198.51.100.20" });
    assert.deepEqual(await ipWith(1), { ip: "10.0.0.7" });
  },
);

test(
  "served_startup_purges_claim_rows_with_the_app_clock",
  { skip: databaseSkip },
  async (t) => {
    const { pool: seedPool, schema } = await throwawaySchema(t);
    const now = new Date("2026-11-11T12:00:00.123Z");
    const cutoff = new Date(now.getTime() - LINK_TTL_MS - USED_CLAIM_MARGIN_MS);
    await migrate(seedPool, { clock: () => now });
    const claims = new PostgresClaimStore(seedPool);
    const pending = async (
      tokenHash: string,
      expiresAt: Date,
    ): Promise<void> => {
      const inserted = await claims.putIfBelowCap(
        {
          tokenHash,
          kind: "email",
          subject: `${tokenHash}@example.test`,
          community: null,
          proofEmailsOptIn: false,
          createdAt: new Date(now.getTime() - LINK_TTL_MS),
          expiresAt,
        },
        1,
      );
      assert.equal(inserted, true);
    };

    await pending("expired", now);
    await pending("live", new Date(now.getTime() + 1));
    await pending("old-used", new Date(now.getTime() + 1));
    assert.equal(await claims.markUsed("old-used", cutoff), true);
    await pending("recent-used", new Date(now.getTime() + 1));
    assert.equal(
      await claims.markUsed("recent-used", new Date(cutoff.getTime() + 1)),
      true,
    );
    await seedPool.query(
      "insert into used_claim (token_hash, used_at) values ('legacy', null)",
    );

    const { app } = await buildServer(servedConfig(schema), {
      clock: () => now,
      log: () => undefined,
    });
    t.after(async () => app.close());

    assert.equal(await claims.byTokenHash("expired"), undefined);
    assert.ok(await claims.byTokenHash("live"));
    assert.equal(await claims.wasUsed("old-used"), false);
    assert.equal(await claims.wasUsed("recent-used"), true);
    assert.deepEqual(
      (
        await seedPool.query<{ used_at: Date }>(
          "select used_at from used_claim where token_hash = 'legacy'",
        )
      ).rows,
      [{ used_at: now }],
    );
  },
);

test(
  "a_startup_sweep_that_fails_is_logged_and_the_server_still_builds",
  { skip: databaseSkip },
  async (t) => {
    // The sweep is housekeeping. A lock timeout or a transient failure in it
    // must not exit the process: expired rows are retried on the next redeem
    // or startup. Make the sweep's first statement fail inside Postgres.
    const { pool: seedPool, schema } = await throwawaySchema(t);
    await migrate(seedPool);
    await seedPool.query(
      "create function refuse_claim_sweep() returns trigger language plpgsql" +
        " as $$ begin raise exception using errcode = '55P03'," +
        " message = 'sweep-fault private-person@example.test'; end $$",
    );
    await seedPool.query(
      "create trigger refuse_claim_sweep before delete on pending_claim" +
        " for each statement execute function refuse_claim_sweep()",
    );
    const warnings: string[] = [];

    const { app } = await buildServer(servedConfig(schema), {
      log: (message) => warnings.push(message),
    });
    t.after(async () => app.close());

    const failure = warnings.find((message) =>
      /the startup sign-in sweep failed/.test(message),
    );
    assert.ok(failure, warnings.join("\n"));
    assert.match(failure, /"code":"55P03"/);
    assert.doesNotMatch(
      warnings.join("\n"),
      /sweep-fault|private-person@example\.test/,
    );
    // Started and serving: a database-backed read answers.
    assert.equal(
      (
        await app.inject({
          method: "GET",
          url: "/api/polls?community=pulse-general",
        })
      ).statusCode,
      200,
    );
  },
);

test(
  "closing_the_server_closes_the_pool_it_opened",
  { skip: databaseSkip },
  async (t) => {
    // Nobody else holds this pool, so if `onClose` did not end it its idle
    // connections would keep the process alive after a SIGTERM drain — which
    // shows up as a container the runtime has to SIGKILL, not as a failure.
    const { schema } = await throwawaySchema(t);
    const { app, pool } = await buildServer(servedConfig(schema), {
      log: () => undefined,
    });

    assert.equal(pool.ended, false);
    await app.close();
    assert.equal(pool.ended, true);
  },
);

test(
  "a_start_that_fails_does_not_leave_its_pool_open",
  { skip: databaseSkip },
  async (t) => {
    // A pool left open after a failed start keeps the process alive, so the
    // container neither serves nor exits — and the message saying why the start
    // failed is never the thing anyone ends up looking at.
    const { schema } = await throwawaySchema(t);
    const config = servedConfig(schema);
    // A schema nobody created, so `migrate` throws inside the try, after the
    // pool is open. This is the only path that reaches that catch.
    config.schema = `${schema}_missing`;

    await assert.rejects(buildServer(config, { log: () => undefined }));
  },
);

test(
  "an_idle_connection_that_fails_is_reported_rather_than_fatal",
  { skip: databaseSkip },
  async (t) => {
    // An "error" event nobody listens for is an uncaught exception, so one
    // dropped pooled connection would take the whole server down.
    const { schema } = await throwawaySchema(t);
    const warnings: string[] = [];
    const { app, pool } = await buildServer(servedConfig(schema), {
      log: (message) => warnings.push(message),
    });
    t.after(async () => {
      await app.close();
    });

    pool.emit(
      "error",
      Object.assign(
        new Error("connection terminated for private-person@example.test"),
        { code: "08006", detail: "private-person@example.test" },
      ),
    );

    assert.equal(warnings.length, 1);
    assert.match(String(warnings[0]), /"type":"Error"/);
    assert.match(String(warnings[0]), /08006/);
    assert.doesNotMatch(
      String(warnings[0]),
      /private-person@example.test|connection terminated/,
    );
  },
);

test(
  "the_served_wiring_answers_a_mail_outage_as_a_refusal",
  {
    skip: databaseSkip,
  },
  async (t) => {
    // The whole of ADR-0027, end to end through the real production wiring:
    // a provider that will not take the message is a 503 somebody can retry,
    // never the 500 that would be logged and alerted on as a bug in pulse.
    const { schema } = await throwawaySchema(t);
    const config: ServeConfig = {
      port: 0,
      trustedProxyHops: 1,
      host: "127.0.0.1",
      secret: "a-secret-that-is-long-enough-x-x",
      confirmationKey: "a-confirmation-key-that-is-long-enough-1234",
      databaseUrl: process.env["PULSE_DATABASE_URL"] as string,
      webOrigin: "https://pulse.example.org",
      schema,
      mailer: {
        sendClaimLink: () => {
          throw new MailSendError("the mail provider could not be reached");
        },
        sendAccountNotice: async () => undefined,
        sendProofOfAction: async () => undefined,
      },
    };

    const { app, pool } = await buildServer(config, { log: () => undefined });
    t.after(async () => {
      await app.close();
    });
    await allowDomain(pool, {
      community: "example-community",
      domain: "example.org",
    });

    const asked = await app.inject({
      method: "POST",
      url: "/api/sign-in",
      payload: { email: "ada@example.org" },
    });
    assert.equal(asked.statusCode, 503);
    assert.equal(asked.json().error, "send_failed");
  },
);

test("the_owner_email_is_optional_normalised_and_never_guessed", () => {
  // ADR-0037: unset or blank grants nobody; a set address is the owner.
  assert.equal(serveConfig(COMPLETE).ownerEmail, undefined);
  assert.equal(
    serveConfig({ ...COMPLETE, PULSE_OWNER_EMAIL: "   " }).ownerEmail,
    undefined,
  );
  assert.equal(
    serveConfig({ ...COMPLETE, PULSE_OWNER_EMAIL: "  Owner@Example.ORG " })
      .ownerEmail,
    "owner@example.org",
  );
});

test("a_malformed_owner_email_refuses_the_start_without_repeating_it", () => {
  // Running with no owner because of a typo would look like a working
  // configuration until the owner tried to use it.
  for (const value of [
    "zq-typo",
    "zq-typo@",
    "@zq-typo.example",
    "z q@zq-typo.example",
  ]) {
    assert.throws(
      () => serveConfig({ ...COMPLETE, PULSE_OWNER_EMAIL: value }),
      (error: unknown) =>
        error instanceof Error &&
        /PULSE_OWNER_EMAIL/.test(error.message) &&
        !error.message.includes(value),
      `"${value}" must be refused`,
    );
  }
});

test("the_served_log_never_writes_down_whose_permission_changed", () => {
  // A posting-permission path carries the account id it changes, and account
  // ids stay out of logs (ADR-0037).
  for (const url of [
    "/api/posting-permissions/acct-123",
    "/api/posting-permissions/acct-123?x=1",
    "/API/Posting-Permissions/acct-123",
  ]) {
    const logged = SERVED_LOGGER.serializers.req({ method: "PUT", url });
    assert.equal(logged.url, "/api/posting-permissions/:voterId");
    assert.doesNotMatch(JSON.stringify(logged), /acct-123/);
  }
  // Other paths are untouched.
  assert.equal(
    SERVED_LOGGER.serializers.req({ method: "GET", url: "/api/polls/p1" }).url,
    "/api/polls/p1",
  );
});

test(
  "the_served_wiring_publishes_from_its_web_origin_and_knows_its_owner",
  { skip: databaseSkip },
  async (t) => {
    const { schema } = await throwawaySchema(t);
    const sent: string[] = [];
    const config: ServeConfig = {
      ...servedConfig(schema),
      ownerEmail: "owner@example.org",
      mailer: {
        sendClaimLink: async (_to, link) => {
          sent.push(link);
        },
        sendAccountNotice: async () => undefined,
        sendProofOfAction: async () => undefined,
      },
    };
    const { app } = await buildServer(config, { log: () => undefined });
    t.after(async () => {
      await app.close();
    });

    const signIn = async (email: string) => {
      await app.inject({
        method: "POST",
        url: "/api/sign-in",
        payload: { email },
      });
      const token = new URL(sent.at(-1) as string).searchParams.get("token");
      const redeemed = await app.inject({
        method: "POST",
        url: "/api/sign-in/redeem",
        payload: { token },
      });
      const session = redeemed.cookies.find(
        (c) => c.name === "__Host-pulse_session",
      );
      return {
        cookie: `__Host-pulse_session=${session?.value as string}`,
        id: redeemed.json().voter.id as string,
      };
    };
    const owner = await signIn("owner@example.org");
    const guest = await signIn("guest@example.org");

    // The owner flag on /api/me comes from the same configuration, with
    // password sign-in off (ADR-0052 decisions 12 and 13).
    for (const [who, isOwner] of [
      [owner, true],
      [guest, false],
    ] as const) {
      const me = await app.inject({
        url: "/api/me",
        headers: { cookie: who.cookie },
      });
      assert.equal(me.json().owner, isOwner);
      assert.equal(me.json().hasPassword, false);
    }

    const context = await app.inject({
      url: "/api/poll-creation/context",
      headers: { cookie: owner.cookie },
    });
    assert.equal(context.statusCode, 200);
    assert.equal(context.json().canPostUnlimited, true);

    const publish = (origin: string) =>
      app.inject({
        method: "POST",
        url: "/api/polls",
        headers: {
          cookie: guest.cookie,
          origin,
          "content-type": "application/json",
          "idempotency-key": "6f9d3c1e-8a2b-4c5d-9e0f-112233445566",
        },
        payload: {
          question: "Served?",
          choices: ["Yes", "No"],
          method: "single",
          purposeAcknowledgement: "community-purpose-v1",
        },
      });
    // The origin is the configured web origin, not whatever the request says.
    assert.equal((await publish("https://evil.example")).statusCode, 403);
    const created = await publish("https://pulse.example.org");
    assert.equal(created.statusCode, 201, created.body);
    assert.equal(created.json().poll.community.id, "pulse-general");

    const granted = await app.inject({
      method: "PUT",
      url: `/api/posting-permissions/${guest.id}`,
      headers: {
        cookie: owner.cookie,
        origin: "https://pulse.example.org",
        "content-type": "application/json",
      },
      payload: { permission: "unlimited_posting" },
    });
    assert.equal(granted.statusCode, 204);
  },
);

for (const code of ["28000", "28P01", "XX000"]) {
  test(`unexpected_startup_database_fault_does_not_log_personal_message_or_cause_${code}`, () => {
    // A nonexistent user produces 28000 with trust authentication, but 28P01
    // with CI's password authentication. Inject the fault at the pool seam so
    // this tests the real entry point regardless of the database or its auth.
    const pg = pathToFileURL(createRequire(import.meta.url).resolve("pg")).href;
    const preload = `import pg from ${JSON.stringify(pg)};
      pg.Pool.prototype.connect = async () => {
        throw Object.assign(new Error("startup-fault-message private-person@example.test"), {
          code: ${JSON.stringify(code)}, detail: "private-detail private-person@example.test",
          cause: Object.assign(new Error("private-cause private-person@example.test"), { code: "08006" })
        });
      };`;
    const timeoutMs = 30_000;
    const child = spawnSync(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(preload)}`,
        fileURLToPath(new URL("../src/main.js", import.meta.url)),
      ],
      {
        encoding: "utf8",
        timeout: timeoutMs,
        killSignal: "SIGKILL",
        env: { ...process.env, ...COMPLETE, NODE_ENV: "test" },
      },
    );
    const stderrTail = child.stderr?.slice(-2000) || "(empty)";
    const exit =
      `Pulse startup child (timeout ${timeoutMs} ms, exit code ${child.status}, signal ${child.signal})\n` +
      `stderr tail: ${stderrTail}`;
    if (child.error)
      throw new Error(`${exit}\n${child.error.message}`, {
        cause: child.error,
      });
    assert.equal(child.status, 1, exit);
    assert.equal(
      child.stderr,
      `pulse could not start: {"type":"Error","code":"${code}"}\n` +
        '  caused by: {"type":"Error","code":"08006"}\n',
      exit,
    );
    assert.doesNotMatch(
      child.stderr + child.stdout,
      /private-person@example.test|startup-fault-message|private-detail|private-cause/,
    );
  });
}

test(
  "the_served_wiring_trusts_exactly_the_web_origin_for_MCP",
  { skip: databaseSkip },
  async (t) => {
    const { schema } = await throwawaySchema(t);
    const config: ServeConfig = {
      port: 0,
      trustedProxyHops: 1,
      host: "127.0.0.1",
      secret: "a-secret-that-is-long-enough-x-x",
      confirmationKey: "a-confirmation-key-that-is-long-enough-1234",
      databaseUrl: process.env["PULSE_DATABASE_URL"] as string,
      webOrigin: "https://pulse.example.org",
      schema,
      mailer: {
        sendClaimLink: async () => undefined,
        sendAccountNotice: async () => undefined,
        sendProofOfAction: async () => undefined,
      },
    };
    const { app } = await buildServer(config, { log: () => undefined });
    t.after(() => app.close());
    const listening = new URL(await app.listen({ host: "127.0.0.1", port: 0 }));
    const list = (headers: Record<string, string | undefined>) =>
      app.inject({
        method: "POST",
        url: "/api/mcp",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          ...headers,
        },
        payload: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      });
    // As nginx forwards a browser's request on the public origin: before
    // this wiring, every one of these was refused.
    const served = await list({
      host: "pulse.example.org",
      origin: "https://pulse.example.org",
    });
    assert.equal(served.statusCode, 200, served.body);
    assert.match(served.body, /get_public_votes/);
    assert.equal(
      (
        await list({
          host: "PULSE.example.org",
          origin: "https://pulse.example.org",
        })
      ).statusCode,
      200,
    );
    for (const foreign of [
      { host: "evil.example", origin: "https://pulse.example.org" },
      { host: "pulse.example.org", origin: "https://evil.example" },
      { host: "pulse.example.org:8443", origin: undefined },
      // nginx forwards the client's Host, so the API's own listener must
      // not be a way in once a public origin is configured.
      { host: listening.host, origin: undefined },
      { host: `localhost:${listening.port}`, origin: undefined },
      { host: "127.0.0.1:8080", origin: undefined },
    ]) {
      assert.equal((await list(foreign)).statusCode, 403);
    }
  },
);
