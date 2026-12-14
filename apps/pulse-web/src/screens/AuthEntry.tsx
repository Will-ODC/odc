import { useEffect, useState } from "react";
import type { PulseApi } from "../api/types.js";
import { ScreenFrame } from "../components/ScreenFrame.js";
import { ViewState } from "../components/ViewState.js";
import type { ReturnTo } from "../flow/route.js";
import { browserStore, rememberReturn } from "../flow/sign-in-return.js";
import type { Session } from "../hooks/use-session.js";
import type { PasswordMode } from "../hooks/use-password-auth.js";
import { useSignInProviders } from "../hooks/use-sign-in-providers.js";
import { PasswordAuth } from "./PasswordAuth.js";
import { SignIn } from "./SignIn.js";

export function AuthEntry({
  api,
  returnTo,
  reauthSession,
  onSignedIn,
}: {
  api: PulseApi;
  returnTo?: ReturnTo;
  reauthSession?: Session;
  onSignedIn: () => void;
}) {
  const { data, retry } = useSignInProviders(api);
  const [mode, setMode] = useState<PasswordMode>("signIn");
  const [editedEmail, setEmail] = useState<string>();
  const email =
    editedEmail ??
    (reauthSession?.status === "signedIn" ? reauthSession.me.email : "");
  const [fallback, setFallback] = useState(false);
  useEffect(() => rememberReturn(returnTo, browserStore()), [returnTo]);

  const destination = returnTo === undefined ? {} : { returnTo };
  if (fallback) {
    return (
      <SignIn
        api={api}
        {...destination}
        initialEmail={email}
        onEmailChange={setEmail}
        focusHeading
        onBackToSignIn={() => {
          setMode("signIn");
          setFallback(false);
        }}
      />
    );
  }
  if (data.status !== "ready" || reauthSession?.status === "loading") {
    const view =
      data.status === "ready" ? { status: "loading" as const } : data;
    return (
      <ScreenFrame>
        <ViewState data={view} onRetry={retry}>
          {() => null}
        </ViewState>
      </ScreenFrame>
    );
  }
  if (!data.value)
    return <SignIn api={api} {...destination} initialEmail={email} />;

  return (
    <PasswordAuth
      key={mode}
      api={api}
      mode={mode}
      fromPoll={returnTo?.kind === "conversation"}
      onSwitch={setMode}
      email={email}
      onEmailChange={setEmail}
      onFallback={() => setFallback(true)}
      onSignedIn={onSignedIn}
    />
  );
}
