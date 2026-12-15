import type { ChatMessage, Poll, PollSession } from "./domain.js";
import type { LlmTurnResult } from "./llm.js";

/** Apply a completed LLM turn to the live session held by the store. */
export function applyConversationTurn(
  session: PollSession,
  poll: Poll,
  pendingUserMessage: ChatMessage,
  llmResult: LlmTurnResult,
  now?: string,
): void {
  // Validate LLM proposals against the poll options or the new-option label rules.
  const isNewProposal =
    llmResult.proposal?.optionId === "__new__" &&
    typeof llmResult.proposal.newOptionLabel === "string" &&
    llmResult.proposal.newOptionLabel.trim().length >= 2 &&
    llmResult.proposal.newOptionLabel.trim().length <= 80;
  const matchedOption =
    !isNewProposal && llmResult.proposal
      ? poll.options.find((opt) => opt.id === llmResult.proposal?.optionId)
      : undefined;

  const assistantReply =
    llmResult.proposal && !matchedOption && !isNewProposal
      ? "I couldn't match that to a valid poll option yet. Could you clarify your main priority?"
      : llmResult.reply;

  session.messages.push(pendingUserMessage, {
    role: "assistant",
    content: assistantReply,
    createdAt: now ?? new Date().toISOString(),
    ...(llmResult.attachments && llmResult.attachments.length > 0
      ? { attachments: llmResult.attachments }
      : {}),
  });
  session.turnCount += 1;

  session.usage = {
    inputTokens: session.usage.inputTokens + llmResult.usage.inputTokens,
    outputTokens: session.usage.outputTokens + llmResult.usage.outputTokens,
    estimatedCostUsd: Number(
      (
        session.usage.estimatedCostUsd + llmResult.usage.estimatedCostUsd
      ).toFixed(6),
    ),
    model: llmResult.usage.model,
  };

  if (isNewProposal && llmResult.proposal?.newOptionLabel) {
    session.proposal = {
      optionId: "__new__",
      optionLabel: llmResult.proposal.newOptionLabel.trim(),
      summary: llmResult.proposal.summary,
      isNewOption: true,
    };
    session.state = "confirming";
  } else if (matchedOption && llmResult.proposal) {
    session.proposal = {
      optionId: matchedOption.id,
      optionLabel: matchedOption.label,
      summary: llmResult.proposal.summary,
    };
    session.state = "confirming";
  } else {
    session.proposal = null;
    session.state = "conversing";
  }
}

/** Clear a pending proposal and prompt the voter to clarify. */
export function reviseSessionProposal(
  session: PollSession,
  now?: string,
): void {
  session.proposal = null;
  session.state = "conversing";
  session.messages.push({
    role: "assistant",
    content:
      "No problem — tell me what I missed so I can categorize your view accurately.",
    createdAt: now ?? new Date().toISOString(),
  });
}
