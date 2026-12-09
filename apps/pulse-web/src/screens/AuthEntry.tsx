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
  const [fallbackEmail, setFallbackEmail] = useState<string | null>(null);
  useEffect(() => rememberReturn(returnTo, browserStore()), [returnTo]);

  const destination = returnTo === undefined ? {} : { returnTo };
  if (fallbackEmail !== null) {
    return (
      <SignIn
        api={api}
        {...destination}
        initialEmail={fallbackEmail}
        focusHeading
        onBackToSignIn={() => {
          setMode("signIn");
          setFallbackEmail(null);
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
  if (!data.value)
    return <SignIn api={api} {...destination} showPasswordFreeLede />;

  return (
    <PasswordAuth
      key={mode}
      api={api}
      mode={mode}
      fromPoll={returnTo?.kind === "conversation"}
      onSwitch={setMode}
      onFallback={setFallbackEmail}
      onSignedIn={onSignedIn}
    />
  );
}
