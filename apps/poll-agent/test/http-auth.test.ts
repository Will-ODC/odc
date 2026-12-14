import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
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
