import { useEffect, useId, useRef } from "react";
import { Button } from "./Button.js";
import "./PasswordReauth.css";

export function PasswordReauth({
  onSignIn,
  onCancel,
  variant = "default",
}: {
  onSignIn: () => void;
  onCancel: () => void;
  variant?: "default" | "compact";
}) {
  const descriptionId = useId();
  const signIn = useRef<HTMLButtonElement>(null);
  useEffect(() => signIn.current?.focus(), []);
  const compact = variant === "compact";
  return (
    <div className={compact ? "password-reauth--compact" : "signin__form"}>
      <p
        className={compact ? "password-reauth__note" : "signin__lede"}
        id={descriptionId}
        role="status"
      >
        Sign in again to set, change or remove your password.
      </p>
      <Button
        ref={signIn}
        variant="primary"
        {...(compact ? { size: "small" } : {})}
        type="button"
        aria-describedby={descriptionId}
        onClick={onSignIn}
      >
        Sign in again
      </Button>
      <Button
        variant={compact ? "quiet" : "secondary"}
        className={compact ? "btn--touch" : undefined}
        type="button"
        onClick={onCancel}
      >
        Cancel
      </Button>
    </div>
  );
}
