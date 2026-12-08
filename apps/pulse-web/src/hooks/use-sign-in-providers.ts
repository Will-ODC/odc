import { useEffect, useState } from "react";
import type { PulseApi } from "../api/types.js";
import type { ViewData } from "./view-data.js";

export const AUTH_UNREACHABLE =
  "We could not reach Pulse. Check your connection and try again.";

export function useSignInProviders(api: PulseApi): ViewData<"password"> {
  const [view, setView] = useState<ViewData<"password">>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    // The email-link form must remain reachable on a slow or broken API.
    const useEmailLink = () => {
      setView({ status: "error", message: AUTH_UNREACHABLE });
      controller.abort();
    };
    const timer = setTimeout(useEmailLink, 8_000);
    api.signInProviders(controller.signal).then(
      ({ password }) => {
        if (controller.signal.aborted) return;
        clearTimeout(timer);
        setView(
          password
            ? { status: "ready", value: "password" }
            : {
                status: "empty",
                message: "Sign in with your email",
              },
        );
      },
      () => {
        if (controller.signal.aborted) return;
        clearTimeout(timer);
        useEmailLink();
      },
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api]);
  return view;
}
