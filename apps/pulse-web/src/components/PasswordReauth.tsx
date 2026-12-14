import { useEffect, useId, useRef } from "react";
import { Button } from "./Button.js";

export function PasswordReauth({
  onSignIn,
  onCancel,
}: {
  onSignIn: () => void;
  onCancel: () => void;
}) {
  const descriptionId = useId();
  const signIn = useRef<HTMLButtonElement>(null);
  useEffect(() => signIn.current?.focus(), []);
  return (
    <div className="signin__form">
      <p className="signin__lede" id={descriptionId} role="status">
        Sign in again to set, change or remove your password.
      </p>
      <Button
        ref={signIn}
        variant="primary"
        type="button"
        aria-describedby={descriptionId}
        onClick={onSignIn}
      >
        Sign in again
      </Button>
      <Button variant="secondary" type="button" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}
