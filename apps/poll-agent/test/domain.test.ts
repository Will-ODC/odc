import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { InMemoryPollStore, MockLlmAdapter } from "../src/index.js";

describe("InMemoryPollStore", () => {
  it("offers Other / Unsure with the same keywords on every seeded poll", () => {
    const store = new InMemoryPollStore();
    for (const poll of store.listPolls()) {
      const other = poll.options.find((option) => option.id === "other");
      assert.ok(other, poll.id);
      assert.equal(other.label, "Other / Unsure", poll.id);
      assert.deepEqual(other.keywords, [
        "other",
        "unsure",
        "neither",
        "none",
        "undecided",
      ]);
    }
  });

  it("accepts an exclusive Other / Unsure answer for all four methods", () => {
    const store = new InMemoryPollStore();
    const scorePoll = store.getPoll("park-satisfaction");
    assert.ok(scorePoll);
    const customScoreStore = new InMemoryPollStore([
      { ...scorePoll, methodParams: { minScore: 2, maxScore: 5 } },
    ]);
    const cases = [
      [store, "park-upgrade", 1],
      [store, "site-roadmap", 1],
      [store, "transit-priority", 1],
      [customScoreStore, scorePoll.id, 2],
    ] as const;
    for (const [pollStore, pollId, value] of cases) {
      const session = pollStore.createSession(pollId, "voter-1");
      assert.ok(session);
      const pairs = [{ optionId: "other", value }];
      assert.deepEqual(
        pollStore.recordBallot(session.id, pairs).recordedBallot,
        pairs,
      );
      assert.throws(() =>
        pollStore.recordBallot(session.id, [
          { optionId: "other", value: value + 1 },
        ]),
      );
      assert.deepEqual(pollStore.getVoterBallot(pollId, "voter-1"), pairs);
    }
    const directSession = customScoreStore.createSession(
      scorePoll.id,
      "voter-2",
    );
    assert.ok(directSession);
    assert.deepEqual(
      customScoreStore.recordVote(directSession.id, "other").recordedBallot,
      [{ optionId: "other", value: 2 }],
    );
  });

  it("rejects a mixed Other / Unsure answer for all four methods", () => {
    const store = new InMemoryPollStore();
    const cases = [
      ["park-upgrade", "lighting", 1],
      ["site-roadmap", "in-chat-charts", 1],
      ["transit-priority", "bus-freq", 2],
      ["park-satisfaction", "trails", 3],
    ] as const;
    for (const [pollId, optionId, value] of cases) {
      const session = store.createSession(pollId, "voter-1");
      assert.ok(session);
      assert.throws(
        () =>
          store.recordBallot(session.id, [
            { optionId: "other", value: 1 },
            { optionId, value },
          ]),
        { message: "Other / Unsure can't be combined with other answers." },
      );
      assert.equal(store.getVoterBallot(pollId, "voter-1"), null);
    }
  });

  it("rejects an unknown option before applying the mixed Other / Unsure rule", () => {
    const store = new InMemoryPollStore();
    const session = store.createSession("park-upgrade", "voter-1");
    assert.ok(session);
    assert.throws(
      () =>
        store.recordBallot(session.id, [
          { optionId: "other", value: 1 },
          { optionId: "nope", value: 1 },
        ]),
      { message: /^Invalid option "nope"$/ },
    );
    assert.equal(store.getVoterBallot("park-upgrade", "voter-1"), null);
  });

  it("keeps Other / Unsure below scored options even with negative scores", () => {
    const scorePoll = new InMemoryPollStore().getPoll("park-satisfaction");
    assert.ok(scorePoll);
    const store = new InMemoryPollStore([
      { ...scorePoll, methodParams: { minScore: -2, maxScore: 2 } },
    ]);
    const session = store.createSession(scorePoll.id, "voter-1");
    assert.ok(session);
    store.recordBallot(session.id, [{ optionId: "trails", value: -2 }]);
    assert.equal(
      store.getTrendingThemes(scorePoll.id)?.themes.at(-1)?.optionId,
      "other",
    );
  });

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

  it("shows only the saved choice when the voter did not chat", () => {
    const store = new InMemoryPollStore();
    const session = store.createSession("park-upgrade", "voter-1");
    assert.ok(session);

    const recorded = store.recordVote(session.id, "playground");
    assert.equal(recorded.messages.length, 1);
    assert.equal(recorded.messages[0]?.role, "assistant");
    assert.equal(recorded.messages[0]?.content, "Saved: New kids playground.");
  });

  it("shows a privacy notice and discards the transcript when the voter chatted", () => {
    const store = new InMemoryPollStore();
    const session = store.createSession("park-upgrade", "voter-1");
    assert.ok(session);
    session.messages.push({
      role: "user",
      content: "My kids love swings and need a better playground.",
      createdAt: new Date().toISOString(),
    });

    const recorded = store.recordVote(session.id, "playground");
    assert.equal(recorded.messages.length, 1);
    assert.equal(recorded.messages[0]?.role, "assistant");
    assert.equal(
      recorded.messages[0]?.content,
      "Saved: New kids playground. Your chat messages were cleared for privacy.",
    );
  });

  it("records one vote per voter per poll and replaces the prior vote", () => {
    const store = new InMemoryPollStore();
    const first = store.createSession("park-upgrade", "voter-1");
    assert.ok(first);
    const recorded = store.recordVote(first.id, "playground");
    assert.equal(recorded.state, "recorded");
    assert.equal(recorded.recordedOptionId, "playground");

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
    assert.ok(result.reply.endsWith("Tap it on the card above to vote."));
    assert.ok(result.usage.inputTokens > 0);
    assert.ok(result.usage.outputTokens > 0);
  });

  it("tells single-poll voters to tap the new option", async () => {
    const store = new InMemoryPollStore();
    const poll = store.getPoll("park-upgrade");
    assert.ok(poll);
    const result = await new MockLlmAdapter().categorizeTurn({
      poll,
      messages: [
        { role: "user", content: "Add pickleball courts.", createdAt: "" },
      ],
    });
    assert.equal(result.proposal?.newOptionLabel, "Pickleball courts");
    assert.ok(
      result.reply.endsWith("Tap it on the card above to add it and vote."),
    );
  });

  for (const method of ["approval", "ranked", "score"] as const) {
    it(`tells ${method} voters to Confirm both suggestions`, async () => {
      const poll = new InMemoryPollStore().getPoll("park-upgrade");
      assert.ok(poll);
      const adapter = new MockLlmAdapter();
      for (const content of [
        "The trail needs lighting.",
        "Add pickleball courts.",
      ]) {
        const result = await adapter.categorizeTurn({
          poll: { ...poll, method },
          messages: [{ role: "user", content, createdAt: "" }],
        });
        assert.ok(result.proposal);
        assert.ok(result.reply.endsWith("then tap Confirm on the card above."));
      }
    });
  }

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
