import { useState } from "react";
import { signOut, startSignIn, type Access } from "./api.js";

export function Account({
  access,
  pollId,
  busy,
  onRefresh,
}: {
  access: Access;
  pollId: string | null;
  busy: boolean;
  onRefresh: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  if (access === "anonymous") return null;
  const member = access === "member";
  const unavailable = access === "unavailable";
  async function act() {
    if (unavailable) return onRefresh();
    setPending(true);
    setError(false);
    try {
      if (member) {
        await signOut();
        onRefresh();
      } else {
        const { url } = await startSignIn(pollId);
        const destination = new URL(url);
        if (
          !["https:", "http:"].includes(destination.protocol) ||
          destination.pathname !== "/connect/poll-agent"
        )
          throw new Error();
        window.location.assign(destination.href);
      }
    } catch {
      setPending(false);
      setError(true);
    }
  }

  return (
    <div className="account-row">
      <span role={error || unavailable ? "alert" : "status"}>
        {error
          ? member
            ? "Couldn’t sign out. Try again."
            : "Couldn’t open Pulse. Try again."
          : unavailable
            ? "Couldn’t check sign-in. You can still browse."
            : member
              ? "Signed in with Pulse"
              : "Sign in to vote and comment."}
      </span>
      <button
        type="button"
        className={
          member || unavailable ? "btn btn-secondary" : "btn btn-primary"
        }
        disabled={pending || busy}
        onClick={() => void act()}
      >
        {pending
          ? member
            ? "Signing out…"
            : "Opening Pulse…"
          : unavailable
            ? "Retry"
            : member
              ? "Sign out"
              : "Sign in with Pulse"}
      </button>
    </div>
  );
}
