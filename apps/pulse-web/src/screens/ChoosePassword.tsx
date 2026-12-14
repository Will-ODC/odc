import { useEffect, useRef } from "react";
import type { AccountSession, PulseApi } from "../api/types.js";
import { AppShell } from "../components/AppShell.js";
import { Button } from "../components/Button.js";
import { NewPasswordForm } from "../components/NewPasswordForm.js";
import { PasswordReauth } from "../components/PasswordReauth.js";
import { ScreenFrame } from "../components/ScreenFrame.js";
import { SiteBanner } from "../components/SiteBanner.js";
import { ViewState } from "../components/ViewState.js";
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
import "./PasswordAuth.css";

export function ChoosePassword({
  api,
  onDone,
  onSignIn,
}: {
  api: PulseApi;
  onDone: (notice?: string) => void;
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

  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const signedOutHere =
    session.status === "signedOut" && session.ended === "here";
  useEffect(() => {
    if (signedOutHere) heading.current?.focus();
  }, [signedOutHere]);

  const providers = useSignInProviders(api);
  const owner = session.status === "signedIn" && session.me.owner === true;
  const disabled = providers.data.status === "ready" && !providers.data.value;
  const gone = useRef(false);
  const shouldLeave = session.status === "signedIn" && (owner || disabled);
  useEffect(() => {
    if (!shouldLeave || gone.current) return;
    gone.current = true;
    if (owner) onDone(OWNER_PASSWORD_NOTICE);
    else onDone();
  }, [shouldLeave, owner, onDone]);

  let data: ViewData<AccountSession>;
  if (session.status === "signedOut")
    data = { status: "empty", message: "Sign in to choose a password." };
  else if (session.status === "unknown")
    data = { status: "error", message: AUTH_UNREACHABLE };
  else if (providers.data.status === "error") data = providers.data;
  else if (
    session.status === "signedIn" &&
    providers.data.status === "ready" &&
    !owner &&
    !disabled
  )
    data = { status: "ready", value: session.me };
  else data = { status: "loading" };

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
          signInHref=""
        />
      }
    >
      <ScreenFrame>
        {data.status === "ready" ? (
          <p className="auth__note auth__signed-in" role="status">
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M3.2 8.4l3 3 6.6-6.6" />
            </svg>
            <span>
              Signed in as <b className="signin__address">{data.value.email}</b>
              .
            </span>
          </p>
        ) : null}
        <h1 ref={heading} className="signin__title" tabIndex={-1}>
          Choose a password
        </h1>
        <ViewState
          data={data}
          variant={data.status === "empty" ? "compact" : "default"}
          onRetry={() => {
            if (session.status === "unknown") void recheck(true);
            if (providers.data.status === "error") providers.retry();
          }}
        >
          {(me) => (
            <Chooser
              key={me.id}
              me={me}
              api={api}
              onDone={onDone}
              onSignIn={onSignIn}
              onAccountChanged={() => {
                void recheck(true);
              }}
            />
          )}
        </ViewState>
        {data.status === "empty" ? (
          <Button variant="primary" type="button" onClick={onSignIn}>
            Sign in
          </Button>
        ) : null}
        {data.status !== "ready" ? (
          <Button variant="secondary" type="button" onClick={() => onDone()}>
            Not now
          </Button>
        ) : null}
      </ScreenFrame>
    </AppShell>
  );
}

function Chooser({
  me,
  api,
  onDone,
  onSignIn,
  onAccountChanged,
}: {
  me: AccountSession;
  api: PulseApi;
  onDone: (notice?: string) => void;
  onSignIn: () => void;
  onAccountChanged: () => void;
}) {
  const { state, submit, reset } = usePasswordChange(
    api,
    me.id,
    () => onDone("Password saved."),
    onAccountChanged,
  );
  return (
    <>
      {state.status === "reauth" ? (
        <PasswordReauth onSignIn={onSignIn} onCancel={() => onDone()} />
      ) : state.status === "blocked" ? (
        <>
          <p className="signin__lede" role="status">
            {state.message}
          </p>
          <Button variant="secondary" type="button" onClick={() => onDone()}>
            Not now
          </Button>
        </>
      ) : (
        <>
          <p className="signin__lede">
            Set a password so you can sign in without waiting for an email next
            time. Saving a password signs out your other devices.
          </p>
          <NewPasswordForm
            email={me.email}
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
            onCancel={() => onDone()}
            cancelLabel="Not now"
          />
        </>
      )}
    </>
  );
}
