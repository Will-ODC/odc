import { useEffect, useId, useRef, useState } from "react";
import type { CommunityChoice } from "../api/types.js";
import { Button } from "./Button.js";
import { Choice } from "./Choice.js";
import { ScreenFrame } from "./ScreenFrame.js";
import "./SignIn.css";

/**
 * Which community, when an address belongs to more than one (P2, ADR-0023).
 *
 * The person picks; the app never picks for them, because the community
 * they sign in to is where they may post (ADR-0024). A radio group rather
 * than a button per community so that choosing and sending are two acts: a
 * stray press on the wrong name would otherwise mail a link for it.
 *
 * Communities are shown by their id because that is all the server has —
 * `allowed_domain` holds no display name. If one is added, it goes beside
 * `id` in `CommunityChoice` and is shown here instead.
 *
 */
export function ChooseCommunity({
  variant = "signIn",
  email,
  communities,
  sending,
  failure,
  onPick,
  onBack,
}: {
  variant?: "signIn" | "signUp" | "reset";
  email: string;
  communities: CommunityChoice[];
  sending: boolean;
  failure: string | null;
  onPick: (community: string) => void;
  onBack: () => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const [unpicked, setUnpicked] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const problemId = useId();

  /*
   * The email form has just unmounted. Focus goes to the question, as it does
   * on "Check your email", so a screen reader says what is being asked and a
   * keyboard user is one Tab from the first community.
   */
  useEffect(() => heading.current?.focus(), []);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (sending) return;
    if (picked === null) {
      setUnpicked(true);
      return;
    }
    onPick(picked);
  };

  const problem = unpicked ? "Choose a community first." : failure;
  const signingUp = variant === "signUp";
  const link = signingUp ? "confirmation link" : "link";
  const headingText = signingUp
    ? "Which community are you joining?"
    : "Which community are you signing in to?";
  const sendLabel = signingUp
    ? "Send confirmation link"
    : variant === "reset"
      ? "Send sign-in link"
      : "Send my link";

  return (
    <ScreenFrame>
      <h1 className="signin__title" id={headingId} tabIndex={-1} ref={heading}>
        {headingText}
      </h1>
      <p className="signin__lede">
        <b>{email}</b> belongs to more than one.{" "}
        {variant === "reset"
          ? "Choose one to get a sign-in link."
          : `Choose one and we will send your ${link}.`}{" "}
        If you have signed in before, you stay in the community you first
        joined.
      </p>

      <form className="signin__form" onSubmit={submit} noValidate>
        <fieldset
          className="choice-list signin__choices"
          aria-labelledby={headingId}
          disabled={sending}
          {...(problem !== null ? { "aria-describedby": problemId } : {})}
        >
          {communities.map((community) => (
            <Choice
              key={community.id}
              name="community"
              value={community.id}
              checked={picked === community.id}
              onPick={() => {
                setPicked(community.id);
                setUnpicked(false);
              }}
            >
              {community.id}
            </Choice>
          ))}
        </fieldset>

        {problem !== null ? (
          <p className="field__problem" id={problemId} role="alert">
            {problem}
          </p>
        ) : null}

        <Button
          variant="primary"
          className="signin__go"
          type="submit"
          aria-disabled={sending || undefined}
        >
          {sending ? "Sending…" : sendLabel}
        </Button>
      </form>

      <Button
        variant="secondary"
        className="signin__again"
        type="button"
        onClick={onBack}
        disabled={sending}
      >
        Use a different email
      </Button>
    </ScreenFrame>
  );
}
