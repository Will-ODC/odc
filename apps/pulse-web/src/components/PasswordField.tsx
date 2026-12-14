import type { Ref } from "react";
import { AuthWarningIcon } from "./AuthAlert.js";
import { Field } from "./Field.js";
import "./PasswordField.css";

export function PasswordField({
  id,
  label,
  inputRef,
  value,
  visible,
  onToggle,
  onChange,
  pending,
  problem,
  showProblemIcon = false,
  newPassword,
}: {
  id: string;
  label: string;
  inputRef: Ref<HTMLInputElement>;
  value: string;
  visible: boolean;
  onToggle: () => void;
  onChange: (value: string) => void;
  pending: boolean;
  problem: string | undefined;
  showProblemIcon?: boolean;
  newPassword: boolean;
}) {
  return (
    <Field
      id={id}
      label={label}
      problem={problem}
      problemIcon={showProblemIcon ? <AuthWarningIcon /> : undefined}
      announceProblem
      {...(newPassword ? { hint: "At least 8 characters." } : {})}
    >
      {(described) => (
        <div className="auth__password">
          <input
            {...described}
            id={id}
            ref={inputRef}
            className="field__control"
            type={visible ? "text" : "password"}
            name="password"
            autoComplete={newPassword ? "new-password" : "current-password"}
            autoCapitalize="none"
            spellCheck={false}
            value={value}
            readOnly={pending}
            aria-invalid={problem !== undefined}
            onChange={(event) => onChange(event.target.value)}
          />
          <button type="button" className="auth__toggle" onClick={onToggle}>
            {visible ? "Hide" : "Show"}
            <span className="visually-hidden"> password</span>
          </button>
        </div>
      )}
    </Field>
  );
}
