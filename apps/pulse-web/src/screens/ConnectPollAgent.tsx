import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { PulseApi } from "../api/types.js";
import { Button } from "../components/Button.js";
import { ScreenFrame } from "../components/ScreenFrame.js";
import { ViewState } from "../components/ViewState.js";
import { validConnectState } from "../flow/route.js";
import type { Session } from "../hooks/use-session.js";
import type { ViewData } from "../hooks/view-data.js";
import "../components/SignIn.css";

type Confirmation = { name: string; cancelUrl: string; accountId: string };

export function ConnectPollAgent({
  api,
  session,
  state,
  onSignIn,
  navigate = (url) => location.assign(url),
}: {
  api: PulseApi;
  session: Session;
  state: string;
  onSignIn: () => void;
  navigate?: (url: string) => void;
}) {
  const [data, setData] = useState<ViewData<Confirmation>>({
    status: "loading",
  });
  const [submission, setSubmission] = useState<"idle" | "pending" | "failed">(
    "idle",
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const active = useRef(false);
  const accountId = session.status === "signedIn" ? session.me.id : null;
  const status = session.status;
  const redirectToSignIn = useEffectEvent(onSignIn);
  useEffect(() => {
    let current = true;
    active.current = true;
    async function load() {
      const info = await api.pollAgentInfo();
      if (!current) return;
      if (!info.enabled) {
        setData({
          status: "empty",
          message:
            "Poll Agent sign-in is not available right now. Please try again later.",
        });
      } else if (!validConnectState(state)) {
        setData({
          status: "empty",
          message: "This link is incomplete. Start again from Poll Agent.",
        });
      } else if (status === "signedOut") redirectToSignIn();
      else if (status === "unknown")
        setData({
          status: "error",
          message: "We couldn’t check your Pulse account.",
        });
      else if (accountId) {
        const profile = await api.myProfile(accountId);
        if (current)
          setData({
            status: "ready",
            value: {
              accountId,
              name: profile?.displayName || "your Pulse account",
              cancelUrl: info.cancelUrl,
            },
          });
      }
    }
    if (status !== "loading")
      void load().catch(() => {
        if (current)
          setData({
            status: "error",
            message: "We couldn’t load Poll Agent sign-in.",
          });
      });
    return () => {
      current = false;
      active.current = false;
    };
  }, [api, state, status, accountId]);

  useEffect(() => {
    heading.current?.focus();
  }, [data.status]);

  async function proceed(value: Confirmation) {
    if (submission !== "idle") return;
    setSubmission("pending");
    try {
      const url = await api.connectPollAgent(state, value.accountId);
      if (active.current && new URL(url).origin + "/" === value.cancelUrl)
        navigate(url);
      else if (active.current) setSubmission("failed");
    } catch {
      if (active.current) setSubmission("failed");
    }
  }
  return (
    <ScreenFrame>
      <h1
        className="signin__title signin__continue"
        tabIndex={-1}
        ref={heading}
      >
        {data.status === "ready" ? (
          <>
            Continue to Poll Agent as <bdi>{data.value.name}</bdi>
          </>
        ) : (
          "Sign in to Poll Agent"
        )}
      </h1>
      <ViewState data={data} onRetry={() => location.reload()}>
        {(value) => (
          <>
            <Button
              variant="primary"
              type="button"
              disabled={submission !== "idle"}
              onClick={() => void proceed(value)}
            >
              {submission === "pending" ? "Continuing…" : "Continue"}
            </Button>
            {submission === "failed" ? (
              <div role="alert">
                We couldn’t continue.{" "}
                <a href={location.href}>Reload and check your account</a>.
              </div>
            ) : null}
            <Button variant="quiet" href={value.cancelUrl}>
              Cancel
            </Button>
          </>
        )}
      </ViewState>
    </ScreenFrame>
  );
}
