import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { InMemoryPollStore, MockLlmAdapter } from "../src/index.js";

describe("InMemoryPollStore", () => {
  it("starts a session with the static opening prompt and zero token usage", () => {
    const store = new InMemoryPollStore();
    const session = store.createSession("park-upgrade", "voter-1");
    assert.ok(session);
    assert.equal(session.state, "conversing");
    assert.equal(session.turnCount, 0);
    assert.equal(session.usage.inputTokens, 0);
    assert.equal(session.messages.length, 1);
    assert.equal(session.messages[0]?.role, "assistant");
  });

  it("records one vote per voter per poll, replaces prior vote, and discards transcript", () => {
    const store = new InMemoryPollStore();
    const first = store.createSession("park-upgrade", "voter-1");
    assert.ok(first);
    first.messages.push({
      role: "user",
      content: "My kids love swings and need a better playground.",
      createdAt: new Date().toISOString(),
    });

    const recorded = store.recordVote(first.id, "playground");
    assert.equal(recorded.state, "recorded");
    assert.equal(recorded.recordedOptionId, "playground");
    assert.equal(recorded.messages.length, 1);
    assert.ok(!recorded.messages[0]?.content.includes("swings"));

    // Same voter starts a new chat and changes vote to lighting.
    const second = store.createSession("park-upgrade", "voter-1");
    assert.ok(second);
    store.recordVote(second.id, "lighting");

    const results = store.getResults("park-upgrade");
    assert.ok(results);
    assert.equal(results.totalVotes, 1);
    assert.equal(
      results.counts.find((c) => c.optionId === "playground")?.count,
      0,
    );
    assert.equal(
      results.counts.find((c) => c.optionId === "lighting")?.count,
      1,
    );
  });

  it("rejects recording an invalid optionId", () => {
    const store = new InMemoryPollStore();
    const session = store.createSession("park-upgrade", "voter-1");
    assert.ok(session);
    assert.throws(
      () => store.recordVote(session.id, "nonexistent"),
      /Invalid option/,
    );
  });

  it("adds arbitrary new options with case-insensitive deduplication and ranks trending by votes", () => {
    const store = new InMemoryPollStore();
    const first = store.addOption("park-upgrade", {
      label: "Pickleball courts",
      description: "Four lighted outdoor courts.",
    });
    assert.ok(first);
    assert.equal(first.created, true);

    const dup = store.addOption("park-upgrade", {
      label: "  pickleball   COURTS ",
    });
    assert.ok(dup);
    assert.equal(dup.created, false);
    assert.equal(dup.option.id, first.option.id);

    const sess = store.createSession("park-upgrade", "voter-1");
    assert.ok(sess);
    store.recordVote(sess.id, first.option.id);

    const trending = store.getTrendingThemes("park-upgrade");
    assert.ok(trending);
    assert.equal(trending.totalVotes, 1);
    assert.equal(trending.themes[0]?.optionId, first.option.id);
    assert.equal(trending.themes[0]?.rank, 1);
  });
});

describe("MockLlmAdapter", () => {
  it("proposes a matching category for clear free-form input", async () => {
    const store = new InMemoryPollStore();
    const poll = store.getPoll("park-upgrade");
    assert.ok(poll);
    const adapter = new MockLlmAdapter();

    const result = await adapter.categorizeTurn({
      poll,
      messages: [
        {
          role: "user",
          content: "It gets way too dark on the walking trail at night.",
          createdAt: "",
        },
      ],
    });

    assert.equal(result.proposal?.optionId, "lighting");
    assert.ok(result.usage.inputTokens > 0);
    assert.ok(result.usage.outputTokens > 0);
  });

  it("asks a follow-up instead of guessing on unclear input", async () => {
    const store = new InMemoryPollStore();
    const poll = store.getPoll("park-upgrade");
    assert.ok(poll);
    const adapter = new MockLlmAdapter();

    const result = await adapter.categorizeTurn({
      poll,
      messages: [
        {
          role: "user",
          content: "I just like going outside sometimes.",
          createdAt: "",
        },
      ],
    });

    assert.equal(result.proposal, null);
  });
});
