import "./AuthAlert.css";

export function AuthAlert({ children }: { children: string }) {
  return (
    <p className="auth__alert" role="alert">
      <AuthWarningIcon />
      <span>{children}</span>
    </p>
  );
}

export function AuthWarningIcon() {
  return (
    <svg
      className="auth__warning-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6.5" />
      <path d="M8 4.6v4.2M8 11.2v.2" />
    </svg>
  );
}
