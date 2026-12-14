import { useContext, useRef } from "react";
import type { ReactNode, RefObject } from "react";
import { AccountNoticeContext } from "./account-notice.js";
import { SiteNavigation } from "./SiteNavigation.js";
import { Button } from "./Button.js";
import { AccountMenu } from "./AccountMenu.js";
import "./TopBanner.css";

/** Shared site chrome. Screens supply account state; CSS owns the layout. */
export function TopBanner({
  signInHref,
  postHref = "/new",
  homeHref = "/",
  currentHref,
  community,
  account,
  accountTriggerRef,
  signInRef,
}: {
  /** Where the shared posting link goes (ADR-0037). */
  postHref?: string;
  currentHref?: string;
  community?: string | null;
  /**
   * Where "Sign in" goes. Left out on the sign-in screens themselves, where
   * the link would only reload the page the person is already on. Ignored
   * once `account` is given.
   */
  signInHref?: string;
  /** Makes the mark a link home, on a page that is not home. */
  homeHref?: string;
  /**
   * The account's controls — who is signed in and "Sign out", or "Forget my
   * votes here" — shown behind one small button (`AccountMenu`) in place of
   * the "Sign in" link.
   */
  account?: ReactNode;
  accountTriggerRef?: RefObject<HTMLButtonElement | null>;
  signInRef?: RefObject<HTMLAnchorElement | null>;
}) {
  const accountNotice = useContext(AccountNoticeContext);
  const localAccountTrigger = useRef<HTMLButtonElement>(null);
  const trigger = accountTriggerRef ?? localAccountTrigger;
  const mark = (
    <>
      <i aria-hidden="true" />
      pulse
    </>
  );
  return (
    <div className="banner">
      {homeHref ? (
        <a className="banner__brand" href={homeHref}>
          {mark}
        </a>
      ) : (
        <span className="banner__brand">{mark}</span>
      )}

      <SiteNavigation
        {...(currentHref ? { currentHref } : {})}
        {...(community ? { community } : {})}
      />
      <span className="banner__actions">
        {postHref ? (
          <a
            className="banner__post"
            href={postHref}
            aria-current={currentHref === postHref ? "page" : undefined}
          >
            Post<span className="banner__post-more"> a question</span>
          </a>
        ) : null}

        {account ? (
          <AccountMenu triggerRef={trigger}>{account}</AccountMenu>
        ) : signInHref ? (
          <a ref={signInRef} className="banner__sign-in" href={signInHref}>
            Sign in
          </a>
        ) : (
          <span className="banner__account-space" aria-hidden="true" />
        )}
      </span>
      {accountNotice ? (
        <div className="banner__account-notice">
          <span>{accountNotice.message}</span>
          <Button
            variant="secondary"
            size="small"
            type="button"
            onClick={() => {
              accountNotice.dismiss();
              trigger.current?.focus();
            }}
          >
            Dismiss
          </Button>
        </div>
      ) : null}
    </div>
  );
}
