/** Which emailed link this is: sign-up confirmations and the reset fallback. */
export type ClaimMail = "new" | "existing" | "reset";
export type SignupMail = Exclude<ClaimMail, "reset">;

export interface ClaimMailText {
  subject: string;
  /** The first line of the email. */
  intro: string;
  /** The button's words. */
  action: string;
}

/**
 * The words of every emailed link, shared by every `Mailer` so the console
 * and the provider always say the same thing.
 */
export const CLAIM_MAIL_TEXT: Readonly<
  Record<ClaimMail | "sign_in", ClaimMailText>
> = {
  sign_in: {
    subject: "Your sign-in link for Pulse",
    intro: "Here is your link to sign in to Pulse.",
    action: "Sign in",
  },
  new: {
    subject: "Confirm your Pulse sign-up",
    intro:
      "Open this link on the device and browser you signed up on to confirm your account.",
    action: "Confirm your account",
  },
  existing: {
    subject: "Confirm your Pulse sign-up",
    intro:
      "You already have a Pulse account. Open this link on the device and browser you signed up on to sign in and set the password you just chose.",
    action: "Sign in",
  },
  reset: {
    subject: "Your sign-in link for Pulse",
    intro: "Use this link to sign in and choose a password.",
    action: "Sign in",
  },
};

export function claimMailText(kind?: ClaimMail): ClaimMailText {
  return CLAIM_MAIL_TEXT[kind ?? "sign_in"];
}

export type PasswordChange = "set" | "changed" | "removed";

/**
 * The notice sent to every address an account holds after its password is
 * set, changed or removed (ADR-0052 decision 7). It names what happened. For
 * set and changed, removing the password through an emailed-link sign-in
 * also ends every other session; after a removal there is nothing to remove,
 * so the advice is to sign out, which ends the session on every device.
 */
export function passwordNotice(change: PasswordChange): {
  subject: string;
  body: string;
} {
  const subject = "Your Pulse password";
  if (change === "removed")
    return {
      subject,
      body: "A password was removed from your Pulse account. If this was not you, sign in with an emailed link from the sign-in page, then sign out, which signs you out on every device.",
    };
  return {
    subject,
    body: `A password was ${change} on your Pulse account. If this was not you, sign in with an emailed link from the sign-in page and remove it.`,
  };
}

/**
 * Sending email. One interface, so the provider is a deployment detail rather
 * than something the claim flow knows about.
 *
 * Pulse sends claim links, account notices and opted-in proof-of-action mail.
 */
export interface Mailer {
  /** The magic link. `link` is the full URL the person clicks. */
  sendClaimLink(to: string, link: string, kind?: ClaimMail): Promise<void>;
  sendAccountNotice(to: string, subject: string, body: string): Promise<void>;
  /** What came of the vote they took part in. Only ever to people opted in. */
  sendProofOfAction(to: string, subject: string, body: string): Promise<void>;
}

/**
 * The provider would not take the message.
 *
 * This is the one failure a `Mailer` is expected to have, so it is named rather
 * than left as a bare `Error`: a provider being down is not a bug in pulse, and
 * the sign-in route answers it as a refusal a person can retry rather than as a
 * fault (ADR-0027). Anything else a mailer throws is a fault and keeps its 500.
 */
export class MailSendError extends Error {
  /** The provider's status code, when it answered with one. */
  readonly status: number | undefined;

  constructor(
    message: string,
    options: { status?: number; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? {} : { cause: options.cause });
    this.name = "MailSendError";
    this.status = options.status;
  }
}

/**
 * The provider understood the message and will never accept it.
 *
 * A revoked key, a sending domain nobody verified, a malformed payload. These
 * are pulse's own deployment faults, not outages: retrying never works, so they
 * are deliberately NOT `MailSendError` and keep their 500. A 422 answered as
 * "try again" would tell every person to retry forever while instructing the
 * operator not to alert on it — the silent permanent breakage ADR-0027 exists
 * to avoid, arrived at from the other direction.
 */
export class MailRejectedError extends Error {
  readonly status: number;

  constructor(
    message: string,
    status: number,
    options: { cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? {} : { cause: options.cause });
    this.name = "MailRejectedError";
    this.status = status;
  }
}

/**
 * Development sender: prints instead of sending, and keeps what it printed.
 *
 * This is what makes the whole claim flow testable and demonstrable before any
 * provider account exists — the link is on your terminal, you paste it into the
 * browser, and the flow is the real one. Swapping in a provider later changes
 * nothing but which Mailer is constructed.
 */
export class ConsoleMailer implements Mailer {
  readonly sent: SentMessage[] = [];
  readonly #log: (message: string) => void;

  constructor(log: (message: string) => void = console.log) {
    this.#log = log;
  }

  async sendClaimLink(
    to: string,
    link: string,
    kind?: ClaimMail,
  ): Promise<void> {
    const { subject, intro } = claimMailText(kind);
    this.sent.push({ kind: "claim-link", to, subject, intro, body: link });
    this.#log(`\n  pulse — "${subject}" for ${to}\n  ${intro}\n  ${link}\n`);
  }

  async sendAccountNotice(
    to: string,
    subject: string,
    body: string,
  ): Promise<void> {
    this.sent.push({ kind: "account-notice", to, subject, body });
    this.#log(`\n  pulse — "${subject}" to ${to}\n  ${body}\n`);
  }

  async sendProofOfAction(
    to: string,
    subject: string,
    body: string,
  ): Promise<void> {
    this.sent.push({ kind: "proof-of-action", to, subject, body });
    this.#log(`\n  pulse — "${subject}" to ${to}\n  ${body}\n`);
  }

  /** The most recent message sent to an address, for tests and local poking. */
  lastTo(address: string): SentMessage | undefined {
    return [...this.sent].reverse().find((m) => m.to === address);
  }
}

export interface SentMessage {
  kind: "claim-link" | "proof-of-action" | "account-notice";
  to: string;
  subject?: string;
  /** A claim link's first line, as the provider's email would open. */
  intro?: string;
  body: string;
}
