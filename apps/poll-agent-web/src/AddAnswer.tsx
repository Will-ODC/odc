import { useEffect, useId, useRef, useState, type FormEvent } from "react";

export type AddOutcome =
  { ok: true; optionId: string } | { ok: false; error: string };

export interface AddAnswerProps {
  /** A new answer suggested by the chat; opens the row pre-filled. */
  suggestion: { label: string; summary?: string } | null;
  /** Changing this (the poll id) closes and clears the row. */
  resetKey: string;
  disabled: boolean;
  onAdd: (label: string, summary?: string) => Promise<AddOutcome>;
  /** Called with the new option's id once it is added. */
  onAdded: (optionId: string) => void;
  /** Called when the voter cancels, or dismisses the chat's suggestion. */
  onClosed: () => void;
}

/** "+ Add an answer": an inline row that adds an answer for everyone. */
export function AddAnswer({
  suggestion,
  resetKey,
  disabled,
  onAdd,
  onAdded,
  onClosed,
}: AddAnswerProps) {
  const ids = useId();
  const fieldRef = useRef<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(false);
  const [focusField, setFocusField] = useState(false);
  const [label, setLabel] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  // What a chat suggestion replaced, to bring back if it is dismissed.
  const beforeSuggestion = useRef<{
    open: boolean;
    label: string;
    note: string;
  } | null>(null);

  useEffect(() => {
    setOpen(false);
    setLabel("");
    setNote("");
    setError(null);
  }, [resetKey]);

  useEffect(() => {
    if (!suggestion) {
      beforeSuggestion.current = null;
      return;
    }
    beforeSuggestion.current ??= { open, label, note };
    setError(null);
    setOpen(true);
    setLabel(suggestion.label);
    setNote(suggestion.summary ?? "");
  }, [suggestion]);

  useEffect(() => {
    if (!focusField) return;
    fieldRef.current?.focus();
    setFocusField(false);
  }, [focusField]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const clean = label.trim();
    if (clean.length < 2 || disabled) return;
    setError(null);
    const res = await onAdd(clean, note.trim() || undefined);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setOpen(false);
    setLabel("");
    setNote("");
    onAdded(res.optionId);
  }

  function close() {
    const before = beforeSuggestion.current;
    setOpen(before?.open ?? false);
    if (before) {
      setLabel(before.label);
      setNote(before.note);
    }
    setError(null);
    onClosed();
  }

  if (!open) {
    return (
      <button
        type="button"
        className="pc-add-trigger"
        disabled={disabled}
        onClick={() => {
          setOpen(true);
          setFocusField(true);
        }}
      >
        + Add an answer
      </button>
    );
  }

  return (
    <form className="pc-add" onSubmit={(e) => void submit(e)}>
      <label htmlFor={`${ids}-new`}>New answer</label>
      <input
        ref={fieldRef}
        id={`${ids}-new`}
        type="text"
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        minLength={2}
        maxLength={80}
        required
      />
      <label htmlFor={`${ids}-desc`}>Short note (optional)</label>
      <input
        id={`${ids}-desc`}
        type="text"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        maxLength={200}
      />
      <p className="pc-note">
        {suggestion && "We filled this in from the chat. "}
        It will be added for everyone.
      </p>
      {error && (
        <p className="pc-error" role="alert">
          Not added: {error}
        </p>
      )}
      <div className="pc-add-actions">
        <button
          type="submit"
          className="btn btn-primary btn-sm"
          disabled={disabled || label.trim().length < 2}
        >
          Add
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={close}
        >
          {suggestion ? "Dismiss" : "Cancel"}
        </button>
      </div>
    </form>
  );
}
