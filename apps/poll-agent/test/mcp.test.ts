import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildServer, InMemoryPollStore } from "../src/index.js";

describe("MCP Streamable HTTP endpoint (POST /api/mcp)", () => {
  it("handles initialize, notifications/initialized, tools/list, and tools/call end-to-end", async () => {
    const store = new InMemoryPollStore();
    const app = buildServer({ store });
    try {
      const initRes = await app.inject({
        method: "POST",
        url: "/api/mcp",
        payload: { jsonrpc: "2.0", id: 1, method: "initialize" },
      });
      assert.equal(initRes.statusCode, 200);
      const initBody = initRes.json() as {
        result: { protocolVersion: string; serverInfo: { name: string } };
      };
      assert.equal(initBody.result.serverInfo.name, "@odc/poll-agent");

      const notifRes = await app.inject({
        method: "POST",
        url: "/api/mcp",
        payload: { jsonrpc: "2.0", method: "notifications/initialized" },
      });
      assert.equal(notifRes.statusCode, 202);

      const listRes = await app.inject({
        method: "POST",
        url: "/api/mcp",
        payload: { jsonrpc: "2.0", id: 2, method: "tools/list" },
      });
      assert.equal(listRes.statusCode, 200);
      const tools = (
        listRes.json() as { result: { tools: Array<{ name: string }> } }
      ).result.tools.map((t) => t.name);
      assert.deepEqual(tools, [
        "list_polls",
        "get_poll",
        "get_results",
        "get_comments",
        "add_option",
      ]);

      // Call list_polls, get_poll, add_option, and get_results.
      const pollsCall = await app.inject({
        method: "POST",
        url: "/api/mcp",
        payload: {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "list_polls", arguments: {} },
        },
      });
      assert.equal(pollsCall.statusCode, 200);
      const listed = (
        pollsCall.json() as {
          result: { structuredContent: { polls: Array<{ id: string }> } };
        }
      ).result.structuredContent.polls;
      assert.ok(listed.some((p) => p.id === "park-satisfaction"));

      const addCall = await app.inject({
        method: "POST",
        url: "/api/mcp",
        payload: {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "add_option",
            arguments: { pollId: "park-upgrade", label: "Community garden" },
          },
        },
      });
      assert.equal(addCall.statusCode, 200);
      assert.equal(
        (
          addCall.json() as {
            result: { structuredContent: { created: boolean } };
          }
        ).result.structuredContent.created,
        true,
      );

      const resultsCall = await app.inject({
        method: "POST",
        url: "/api/mcp",
        payload: {
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: {
            name: "get_results",
            arguments: { pollId: "park-upgrade" },
          },
        },
      });
      assert.equal(resultsCall.statusCode, 200);
      assert.equal(
        (
          resultsCall.json() as {
            result: { structuredContent: { results: { method: string } } };
          }
        ).result.structuredContent.results.method,
        "single",
      );
    } finally {
      await app.close();
    }
  });

  it("enforces strict schemas, operational isError, JSON-RPC errors, and Origin allowlist", async () => {
    const app = buildServer();
    try {
      // Untrusted Origin rejected with 403.
      const badOrigin = await app.inject({
        method: "POST",
        url: "/api/mcp",
        headers: { origin: "https://evil.example" },
        payload: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      });
      assert.equal(badOrigin.statusCode, 403);

      // Unknown poll returns operational isError: true.
      const missingPoll = await app.inject({
        method: "POST",
        url: "/api/mcp",
        payload: {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "get_poll", arguments: { pollId: "nope" } },
        },
      });
      assert.equal(missingPoll.statusCode, 200);
      assert.equal(
        (missingPoll.json() as { result: { isError?: boolean } }).result
          .isError,
        true,
      );

      // Extra unexpected argument rejected with -32602.
      const extraArg = await app.inject({
        method: "POST",
        url: "/api/mcp",
        payload: {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "get_poll",
            arguments: { pollId: "park-upgrade", extra: true },
          },
        },
      });
      assert.equal(
        (extraArg.json() as { error: { code: number } }).error.code,
        -32602,
      );

      // Unknown tool rejected with -32601.
      const badTool = await app.inject({
        method: "POST",
        url: "/api/mcp",
        payload: {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "cast_vote_unconfirmed", arguments: {} },
        },
      });
      assert.equal(
        (badTool.json() as { error: { code: number } }).error.code,
        -32601,
      );

      // Malformed JSON-RPC rejected with -32600.
      const badRpc = await app.inject({
        method: "POST",
        url: "/api/mcp",
        payload: { hello: "world" },
      });
      assert.equal(
        (badRpc.json() as { error: { code: number } }).error.code,
        -32600,
      );
    } finally {
      await app.close();
    }
  });
});
