import { useEffect, useRef, useState } from "react";
import { ApiError, type PulseApi } from "../api/types.js";
import { announceSignIn, browserStore } from "../flow/sign-in-return.js";
import { AUTH_UNREACHABLE } from "./use-sign-in-providers.js";

export const OWNER_PASSWORD_NOTICE =
  "The owner account signs in with an emailed link.";

type Change = { kind: "save"; password: string } | { kind: "remove" };

export type PasswordChangeState =
  | { status: "idle" }
  | { status: "sending" }
  | { status: "reauth" }
  | { status: "blocked"; message: string }
  | { status: "failed"; message: string; field: boolean };

export function usePasswordChange(
  api: PulseApi,
  accountId: string,
  onChanged: (kind: Change["kind"]) => void,
  onAccountChanged: () => void,
) {
  const [state, setState] = useState<PasswordChangeState>({ status: "idle" });
  const sending = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function submit(change: Change) {
    if (sending.current) return;
    sending.current = true;
    setState({ status: "sending" });
    try {
      // A different tab can replace the cookie while this form is open.
      const current = await api.me();
      if (!mounted.current) return;
      if (!current) {
        setState({ status: "reauth" });
        return;
      }
      if (current.id !== accountId) {
        setState({ status: "idle" });
        onAccountChanged();
        return;
      }
      if (change.kind === "save") await api.savePassword(change.password);
      else await api.removePassword();
      announceSignIn(browserStore());
      if (!mounted.current) return;
      setState({ status: "idle" });
      onChanged(change.kind);
    } catch (error) {
      if (!mounted.current) return;
      if (
        error instanceof ApiError &&
        (error.code === "reauth_required" || error.status === 401)
      ) {
        setState({ status: "reauth" });
      } else if (
        error instanceof ApiError &&
        error.code === "owner_no_password"
      ) {
        setState({ status: "blocked", message: OWNER_PASSWORD_NOTICE });
      } else if (error instanceof ApiError && error.code === "not_found") {
        setState({
          status: "blocked",
          message:
            "Passwords are turned off right now. You can still sign in with an emailed link.",
        });
      } else {
        setState({
          status: "failed",
          field: error instanceof ApiError && error.status === 422,
          message:
            error instanceof ApiError && error.status >= 400
              ? error.message
              : AUTH_UNREACHABLE,
        });
      }
    } finally {
      sending.current = false;
    }
  }

  function reset() {
    if (!sending.current) setState({ status: "idle" });
  }

  return { state, submit, reset };
}
