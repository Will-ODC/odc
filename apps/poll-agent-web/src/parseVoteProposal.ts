import type { PollSummary, VotePair } from "./api.js";

/** What the chat agent's `propose_vote` arguments ask the poll card to show. */
export type VoteProposal =
  /** Pick one polls: highlight this option for the voter to tap. */
  | { kind: "option"; optionId: string }
  /** Every other method: pre-fill these pairs for the voter to confirm. */
  | { kind: "ballot"; pairs: VotePair[] }
  /** Nothing to show. The error goes back to the agent. */
  | { kind: "invalid"; error: string };

function invalid(error: string): VoteProposal {
  return { kind: "invalid", error };
}

/**
 * Check untrusted `propose_vote` arguments against a poll's options. Options
 * match by id, or by label ignoring case and outer spaces. One unknown option
 * rejects the whole proposal, so the card never shows part of what was asked.
 */
export function parseVoteProposal(
  poll: Pick<PollSummary, "method" | "themes">,
  args: Record<string, unknown>,
): VoteProposal {
  const method = poll.method ?? "single";
  const validIds = new Set(poll.themes.map((t) => t.optionId));
  const idByLabel = new Map(
    poll.themes.map((t) => [t.label.trim().toLowerCase(), t.optionId]),
  );
  const resolveId = (raw: unknown): string => {
    const trimmed = String(raw ?? "").trim();
    if (validIds.has(trimmed)) return trimmed;
    return idByLabel.get(trimmed.toLowerCase()) ?? "";
  };

  const pairs: VotePair[] = [];
  if (Array.isArray(args.pairs)) {
    for (const raw of args.pairs) {
      if (!raw || typeof raw !== "object") continue;
      const pair = raw as Record<string, unknown>;
      const optionId = resolveId(pair.optionId);
      const value = Number(pair.value);
      if (!optionId || !Number.isInteger(value)) {
        return invalid(
          `Invalid option or value: ${String(pair.optionId ?? "")}`,
        );
      }
      pairs.push({ optionId, value });
    }
  } else if (Array.isArray(args.optionLabels)) {
    for (const raw of args.optionLabels) {
      const optionId = resolveId(raw);
      if (!optionId) return invalid(`Unknown option: ${String(raw)}`);
      pairs.push({ optionId, value: 1 });
    }
  }

  if (method === "single") {
    const optionId = resolveId(args.optionId) || pairs[0]?.optionId;
    return optionId
      ? { kind: "option", optionId }
      : invalid("Unknown optionId for this poll");
  }

  if (pairs.length === 0 && method !== "score") {
    const optionId = resolveId(args.optionId);
    if (optionId) pairs.push({ optionId, value: 1 });
  }
  return pairs.length > 0
    ? { kind: "ballot", pairs }
    : invalid(`Provide valid pairs for this ${method} poll`);
}
