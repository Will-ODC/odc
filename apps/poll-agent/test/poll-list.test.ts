import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { castListBallots } from "./poll-list-cases.js";
import { computeResults, computeTrending } from "../src/domain.js";
import { buildServer, InMemoryPollStore, SEEDED_POLLS } from "../src/index.js";

const LEAKS = ["createdBy", "pulse:me", "keywords", "puppy", "v-secret"];
const MCP_LIST = {
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name: "list_polls", arguments: {} },
};

async function assertLists(
  app: ReturnType<typeof buildServer>,
  polls: typeof SEEDED_POLLS,
  votes: Record<string, [number, string[]]> = {},
) {
  const [httpRes, mcpRes] = await Promise.all([
    app.inject("/api/polls"),
    app.inject({ method: "POST", url: "/api/mcp", payload: MCP_LIST }),
  ]);
  assert.deepEqual([httpRes.statusCode, mcpRes.statusCode], [200, 200]);
  const mcp = mcpRes.json<{
    result: { content: { text: string }[]; structuredContent: unknown };
  }>().result;
  const parsedText = mcp.content.map((c) => JSON.parse(c.text));
  assert.deepEqual(parsedText, [mcp.structuredContent]);
  const expectedMcp: unknown[] = [];
  const expectedHttp: unknown[] = [];
  for (const p of polls) {
    const [totalVotes, order] = votes[p.id] ?? [0, p.options.map((o) => o.id)];
    const themes = order.map((optionId, i) => {
      const o = p.options.find((opt) => opt.id === optionId);
      assert.ok(o);
      return { optionId, label: o.label, summary: o.description, rank: i + 1 };
    });
    const common = {
      id: p.id,
      title: p.title,
      prompt: p.prompt,
      method: p.method,
      ...(p.methodParams ? { methodParams: p.methodParams } : {}),
      totalVotes,
      themes,
    };
    expectedMcp.push(common);
    const category = p.category ?? "community";
    expectedHttp.push({ ...common, category, optionCount: p.options.length });
  }
  assert.deepEqual(httpRes.json(), { polls: expectedHttp });
  assert.deepEqual(mcp.structuredContent, { polls: expectedMcp });
  const raw = httpRes.body + mcpRes.body;
  for (const leak of LEAKS) assert.ok(!raw.includes(leak), leak);
}

describe("Poll list summaries (GET /api/polls and MCP list_polls)", () => {
  it("keeps HTTP/MCP shapes, order, zero votes, and rankings", async (t) => {
    const base = SEEDED_POLLS[0];
    assert.ok(base);
    const own = { ...base, id: "creator-poll", createdBy: "pulse:me" };
    const store = new InMemoryPollStore();
    store.createPoll(own);
    const polls = [...SEEDED_POLLS, own];
    const app = buildServer({ auth: null, embed: null, store });
    t.after(() => app.close());
    await assertLists(app, polls);
    const voter = store.createSession("park-upgrade", "v-secret");
    assert.ok(voter);
    store.recordVote(voter.id, "dog-park");
    await castListBallots(store);
    await assertLists(app, polls, {
      "park-upgrade": [1, ["dog-park", "playground", "lighting", "other"]],
      "meeting-format": [2, ["async", "hybrid", "in-person", "other"]],
      "transit-priority": [2, ["bike-lanes", "parking", "bus-freq", "other"]],
      "park-satisfaction": [3, ["library", "parks", "trails", "other"]],
    });
  });

  it("keeps a pending list consistent when an option is added", () => {
    const store = new InMemoryPollStore();
    const [listed] = store.listPollsWithTrends();
    assert.ok(listed);
    assert.ok(store.addOption(listed.poll.id, { label: "Pond" })?.created);
    assert.equal(listed.poll.options.length, listed.trends.themes.length);
  });

  it("keeps first-choice trends distinct from the ranked runoff winner", () => {
    const poll = SEEDED_POLLS.find((p) => p.id === "transit-priority");
    assert.ok(poll);
    const parking = [{ optionId: "parking", value: 1 }];
    const bus = [{ optionId: "bus-freq", value: 1 }];
    // The bus wins on transfers. Pair order alone does not determine rank.
    const bike = [
      { optionId: "bus-freq", value: 2 },
      { optionId: "bike-lanes", value: 1 },
    ];
    const ballots = [parking, parking, parking, bus, bus, bike, bike];
    const results = computeResults(poll, ballots);
    assert.equal(results.methodResults.winnerOptionId, "bus-freq");
    const trends = computeTrending(poll, ballots);
    assert.equal(trends.themes[0]?.optionId, "parking");
  });
});
