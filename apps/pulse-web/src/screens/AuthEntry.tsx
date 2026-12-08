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
  const providers = useSignInProviders(api);
  const [mode, setMode] = useState<PasswordMode>("signIn");
  const [fallbackEmail, setFallbackEmail] = useState<string | null>(null);
  useEffect(() => rememberReturn(returnTo, browserStore()), [returnTo]);

  const destination = returnTo === undefined ? {} : { returnTo };
  if (
    providers.status === "error" ||
    providers.status === "empty" ||
    fallbackEmail !== null
  ) {
    return (
      <SignIn
        api={api}
        {...destination}
        initialEmail={fallbackEmail ?? ""}
        focusHeading
      />
    );
  }
  if (providers.status === "loading") {
    return (
      <ScreenFrame>
        <ViewState data={providers}>{() => null}</ViewState>
      </ScreenFrame>
    );
  }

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
