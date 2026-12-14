import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildServer,
  InMemoryPollStore,
  MockLlmAdapter,
  type PollStore,
} from "../src/index.js";

/** Every PollStore method answers with a Promise, as a database store does. */
function asyncStore(
  inner: InMemoryPollStore,
  failBallots: () => boolean,
  beforeGetSession?: () => Promise<void>,
) {
  return new Proxy(inner, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        await Promise.resolve();
        if (prop === "getSession") await beforeGetSession?.();
        if (prop === "recordBallot" && failBallots()) {
          throw new Error("connection terminated");
        }
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  }) as PollStore;
}

describe("PollStore returning promises", () => {
  it("rejects an overlapping message while getSession is pending at a one-turn limit", async () => {
    const inner = new InMemoryPollStore();
    const voterId = "test-voter";
    const session = inner.createSession("park-upgrade", voterId, 1);
    assert.ok(session);

    let signalReadStarted = () => {};
    const readStarted = new Promise<void>((resolve) => {
      signalReadStarted = resolve;
    });
    let releaseRead = () => {};
    const heldRead = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let firstRead = true;
    const store = asyncStore(
      inner,
      () => false,
      async () => {
        if (!firstRead) return;
        firstRead = false;
        signalReadStarted();
        await heldRead;
      },
    );
    const app = buildServer({ store, llm: new MockLlmAdapter() });
    const url = `/api/sessions/${session.id}`;
    const headers = { cookie: `poll_voter_id=${voterId}` };
    const sendMessage = (content: string) =>
      app.inject({
        method: "POST",
        url: `${url}/messages`,
        headers,
        payload: { content },
      });

    const pending = sendMessage("I'd like better lighting");
    try {
      await Promise.race([
        readStarted,
        pending.then(() =>
          assert.fail("Message finished before getSession began"),
        ),
      ]);
      const overlap = await sendMessage("I'd like a playground");
      assert.equal(overlap.statusCode, 409);
      releaseRead();
      assert.equal((await pending).statusCode, 200);
      const current = await app.inject({ method: "GET", url, headers });
      assert.equal(current.statusCode, 200);
      assert.equal(
        current.json<{ session: { turnCount: number } }>().session.turnCount,
        1,
      );
      assert.equal((await sendMessage("One more message")).statusCode, 429);
    } finally {
      releaseRead();
      await pending;
      await app.close();
    }
  });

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
