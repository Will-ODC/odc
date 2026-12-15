import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { CreationContext, Poll, PulseApi } from "../api/types.js";
import { ApiError } from "../api/types.js";
import { AppShell } from "../components/AppShell.js";
import { Button } from "../components/Button.js";
import { Choice } from "../components/Choice.js";
import { Field } from "../components/Field.js";
import { PictureField } from "../components/PictureField.js";
import { ViewState } from "../components/ViewState.js";
import { TwoPress } from "../components/TwoPress.js";
import type { TwoPressProgress } from "../components/TwoPress.js";
import {
  LIMITS,
  choiceProblems,
  closingProblem,
  closingSummary,
  defaultCloseNote,
  emptyDraft,
  hasProblems,
  methodSummary,
  nameProblem,
  pickerMin,
  postedAsSummary,
  problemsOf,
  questionProblem,
  requestOf,
  votePrivacySummary,
} from "../flow/new-poll.js";
import type { Draft, Problems } from "../flow/new-poll.js";
import { useCreationContext } from "../hooks/use-creation-context.js";
import { useMyVotes } from "../hooks/use-my-votes.js";
import { usePictureField } from "../hooks/use-picture-field.js";
import { useSession } from "../hooks/use-session.js";
import { SiteBanner } from "../components/SiteBanner.js";
import { browserStore } from "../flow/sign-in-return.js";
import { forgetDraft, keepDraft, readDraft } from "../flow/draft-store.js";
import { pathOf } from "../flow/route.js";
import "./NewPoll.css";

/** ADR-0037's interim wording, until authorised moderator access exists. */
export const ANONYMITY_NOTE =
  "Your name is hidden from other readers. Pulse keeps your account linked to this post to address abuse.";

/** Beside the vote setting, open or not: it is picked once (ADR-0048). */
export const VOTE_PRIVACY_NOTE =
  "You choose this once. It can’t be changed after you post.";

/** What a public-vote question means for its voters (ADR-0048 decision 13). */
export const PUBLIC_VOTES_NOTE =
  "People sign in with their email to vote. Anyone who can see the question, including AI apps, sees each answer next to the voter’s current profile name, or “Verified voter” if they have none. Email addresses are never shown.";

type KeptDraftNotice = { hasPictureDescription: boolean } | null;

/**
 * Posting a question (ADR-0037).
 *
 * Four states: loading, signed out (the way in, which comes back here),
 * could not load, and the form. One screen, as simple and fast as possible
 * (operator): question, choices, Post. The defaults (one choice, seven days,
 * anonymous) are one line each until changed. Posting is a binding act, since
 * a question cannot be edited once it is up, so Post question asks once more
 * in place before it posts.
 */
export function NewPoll({
  api,
  signInHref,
  onPosted,
  newKey = () => crypto.randomUUID(),
  now = () => Date.now(),
  restoreDraft = false,
}: {
  api: PulseApi;
  /**
   * Bring back a draft this browser kept when its post needed a sign-in.
   * Only the way back from that sign-in sets it (App); otherwise the form
   * starts empty and drops any kept draft.
   */
  restoreDraft?: boolean;
  /** Where a signed-out person signs in; it returns them here. */
  signInHref: string;
  onPosted: (poll: Poll) => void;
  /** A fresh idempotency key per intended question. A seam for tests. */
  newKey?: () => string;
  /** The form's clock, for the default closing note. A seam for tests. */
  now?: () => number;
}) {
  const { state, retry, needPromise, signedOut } = useCreationContext(api);
  // An ordinary visit must drop a previous person's draft even when the
  // context is loading, signed out or unavailable and no form mounts.
  useEffect(() => {
    if (!restoreDraft) forgetDraft(browserStore());
  }, [restoreDraft]);
  /** Whether this page just kept a draft, to say so on the way to sign in. */
  const [kept, setKept] = useState<KeptDraftNotice>(null);
  // The app's own bar, at every width, so a phone has a way home (operator
  // walkthrough, 2026-10-21). Signing out there shows the way back in.
  const mine = useMyVotes(api);
  const clearMine = mine.clear;
  const onSignedOut = useCallback(() => {
    clearMine();
    signedOut();
  }, [clearMine, signedOut]);
  const bar = useSession(api, {
    onSignedOut,
    onForgotten: mine.clear,
  });
  return (
    <div className="post-page">
      <header className="post__bar">
        <SiteBanner
          session={bar.session}
          progress={bar.progress}
          holdsVotes={mine.holdsVotes}
          {...(mine.voteRead ? { voteRead: mine.voteRead } : {})}
          onPostPage
          signInHref={signInHref}
          onSignOut={bar.signOut}
          onCancel={bar.dismiss}
        />
      </header>
      <AppShell>
        <article className="post">
          {state.status === "signedOut" ? (
            <SignedOut href={signInHref} kept={kept} />
          ) : (
            <>
              <ViewState data={state} onRetry={retry}>
                {(context) => (
                  <PostForm
                    api={api}
                    context={context}
                    newKey={newKey}
                    now={now}
                    onPosted={onPosted}
                    restoreDraft={restoreDraft}
                    onNeedPromise={needPromise}
                    onSignedOut={(keptDraft) => {
                      setKept(keptDraft);
                      signedOut();
                    }}
                  />
                )}
              </ViewState>
            </>
          )}
        </article>
      </AppShell>
    </div>
  );
}

function SignedOut({ href, kept }: { href: string; kept: KeptDraftNotice }) {
  return (
    <>
      <h1 className="post__title">Post a question</h1>
      <p className="post__lede">
        Sign in with your email to post a question. You come back here after.
        You can vote on anonymous-vote questions without signing in.
      </p>
      {kept ? (
        <p className="post__lede" role="status">
          Your question was not posted. What you wrote is kept in this browser
          for an hour, and will be here after you sign in.
          {kept.hasPictureDescription
            ? " Choose your picture again after you sign in."
            : null}
        </p>
      ) : null}
      <Button variant="primary" className="post__link-button" href={href}>
        Sign in to post
      </Button>
    </>
  );
}

function PostForm({
  api,
  context,
  newKey,
  now,
  onPosted,
  restoreDraft,
  onNeedPromise,
  onSignedOut,
}: {
  api: PulseApi;
  context: CreationContext;
  newKey: () => string;
  now: () => number;
  onPosted: (poll: Poll) => void;
  restoreDraft: boolean;
  onNeedPromise: () => void;
  /** The session ended. Report what was kept for after sign-in. */
  onSignedOut: (kept: KeptDraftNotice) => void;
}) {
  // What was typed before a sign-in the post needed, when coming back from it.
  const [restored] = useState(() =>
    restoreDraft ? readDraft(browserStore(), now()) : null,
  );
  const [draft, setDraft] = useState<Draft>(() => restored ?? emptyDraft());
  const restoredDescription = useRef(restored?.pictureDescription);
  const recoverDraft = useRef<() => void>(() => {});
  const picture = usePictureField(() => recoverDraft.current(), api);
  const { changeDescription, description, image } = picture;
  useEffect(() => {
    const saved = restoredDescription.current;
    restoredDescription.current = undefined;
    if (saved !== undefined) changeDescription(saved);
  }, [changeDescription]);
  useEffect(() => {
    // An upload can outlast edits elsewhere in the draft. Keep the latest text.
    recoverDraft.current = () => {
      const kept = keepDraft(draft, browserStore(), now(), description);
      onSignedOut(kept ? { hasPictureDescription: description !== "" } : null);
    };
  }, [draft, description, now, onSignedOut]);
  useEffect(() => forgetDraft(browserStore()), []);
  const [shown, setShown] = useState<Problems>({ choices: [] });
  const [sending, setSending] = useState<TwoPressProgress>({ status: "idle" });
  /**
   * One key per intended question: made when Post question is first pressed,
   * kept across retries and Cancel so an uncertain failure cannot post it
   * twice, and dropped on any edit, because an edited question is a
   * different one.
   */
  const key = useRef<string | null>(null);
  /** Bumped to put "Post it?" away: after an edit, or a promise to make. */
  const [asked, setAsked] = useState(0);
  const [open, setOpen] = useState({
    method: false,
    closing: false,
    attribution: false,
    votePrivacy: false,
  });
  /**
   * The press's own guard, not only the button's: two presses inside one
   * render both find the button enabled. Also stops edits mid-post.
   */
  const inFlight = useRef(false);
  const needsPromise = !context.purposeAcknowledged;
  const id = useId();
  const choiceRefs = useRef<(HTMLInputElement | null)[]>([]);
  const addButton = useRef<HTMLButtonElement>(null);
  const focusChoice = useRef<number | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const pictureId = image?.id;
  useEffect(() => {
    // The picture and its description are part of the server's replay input.
    if (key.current === null) return;
    key.current = null;
    setSending({ status: "idle" });
    setAsked((n) => n + 1);
  }, [pictureId, description]);

  /** Set when something needs fixing; acted on once it is drawn. */
  const focusProblem = useRef(false);
  useEffect(() => {
    if (focusProblem.current) {
      focusProblem.current = false;
      // To the first field that needs attention, which says what to do.
      form.current
        ?.querySelector<HTMLElement>(
          "[aria-invalid=true]:not(.picture-field *)",
        )
        ?.focus();
    }
    if (focusChoice.current === null) return;
    const at = focusChoice.current;
    focusChoice.current = null;
    (choiceRefs.current[at] ?? addButton.current)?.focus();
  });

  // On arrival the heading takes focus and says where the person is.
  useEffect(() => heading.current?.focus(), []);

  function edit(change: (old: Draft) => Draft) {
    // Nothing changes while a post is on its way: the fields are disabled,
    // and this is the guard behind them. An edit then would drop the key
    // and the answer, and a second press could post the question twice.
    if (inFlight.current) return;
    setDraft(change);
    if (key.current !== null || sending.status === "failed") {
      key.current = null;
      setSending({ status: "idle" });
      setAsked((n) => n + 1);
    }
  }

  function validate(): boolean {
    const problems = problemsOf(draft, needsPromise, now());
    // Only the question comes before the picture in the form.
    const pictureReady = picture.checkPost(!problems.question);
    const draftInvalid = hasProblems(problems);
    setShown(problems);
    // A kept custom time can expire while signing in. Show its field and error.
    if (problems.closing) setOpen((old) => ({ ...old, closing: true }));
    focusProblem.current =
      draftInvalid && (pictureReady || !!problems.question);
    return pictureReady && !draftInvalid;
  }

  /** The first press: check everything, and ask only when it can post. */
  function ready(): boolean {
    if (!validate()) return false;
    // Kept from an earlier press of this same question: an uncertain failure,
    // then Cancel, then Post question again must not post it twice.
    key.current ??= newKey();
    return true;
  }

  async function post() {
    if (inFlight.current || key.current === null || !validate()) return;
    inFlight.current = true;
    setSending({ status: "sending" });
    try {
      onPosted(
        await api.createPoll(
          key.current,
          requestOf(draft, needsPromise, image),
        ),
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        picture.reportPostError("signed_out");
        return;
      }
      if (
        err instanceof ApiError &&
        err.status === 422 &&
        err.code === "image_unavailable"
      ) {
        picture.reportPostError("image_unavailable");
        key.current = null;
        setSending({ status: "idle" });
        setAsked((n) => n + 1);
        return;
      }
      if (err instanceof ApiError && err.code === "purpose_required") {
        onNeedPromise();
        key.current = null;
        setShown((old) => ({
          ...old,
          promise: "Tick the promise to post your question.",
        }));
        setSending({ status: "idle" });
        setAsked((n) => n + 1);
        focusProblem.current = true;
        return;
      }
      setSending({ status: "failed", message: failureOf(err) });
    } finally {
      inFlight.current = false;
    }
  }

  const choiceShown = (index: number) => shown.choices[index];
  const canAdd = draft.choices.length < LIMITS.maxChoices;
  const canRemove = draft.choices.length > LIMITS.minChoices;

  return (
    <form
      ref={form}
      className="post__form"
      onSubmit={(event) => event.preventDefault()}
      noValidate
      aria-labelledby={`${id}-title`}
    >
      <h1
        id={`${id}-title`}
        className="post__title"
        ref={heading}
        tabIndex={-1}
      >
        Post a question
      </h1>
      <p className="post__lede">
        Posting in <b>{context.community.label}</b>.
      </p>

      <fieldset className="post__lock" disabled={sending.status === "sending"}>
        <Field
          id={`${id}-question`}
          label="Your question"
          problem={shown.question}
        >
          {(described) => (
            <textarea
              id={`${id}-question`}
              className="field__control post__question"
              rows={3}
              value={draft.question}
              aria-invalid={shown.question !== undefined}
              {...described}
              onChange={(event) => {
                const question = event.target.value;
                edit((old) => ({ ...old, question }));
                if (shown.question)
                  setShown((old) => withoutField(old, "question"));
              }}
              onBlur={() => {
                if (draft.question.trim() === "") return;
                const question = questionProblem(draft.question);
                setShown((old) =>
                  question
                    ? { ...old, question }
                    : withoutField(old, "question"),
                );
              }}
            />
          )}
        </Field>

        <PictureField field={picture} />

        <fieldset className="post__group">
          <legend className="field__label">Choices</legend>
          <ol className="post__choices">
            {draft.choices.map((choice, index) => {
              const problem = choiceShown(index);
              const inputId = `${id}-choice-${index}`;
              return (
                <li key={index} className="post__choice">
                  <label className="visually-hidden" htmlFor={inputId}>
                    Choice {index + 1}
                  </label>
                  <span className="post__number" aria-hidden="true">
                    {index + 1}
                  </span>
                  <input
                    id={inputId}
                    ref={(node) => {
                      choiceRefs.current[index] = node;
                    }}
                    className="field__control"
                    value={choice}
                    aria-invalid={problem !== undefined}
                    {...(problem
                      ? { "aria-describedby": `${inputId}-problem` }
                      : {})}
                    onChange={(event) => {
                      const text = event.target.value;
                      edit((old) => ({
                        ...old,
                        choices: old.choices.map((one, at) =>
                          at === index ? text : one,
                        ),
                      }));
                      if (problem)
                        setShown((old) => ({
                          ...old,
                          choices: old.choices.map((one, at) =>
                            at === index ? undefined : one,
                          ),
                        }));
                    }}
                    onBlur={() => {
                      if (draft.choices[index]?.trim() === "") return;
                      const found = choiceProblems(draft.choices)[index];
                      setShown((old) => {
                        const choices = [...old.choices];
                        choices[index] = found;
                        return { ...old, choices };
                      });
                    }}
                  />
                  {canRemove ? (
                    <button
                      type="button"
                      className="post__remove"
                      aria-label={`Remove choice ${index + 1}`}
                      onClick={() => {
                        edit((old) => ({
                          ...old,
                          choices: old.choices.filter((_, at) => at !== index),
                        }));
                        setShown((old) => ({
                          ...old,
                          choices: old.choices.filter((_, at) => at !== index),
                        }));
                        // The choice that took its place, or the last one left.
                        focusChoice.current = Math.min(
                          index,
                          draft.choices.length - 2,
                        );
                      }}
                    >
                      Remove
                    </button>
                  ) : null}
                  {problem ? (
                    <p
                      className="field__problem post__problem"
                      id={`${inputId}-problem`}
                    >
                      {problem}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ol>
          <Button
            variant="secondary"
            type="button"
            ref={addButton}
            className="post__add"
            disabled={!canAdd}
            onClick={() => {
              edit((old) => ({ ...old, choices: [...old.choices, ""] }));
              focusChoice.current = draft.choices.length;
            }}
          >
            Add a choice
          </Button>
          {canAdd ? null : (
            <p className="post__hint">
              {LIMITS.maxChoices} choices is the most a question can have.
            </p>
          )}
        </fieldset>

        <div className="post__settings">
          <Setting
            summary={methodSummary(draft)}
            label="how people answer"
            open={open.method}
            onOpen={() => setOpen((old) => ({ ...old, method: true }))}
          >
            <fieldset className="post__group">
              <legend className="field__label">How people answer</legend>
              <div className="choice-list">
                <Choice
                  name={`${id}-method`}
                  checked={draft.method === "single"}
                  onPick={() => edit((old) => ({ ...old, method: "single" }))}
                >
                  One choice
                </Choice>
                <Choice
                  name={`${id}-method`}
                  checked={draft.method === "approval"}
                  onPick={() => edit((old) => ({ ...old, method: "approval" }))}
                >
                  Any number of choices
                </Choice>
              </div>
            </fieldset>
          </Setting>

          <Setting
            summary={closingSummary(draft, now())}
            label="when it closes"
            open={open.closing}
            onOpen={() => setOpen((old) => ({ ...old, closing: true }))}
          >
            <fieldset className="post__group">
              <legend className="field__label">When it closes</legend>
              <div className="choice-list">
                <Choice
                  name={`${id}-closing`}
                  checked={draft.closing.kind === "default"}
                  onPick={() => {
                    edit((old) => ({ ...old, closing: { kind: "default" } }));
                    setShown((old) => withoutField(old, "closing"));
                  }}
                >
                  {defaultCloseNote(now())}
                </Choice>
                <Choice
                  name={`${id}-closing`}
                  checked={draft.closing.kind === "chosen"}
                  onPick={() =>
                    edit((old) =>
                      old.closing.kind === "chosen"
                        ? old
                        : { ...old, closing: { kind: "chosen", local: "" } },
                    )
                  }
                >
                  At a time I pick
                </Choice>
              </div>
              {draft.closing.kind === "chosen" ? (
                <Field
                  id={`${id}-closes`}
                  label="Closing time"
                  problem={shown.closing}
                >
                  {(described) => (
                    <input
                      id={`${id}-closes`}
                      type="datetime-local"
                      className="field__control"
                      min={pickerMin(now())}
                      value={
                        draft.closing.kind === "chosen"
                          ? draft.closing.local
                          : ""
                      }
                      aria-invalid={shown.closing !== undefined}
                      {...described}
                      onChange={(event) => {
                        const local = event.target.value;
                        edit((old) => ({
                          ...old,
                          closing: { kind: "chosen", local },
                        }));
                        if (shown.closing)
                          setShown((old) => withoutField(old, "closing"));
                      }}
                      onBlur={() => {
                        const closing = closingProblem(draft, now());
                        setShown((old) =>
                          closing
                            ? { ...old, closing }
                            : withoutField(old, "closing"),
                        );
                      }}
                    />
                  )}
                </Field>
              ) : null}
            </fieldset>
          </Setting>

          <Setting
            summary={postedAsSummary(draft)}
            label="who readers see as the poster"
            open={open.attribution}
            onOpen={() => setOpen((old) => ({ ...old, attribution: true }))}
            describedBy={`${id}-anonymity`}
          >
            <fieldset
              className="post__group"
              aria-describedby={`${id}-anonymity`}
            >
              <legend className="field__label">
                Who readers see as the poster
              </legend>
              <div className="choice-list">
                <Choice
                  name={`${id}-attribution`}
                  checked={draft.attribution.kind === "anonymous"}
                  onPick={() => {
                    edit((old) => ({
                      ...old,
                      attribution: { ...old.attribution, kind: "anonymous" },
                    }));
                    setShown((old) => withoutField(old, "name"));
                  }}
                >
                  Nobody: post anonymously
                </Choice>
                <Choice
                  name={`${id}-attribution`}
                  checked={draft.attribution.kind === "named"}
                  onPick={() =>
                    edit((old) => ({
                      ...old,
                      attribution: { ...old.attribution, kind: "named" },
                    }))
                  }
                >
                  A name I choose
                </Choice>
              </div>
              {draft.attribution.kind === "named" ? (
                <Field
                  id={`${id}-name`}
                  label="Name to show"
                  hint="Shown exactly as you type it. Pulse does not check it, so readers cannot tell whether it is your real name."
                  problem={shown.name}
                >
                  {(described) => (
                    <input
                      id={`${id}-name`}
                      className="field__control"
                      autoComplete="off"
                      value={draft.attribution.name}
                      aria-invalid={shown.name !== undefined}
                      {...described}
                      onChange={(event) => {
                        const name = event.target.value;
                        edit((old) => ({
                          ...old,
                          attribution: { kind: "named", name },
                        }));
                        if (shown.name)
                          setShown((old) => withoutField(old, "name"));
                      }}
                      onBlur={() => {
                        if (draft.attribution.name.trim() === "") return;
                        const name = nameProblem(draft);
                        setShown((old) =>
                          name ? { ...old, name } : withoutField(old, "name"),
                        );
                      }}
                    />
                  )}
                </Field>
              ) : null}
            </fieldset>
          </Setting>
          {/* Beside the anonymity control, open or not (ADR-0037). */}
          <p className="post__hint" id={`${id}-anonymity`}>
            {ANONYMITY_NOTE}
          </p>

          <Setting
            summary={votePrivacySummary(draft)}
            label="whether votes are anonymous or public"
            open={open.votePrivacy}
            onOpen={() => setOpen((old) => ({ ...old, votePrivacy: true }))}
            describedBy={`${id}-vote-privacy`}
          >
            <fieldset
              className="post__group"
              aria-describedby={
                draft.votePrivacy === "public"
                  ? `${id}-vote-privacy ${id}-public-votes`
                  : `${id}-vote-privacy`
              }
            >
              <legend className="field__label">
                Whether votes are anonymous or public
              </legend>
              <div className="choice-list">
                <Choice
                  name={`${id}-vote-privacy`}
                  checked={draft.votePrivacy === "anonymous"}
                  describedBy={`${id}-vote-privacy`}
                  onPick={() =>
                    edit((old) => ({ ...old, votePrivacy: "anonymous" }))
                  }
                >
                  Votes are anonymous
                </Choice>
                <Choice
                  name={`${id}-vote-privacy`}
                  checked={draft.votePrivacy === "public"}
                  describedBy={`${id}-vote-privacy ${id}-public-votes`}
                  onPick={() =>
                    edit((old) => ({ ...old, votePrivacy: "public" }))
                  }
                >
                  Votes are public
                </Choice>
              </div>
              {/* Keep the public radio’s description available before selection. */}
              <p
                className="post__hint"
                id={`${id}-public-votes`}
                hidden={draft.votePrivacy !== "public"}
              >
                {PUBLIC_VOTES_NOTE}
              </p>
              {draft.votePrivacy === "public" ? (
                <p className="post__hint">
                  <a
                    href={pathOf({ kind: "trust" })}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="How public votes work (opens in a new tab)"
                  >
                    How public votes work
                  </a>
                </p>
              ) : null}
            </fieldset>
          </Setting>
          {/* Beside the vote setting, open or not (ADR-0048). */}
          <p className="post__hint" id={`${id}-vote-privacy`}>
            {VOTE_PRIVACY_NOTE}
          </p>
        </div>

        {needsPromise ? (
          <div className="post__purpose">
            <div className="post__promise-row">
              <label className="post__optin post__promise">
                <input
                  type="checkbox"
                  checked={draft.promised}
                  aria-invalid={shown.promise !== undefined}
                  {...(shown.promise
                    ? { "aria-describedby": `${id}-promise-problem` }
                    : {})}
                  onChange={(event) => {
                    const promised = event.target.checked;
                    edit((old) => ({ ...old, promised }));
                    if (promised)
                      setShown((old) => withoutField(old, "promise"));
                  }}
                />
                <b>
                  I will discuss ideas without attacking, harassing or
                  threatening people.
                </b>
              </label>
              <PurposeInfo />
            </div>
            {shown.promise ? (
              <p className="field__problem" id={`${id}-promise-problem`}>
                {shown.promise}
              </p>
            ) : null}
          </div>
        ) : (
          <p className="post__reminder">
            <b>Be honest. Respect people. Help us move forward.</b>
          </p>
        )}
      </fieldset>

      <TwoPress
        key={asked}
        variant="primary"
        label="Post question"
        question={
          draft.votePrivacy === "public"
            ? "Post it with public votes? It can't be changed."
            : "Post it? It can't be changed."
        }
        confirmLabel="Post it"
        pendingLabel="Posting…"
        progress={sending}
        onAsk={ready}
        onConfirm={() => void post()}
        onCancel={() => setSending({ status: "idle" })}
      />
    </form>
  );
}

/**
 * A setting shown as one line until it is wanted (the operator: "as simple
 * and fast as possible"). Change opens its control in place, with focus on
 * the current choice, and it stays open.
 */
function Setting({
  summary,
  label,
  open,
  onOpen,
  describedBy,
  children,
}: {
  summary: string;
  /** What Change changes, for its accessible name: "Change when it closes". */
  label: string;
  open: boolean;
  onOpen: () => void;
  describedBy?: string;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const was = useRef(open);
  useEffect(() => {
    if (open && !was.current)
      root.current?.querySelector<HTMLInputElement>("input:checked")?.focus();
    was.current = open;
  }, [open]);
  return (
    <div ref={root}>
      {open ? (
        children
      ) : (
        <p className="post__setting">
          <span>{summary}</span>{" "}
          <Button
            variant="quiet"
            type="button"
            aria-label={`Change ${label}`}
            {...(describedBy ? { "aria-describedby": describedBy } : {})}
            onClick={onOpen}
          >
            Change
          </Button>
        </p>
      )}
    </div>
  );
}

/**
 * Explain the error returned when publishing fails, including retry timing
 * when the server reports a posting limit.
 */
function failureOf(err: unknown): string {
  if (!(err instanceof ApiError) || err.status === 0)
    return "We could not reach pulse. Press Post it to try again; it will not be posted twice.";
  if (err.code === "posting_limit" && err.retryAfter !== undefined) {
    const minutes = Math.max(1, Math.ceil(err.retryAfter / 60));
    return `${err.message} You can post again in about ${minutes} minute${minutes === 1 ? "" : "s"}.`;
  }
  return err.message;
}

function withoutField(
  problems: Problems,
  field: "question" | "closing" | "name" | "promise",
): Problems {
  const rest = { ...problems };
  delete rest[field];
  return rest;
}

/** Native modal keeps Escape, focus containment and the explanation together. */
function PurposeInfo() {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        variant="secondary"
        type="button"
        ref={trigger}
        className="post__info"
        aria-label="About this discussion"
        aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}
      >
        <span aria-hidden="true">i</span>
      </Button>
      <dialog
        ref={dialog}
        className="post__info-dialog"
        aria-labelledby={id}
        onClose={() => trigger.current?.focus()}
      >
        <h2 id={id} className="post__heading">
          What this discussion is for
        </h2>
        <p className="post__text">
          Comments help us turn ideas into action that improves our community’s
          wellbeing as much as possible. Be honest, listen, and work together.
        </p>
        <p className="post__text">
          When we disagree, say so respectfully. Decide on a compromise
          together, or try different ways to solve the same problem. Keep
          talking and share what works.
        </p>
        <Button
          variant="secondary"
          type="button"
          className="post__info-close"
          onClick={() => dialog.current?.close()}
        >
          Close
        </Button>
      </dialog>
    </>
  );
}
