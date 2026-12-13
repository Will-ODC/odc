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
  const [saved, setSaved] = useState<{
    pollId: string;
    sessionId: string;
    ballot: VotePair[] | null;
  } | null>(null);
  useEffect(() => {
    setSaved(null);
    if (!pollId || !sessionId) return;
    let live = true;
    fetchMyVote(pollId)
      .then((res) => {
        if (live) setSaved({ pollId, sessionId, ballot: res.ballot });
      })
      .catch(() => {
        // Best-effort; the voter can still answer.
      });
    return () => {
      live = false;
    };
  }, [pollId, sessionId]);
  return saved && saved.pollId === pollId && saved.sessionId === sessionId
    ? saved.ballot
    : null;
}
