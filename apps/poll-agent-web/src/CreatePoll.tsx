import { useCallback, useEffect, useRef, useState } from "react";
import {
  generatePollDraft,
  publishPollDraft,
  startCreationSession,
  type CreationApiError,
  type PollDraft,
  type PollMatch,
  type VotingMethodName,
} from "./api.js";
import { PollPreview } from "./PollPreview.js";

interface CreatePollProps {
  onCancel: () => void;
  onOpenExisting: (pollId: string) => void;
  onPublished: (pollId: string) => void;
  onSessionChanged: (reason?: string) => void;
}

const METHODS: Array<[VotingMethodName, string]> = [
  ["single", "Pick one"],
  ["approval", "Pick several (approval)"],
  ["ranked", "Rank in order"],
  ["score", "Rate 1–5"],
];

const CLEARED = "Your sign-in changed. Your draft was cleared.";
const ERRORS: Record<string, string> = {
  rate_limited: "Too many requests right now. Wait a minute and try again.",
  draft_unavailable:
    "The AI assistant is unavailable right now. Your idea is still here — try again in a moment.",
  poll_rejected:
    "This poll did not pass safety screening. Revise the wording and try again.",
  screening_unavailable:
    "Safety screening is unavailable right now, so publishing is paused. Your draft is still here — try again shortly.",
  request_reused:
    "That publish request was already used for different content. Try publishing again.",
  invalid_poll: "Check your title, question, and choices and try again.",
};

function norm(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\p{Cf}/gu, "")
    .trim()
    .replace(/[?!.。]+$/u, "")
    .trim()
    .replace(/\s+/gu, " ");
}

function validateDraft(d: PollDraft): string | null {
  if (d.title.trim().length < 1 || d.title.trim().length > 80)
    return "Title must be 1 to 80 characters.";
  if (d.prompt.trim().length < 5 || d.prompt.trim().length > 300)
    return "Question must be 5 to 300 characters.";
  if (d.labels.length < 2 || d.labels.length > 6)
    return "Include 2 to 6 choices.";
  const seen = new Set<string>();
  for (const raw of d.labels) {
    const t = raw.trim();
    const n = norm(t);
    if (!t || t.length > 80 || !n)
      return "Every choice must be 1 to 80 characters.";
    if (/^(other|unsure|other\s*\/\s*unsure)$/.test(n))
      return "Leave out Other / Unsure — it is added automatically.";
    if (seen.has(n)) return "Choices must be distinct.";
    seen.add(n);
  }
  return null;
}

function Btn({
  label,
  primary,
  disabled,
  ariaLabel,
  onClick,
}: {
  label: string;
  primary?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={primary ? "btn btn-primary" : "btn btn-secondary"}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

export function CreatePoll({
  onCancel,
  onOpenExisting,
  onPublished,
  onSessionChanged,
}: CreatePollProps) {
  const [nonce] = useState(() => crypto.randomUUID());
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const proofRef = useRef<string | null>(null);
  const aliveRef = useRef(true);

  const [idea, setIdea] = useState("");
  const [draft, setDraft] = useState<PollDraft | null>(null);
  const [reqId, setReqId] = useState(() => crypto.randomUUID());
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState<"draft" | "publish" | null>(null);
  const [conflict, setConflict] = useState<{
    kind: "duplicate" | "similar";
    match: PollMatch;
  } | null>(null);
  const [ackId, setAckId] = useState<string | undefined>(undefined);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [fieldErr, setFieldErr] = useState<string | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const drop = useCallback(
    (reason?: string) => {
      proofRef.current = null;
      if (!aliveRef.current) return;
      setIdea("");
      setDraft(null);
      setConfirmed(false);
      setConflict(null);
      setAckId(undefined);
      onSessionChanged(reason);
    },
    [onSessionChanged],
  );

  const init = useCallback(async () => {
    setState("loading");
    setErrMsg(null);
    try {
      const { proof } = await startCreationSession(nonce);
      if (!aliveRef.current) return;
      proofRef.current = proof;
      setState("ready");
    } catch (e) {
      if (!aliveRef.current) return;
      if ((e as CreationApiError).status === 401) return drop();
      setState("error");
    }
  }, [nonce, drop]);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    const onFocus = () => {
      const cur = proofRef.current;
      if (!cur) return;
      void startCreationSession(nonce)
        .then(({ proof }) => {
          if (aliveRef.current && proofRef.current && proof !== cur)
            drop(CLEARED);
        })
        .catch((err: unknown) => {
          const e = err as CreationApiError;
          if (e.status === 401 || e.code === "session_changed")
            drop(e.code === "session_changed" ? CLEARED : undefined);
        });
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [nonce, drop]);

  const clearAlerts = () => {
    setConflict(null);
    setErrMsg(null);
    setFieldErr(null);
  };
  function edit(next: PollDraft) {
    if (draft && next.prompt !== draft.prompt) setAckId(undefined);
    setDraft(next);
    setReqId(crypto.randomUUID());
    setConfirmed(false);
    clearAlerts();
  }

  function onFail(err: CreationApiError, fallback: string) {
    if (err.status === 401 || err.code === "session_changed")
      return drop(err.code === "session_changed" ? CLEARED : undefined);
    if (err.code === "request_reused") setReqId(crypto.randomUUID());
    if (
      err.status === 409 &&
      (err.code === "duplicate" || err.code === "similar") &&
      err.match
    )
      return setConflict({ kind: err.code, match: err.match });
    setErrMsg((err.code && ERRORS[err.code]) || fallback);
  }

  async function requestDraft(distinctFrom?: string) {
    const t = idea.trim();
    if (t.length < 5 || t.length > 300)
      return setFieldErr("Describe your poll idea in 5 to 300 characters.");
    const proof = proofRef.current;
    if (!proof) return;
    setPending("draft");
    clearAlerts();
    try {
      const res = await generatePollDraft({
        nonce,
        proof,
        idea: t,
        ...(distinctFrom ? { distinctFrom } : {}),
      });
      if (!aliveRef.current) return;
      setDraft(res.draft);
      setReqId(crypto.randomUUID());
      setConfirmed(false);
      setAckId(distinctFrom);
    } catch (e) {
      if (aliveRef.current)
        onFail(e as CreationApiError, "Could not draft your poll. Try again.");
    } finally {
      if (aliveRef.current) setPending(null);
    }
  }

  async function publish(overrideAck?: string) {
    if (!draft || !confirmed) return;
    const cleaned: PollDraft = {
      title: draft.title.trim(),
      prompt: draft.prompt.trim(),
      method: draft.method,
      labels: draft.labels.map((l) => l.trim()),
    };
    const issue = validateDraft(cleaned);
    if (issue) return setFieldErr(issue);
    const proof = proofRef.current;
    if (!proof) return;
    setPending("publish");
    clearAlerts();
    const distinctFrom = overrideAck ?? ackId;
    try {
      const { id } = await publishPollDraft({
        nonce,
        proof,
        requestId: reqId,
        draft: cleaned,
        confirmed: true,
        ...(distinctFrom ? { distinctFrom } : {}),
      });
      if (aliveRef.current) onPublished(id);
    } catch (e) {
      if (aliveRef.current)
        onFail(
          e as CreationApiError,
          "Could not publish your poll. Your draft is still here — try again.",
        );
    } finally {
      if (aliveRef.current) setPending(null);
    }
  }

  if (state === "loading") {
    return (
      <section className="vote-card" aria-busy="true">
        <p className="create-hint">Preparing poll creator…</p>
      </section>
    );
  }
  if (state === "error") {
    return (
      <section className="vote-card" role="alert">
        <h2>Could not open poll creator</h2>
        <p className="create-hint">
          Check your connection and try again. Nothing was saved.
        </p>
        <div className="create-actions">
          <Btn primary label="Retry" onClick={() => void init()} />
          <Btn label="Cancel" onClick={onCancel} />
        </div>
      </section>
    );
  }

  const busy = pending !== null;
  const resetToIdea = () => {
    setDraft(null);
    setConfirmed(false);
    clearAlerts();
  };
  const blurDraft = () => draft && setFieldErr(validateDraft(draft));
  const setChoice = (idx: number, val: string) =>
    draft &&
    edit({
      ...draft,
      labels: draft.labels.map((l, i) => (i === idx ? val : l)),
    });
  const dropChoice = (idx: number) =>
    draft &&
    edit({ ...draft, labels: draft.labels.filter((_, i) => i !== idx) });

  return (
    <section className="vote-card create-card" aria-labelledby="create-heading">
      <div className="create-header-row">
        <h2 id="create-heading">
          {draft ? "Review and try your poll" : "Create a poll"}
        </h2>
        <Btn label="Cancel" disabled={busy} onClick={onCancel} />
      </div>
      {errMsg && (
        <div className="error-banner" role="alert">
          <span>{errMsg}</span>
        </div>
      )}
      {conflict && (
        <div className="create-match-box" role="alert">
          <p className="create-match-title">
            {conflict.kind === "duplicate"
              ? "An active poll already asks this exact question."
              : "A recent poll asks a similar question:"}
          </p>
          <p className="create-match-prompt">{conflict.match.prompt}</p>
          <div className="create-actions">
            <Btn
              primary
              label="Open existing poll"
              disabled={busy}
              onClick={() => onOpenExisting(conflict.match.id)}
            />
            {conflict.kind === "similar" && (
              <Btn
                label={
                  draft
                    ? "Publish as distinct question"
                    : "My question is different — draft anyway"
                }
                disabled={busy}
                onClick={() => {
                  if (draft) {
                    setAckId(conflict.match.id);
                    void publish(conflict.match.id);
                  } else void requestDraft(conflict.match.id);
                }}
              />
            )}
          </div>
        </div>
      )}
      {!draft ? (
        <form
          className="create-form"
          onSubmit={(e) => {
            e.preventDefault();
            void requestDraft();
          }}
        >
          <label className="create-field" htmlFor="poll-idea-input">
            <span>What do you want neighbors to decide?</span>
            <textarea
              id="poll-idea-input"
              rows={3}
              maxLength={300}
              placeholder="e.g., Which park improvements should we fund first?"
              value={idea}
              disabled={busy}
              onChange={(e) => {
                setIdea(e.target.value);
                setConflict(null);
                setFieldErr(null);
              }}
              onBlur={() => {
                const len = idea.trim().length;
                if (len > 0 && len < 5)
                  setFieldErr(
                    "Describe your poll idea in 5 to 300 characters.",
                  );
              }}
            />
          </label>
          <p className="create-hint">{idea.trim().length}/300 characters</p>
          {fieldErr && (
            <p className="chat-error" role="alert">
              {fieldErr}
            </p>
          )}
          <p className="create-disclosure">
            Your idea text is sent to the AI assistant to draft a neutral
            question and choices. Drafts stay in this tab only and clear if you
            reload or sign out.
          </p>
          <div className="create-actions">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy || idea.trim().length < 5}
            >
              {pending === "draft" ? "Drafting…" : "Draft poll"}
            </button>
          </div>
        </form>
      ) : (
        <div className="create-review">
          <div className="create-actions">
            <Btn label="← Edit idea" disabled={busy} onClick={resetToIdea} />
          </div>
          <label className="create-field" htmlFor="poll-title-input">
            <span>Title</span>
            <input
              id="poll-title-input"
              type="text"
              maxLength={80}
              value={draft.title}
              disabled={busy}
              onChange={(e) => edit({ ...draft, title: e.target.value })}
              onBlur={blurDraft}
            />
          </label>
          <label className="create-field" htmlFor="poll-prompt-input">
            <span>Question</span>
            <textarea
              id="poll-prompt-input"
              rows={2}
              maxLength={300}
              value={draft.prompt}
              disabled={busy}
              onChange={(e) => edit({ ...draft, prompt: e.target.value })}
              onBlur={blurDraft}
            />
          </label>
          <label className="create-field" htmlFor="poll-method-select">
            <span>Voting format</span>
            <select
              id="poll-method-select"
              value={draft.method}
              disabled={busy}
              onChange={(e) =>
                edit({ ...draft, method: e.target.value as VotingMethodName })
              }
            >
              {METHODS.map(([val, label]) => (
                <option key={val} value={val}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <fieldset className="create-choices-group">
            <legend>Choices (2–6)</legend>
            {draft.labels.map((label, idx) => (
              <div key={idx} className="create-choice-edit">
                <input
                  type="text"
                  maxLength={80}
                  aria-label={`Choice ${idx + 1}`}
                  value={label}
                  disabled={busy}
                  onChange={(e) => setChoice(idx, e.target.value)}
                  onBlur={blurDraft}
                />
                {draft.labels.length > 2 && (
                  <Btn
                    label="Remove"
                    ariaLabel={`Remove choice ${idx + 1}`}
                    disabled={busy}
                    onClick={() => dropChoice(idx)}
                  />
                )}
              </div>
            ))}
            {draft.labels.length < 6 && (
              <Btn
                label="+ Add choice"
                disabled={busy}
                onClick={() =>
                  edit({ ...draft, labels: [...draft.labels, ""] })
                }
              />
            )}
            <p className="create-hint">
              Other / Unsure is added automatically for every poll.
            </p>
          </fieldset>
          {fieldErr && (
            <p className="chat-error" role="alert">
              {fieldErr}
            </p>
          )}
          <PollPreview
            method={draft.method}
            prompt={draft.prompt}
            labels={draft.labels}
          />
          <p className="create-disclosure">
            Publishing screens your final title, question, and choices for
            safety and posts the poll immediately for everyone.
          </p>
          <label className="create-confirm">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            <span>I’ve reviewed this poll and want to publish it now</span>
          </label>
          <div className="create-actions">
            <Btn
              primary
              label={pending === "publish" ? "Publishing…" : "Publish poll"}
              disabled={busy || !confirmed}
              onClick={() => void publish()}
            />
            <Btn label="Discard" disabled={busy} onClick={onCancel} />
          </div>
        </div>
      )}
    </section>
  );
}
