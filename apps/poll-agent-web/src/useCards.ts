import { useEffect, useState } from "react";
import { fetchCards, type PollCards } from "./api.js";

export type CardsState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; cards: PollCards };

/** The poll's card content (articles, reference, copy), refetched per poll. */
export function useCards(pollId: string | null): CardsState {
  const [state, setState] = useState<CardsState>({ status: "loading" });
  useEffect(() => {
    setState({ status: "loading" });
    if (!pollId) return;
    let live = true;
    fetchCards(pollId)
      .then((cards) => {
        if (live) setState({ status: "ready", cards });
      })
      .catch(() => {
        if (live) setState({ status: "error" });
      });
    return () => {
      live = false;
    };
  }, [pollId]);
  return state;
}
