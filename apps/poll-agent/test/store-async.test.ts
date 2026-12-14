import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildServer,
  InMemoryPollStore,
  type PollStore,
} from "../src/index.js";

/** Every PollStore method answers with a Promise, as a database store does. */
function asyncStore(inner: InMemoryPollStore, failBallots: () => boolean) {
  return new Proxy(inner, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        await Promise.resolve();
        if (prop === "recordBallot" && failBallots()) {
          throw new Error("connection terminated");
        }
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  }) as PollStore;
}

describe("PollStore returning promises", () => {
  it("serves polls, MCP and ballots; storage failures are 500, invalid ballots 400", async () => {
    let failing = false;
    const app = buildServer({
      store: asyncStore(new InMemoryPollStore(), () => failing),
    });
    try {
      const polls = await app.inject({ method: "GET", url: "/api/polls" });
      const body = polls.json() as { polls: Array<{ themes: unknown[] }> };
      assert.equal(body.polls.length, 6);
      assert.ok((body.polls[0]?.themes.length ?? 0) >= 3);

      const mcp = await app.inject({
        method: "POST",
        url: "/api/mcp",
        payload: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "list_polls", arguments: {} },
        },
      });
      const rpc = mcp.json() as {
        result: { structuredContent: { polls: unknown[] } };
      };
      assert.equal(rpc.result.structuredContent.polls.length, 6);

      const created = await app.inject({
        method: "POST",
        url: "/api/polls/park-upgrade/sessions",
      });
      const cookie = String(created.headers["set-cookie"]).split(";")[0] ?? "";
      const { session } = created.json() as { session: { id: string } };
      const ballot = (optionId: string) =>
        app.inject({
          method: "POST",
          url: `/api/sessions/${session.id}/ballot`,
          headers: { cookie },
          payload: { pairs: [{ optionId, value: 1 }] },
        });

      assert.equal((await ballot("bogus")).statusCode, 400);
      assert.equal((await ballot("lighting")).statusCode, 200);
      failing = true;
      const failed = await ballot("playground");
      assert.equal(failed.statusCode, 500);
      assert.doesNotMatch(failed.body, /connection terminated/);
    } finally {
      await app.close();
    }
  });
});
