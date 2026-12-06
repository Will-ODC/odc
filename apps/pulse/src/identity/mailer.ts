export type SignupMail = "new" | "existing";

export const SIGNUP_MAIL_TEXT: Readonly<Record<SignupMail, string>> = {
  new: "Open this link on the device and browser you signed up on to confirm your account.",
  existing:
    "You already have a Pulse account. Open this link on this device to sign in and set the password you just chose.",
};

/**
 * Sending email. One interface, so the provider is a deployment detail rather
 * than something the claim flow knows about.
 *
 * Pulse sends claim links, account notices and opted-in proof-of-action mail.
 */
export interface Mailer {
  /** The magic link. `link` is the full URL the person clicks. */
  sendClaimLink(to: string, link: string, signup?: SignupMail): Promise<void>;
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
    signup?: SignupMail,
  ): Promise<void> {
    const subject = signup && SIGNUP_MAIL_TEXT[signup];
    this.sent.push({
      kind: "claim-link",
      to,
      body: link,
      ...(subject && { subject }),
    });
    this.#log(
      `\n  pulse — ${subject ?? "sign-in link"} for ${to}\n  ${link}\n`,
    );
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
  body: string;
}
