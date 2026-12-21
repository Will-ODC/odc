import { ConnectPollAgent } from "./screens/ConnectPollAgent.js";
import { useState } from "react";
import type { ReactNode } from "react";
import type { PulseApi } from "./api/types.js";
import type { Route } from "./flow/route.js";
import { choosePassword, FIRST_POLL_ID, pathOf } from "./flow/route.js";
import {
  announceSignIn,
  browserStore,
  takeReturn,
} from "./flow/sign-in-return.js";
import { AppShell } from "./components/AppShell.js";
import { AccountNoticeContext } from "./components/account-notice.js";
import { SiteBanner } from "./components/SiteBanner.js";
import type { Session } from "./hooks/use-session.js";
import { usePageBanner } from "./hooks/use-page-banner.js";
import { useRoute } from "./hooks/use-route.js";
import { Conversation } from "./screens/Conversation.js";
import { ChatPreview } from "./screens/ChatPreview.js";
import { Redeem } from "./screens/Redeem.js";
import { Account } from "./screens/Account.js";
import { ChoosePassword } from "./screens/ChoosePassword.js";
import { AuthEntry } from "./screens/AuthEntry.js";
import { About } from "./screens/About.js";
import { Progress } from "./screens/Progress.js";
import {
  FoundationQuestions,
  type RelatedPollIds,
} from "./screens/FoundationQuestions.js";
import { Trust } from "./screens/Trust.js";
import { Browse } from "./screens/Browse.js";
import { MyVotes } from "./screens/MyVotes.js";
import { NewContribution } from "./screens/NewContribution.js";
import { ContributionDetail } from "./screens/ContributionDetail.js";
import { NewPoll } from "./screens/NewPoll.js";
import { MemberProfile } from "./screens/MemberProfile.js";
import { ProfileEditor } from "./screens/ProfileEditor.js";
import "./styles/tokens.css";
import "./styles/utilities.css";
import "./App.css";

/**
 * Picks the screen for where we are, and owns no screen markup itself.
 *
 * Three places, and the emailed link is why two of them exist: a person who
 * clicks it arrives holding a token, and before this the app read the URL for
 * `?poll=`, found nothing, and opened the first question — so the link signed
 * nobody in and said nothing about it.
 *
 * `route` is optional so a test can render one screen without driving the
 * browser's history. Left out, the URL decides, which is what the real app
 * wants and what the link depends on.
 */
export function App({
  api,
  route,
  firstPollId,
  relatedPollIds,
}: {
  api: PulseApi;
  route?: Route;
  firstPollId?: string;
  relatedPollIds?: RelatedPollIds;
}) {
  const browser = useRoute();
  const at = route ?? browser.route;
  /**
   * Set only when the emailed link returns to the posting form: then, and
   * only then, the form brings back a draft kept when its post needed a
   * sign-in. Anyone opening /new any other way starts empty.
   */
  const [restoreDraft, setRestoreDraft] = useState(false);
  /**
   * Said once, politely, by a status region that outlives the screens: the
   * emailed link goes straight on to where the person was, so the screen
   * that spent it is gone before anything on it could be read out.
   */
  const [announced, setAnnounced] = useState("");
  const [accountNotice, setAccountNotice] = useState<{
    message: string;
    path: string;
  } | null>(null);
  if (accountNotice && accountNotice.path !== pathOf(at))
    setAccountNotice(null);
  /** The question this browser has just posted, until dismissed or left. */
  const [justPosted, setJustPosted] = useState<string | null>(null);
  if (
    justPosted !== null &&
    !(at.kind === "conversation" && at.pollId === justPosted)
  )
    setJustPosted(null);
  /** The contribution this browser has just published, while it is shown. */
  const [justPublished, setJustPublished] = useState<string | null>(null);
  if (
    justPublished !== null &&
    !(at.kind === "contribution" && at.id === justPublished)
  )
    setJustPublished(null);

  function leaveChoosePassword(notice?: string) {
    if (at.kind !== "choosePassword") return;
    const destination = at.destination ?? {
      kind: "conversation",
      pollId: LANDS_ON,
    };
    setRestoreDraft(destination.kind === "newPoll");
    setAnnounced(notice ?? "");
    setAccountNotice(
      notice ? { message: notice, path: pathOf(destination) } : null,
    );
    browser.replace(destination);
  }

  function finishSignIn(notice?: string, thenPassword = false) {
    const store = browserStore();
    announceSignIn(store);
    const remembered = takeReturn(store);
    const to = at.kind === "signIn" ? (at.returnTo ?? remembered) : remembered;
    const destination =
      to?.kind === "choosePassword"
        ? notice
          ? to.destination
          : to
        : thenPassword && !notice
          ? choosePassword(to ?? undefined)
          : to;
    const next = destination ?? { kind: "conversation", pollId: LANDS_ON };
    setRestoreDraft(next.kind === "newPoll");
    setAnnounced(notice ? `Signed in. ${notice}` : "Signed in");
    setAccountNotice(notice ? { message: notice, path: pathOf(next) } : null);
    browser.replace(next);
  }

  return (
    <>
      <p className="visually-hidden" role="status">
        {announced}
      </p>
      <AccountNoticeContext
        value={
          accountNotice
            ? {
                message: accountNotice.message,
                dismiss: () => setAccountNotice(null),
              }
            : null
        }
      >
        {screenFor()}
      </AccountNoticeContext>
    </>
  );

  function screenFor() {
    switch (at.kind) {
      case "newContribution":
        return (
          <NewContribution
            api={api}
            onCreated={(id) => {
              setJustPublished(id);
              browser.go({ kind: "contribution", id });
            }}
          />
        );
      case "contribution":
        return (
          <ContributionDetail
            key={at.id}
            api={api}
            id={at.id}
            focusHeading={justPublished === at.id}
          />
        );
      case "about":
        return (
          <About
            banner={
              <PageHeader api={api} currentHref={pathOf({ kind: "about" })} />
            }
            onStart={() => browser.go({ kind: "progress" })}
          />
        );
      case "progress":
        return (
          <Progress
            banner={
              <PageHeader
                api={api}
                currentHref={pathOf({ kind: "progress" })}
              />
            }
            onContinue={() => browser.go({ kind: "questions" })}
          />
        );
      case "browse":
        return (
          <Browse
            key={at.community}
            api={api}
            community={at.community}
            contributionsOnly={at.filter === "contributions"}
          />
        );
      case "myVotes":
        return <MyVotes api={api} />;
      case "questions":
        return (
          <FoundationQuestions
            banner={
              <PageHeader
                api={api}
                currentHref={pathOf({ kind: "questions" })}
              />
            }
            {...(firstPollId ? { firstPollId } : {})}
            {...(relatedPollIds ? { relatedPollIds } : {})}
            onChoose={(id) => browser.go({ kind: "conversation", pollId: id })}
          />
        );
      case "connect":
        return (
          <SignInPage key={at.state} api={api}>
            {(session) => (
              <ConnectPollAgent
                key={
                  session.status === "signedIn" ? session.me.id : session.status
                }
                api={api}
                session={session}
                state={at.state}
                onSignIn={() =>
                  browser.replace({ kind: "signIn", returnTo: at })
                }
              />
            )}
          </SignInPage>
        );
      case "signIn":
        return (
          <SignInPage api={api}>
            {(session) => (
              <AuthEntry
                api={api}
                onSignedIn={finishSignIn}
                {...(at.returnTo ? { returnTo: at.returnTo } : {})}
                {...(at.returnTo?.kind === "account" ||
                at.returnTo?.kind === "choosePassword"
                  ? { reauthSession: session }
                  : {})}
              />
            )}
          </SignInPage>
        );
      case "redeem":
        return (
          <SignInPage api={api}>
            <Redeem
              key={at.token}
              api={api}
              token={at.token}
              /*
               * Replaced, not pushed: the token is spent the moment it is
               * redeemed, so leaving that URL in the history would hand the back
               * button a link that can now only answer "already used".
               */
              onSignedIn={(notice) =>
                finishSignIn(notice, at.then === "password")
              }
              onAskAgain={() => browser.replace({ kind: "signIn" })}
            />
          </SignInPage>
        );
      case "account":
        return (
          <Account
            api={api}
            onSignIn={() => browser.go({ kind: "signIn", returnTo: at })}
          />
        );
      case "choosePassword":
        return (
          <ChoosePassword
            api={api}
            onDone={leaveChoosePassword}
            onSignIn={() => browser.replace({ kind: "signIn", returnTo: at })}
          />
        );
      case "conversation":
        return (
          // Not keyed by question: opening another one from the rail, or
          // going Back, keeps the conversation and its rail on screen (#488).
          <Conversation
            api={api}
            pollId={at.pollId}
            onNavigate={browser.go}
            onSignedOut={(stayOnPoll) => {
              setAnnounced("");
              setAccountNotice(null);
              if (!stayOnPoll) browser.replace({ kind: "signIn" });
            }}
            {...(justPosted === at.pollId
              ? {
                  posted: {
                    url: new URL(
                      pathOf({ kind: "conversation", pollId: at.pollId }),
                      globalThis.location.origin,
                    ).href,
                    onDismiss: () => setJustPosted(null),
                  },
                }
              : {})}
          />
        );
      case "chatPreview":
        // Sample data only: the prototype never touches `api`.
        return <ChatPreview />;
      case "trust":
        // Static copy: like the prototype, it never touches `api`.
        return (
          <Trust
            banner={
              <PageHeader api={api} currentHref={pathOf({ kind: "trust" })} />
            }
          />
        );
      case "newPoll":
        return (
          <NewPoll
            api={api}
            signInHref={pathOf({
              kind: "signIn",
              returnTo: { kind: "newPoll" },
            })}
            onPosted={(poll) => {
              setJustPosted(poll.id);
              browser.go({ kind: "conversation", pollId: poll.id });
            }}
            restoreDraft={restoreDraft}
          />
        );
      case "memberProfile":
        return <MemberProfile api={api} publicId={at.publicId} />;
      case "profileEditor":
        return <ProfileEditor api={api} />;
    }
  }
}

/**
 * The page both sign-in screens stand in: the same bar and centre column the
 * ballot has, so a wide window shows one website rather than a phone frame
 * pinned to its left edge. No rails, because there is nothing to navigate
 * while signing in, and no "Sign in" link in the bar, because this is it.
 */
function SignInPage({
  children,
  api,
}: {
  children: ReactNode | ((session: Session) => ReactNode);
  api: PulseApi;
}) {
  const banner = usePageBanner(api);
  return (
    <AppShell banner={<SiteBanner {...banner} signInHref="" />}>
      {typeof children === "function" ? children(banner.session) : children}
    </AppShell>
  );
}

/**
 * Where someone lands once they are signed in.
 *
 * A placeholder, and deliberately a named one. What this should be is a
 * three-way decision — continue a run already started, start the story if
 * they never did, or go to the home feed if they have been through or skipped
 * it — and none of the three is possible yet: nothing persists where a run
 * got to, and there is no home to go to. Until both land, signing in returns
 * to the first question, which is at least where the app already opens.
 */
const LANDS_ON = FIRST_POLL_ID;

/** Account wiring for pages without their own voting or posting session. */
function PageHeader({
  api,
  currentHref,
  signInHref,
}: {
  api: PulseApi;
  currentHref?: string;
  signInHref?: string;
}) {
  const banner = usePageBanner(api);
  return (
    <SiteBanner
      {...banner}
      {...(currentHref ? { currentHref } : {})}
      {...(signInHref !== undefined ? { signInHref } : {})}
    />
  );
}
