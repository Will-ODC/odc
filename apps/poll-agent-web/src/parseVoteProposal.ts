import type { PollSummary, VotePair } from "./api.js";
import { UNSURE_ID, scoreRange } from "./questionAnswer.js";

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
 * Why the poll card could not show or save this whole ballot, or null. The
 * card silently drops what does not fit, so the agent must hear about it here.
 */
function limitProblem(
  poll: Pick<PollSummary, "method" | "methodParams" | "themes">,
  pairs: readonly VotePair[],
): string | null {
  const labelOf = (id: string) =>
    poll.themes.find((t) => t.optionId === id)?.label.trim() ?? id;
  const ids = pairs.map((p) => p.optionId);
  const repeated = ids.find((id, i) => ids.indexOf(id) !== i);
  if (repeated !== undefined) {
    return `${labelOf(repeated)} is listed more than once`;
  }
  if (ids.includes(UNSURE_ID)) {
    return ids.length > 1
      ? `${labelOf(UNSURE_ID)} can't be combined with other answers`
      : null;
  }
  if (poll.method === "score") {
    const [min, max] = scoreRange(poll.methodParams);
    const outside = pairs.find((p) => p.value < min || p.value > max);
    return outside
      ? `Rate ${labelOf(outside.optionId)} from ${min} to ${max}`
      : null;
  }
  const limit = poll.methodParams?.maxSelections;
  return limit !== undefined && ids.length > limit
    ? `This poll allows at most ${limit} ${limit === 1 ? "pick" : "picks"}, not ${ids.length}`
    : null;
}

/**
 * Check untrusted `propose_vote` arguments against a poll's options and limits.
 * Options match by id, or by label ignoring case and outer spaces. One unknown
 * option rejects the whole proposal. A Pick one poll uses the first valid one.
 */
export function parseVoteProposal(
  poll: Pick<PollSummary, "method" | "methodParams" | "themes">,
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

  const [min, max] = scoreRange(poll.methodParams);
  const noPairs = invalid(
    method === "score"
      ? `Send pairs that rate at least one option from ${min} to ${max}`
      : "Pick at least one option on this poll",
  );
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
      // Agents may answer yes or no for every option on a Pick poll.
      const pickPoll = method === "single" || method === "approval";
      if (pickPoll && value === 0) continue;
      pairs.push({ optionId, value });
    }
  } else if (Array.isArray(args.optionLabels)) {
    for (const raw of args.optionLabels) {
      const optionId = resolveId(raw);
      if (!optionId) return invalid(`Unknown option: ${String(raw)}`);
      // A label carries no rating, and 1 would mean the worst one.
      if (method === "score" && optionId !== UNSURE_ID) return noPairs;
      pairs.push({ optionId, value: 1 });
    }
  }

  if (method === "single") {
    const optionId = resolveId(args.optionId) || pairs[0]?.optionId;
    if (optionId) return { kind: "option", optionId };
    return Array.isArray(args.pairs) && args.optionId === undefined
      ? noPairs
      : invalid("Unknown optionId for this poll");
  }

  if (pairs.length === 0 && method !== "score") {
    const optionId = resolveId(args.optionId);
    if (optionId) pairs.push({ optionId, value: 1 });
  }
  if (pairs.length === 0) return noPairs;
  const problem = limitProblem(poll, pairs);
  return problem === null ? { kind: "ballot", pairs } : invalid(problem);
}
