import "./CopyButton.css";

/**
 * The "Copy link" button, which reads "✓ Copied" for a moment after a copy.
 * Both labels are drawn in one grid cell, so the button keeps one width and
 * the feedback does not shift the layout. Callers own the copy itself
 * (`useCopyLink`) and the button's look.
 */
export function CopyButton({
  copied,
  onClick,
  label,
  className,
}: {
  copied: boolean;
  onClick: () => void;
  /** A fuller accessible name for "Copy link"; dropped while it says Copied. */
  label?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={copied ? undefined : label}
      className={className ? `copy-button ${className}` : "copy-button"}
      onClick={onClick}
    >
      <span aria-hidden={copied}>Copy link</span>
      <span aria-hidden={!copied}>
        <span aria-hidden="true">✓ </span>Copied
      </span>
    </button>
  );
}
