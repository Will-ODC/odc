import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { InMemoryPollStore } from "../src/domain.js";
import type { LlmTurnResult } from "../src/llm.js";
import {
  applyConversationTurn,
  reviseSessionProposal,
} from "../src/session-turn.js";

const userMessage = {
  role: "user" as const,
  content: "I want better lighting.",
  createdAt: "2026-12-15T12:00:00.000Z",
};
const replyTime = "2026-12-15T12:00:01.000Z";
const existingProposal = { optionId: "lighting", summary: "Safer trails" };
const invalidProposalReply =
  "I couldn't match that to a valid poll option yet. Could you clarify your main priority?";

function setupSession() {
  const store = new InMemoryPollStore();
  const poll = store.getPoll("park-upgrade");
  assert.ok(poll);
  const session = store.createSession(poll.id, "voter-1");
  assert.ok(session);
  return { store, poll, session };
}

function turnResult(overrides: Partial<LlmTurnResult> = {}): LlmTurnResult {
  return {
    reply: "What outcome matters most to you?",
    proposal: null,
    usage: {
      inputTokens: 100,
      outputTokens: 20,
      estimatedCostUsd: 0.1234566,
      model: "first-model",
    },
    ...overrides,
  };
}

function setupConfirmingSession() {
  const { store, poll, session } = setupSession();
  const result = turnResult({ proposal: existingProposal });
  applyConversationTurn(session, poll, userMessage, result, replyTime);
  return { store, poll, session };
}

describe("applyConversationTurn", () => {
  it("sets a valid proposal on the live session and appends both messages", () => {
    const { store, poll, session } = setupSession();
    const history = session.messages;
    const opening = [...history];
    const option = poll.options.find(
      ({ id }) => id === existingProposal.optionId,
    );
    assert.ok(option);
    const result = turnResult({ proposal: existingProposal });

    applyConversationTurn(session, poll, userMessage, result, replyTime);

    assert.strictEqual(store.getSession(session.id), session);
    assert.strictEqual(session.messages, history);
    assert.strictEqual(history[1], userMessage);
    assert.deepEqual(history, [
      ...opening,
      userMessage,
      { role: "assistant", content: result.reply, createdAt: replyTime },
    ]);
    assert.equal(session.turnCount, 1);
    assert.equal(session.state, "confirming");
    assert.deepEqual(session.proposal, {
      ...existingProposal,
      optionLabel: option.label,
    });
  });

  it("drops an unknown optionId and replaces the assistant reply", () => {
    const { poll, session } = setupConfirmingSession();

    applyConversationTurn(
      session,
      poll,
      userMessage,
      turnResult({
        proposal: {
          optionId: "unknown",
          newOptionLabel: "Bike racks",
          summary: "More bike parking",
        },
      }),
      replyTime,
    );

    assert.equal(session.state, "conversing");
    assert.equal(session.proposal, null);
    assert.equal(session.messages.at(-1)?.content, invalidProposalReply);
    assert.equal(session.turnCount, 2);
  });

  for (const label of ["AB", "x".repeat(80)]) {
    it(`accepts a trimmed new-option label of ${label.length} characters`, () => {
      const { poll, session } = setupSession();
      const labels = poll.options.map(({ label }) => label);
      const result = turnResult({
        proposal: {
          optionId: "__new__",
          newOptionLabel: `  ${label}  `,
          summary: "A new priority",
        },
      });

      applyConversationTurn(session, poll, userMessage, result, replyTime);

      assert.equal(session.state, "confirming");
      assert.deepEqual(session.proposal, {
        optionId: "__new__",
        optionLabel: label,
        summary: "A new priority",
        isNewOption: true,
      });
      assert.equal(session.messages.at(-1)?.content, result.reply);
      assert.deepEqual(
        poll.options.map(({ label }) => label),
        labels,
      );
    });
  }

  for (const [description, label] of [
    ["missing", undefined],
    ["too short after trimming", " a "],
    ["too long", "x".repeat(81)],
  ] as const) {
    it(`drops a new-option proposal with a label that is ${description}`, () => {
      const { poll, session } = setupSession();
      const result = turnResult({
        proposal: {
          optionId: "__new__",
          newOptionLabel: label,
          summary: "A new priority",
        },
      });

      applyConversationTurn(session, poll, userMessage, result, replyTime);

      assert.equal(session.state, "conversing");
      assert.equal(session.proposal, null);
      assert.equal(session.messages.at(-1)?.content, invalidProposalReply);
    });
  }

  it("clears a pending proposal when the assistant asks a follow-up", () => {
    const { poll, session } = setupConfirmingSession();
    const followUp = turnResult();

    applyConversationTurn(session, poll, userMessage, followUp, replyTime);

    assert.equal(session.state, "conversing");
    assert.equal(session.proposal, null);
    assert.deepEqual(session.messages.at(-1), {
      role: "assistant",
      content: followUp.reply,
      createdAt: replyTime,
    });
  });

  it("preserves attachments and accumulates usage with six-decimal rounding each turn", () => {
    const { poll, session } = setupSession();
    const attachments = [
      {
        fileId: "file-1",
        name: "Trail map",
        mediaType: "image/png",
        url: "/api/media/file-1",
      },
    ];
    const first = turnResult({ attachments });

    applyConversationTurn(session, poll, userMessage, first, replyTime);
    const firstReply = session.messages.at(-1);
    assert.deepEqual(firstReply, {
      role: "assistant",
      content: first.reply,
      createdAt: replyTime,
      attachments,
    });
    assert.equal(session.usage.estimatedCostUsd, 0.123457);

    const second = turnResult({
      attachments: [],
      usage: {
        inputTokens: 50,
        outputTokens: 5,
        estimatedCostUsd: 0.0000006,
        model: "second-model",
      },
    });
    applyConversationTurn(session, poll, userMessage, second, replyTime);

    assert.strictEqual(session.messages.at(-3), firstReply);
    assert.deepEqual(session.messages.at(-1), {
      role: "assistant",
      content: second.reply,
      createdAt: replyTime,
    });
    assert.deepEqual(session.usage, {
      inputTokens: 150,
      outputTokens: 25,
      estimatedCostUsd: 0.123458,
      model: "second-model",
    });
  });
});

describe("reviseSessionProposal", () => {
  it("rejects the proposal and appends a clarification without consuming another turn", () => {
    const { store, session } = setupConfirmingSession();
    const history = [...session.messages];
    const { turnCount, usage } = session;
    const revisedAt = "2026-12-15T12:00:02.000Z";

    reviseSessionProposal(session, revisedAt);

    assert.strictEqual(store.getSession(session.id), session);
    assert.equal(session.state, "conversing");
    assert.equal(session.proposal, null);
    assert.equal(session.turnCount, turnCount);
    assert.deepEqual(session.usage, usage);
    assert.deepEqual(session.messages, [
      ...history,
      {
        role: "assistant",
        content:
          "No problem — tell me what I missed so I can categorize your view accurately.",
        createdAt: revisedAt,
      },
    ]);
  });
});
