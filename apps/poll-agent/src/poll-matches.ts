import type { Poll } from "./domain.js";

export type PollQuestion = Pick<Poll, "id" | "prompt">;

export const RECENT_POLL_LIMIT = 100;

export type PublishConflict =
  | { error: "duplicate" | "similar"; match: PollQuestion }
  | { error: "request_reused" };

export function normalizeQuestion(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\p{Cf}/gu, "")
    .trim()
    .replace(/[?!.。]+$/u, "")
    .trim()
    .replace(/\s+/gu, " ");
}

export function matchQuestion(
  recent: readonly PollQuestion[],
  prompt: string,
  distinctFrom?: string,
): PublishConflict | undefined {
  const target = normalizeQuestion(prompt);
  const words = new Set(target.split(" "));
  let similar: PollQuestion | undefined;
  for (const item of recent) {
    const candidate = normalizeQuestion(item.prompt);
    if (candidate === target) {
      return {
        error: "duplicate",
        match: { id: item.id, prompt: item.prompt },
      };
    }
    if (!similar && item.id !== distinctFrom) {
      const tokens = new Set(candidate.split(" "));
      let shared = 0;
      for (const word of tokens) {
        if (words.has(word)) shared += 1;
      }
      if (shared >= 3 && shared >= Math.max(words.size, tokens.size) * 0.72) {
        similar = { id: item.id, prompt: item.prompt };
      }
    }
  }
  if (similar) return { error: "similar", match: similar };
  return undefined;
}

// Compare only the initial choices at publication. Voters can add options later.
export function checkReplay(
  existing: Poll,
  proposed: Poll,
): PublishConflict | undefined {
  const initialLabels = (poll: Poll) =>
    poll.options
      .filter((opt) => opt.id.startsWith("initial_"))
      .map((opt) => opt.label);
  const sameOptions =
    JSON.stringify(initialLabels(existing)) ===
    JSON.stringify(initialLabels(proposed));
  if (
    existing.createdBy !== proposed.createdBy ||
    existing.title !== proposed.title ||
    existing.prompt !== proposed.prompt ||
    existing.method !== proposed.method ||
    !sameOptions
  ) {
    return { error: "request_reused" };
  }
  return undefined;
}
