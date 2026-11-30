import { useCopyLink } from "../hooks/use-copy-link.js";
import "./CopyLink.css";
import "./PostedBanner.css";

/**
 * One line at the top of a question someone has just posted: it is live, and
 * here is its link to share.
 *
 * "Copy link" writes the address to the clipboard. Where there is no
 * clipboard (an older browser, or a page the browser does not trust with
 * it), the address appears in a read-only field, selected, for the person to
 * copy themselves.
 */
export function PostedBanner({
  url,
  onDismiss,
}: {
  /** The question's absolute address. */
  url: string;
  onDismiss: () => void;
}) {
  const { copy, field, copyLink, status } = useCopyLink(url);

  return (
    <div className="posted" role="group" aria-label="Posted notice">
      <span className="posted__check" aria-hidden="true">
        ✓
      </span>
      <span className="posted__message">Your question is live</span>
      <button
        type="button"
        className="posted__copy copy-link__button"
        onClick={copyLink}
      >
        <span aria-hidden={copy === "copied"}>Copy link</span>
        <span aria-hidden={copy !== "copied"}>
          <span aria-hidden="true">✓ </span>Copied
        </span>
      </button>
      <button
        type="button"
        className="posted__dismiss"
        aria-label="Close"
        onClick={onDismiss}
      >
        <span aria-hidden="true">×</span>
      </button>
      {copy === "manual" ? (
        <input
          ref={field}
          className="posted__field"
          readOnly
          value={url}
          aria-label="Link to your question"
          onFocus={(event) => event.currentTarget.select()}
        />
      ) : null}
      <span className="visually-hidden" role="status">
        {status}
      </span>
    </div>
  );
}
