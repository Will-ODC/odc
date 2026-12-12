import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { PulseApi } from "../api/types.js";
import { Button } from "../components/Button.js";
import { ChooseCommunity } from "../components/ChooseCommunity.js";
import { Field } from "../components/Field.js";
import { PasswordField } from "../components/PasswordField.js";
import { AuthHeading } from "../components/AuthHeading.js";
import { AuthAlert } from "../components/AuthAlert.js";
import { ScreenFrame } from "../components/ScreenFrame.js";
import { looksLikeEmail } from "../flow/email.js";
import { usePasswordAuth } from "../hooks/use-password-auth.js";
import type { PasswordMode } from "../hooks/use-password-auth.js";
import "../components/SignIn.css";
import "./PasswordAuth.css";

const BAD_EMAIL = "That does not look like an email address.";
const FALLBACK = "Forgot your password, or never set one?";

export function PasswordAuth({
  api,
  mode,
  fromPoll,
  email,
  onEmailChange,
  onSwitch,
  onFallback,
  onSignedIn,
}: {
  api: PulseApi;
  mode: PasswordMode;
  fromPoll: boolean;
  onSwitch: (mode: PasswordMode) => void;
  email: string;
  onEmailChange: (value: string) => void;
  onFallback: () => void;
  onSignedIn: () => void;
}) {
  const signingUp = mode === "signUp";
  const { view, pending, reset, submit } = usePasswordAuth(
    api,
    mode,
    onSignedIn,
  );
  const [password, setPassword] = useState("");
  const [optIn, setOptIn] = useState(false);
  const [visible, setVisible] = useState(false);
  const [invalidEmail, setInvalidEmail] = useState(false);
  const emailId = useId();
  const passwordId = useId();
  const emailField = useRef<HTMLInputElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const problem = view.status === "form" ? view.problem : undefined;
  const address = email.trim();

  const clearPassword = () => {
    setPassword("");
    setVisible(false);
  };
  // Keep the password through a community pick, then release it on a
  // terminal answer. No credential goes into the URL or browser storage.
  useEffect(() => {
    if (view.status === "sent" || view.status === "limited") clearPassword();
  }, [view.status]);
  useEffect(() => {
    if (!problem) return;
    if (!signingUp) setVisible(false);
    if (signingUp && problem.field === "password")
      passwordField.current?.focus();
  }, [problem, signingUp]);

  function send(community?: string) {
    void submit(address, password, signingUp && fromPoll && optIn, community);
  }

  if (view.status === "community") {
    return (
      <ChooseCommunity
        key={view.communities.map(({ id }) => id).join("\n")}
        variant="signUp"
        email={address}
        communities={view.communities}
        sending={pending}
        failure={view.failure ?? null}
        onPick={send}
        onBack={reset}
      />
    );
  }

  if (view.status === "sent") {
    return (
      <ScreenFrame>
        <AuthHeading>
          Check your email on this device to confirm your account.
        </AuthHeading>
        <p className="signin__lede">
          We sent a confirmation link to{" "}
          <b className="signin__address">{address}</b>. Open it in this browser
          within 15 minutes to activate your password.
        </p>
        <p className="auth__note">
          <b>Why this browser?</b> Opening the link here proves that you are the
          person who set this password. If your mail app opens links in its own
          built-in browser, copy the link and open it in this browser.
        </p>
        {import.meta.env.DEV ? (
          <p className="signin__lede">
            Local development: <a href="/api/dev/mailbox">Open local mailbox</a>{" "}
            to read your sign-in email.
          </p>
        ) : null}
        <Button
          variant="secondary"
          type="button"
          onClick={() => {
            onEmailChange("");
            reset();
          }}
        >
          Use a different email
        </Button>
      </ScreenFrame>
    );
  }

  if (view.status === "limited") {
    return (
      <ScreenFrame>
        <AuthHeading>No new confirmation link was sent</AuthHeading>
        <p className="signin__lede">
          Too many sign-up links are still active for this email. You can
          request a sign-in link now, or wait up to 15 minutes to sign up again.
        </p>
        <Button variant="primary" type="button" onClick={() => onFallback()}>
          Get a sign-in link
        </Button>
        <Button variant="secondary" type="button" onClick={reset}>
          Back to sign-up
        </Button>
      </ScreenFrame>
    );
  }

  const emailProblem = invalidEmail
    ? BAD_EMAIL
    : problem?.field === "email"
      ? problem.message
      : undefined;
  const passwordProblem =
    problem?.field === "password" ? problem.message : undefined;
  const paused = problem?.paused === true;
  const fallback = (now: boolean) => (
    <p
      className={
        now ? "auth__fallback auth__fallback--paused" : "auth__fallback"
      }
    >
      <button
        type="button"
        className="auth__link"
        disabled={pending}
        onClick={() => onFallback()}
      >
        {FALLBACK}
      </button>
      {now ? " — get an emailed link right now." : null}
    </p>
  );

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!looksLikeEmail(address)) {
      setInvalidEmail(true);
      if (!signingUp) setVisible(false);
      emailField.current?.focus();
      return;
    }
    send();
  }

  return (
    <ScreenFrame>
      <AuthHeading>
        {signingUp ? "Create an account" : "Sign in to Pulse"}
      </AuthHeading>
      <p className="signin__lede">
        {signingUp
          ? "Enter your email and choose a password. We will send a confirmation link to open in this browser."
          : "Enter your email and password to sign in."}
      </p>
      <form
        className="signin__form auth__form"
        noValidate
        onSubmit={onSubmit}
        aria-busy={pending}
      >
        <Field
          id={emailId}
          label="Email"
          problem={emailProblem}
          announceProblem
        >
          {(described) => (
            <input
              id={emailId}
              ref={emailField}
              className="field__control"
              type="email"
              name="email"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              value={email}
              readOnly={pending}
              aria-invalid={emailProblem !== undefined}
              {...described}
              onChange={(event) => {
                onEmailChange(event.target.value);
                setInvalidEmail(false);
                reset();
              }}
              onBlur={() =>
                setInvalidEmail(address !== "" && !looksLikeEmail(address))
              }
            />
          )}
        </Field>

        <PasswordField
          id={passwordId}
          label="Password"
          inputRef={passwordField}
          value={password}
          visible={visible}
          onToggle={() => setVisible(!visible)}
          onChange={(value) => {
            setPassword(value);
            reset();
          }}
          pending={pending}
          problem={passwordProblem}
          newPassword={signingUp}
        />

        {signingUp && fromPoll ? (
          <label className="signin__optin">
            <input
              type="checkbox"
              name="proofEmailsOptIn"
              checked={optIn}
              disabled={pending}
              onChange={(event) => setOptIn(event.target.checked)}
            />
            <span>Email me once when something comes of this.</span>
          </label>
        ) : null}

        {problem?.field === "form" ? (
          <AuthAlert>{problem.message}</AuthAlert>
        ) : null}
        {paused ? fallback(true) : null}
        <Button
          variant="primary"
          type="submit"
          aria-disabled={pending || undefined}
        >
          {signingUp
            ? pending
              ? "Sending…"
              : "Create an account"
            : pending
              ? "Signing in…"
              : "Sign in"}
        </Button>
        {!signingUp && !paused ? fallback(false) : null}
      </form>

      {signingUp ? (
        <p className="auth__fallback">
          Already have an account?{" "}
          <button
            type="button"
            className="auth__link"
            disabled={pending}
            onClick={() => onSwitch("signIn")}
          >
            Sign in
          </button>
        </p>
      ) : (
        <>
          <hr className="auth__divider" />
          <p className="auth__fallback">New to Pulse?</p>
          <Button
            variant="secondary"
            type="button"
            disabled={pending}
            onClick={() => onSwitch("signUp")}
          >
            Create an account
          </Button>
        </>
      )}
    </ScreenFrame>
  );
}
