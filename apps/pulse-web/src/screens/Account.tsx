import { useEffect, useRef, useState } from "react";
import type { AccountSession, PulseApi } from "../api/types.js";
import { AppShell } from "../components/AppShell.js";
import { Button } from "../components/Button.js";
import { NewPasswordForm } from "../components/NewPasswordForm.js";
import { PasswordReauth } from "../components/PasswordReauth.js";
import { SiteBanner } from "../components/SiteBanner.js";
import { TwoPress } from "../components/TwoPress.js";
import { ViewState } from "../components/ViewState.js";
import { pathOf } from "../flow/route.js";
import { useMyVotes, useVotesFollowSession } from "../hooks/use-my-votes.js";
import {
  OWNER_PASSWORD_NOTICE,
  usePasswordChange,
} from "../hooks/use-password-change.js";
import { useSession } from "../hooks/use-session.js";
import {
  AUTH_UNREACHABLE,
  useSignInProviders,
} from "../hooks/use-sign-in-providers.js";
import type { ViewData } from "../hooks/view-data.js";
import "../components/SignIn.css";
import "./Account.css";

const signOutQuestion =
  "Sign out on every device? This browser will stop showing your anonymous answers. They still count, and public votes stay in the results.";

export function Account({
  api,
  onSignIn,
}: {
  api: PulseApi;
  onSignIn: () => void;
}) {
  const mine = useMyVotes(api);
  const votes = useVotesFollowSession(mine);
  const { session, progress, signOut, dismiss, recheck } = useSession(api, {
    onSignedOut: votes.cleared,
    onForgotten: votes.cleared,
    recheckSignedIn: true,
    readAccount: true,
  });
  const accountId = session.status === "signedIn" ? session.me.id : null;
  useEffect(() => votes.signedInAs(accountId));
  const [retrying, setRetrying] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const data: ViewData<AccountSession> =
    session.status === "signedIn"
      ? { status: "ready", value: session.me }
      : session.status === "loading" || retrying
        ? { status: "loading" }
        : session.status === "unknown"
          ? { status: "error", message: AUTH_UNREACHABLE }
          : { status: "empty", message: "Sign in to manage your account." };

  const signedOutHere =
    session.status === "signedOut" && session.ended === "here";
  useEffect(() => {
    if (signedOutHere && data.status === "empty") heading.current?.focus();
  }, [signedOutHere, data.status]);

  async function retry() {
    setRetrying(true);
    await recheck();
    setRetrying(false);
  }

  return (
    <AppShell
      banner={
        <SiteBanner
          session={session}
          progress={progress}
          holdsVotes={mine.holdsVotes}
          {...(mine.voteRead ? { voteRead: mine.voteRead } : {})}
          onSignOut={signOut}
          onCancel={dismiss}
          currentHref={pathOf({ kind: "account" })}
          signInHref=""
        />
      }
    >
      <article className="account">
        <h1 className="signin__title" tabIndex={-1} ref={heading}>
          Account
        </h1>
        <p className="signin__lede">
          Manage how you sign in to Pulse. Your email address is never shown on
          polls or profiles.
        </p>
        <ViewState data={data} variant="compact" onRetry={() => void retry()}>
          {(me) => (
            <div className="account__list">
              <section className="account__row">
                <div className="account__info">
                  <h2>Email</h2>
                  <p>
                    <b>{me.email}</b> · Confirmed by email
                  </p>
                </div>
              </section>
              <PasswordRow
                key={me.id}
                api={api}
                me={me}
                onSignIn={onSignIn}
                recheck={() => {
                  void recheck(true);
                }}
              />
              <section className="account__row">
                <div className="account__info">
                  <h2>Public profile</h2>
                  <p>Choose what anyone with your profile link can see.</p>
                </div>
                <Button
                  variant="secondary"
                  size="small"
                  href={pathOf({ kind: "profileEditor" })}
                >
                  Edit profile
                </Button>
              </section>
              <section className="account__row">
                <div className="account__info">
                  <h2>Sign out</h2>
                  <p>
                    Signs you out on every device. This browser stops showing
                    your anonymous answers. They still count, and public votes
                    stay in the results.
                  </p>
                </div>
                <div className="account__actions">
                  <TwoPress
                    variant="secondary"
                    label="Sign out"
                    question={signOutQuestion}
                    confirmLabel="Sign out everywhere"
                    pendingLabel="Signing out…"
                    progress={progress}
                    onConfirm={signOut}
                    onCancel={dismiss}
                  />
                </div>
              </section>
            </div>
          )}
        </ViewState>
        {data.status === "empty" ? (
          <Button variant="primary" type="button" onClick={onSignIn}>
            Sign in
          </Button>
        ) : null}
      </article>
    </AppShell>
  );
}

function PasswordRow({
  api,
  me,
  onSignIn,
  recheck,
}: {
  api: PulseApi;
  me: AccountSession;
  onSignIn: () => void;
  recheck: () => void;
}) {
  const providers = useSignInProviders(api);
  const [reported, setReported] = useState(me.hasPassword);
  const [hasPassword, setHasPassword] = useState(me.hasPassword === true);
  if (reported !== me.hasPassword) {
    setReported(me.hasPassword);
    setHasPassword(me.hasPassword === true);
  }
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [message, setMessage] = useState("");
  const title = useRef<HTMLHeadingElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const { state, submit, reset } = usePasswordChange(
    api,
    me.id,
    (kind) => {
      setHasPassword(kind === "save");
      setEditing(false);
      setRemoving(false);
      setMessage(kind === "save" ? "Password saved." : "Password removed.");
      title.current?.focus();
      recheck();
    },
    recheck,
  );
  const enabled = providers.data.status === "ready" && providers.data.value;
  const blocked = me.owner === true || state.status === "blocked";
  const canEdit = enabled && !blocked;
  const description =
    me.owner === true
      ? hasPassword
        ? `${OWNER_PASSWORD_NOTICE} You still have an older password saved, which cannot be used to sign in.`
        : OWNER_PASSWORD_NOTICE
      : hasPassword
        ? enabled
          ? "Password is set. You can sign in with your email and password, or request an emailed link if you forget it."
          : "Password is set."
        : "Not set. You sign in with emailed links.";

  function close() {
    setEditing(false);
    setRemoving(false);
    reset();
    requestAnimationFrame(() => (editButton.current ?? title.current)?.focus());
  }

  return (
    <section className="account__row">
      <div className="account__info">
        <h2 tabIndex={-1} ref={title}>
          Password
        </h2>
        <p>{description}</p>
      </div>
      {state.status === "reauth" ? (
        <div className="account__panel">
          <PasswordReauth
            variant="compact"
            onSignIn={onSignIn}
            onCancel={close}
          />
        </div>
      ) : (
        <>
          {state.status === "blocked" ? (
            <p role="status">{state.message}</p>
          ) : null}
          {!me.owner && !editing && !removing && (
            <ViewState
              data={providers.data}
              variant="compact"
              onRetry={providers.retry}
            >
              {() => null}
            </ViewState>
          )}
          {editing && canEdit ? (
            <div className="account__panel">
              <NewPasswordForm
                variant="compact"
                email={me.email}
                autoFocusField
                pending={state.status === "sending"}
                problem={
                  state.status === "failed" && state.field
                    ? state.message
                    : undefined
                }
                failure={
                  state.status === "failed" && !state.field
                    ? state.message
                    : undefined
                }
                onEdit={reset}
                onSave={(password) => void submit({ kind: "save", password })}
                onCancel={close}
                cancelLabel="Cancel"
              >
                <p className="account__panel-note">
                  {hasPassword
                    ? "Changing your password signs out your other devices and sends a notice to your email."
                    : "Setting a password signs out your other devices and sends a notice to your email."}
                </p>
              </NewPasswordForm>
            </div>
          ) : (
            <div className="account__actions">
              {canEdit && !removing ? (
                <Button
                  variant="secondary"
                  size="small"
                  type="button"
                  ref={editButton}
                  onClick={() => {
                    setMessage("");
                    setEditing(true);
                  }}
                >
                  {hasPassword ? "Change password" : "Set a password"}
                </Button>
              ) : null}
              {hasPassword ? (
                <TwoPress
                  variant="secondary"
                  label="Remove password"
                  question="Remove your password? You can still sign in with an emailed link. Other devices will be signed out and a notice will be sent to your email."
                  confirmLabel="Remove password"
                  pendingLabel="Removing…"
                  progress={
                    state.status === "sending" || state.status === "failed"
                      ? state
                      : { status: "idle" }
                  }
                  onAsk={() => {
                    setMessage("");
                    setRemoving(true);
                    return true;
                  }}
                  onConfirm={() => void submit({ kind: "remove" })}
                  onCancel={() => {
                    setRemoving(false);
                    reset();
                  }}
                />
              ) : null}
            </div>
          )}
        </>
      )}
      <div
        role="status"
        className={message ? "account__panel-note" : "visually-hidden"}
      >
        {message}
      </div>
    </section>
  );
}
