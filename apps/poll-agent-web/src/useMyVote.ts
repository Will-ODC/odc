import { useEffect, useState } from "react";
import { fetchMyVote, type VotePair } from "./api.js";

/**
 * A returning voter's saved ballot for this poll, refetched for each new chat
 * session, so the Question card never shows a saved answer as blank.
 */
export function useMyVote(
  pollId: string | null,
  sessionId: string | null,
): VotePair[] | null {
  const [ballot, setBallot] = useState<VotePair[] | null>(null);
  useEffect(() => {
    setBallot(null);
    if (!pollId || !sessionId) return;
    let live = true;
    fetchMyVote(pollId)
      .then((res) => {
        if (live) setBallot(res.ballot);
      })
      .catch(() => {
        // Best-effort; the voter can still answer.
      });
    return () => {
      live = false;
    };
  }, [pollId, sessionId]);
  return ballot;
}
