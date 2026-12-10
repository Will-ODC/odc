import { useEffect, useState } from "react";
import type { PulseApi } from "../api/types.js";
import { ScreenFrame } from "../components/ScreenFrame.js";
import { ViewState } from "../components/ViewState.js";
import type { ReturnTo } from "../flow/route.js";
import { browserStore, rememberReturn } from "../flow/sign-in-return.js";
import type { PasswordMode } from "../hooks/use-password-auth.js";
import { useSignInProviders } from "../hooks/use-sign-in-providers.js";
import { PasswordAuth } from "./PasswordAuth.js";
import { SignIn } from "./SignIn.js";

export function AuthEntry({
  api,
  returnTo,
  onSignedIn,
}: {
  api: PulseApi;
  returnTo?: ReturnTo;
  onSignedIn: () => void;
}) {
  const { data, retry } = useSignInProviders(api);
  const [mode, setMode] = useState<PasswordMode>("signIn");
  const [email, setEmail] = useState("");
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
  if (data.status !== "ready") {
    return (
      <ScreenFrame>
        <ViewState data={data} onRetry={retry}>
          {() => null}
        </ViewState>
      </ScreenFrame>
    );
  }
  if (!data.value) return <SignIn api={api} {...destination} />;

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
