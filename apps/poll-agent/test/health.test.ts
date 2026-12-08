import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildServer } from "../src/index.js";

describe("GET /api/health", () => {
  it("returns ok status for poll-agent", async () => {
    const app = buildServer();
    try {
      const response = await app.inject({ method: "GET", url: "/api/health" });
      assert.equal(response.statusCode, 200);
      assert.deepEqual(response.json(), {
        status: "ok",
        service: "poll-agent",
      });
    } finally {
      await app.close();
    }
  });
});
