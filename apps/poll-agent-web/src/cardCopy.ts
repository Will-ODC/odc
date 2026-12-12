import type {
  CardCopy,
  PollResults,
  VotePair,
  VotingMethodName,
} from "./api.js";
import { UNSURE_ID } from "./questionAnswer.js";

/**
 * The one line shown above the results once a ballot is saved (API.md,
 * `GET /api/polls/:id/cards`): `reveal` for a single or approval pick other
 * than Other / Unsure, `thanks` for everything else.
 */
export function resultLine(
  copy: CardCopy,
  method: VotingMethodName,
  ballot: readonly VotePair[],
  results: PollResults | null,
): string {
  const revealable =
    (method === "single" || method === "approval") &&
    !ballot.some((p) => p.optionId === UNSURE_ID);
  const pick = revealable ? ballot[0] : undefined;
  const row = pick && results?.counts.find((c) => c.optionId === pick.optionId);
  if (!row || !results || results.totalVotes === 0) return copy.thanks;
  const share = row.share ?? row.count / results.totalVotes;
  return copy.reveal
    .replaceAll("{share}", `${Math.round(share * 100)}%`)
    .replaceAll("{option}", row.label);
}
