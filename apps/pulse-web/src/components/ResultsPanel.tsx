import { Fragment, Suspense, lazy, useId, useState } from "react";
import type { CSSProperties, ReactNode, RefObject } from "react";
import type { ChoiceResult, Results } from "../api/types.js";
import { percent, resultsChart } from "../flow/results-chart.js";
import { votePrivacyNote } from "../flow/vote-card.js";
import { Button } from "./Button.js";
import { LoadBoundary } from "./LoadBoundary.js";
import "./ResultsPanel.css";

/*
 * The chart library is most of BarChart's weight, and results only show after
 * a vote or on a closed question, so it loads on first use, not with the app.
 */
const BarChart = lazy(() =>
  import("./BarChart.js").then((module) => ({ default: module.BarChart })),
);

/**
 * Where the question stands.
 *
 * Shown in two places, and only ever when asked for. On an open question it
 * waits until after a vote: the point of the run is to answer, and a screen
 * that leads with the numbers invites people to agree with them instead of
 * saying what they think. On a closed question there is nothing left to
 * answer, so it is open to anyone - voted or not - as the record of how the
 * question ended (operator decision, 2026-10-09).
 *
 * What people chose. How votes are counted, and why the count can be trusted,
 * is explained on its own page (`/trust`, ADR-0039), linked from the results.
 * This panel stays about the answers, and must never claim a public
 * record or a check that pulse does not have yet (`apps/pulse/CLAUDE.md`).
 *
 * Two numbers, side by side (#353, ADR-0040): every vote — one per person
 * who signed in (ADR-0046), one per browser for everyone else — and the votes
 * confirmed by email, one per person who signed in. The
 * confirmed figures sit under each choice's full figures rather than in a
 * second list, so the two can be read against each other on a phone without
 * scrolling between them. "Confirmed by email" and never "verified": an email
 * address is not a person, and nothing here proves one vote per human.
 */
export function ResultsPanel({
  results,
  yourChoices = [],
  ended = false,
  publicVotes,
  compact = false,
  panelRef,
  trustHref,
  explainHref,
  hidden: hiddenProp,
  onHiddenChange,
}: {
  results: Results;
  /** Main content already says the saved answer; use tighter results there. */
  compact?: boolean;
  /**
   * The indexes of the choices this person picked - one on a `single` poll,
   * any number on an `approval` one. Matched against `ChoiceResult.index`,
   * never used as positions in `results.choices`, which may arrive in any
   * order (ADR-0021).
   *
   * Empty or absent when there is nothing to mark: someone reading a closed
   * question they never answered, or whose earlier answer could not be loaded.
   */
  yourChoices?: readonly number[] | undefined;
  /**
   * The question has closed, so the count is a final one. "So far" would
   * promise more answers to come on a question that can take no more.
   */
  ended?: boolean | undefined;
  publicVotes?: ReactNode;
  /**
   * Focus lands here when the panel opens. The control that was pressed is
   * unmounted by the same render, so without this focus falls to the document
   * body: nothing is announced, and the arrow keys the ballot listens for stop
   * reaching it. Focusing a labelled group announces the label and its
   * contents, which is what a live region would have been standing in for.
   */
  panelRef?: RefObject<HTMLDivElement | null> | undefined;
  /**
   * Inline counting guide for an answered vote card. In expanded results it
   * follows the approval note when present, otherwise the count or empty
   * sentence. In minimized results it follows the privacy note when present,
   * otherwise the total or empty sentence. It also shows with zero voters.
   */
  trustHref?: string | undefined;
  /**
   * Destination for the visible “What does this mean?” link in standalone
   * and expanded closed results with at least one voter.
   */
  explainHref?: string | undefined;
  /**
   * Whether the compact results are minimized to one line (#478). Give both
   * to keep the choice above this panel, so it outlives the panel itself
   * (changing an answer redraws it); leave both out and the panel keeps it.
   */
  hidden?: boolean;
  onHiddenChange?: (hidden: boolean) => void;
}) {
  const [ownHidden, setOwnHidden] = useState(false);
  const hidden = hiddenProp ?? ownHidden;
  const setHidden = onHiddenChange ?? setOwnHidden;
  const bodyId = useId();
  // In the order the results list them, so the words read down the list.
  // Right only while a ballot is unordered (`single`, `approval`): a ranked
  // method would need the ballot's own order here, or it drops the ranking.
  const yours = results.choices.filter((choice) =>
    yourChoices.includes(choice.index),
  );
  const explanation =
    explainHref && results.voters > 0 ? (
      <p className="results__explain">
        <a
          className="results__link"
          href={explainHref}
          target="_blank"
          rel="noopener noreferrer"
        >
          What does this mean? (opens in a new tab)
        </a>
      </p>
    ) : null;
  const info = trustHref ? <ResultsInfoLink href={trustHref} /> : null;
  const hasApprovalNote = results.voters > 0 && results.method === "approval";
  const approvalNote = hasApprovalNote ? (
    <p className="results__fine">
      People could pick more than one, so these add up to more than everybody.
      {info}
    </p>
  ) : null;
  const count = (
    <p className="results__count">
      {howMany(results, ended)}
      {hasApprovalNote ? null : info}
    </p>
  );
  // The question page's results (#453): one chart, not a row per answer. If
  // the chart's code cannot load, the rows still give every figure. Nobody
  // answered: the count says so, and empty bars would only say it again.
  const chart =
    results.voters > 0 ? (
      <LoadBoundary fallback={<Counts results={results} yours={yours} />}>
        <Suspense
          fallback={<p className="results__chart-loading">Loading chart…</p>}
        >
          <BarChart
            {...resultsChart(results, yourChoices)}
            formatValue={percent}
          />
        </Suspense>
      </LoadBoundary>
    ) : null;
  return (
    <div
      className={compact ? "results results--compact" : "results"}
      role="group"
      aria-label="How people answered"
      ref={panelRef}
      tabIndex={-1}
    >
      {compact ? (
        // One row that stays put in both states, so the toggle keeps focus.
        <div className="results__head">
          {hidden ? (
            <p className="results__count">
              {total(results, ended)}
              {results.votePrivacy ? null : info}
            </p>
          ) : (
            <p className="results__title">How people answered</p>
          )}
          <Button
            type="button"
            variant="quiet"
            className="results__toggle"
            aria-expanded={!hidden}
            aria-controls={bodyId}
            onClick={() => setHidden(!hidden)}
          >
            {hidden ? "Show results" : "Hide results"}
            <svg
              className="results__chevron"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden="true"
              focusable="false"
            >
              <path d={hidden ? "M4 6l4 4 4-4" : "M4 10l4-4 4 4"} />
            </svg>
          </Button>
        </div>
      ) : null}
      {results.votePrivacy ? (
        <p className="results__fine">
          {votePrivacyNote(results.votePrivacy, ended)}
          {compact && hidden ? info : null}
        </p>
      ) : null}
      {compact ? null : <p className="ballot__eyebrow">WHERE IT STANDS</p>}
      {compact ? null : count}
      {compact && !hidden ? (
        <div className="results__body" id={bodyId}>
          {count}
          {explanation}
          {chart}
          {approvalNote}
          {publicVotes}
        </div>
      ) : null}
      {compact ? (
        // The toggle names this region even while it is hidden.
        hidden ? (
          <div id={bodyId} hidden />
        ) : null
      ) : null}
      {compact ? null : explanation}
      {/*
        Nobody answered: the sentence above says so, and a list of empty bars
        under it would only say it again, worse. The way out stays.
      */}
      {results.voters > 0 && !compact ? (
        <Counts results={results} yours={yours} />
      ) : null}
      {compact ? null : approvalNote}
      {compact ? null : publicVotes}
    </div>
  );
}

/** Every choice's count and share, and which one was yours. */
function Counts({
  results,
  yours,
}: {
  results: Results;
  yours: readonly ChoiceResult[];
}) {
  const isYours = (choice: ChoiceResult) =>
    yours.some((one) => one.index === choice.index);
  /**
   * The widest share on screen, so the bars are read against each other rather
   * than against a hundred that nothing may reach. An `approval` poll can push
   * a single share past most of the scale and a `single` poll can leave every
   * bar short; both look wrong drawn against a fixed 100.
   */
  const widest = results.choices.reduce(
    (most, one) => Math.max(most, one.share),
    0,
  );
  const widestConfirmed = results.choices.reduce(
    (most, one) => Math.max(most, one.confirmedShare),
    0,
  );
  /*
   * Nobody confirmed: the count line already says "0 confirmed by email", and
   * a "0 · 0% confirmed" under every choice would only say it again.
   */
  const anyConfirmed = results.confirmedVoters > 0;

  return (
    <>
      {yours.length > 0 ? (
        <p className="results__yours">
          You picked <Labels choices={yours} />.
        </p>
      ) : null}

      <ul className="results__list">
        {results.choices.map((choice) => (
          <li
            key={choice.index}
            className="results__row"
            {...(isYours(choice) ? { "data-yours": "true" } : {})}
          >
            <span className="results__label">
              {choice.label}
              {isYours(choice) ? (
                <span className="results__badge">yours</span>
              ) : null}
            </span>
            <span
              className="results__bar"
              aria-hidden="true"
              style={
                { "--fill": `${scale(choice.share, widest)}%` } as CSSProperties
              }
            />
            <span className="results__figure">
              {choice.count} · {choice.share}%
            </span>
            {anyConfirmed ? (
              <>
                <span
                  className="results__bar results__bar--confirmed"
                  aria-hidden="true"
                  style={
                    {
                      "--fill": `${scale(choice.confirmedShare, widestConfirmed)}%`,
                    } as CSSProperties
                  }
                />
                <span className="results__figure results__figure--confirmed">
                  {choice.confirmedCount} · {choice.confirmedShare}% confirmed
                </span>
              </>
            ) : null}
          </li>
        ))}
      </ul>
    </>
  );
}

/** Appended to the results text, with a full-size target around the glyph. */
export function ResultsInfoLink({ href }: { href: string }) {
  return (
    <>
      {" "}
      <a
        className="results__info"
        href={href}
        aria-label="How votes count (opens in a new tab)"
        title="How votes count"
        target="_blank"
        rel="noopener noreferrer"
      >
        <span aria-hidden="true">i</span>
      </a>
    </>
  );
}

/** "A", "A and B", "A, B and C" - each label in bold. */
function Labels({ choices }: { choices: readonly ChoiceResult[] }) {
  return choices.map((choice, at) => (
    <Fragment key={choice.index}>
      {separatorBefore(at, choices.length)}
      <b>{choice.label}</b>
    </Fragment>
  ));
}

/** What goes before the label at `at` of `count`: nothing, ", " or " and ". */
function separatorBefore(at: number, count: number): string {
  if (at === 0) return "";
  return at === count - 1 ? " and " : ", ";
}

/**
 * How many votes there are, and how many of them are confirmed, in words.
 *
 * Nobody is a real answer now. After a vote it cannot happen - the vote just
 * given is in the count - but a closed question's results are open to people
 * who did not vote, and a question can close with nobody having answered it.
 *
 * "Votes", not "people": the full total counts a vote nobody confirmed once
 * per browser, so one person voting on two browsers without signing in is two
 * votes (see `/trust`). Zero confirmed is said as zero -
 * it is an ordinary answer, not a missing one.
 */
function howMany(results: Results, ended: boolean): string {
  const { voters, confirmedVoters } = results;
  if (voters === 0) {
    return ended ? "Nobody answered this one." : "Nobody has answered yet.";
  }
  const votes = voters === 1 ? "1 vote" : `${voters} votes`;
  const total = ended ? votes : `${votes} so far`;
  return `${total} · ${confirmedVoters} confirmed by email`;
}

/** The total alone, for the one line minimized results keep (#478). */
function total(results: Results, ended: boolean): string {
  const { voters } = results;
  if (voters === 0)
    return ended ? "Nobody answered this one." : "Nobody has answered yet.";
  const votes = voters === 1 ? "1 vote" : `${voters} votes`;
  return ended ? votes : `${votes} so far`;
}

/** A bar's width as a share of the widest one, never dividing by zero. */
function scale(share: number, widest: number): number {
  return widest === 0 ? 0 : Math.round((share / widest) * 100);
}
