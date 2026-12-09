import { useEffect, useState } from "react";
import type { PulseApi } from "../api/types.js";
import type { ViewData } from "./view-data.js";

export const AUTH_UNREACHABLE =
  "We could not reach Pulse. Check your connection and try again.";

export function useSignInProviders(api: PulseApi) {
  const [data, setData] = useState<ViewData<boolean>>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setData({ status: "loading" });
    const controller = new AbortController();
    const fail = () => {
      setData({ status: "error", message: AUTH_UNREACHABLE });
      controller.abort();
    };
    const timer = setTimeout(fail, 8_000);
    api.signInProviders(controller.signal).then(
      ({ password }) => {
        if (controller.signal.aborted) return;
        clearTimeout(timer);
        setData({ status: "ready", value: password });
      },
      () => {
        if (controller.signal.aborted) return;
        clearTimeout(timer);
        fail();
      },
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, attempt]);
  return { data, retry: () => setAttempt((value) => value + 1) };
}
