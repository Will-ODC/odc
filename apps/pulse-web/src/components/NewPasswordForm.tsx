import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AuthAlert } from "./AuthAlert.js";
import { Button } from "./Button.js";
import { PasswordField } from "./PasswordField.js";
import "./SignIn.css";
import "./NewPasswordForm.css";

export function NewPasswordForm({
  email,
  pending,
  variant = "default",
  problem,
  failure,
  autoFocusField = false,
  children,
  onEdit,
  onSave,
  onCancel,
  cancelLabel,
}: {
  email: string;
  pending: boolean;
  variant?: "default" | "compact";
  problem: string | undefined;
  failure: string | undefined;
  autoFocusField?: boolean;
  children?: ReactNode;
  onEdit: () => void;
  onSave: (password: string) => void;
  onCancel: () => void;
  cancelLabel: string;
}) {
  const compact = variant === "compact";
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [required, setRequired] = useState(false);
  useEffect(() => {
    if (autoFocusField) field.current?.focus();
  }, [autoFocusField]);
  useEffect(() => {
    if (problem) field.current?.focus();
  }, [problem]);

  return (
    <form
      className="signin__form"
      aria-busy={pending}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        if (password === "") {
          setRequired(true);
          field.current?.focus();
          return;
        }
        onSave(password);
      }}
    >
      <input
        type="text"
        name="username"
        autoComplete="username"
        value={email}
        readOnly
        hidden
      />
      <PasswordField
        id={id}
        label="New password"
        inputRef={field}
        value={password}
        visible={visible}
        onToggle={() => setVisible(!visible)}
        onChange={(value) => {
          setPassword(value);
          setRequired(false);
          onEdit();
        }}
        pending={pending}
        problem={required ? "Use at least 8 characters." : problem}
        showProblemIcon
        newPassword
      />
      {children}
      {failure ? <AuthAlert>{failure}</AuthAlert> : null}
      <div
        className={
          compact
            ? "new-password__actions new-password__actions--compact"
            : "new-password__actions"
        }
      >
        <Button
          variant="primary"
          {...(compact ? { size: "small" as const } : {})}
          type="submit"
          aria-disabled={pending || undefined}
        >
          {pending ? "Saving…" : "Save password"}
        </Button>
        <Button
          variant="secondary"
          {...(compact ? { size: "small" as const } : {})}
          type="button"
          disabled={pending}
          onClick={onCancel}
        >
          {cancelLabel}
        </Button>
      </div>
    </form>
  );
}
