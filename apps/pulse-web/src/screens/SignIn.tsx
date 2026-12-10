import { useEffect, useId, useRef, useState } from "react";
import type { CommunityChoice, PulseApi } from "../api/types.js";
import { ApiError } from "../api/types.js";
import { ScreenFrame } from "../components/ScreenFrame.js";
import { Button } from "../components/Button.js";
import { ChooseCommunity } from "../components/ChooseCommunity.js";
import { Field } from "../components/Field.js";
import { looksLikeEmail } from "../flow/email.js";
import { AuthHeading } from "../components/AuthHeading.js";
import { AuthAlert } from "../components/AuthAlert.js";
import type { ReturnTo } from "../flow/route.js";
import "../components/SignIn.css";
import "./PasswordAuth.css";

/**
 * Ask for a sign-in link.
 *
 * Signing in is an upgrade, never a gate: a vote counts the moment it is cast,
 * and a link only attaches it to a person. Nothing here blocks the run, which
 * is why this screen is somewhere you can go rather than somewhere you land.
 *
 * Only sign-ins from a poll offer the one-time email opt-in. Other sign-ins
 * send `proofEmailsOptIn: false`.
 *
 * The reset variant follows section 4 of the password sign-in mockup.
 *
 * "Check your email" is a state of this screen and not a route of its own. It
 * only means anything as the answer to a form that was just submitted, so a
 * URL you could reload into would show it with nothing behind it.
 */
type Asking =
  | { status: "idle" }
  | { status: "sending" }
  | { status: "sent"; email: string }
  | { status: "limited" }
  /** The request itself did not get through. Nothing to do with the address. */
  | { status: "failed"; message: string }
  /**
   * The address belongs to several communities and the server asked which
   * (P2). Nothing has been sent yet. `sending` is the pick on its way;
   * `failure` is a pick that did not get through, said on this step rather
   * than by throwing the person back to the email field.
   */
  | {
      status: "choosing";
      email: string;
      communities: CommunityChoice[];
      sending: boolean;
      failure: string | null;
    };

const COULD_NOT_SEND = "We could not send the link. Try again in a moment.";

export function SignIn({
  api,
  returnTo,
  initialEmail = "",
  focusHeading = false,
  onEmailChange,
  onBackToSignIn,
}: {
  api: PulseApi;
  /**
   * Where to land once the emailed link is clicked (#353), from
   * `/sign-in?poll=` or `?next=new`. Used here to offer the poll email opt-in.
   */
  returnTo?: ReturnTo;
  initialEmail?: string;
  focusHeading?: boolean;
  onEmailChange?: (value: string) => void;
  onBackToSignIn?: () => void;
}) {
  const reset = onBackToSignIn !== undefined;
  const [email, setEmail] = useState(initialEmail);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusHeading) heading.current?.focus();
  }, [focusHeading]);
  const [optIn, setOptIn] = useState(false);
  const showOptIn = returnTo?.kind === "conversation";
  const proofEmailsOptIn = showOptIn && optIn;
  const [asking, setAsking] = useState<Asking>({ status: "idle" });
  /*
   * Held apart from `asking` because it is about the field rather than the
   * request, and it is set on blur rather than on every keystroke: telling
   * someone their address is malformed while they are still typing it is
   * telling them off for not having finished.
   */
  const [fieldError, setFieldError] = useState<string | null>(null);
  const emailId = useId();
  const optInId = useId();

  const field = useRef<HTMLInputElement>(null);
  /*
   * Set only when someone comes BACK from "check your email", so the form is
   * focused when it is a place they chose to return to and not when the app
   * merely opened here. Autofocusing on arrival would move a screen reader
   * past the heading that says what the screen is for.
   */
  const returning = useRef(false);

  useEffect(() => {
    if (!returning.current) return;
    returning.current = false;
    field.current?.focus();
  }, [asking.status]);

  const backToEmail = (failure?: string) => {
    returning.current = true;
    setAsking(
      failure === undefined
        ? { status: "idle" }
        : { status: "failed", message: failure },
    );
  };

  function requestLink(address: string, community?: string) {
    if (reset)
      return api.requestLink(address, proofEmailsOptIn, community, "reset");
    return community === undefined
      ? api.requestLink(address, proofEmailsOptIn)
      : api.requestLink(address, proofEmailsOptIn, community);
  }

  function alreadySent(address: string) {
    setAsking(
      reset ? { status: "limited" } : { status: "sent", email: address },
    );
  }

  if (asking.status === "limited") {
    return (
      <ScreenFrame>
        <AuthHeading>Look for an earlier sign-in email</AuthHeading>
        <p className="signin__lede">
          No new link was sent. Use a sign-in link already in your inbox, or
          wait up to 15 minutes to ask for another.
        </p>
        <LocalMailbox />
        <Button variant="secondary" type="button" onClick={onBackToSignIn}>
          Back to sign in
        </Button>
      </ScreenFrame>
    );
  }

  if (asking.status === "sent") {
    return (
      <LinkSent
        email={asking.email}
        reset={reset}
        onUseAnother={() => backToEmail()}
      />
    );
  }

  if (asking.status === "choosing") {
    const choosing = asking;
    const pick = async (community: string) => {
      if (choosing.sending) return;
      setAsking({ ...choosing, sending: true, failure: null });
      try {
        const result = await requestLink(choosing.email, community);
        if (result.status === "sent") {
          setAsking({ status: "sent", email: choosing.email });
        } else {
          // Asked again despite answering. Today's server never does this: it
          // answers a sent pick with "sent" or unknown_community, never 422
          // (claim.ts). Kept as a guard should a later server re-ask, so the
          // person sees the list it has now and why they are still here.
          setAsking({
            ...choosing,
            communities: result.communities,
            sending: false,
            failure: "That list just changed. Choose again.",
          });
        }
      } catch (err) {
        // Same good news as on the email step.
        if (err instanceof ApiError && err.code === "link_already_sent") {
          alreadySent(choosing.email);
          return;
        }
        // The address no longer belongs to what they picked — a row removed
        // between the two requests. Nothing on this step can fix that, so they
        // go back to the address with the server's sentence.
        if (err instanceof ApiError && err.code === "unknown_community") {
          backToEmail(err.message);
          return;
        }
        setAsking({
          ...choosing,
          sending: false,
          failure: err instanceof ApiError ? err.message : COULD_NOT_SEND,
        });
      }
    };
    return (
      <ChooseCommunity
        // A new list is a new question: a pick from the old one must not
        // survive into it and be sent for a community no longer offered.
        key={choosing.communities.map((c) => c.id).join("\n")}
        variant={reset ? "reset" : "signIn"}
        email={choosing.email}
        communities={choosing.communities}
        sending={choosing.sending}
        failure={choosing.failure}
        onPick={(community) => void pick(community)}
        onBack={() => backToEmail()}
      />
    );
  }

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (asking.status === "sending") return;
    const address = email.trim();
    if (!looksLikeEmail(address)) {
      setFieldError("That does not look like an email address.");
      return;
    }
    setFieldError(null);
    setAsking({ status: "sending" });
    try {
      const result = await requestLink(address);
      // Anyone with a valid address gets a link. The one other answer is a
      // question: the address belongs to several communities, and the person
      // picks which one before anything is sent (ADR-0023).
      setAsking(
        result.status === "choose_community"
          ? {
              status: "choosing",
              email: address,
              communities: result.communities,
              sending: false,
              failure: null,
            }
          : { status: "sent", email: address },
      );
    } catch (err) {
      /*
       * "A link is already on its way" is good news wearing a 429. Answering
       * it as a failure would tell someone their request did not work when it
       * worked twice — so it lands on the same screen a first request does.
       *
       * Matched on `link_already_sent`, never on the status or on
       * `too_many_requests`: the rate limiter answers 429 with that second slug
       * and means the opposite — nothing was sent, and nothing is coming. That
       * one must fall through to the failure below, or this screen tells the
       * person to go and wait for an email they will never get.
       */
      if (err instanceof ApiError && err.code === "link_already_sent") {
        alreadySent(address);
        return;
      }
      setAsking({
        status: "failed",
        message: err instanceof ApiError ? err.message : COULD_NOT_SEND,
      });
    }
  };

  const sending = asking.status === "sending";
  /*
   * Only a complaint about the ADDRESS is wired to the field.
   *
   * A request that did not get through is not the field's fault, and marking
   * the input `aria-invalid` and describing it with "we could not reach pulse"
   * tells a screen-reader user to fix an address that is perfectly good.
   */
  const problem = fieldError;
  const failure = asking.status === "failed" ? asking.message : null;

  return (
    <ScreenFrame>
      <h1
        className="signin__title"
        ref={heading}
        tabIndex={focusHeading ? -1 : undefined}
      >
        {reset ? "Get a sign-in link" : "Sign in with your email"}
      </h1>
      <p className="signin__lede">
        {reset
          ? "Enter your email and we will send a one-time link. It works on any device, and you can choose a new password once you are in if your account supports passwords."
          : "Enter your email and we will send you a link."}
      </p>

      <form
        className="signin__form"
        onSubmit={submit}
        noValidate
        aria-busy={sending}
      >
        <Field
          id={emailId}
          label={reset ? "Email" : "Your email"}
          problem={problem ?? undefined}
          announceProblem
        >
          {(described) => (
            <input
              id={emailId}
              ref={field}
              className="field__control"
              type="email"
              name="email"
              value={email}
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              disabled={sending && !reset}
              readOnly={sending && reset}
              aria-invalid={problem !== null}
              {...described}
              onChange={(event) => {
                setEmail(event.target.value);
                onEmailChange?.(event.target.value);
                // Whatever was wrong is being addressed; keep quiet until they
                // stop typing and it is worth saying again. A failure from the
                // last attempt goes too — it is stale the moment they start typing.
                if (fieldError) setFieldError(null);
                if (asking.status === "failed") {
                  setAsking({ status: "idle" });
                }
              }}
              onBlur={(event) => {
                const value = event.target.value.trim();
                if (value !== "" && !looksLikeEmail(value)) {
                  setFieldError("That does not look like an email address.");
                }
              }}
            />
          )}
        </Field>

        {showOptIn ? (
          <label className="signin__optin" htmlFor={optInId}>
            <input
              id={optInId}
              type="checkbox"
              name="proofEmailsOptIn"
              checked={optIn}
              disabled={sending}
              onChange={(event) => setOptIn(event.target.checked)}
            />
            <span>Email me once when something comes of this.</span>
          </label>
        ) : null}

        {failure !== null ? <AuthAlert>{failure}</AuthAlert> : null}

        <Button
          variant="primary"
          className="signin__go"
          type="submit"
          disabled={sending && !reset}
          aria-disabled={reset && sending ? true : undefined}
        >
          {sending ? "Sending…" : reset ? "Send sign-in link" : "Continue"}
        </Button>
      </form>
      {onBackToSignIn ? (
        <Button
          variant="secondary"
          type="button"
          disabled={sending}
          onClick={onBackToSignIn}
        >
          Back to sign in
        </Button>
      ) : null}
    </ScreenFrame>
  );
}

/**
 * What the link being on its way looks like.
 *
 * The address is shown back so a typo is obvious, which is the whole reason
 * this screen names it rather than saying "check your email" and stopping.
 *
 * The server sends its own sentence — "Check your email for a link to sign
 * in." — and this deliberately does not show it. It is a hardcoded literal in
 * `apps/pulse/src/http/server.ts`, it duplicates the heading, and it does not
 * name the address, so ours says strictly more. Ignoring it also means a
 * change to that literal cannot quietly change what this screen reads like.
 *
 * Local to this file on purpose: it is one use, and a shape seen once is a
 * candidate for a component rather than a component.
 */
function LinkSent({
  email,
  onUseAnother,
  reset,
}: {
  email: string;
  reset: boolean;
  onUseAnother: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);

  /*
   * The form that was focused has just unmounted, so without this focus falls
   * to `document.body`: a keyboard user has to tab from the top of the page to
   * reach "Use a different email", and a screen reader announces nothing at
   * all. Same reason `VoteCard` and `ResultsPanel` move focus deliberately.
   */
  useEffect(() => heading.current?.focus(), []);

  return (
    <ScreenFrame>
      <h1 className="signin__title" tabIndex={-1} ref={heading}>
        Check your email.
      </h1>
      {reset ? (
        <>
          <p className="signin__lede">
            We sent a sign-in link to <b className="signin__address">{email}</b>
            . Open it to sign in. If your account supports passwords, you can
            choose one once you are in.
          </p>
          <p className="auth__note">
            The link expires in 15 minutes and works once. You can open it on
            this device or another one.
          </p>
        </>
      ) : (
        <p className="signin__lede">
          We sent a link to <b>{email}</b>. Open it and you are in.
        </p>
      )}
      <LocalMailbox />
      <Button
        variant="secondary"
        className="signin__again"
        type="button"
        onClick={onUseAnother}
      >
        Use a different email
      </Button>
    </ScreenFrame>
  );
}

function LocalMailbox() {
  return import.meta.env.DEV ? (
    <p className="signin__lede">
      Local development: <a href="/api/dev/mailbox">Open local mailbox</a> to
      read your sign-in email.
    </p>
  ) : null;
}
