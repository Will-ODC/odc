import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Fastify from "fastify";
import {
  createCookieCallerIdentityResolver,
  parseCookies,
  resolveAllowedEmbedOrigins,
  signEmbedId,
  verifyEmbedSessionCookie,
} from "../src/http-auth.js";

describe("parseCookies", () => {
  it("trims cookies, decodes values, and skips malformed entries", () => {
    assert.deepEqual(
      parseCookies(" voter = Ada%20Lovelace ; bad=%ZZ; flag; token = a%3Db "),
      { voter: "Ada Lovelace", token: "a=b" },
    );
  });

  it("returns an empty object for a missing header", () => {
    assert.deepEqual(parseCookies(undefined), {});
  });
});

describe("createCookieCallerIdentityResolver", () => {
  it("reads voter cookies and only gives a nonblank header precedence when enabled", async (t) => {
    const app = Fastify();
    t.after(() => app.close());
    const cookieOnly = createCookieCallerIdentityResolver();
    const headerOverride = createCookieCallerIdentityResolver(true);
    app.get("/", async (req) => ({
      cookieOnly: cookieOnly.readVoterId(req) ?? null,
      headerOverride: headerOverride.readVoterId(req) ?? null,
    }));

    const cookie = "poll_voter_id=cookie%20voter";
    const overridden = await app.inject({
      url: "/",
      headers: { cookie, "x-voter-id": "  header-voter  " },
    });
    assert.deepEqual(overridden.json(), {
      cookieOnly: "cookie voter",
      headerOverride: "header-voter",
    });

    const blankOverride = await app.inject({
      url: "/",
      headers: { cookie, "x-voter-id": "   " },
    });
    assert.deepEqual(blankOverride.json(), {
      cookieOnly: "cookie voter",
      headerOverride: "cookie voter",
    });

    const embedOnly = await app.inject({
      url: "/",
      headers: {
        cookie: `poll_embed_session=${signEmbedId("embed-session_123", "secret")}`,
      },
    });
    assert.deepEqual(embedOnly.json(), {
      cookieOnly: null,
      headerOverride: null,
    });
    assert.equal(embedOnly.headers["set-cookie"], undefined);
  });
});

describe("embed session cookies", () => {
  const embedId = "embed-session_123";
  const secret = "test-cookie-secret";

  it("verifies a signed embed ID with the same secret", () => {
    assert.equal(
      verifyEmbedSessionCookie(signEmbedId(embedId, secret), secret),
      embedId,
    );
  });

  it("rejects a tampered signature or a different secret", () => {
    const signed = signEmbedId(embedId, secret);
    const replacement = signed.endsWith("A") ? "B" : "A";
    const tampered = signed.slice(0, -1) + replacement;
    assert.equal(verifyEmbedSessionCookie(tampered, secret), null);
    assert.equal(verifyEmbedSessionCookie(signed, "wrong-secret"), null);
  });

  it("rejects missing and malformed cookies", () => {
    for (const raw of [
      undefined,
      "",
      embedId,
      `${embedId}.`,
      `${signEmbedId(embedId, secret)}.extra`,
      signEmbedId("short", secret),
      signEmbedId("a".repeat(65), secret),
      signEmbedId("invalid!char_id", secret),
    ]) {
      assert.equal(verifyEmbedSessionCookie(raw, secret), null);
    }
  });
});

describe("resolveAllowedEmbedOrigins", () => {
  it("prefers a custom list over the environment", () => {
    const custom = ["https://poll.example", "https://embed.example"];
    assert.deepEqual(
      resolveAllowedEmbedOrigins(custom, {
        POLL_AGENT_ALLOWED_ORIGINS: "https://env.example",
      }),
      new Set(custom),
    );
  });

  it("trims and deduplicates the environment CSV when no custom origins are supplied", () => {
    assert.deepEqual(
      resolveAllowedEmbedOrigins([], {
        POLL_AGENT_ALLOWED_ORIGINS:
          " https://poll.example, , https://embed.example, https://poll.example ",
      }),
      new Set(["https://poll.example", "https://embed.example"]),
    );
  });

  it("uses the local defaults when neither source supplies origins", () => {
    const defaults = new Set([
      "http://127.0.0.1:5174",
      "http://localhost:5174",
    ]);
    assert.deepEqual(resolveAllowedEmbedOrigins(undefined, {}), defaults);
    assert.deepEqual(
      resolveAllowedEmbedOrigins([], { POLL_AGENT_ALLOWED_ORIGINS: " , " }),
      defaults,
    );
  });
});
