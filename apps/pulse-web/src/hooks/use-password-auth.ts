import { useEffect, useRef, useState } from "react";
import { ApiError } from "../api/types.js";
import type { CommunityChoice, PulseApi } from "../api/types.js";
import { AUTH_UNREACHABLE } from "./use-sign-in-providers.js";

export type PasswordMode = "signIn" | "signUp";

type FormProblem = {
  field: "email" | "password" | "form";
  message: string;
  paused?: boolean;
};

type AuthView =
  | { status: "form"; problem?: FormProblem }
  | { status: "community"; communities: CommunityChoice[]; failure?: string }
  | { status: "sent" }
  | { status: "limited" };

const PASSWORD_RULES = new Set([
  "too_short",
  "too_long",
  "invalid_character",
  "too_common",
  "is_address",
  "has_site_name",
]);

export function usePasswordAuth(
  api: PulseApi,
  mode: PasswordMode,
  onSignedIn: () => void,
) {
  const [view, setView] = useState<AuthView>({ status: "form" });
  const [pending, setPending] = useState(false);
  const sending = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const reset = () => setView({ status: "form" });

  async function submit(
    email: string,
    password: string,
    optIn: boolean,
    community?: string,
  ) {
    if (sending.current) return;
    sending.current = true;
    setPending(true);
    setView(
      view.status === "community"
        ? {
            status: "community",
            communities: view.communities,
          }
        : { status: "form" },
    );

    try {
      if (mode === "signIn") {
        await api.signInWithPassword(email, password, optIn);
        if (live.current) onSignedIn();
        return;
      }
      const result = await api.signUp(email, password, optIn, community);
      if (!live.current) return;
      setView(
        result.status === "sent"
          ? { status: "sent" }
          : {
              status: "community",
              communities: result.communities,
              ...(community === undefined
                ? {}
                : { failure: "That list just changed. Choose again." }),
            },
      );
    } catch (err) {
      if (!live.current) return;
      const code = err instanceof ApiError ? err.code : undefined;
      const message =
        err instanceof ApiError && err.status !== 0
          ? err.message
          : AUTH_UNREACHABLE;
      if (
        err instanceof ApiError &&
        err.status === 429 &&
        code === "link_already_sent" &&
        mode === "signUp"
      ) {
        setView({ status: "limited" });
      } else if (code === "invalid_email") {
        setView({ status: "form", problem: { field: "email", message } });
      } else if (
        err instanceof ApiError &&
        err.status === 422 &&
        code &&
        PASSWORD_RULES.has(code) &&
        mode === "signUp"
      ) {
        setView({ status: "form", problem: { field: "password", message } });
      } else if (view.status === "community" && code !== "unknown_community") {
        setView({ ...view, failure: message });
      } else {
        setView({
          status: "form",
          problem: {
            field: "form",
            message,
            paused: code === "too_many_attempts",
          },
        });
      }
    } finally {
      sending.current = false;
      if (live.current) setPending(false);
    }
  }

  return { view, pending, reset, submit };
}
