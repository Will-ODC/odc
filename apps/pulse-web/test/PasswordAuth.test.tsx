// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.js";
import { ApiError } from "../src/api/types.js";
import type { Me, PulseApi } from "../src/api/types.js";
import { SIGNED_IN_KEY } from "../src/flow/sign-in-return.js";
import { AuthEntry } from "../src/screens/AuthEntry.js";
import { stubApi } from "./stub-api.js";

const ADDRESS = "sam@example.org";
const PASSWORD = " maple-river-bench ";
const FALLBACK = "Forgot your password, or never set one?";
const OPT_IN = "Email me once when something comes of this.";
const SENT = "Check your email on this device to confirm your account.";
const WRONG_DEVICE =
  "Open this link on the device and browser you signed up on. If you did not sign up for Pulse, ignore the email.";
const UNREACHABLE =
  "We could not reach Pulse. Check your connection and try again.";
const BUSY = "Too many people are signing in. Try again in a moment.";
const INVALID_EMAIL = "That does not look like an email address.";
const EMAIL_ONLY = /There is no password to make up/;
const OWNER_NOTICE = "The owner account signs in with an emailed link.";
const ME: Me = { id: "voter1", email: ADDRESS, community: "general" };
const sent = { status: "sent", message: SENT } as const;
const enabled = (over: Partial<PulseApi> = {}) =>
  stubApi({ signInProviders: async () => ({ password: true }), ...over });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
  history.replaceState(null, "", "/");
});

const button = (name: string) => screen.getByRole("button", { name });
const heading = (name: string) => screen.findByRole("heading", { name });
const email = (label = "Email") =>
  screen.getByLabelText(label) as HTMLInputElement;
const password = () =>
  screen.getByLabelText("Password", { exact: true }) as HTMLInputElement;

function entry(api: PulseApi, fromPoll = false) {
  return render(
    <AuthEntry
      api={api}
      onSignedIn={vi.fn()}
      {...(fromPoll
        ? { returnTo: { kind: "conversation", pollId: "parks" } as const }
        : {})}
    />,
  );
}

async function fill(user: ReturnType<typeof userEvent.setup>) {
  await user.type(email(), ADDRESS);
  await user.type(password(), PASSWORD);
}

async function signUp(user: ReturnType<typeof userEvent.setup>) {
  await heading("Sign in to Pulse");
  await user.click(button("Create an account"));
  return heading("Create an account");
}

describe("finding the enabled sign-in options", () => {
  it("announces loading while the providers request is pending", () => {
    entry(enabled({ signInProviders: () => new Promise<never>(() => {}) }));
    expect(screen.getByRole("status").textContent).toBe("Loading…");
    expect(screen.queryByLabelText("Password")).toBeNull();
  });

  it("uses the email-link form with its original focus when passwords are off", async () => {
    const requestLink = vi.fn(async () => ({ status: "sent" }) as const);
    entry(stubApi({ requestLink }));
    await heading("Sign in with your email");
    expect(document.activeElement).toBe(document.body);
    expect(screen.queryByText(EMAIL_ONLY)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Back to sign in" }),
    ).toBeNull();
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(email("Your email"));
    await user.keyboard(ADDRESS + "{Enter}");
    expect(requestLink).toHaveBeenCalledExactlyOnceWith(ADDRESS, false);
  });

  it("shows a provider error and checks again on retry", async () => {
    const providers = vi
      .fn<PulseApi["signInProviders"]>()
      .mockRejectedValueOnce(new ApiError(0, UNREACHABLE))
      .mockResolvedValueOnce({ password: true });
    entry(stubApi({ signInProviders: providers }));
    await screen.findByText(UNREACHABLE);
    expect(screen.queryByLabelText("Your email")).toBeNull();
    expect(screen.queryByLabelText("Password")).toBeNull();
    await userEvent.click(button("Try again"));
    expect(await heading("Sign in to Pulse")).toBe(document.activeElement);
    expect(providers).toHaveBeenCalledTimes(2);
  });

  it("aborts the provider check after eight seconds and ignores its late result", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let resolveFirst!: (result: { password: boolean }) => void;
    const first = new Promise<{ password: boolean }>((resolve) => {
      resolveFirst = resolve;
    });
    const providers = vi
      .fn<PulseApi["signInProviders"]>()
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce({ password: false });
    entry(stubApi({ signInProviders: providers }));
    const signal = providers.mock.calls[0]?.[0];
    act(() => vi.advanceTimersByTime(7_999));
    expect(signal?.aborted).toBe(false);
    expect(screen.getByRole("status").textContent).toBe("Loading…");
    act(() => vi.advanceTimersByTime(1));
    expect(signal?.aborted).toBe(true);
    expect(screen.getByRole("status").textContent).toBe(UNREACHABLE);
    await act(() => resolveFirst({ password: true }));
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(screen.queryByLabelText("Your email")).toBeNull();
    vi.useRealTimers();
    await userEvent.click(button("Try again"));
    expect(await heading("Sign in with your email")).toBeTruthy();
    expect(providers).toHaveBeenCalledTimes(2);
  });
});

describe("password sign-in", () => {
  it("can be used with the keyboard, retains focus while sending, and drops repeat submits", async () => {
    const signInWithPassword = vi.fn(() => new Promise<never>(() => {}));
    entry(enabled({ signInWithPassword }));
    const user = userEvent.setup();
    expect(await heading("Sign in to Pulse")).toBe(document.activeElement);
    await user.tab();
    expect(email().autocomplete).toBe("username");
    await user.keyboard(ADDRESS);
    await user.tab();
    expect(password().autocomplete).toBe("current-password");
    await user.keyboard(PASSWORD);
    await user.tab();
    expect(document.activeElement).toBe(button("Show password"));
    expect(button("Show password").getAttribute("aria-label")).toBeNull();
    expect(button("Show password").getAttribute("aria-pressed")).toBeNull();
    await user.keyboard("{Enter}");
    expect(password().type).toBe("text");
    expect(document.activeElement).toBe(button("Hide password"));
    await user.keyboard("{Enter}");
    expect(password().type).toBe("password");
    await user.tab();
    expect(document.activeElement).toBe(button("Sign in"));
    await user.keyboard("{Enter}{Enter}");
    const sending = button("Signing in…");
    expect(document.activeElement).toBe(sending);
    expect(sending.getAttribute("aria-disabled")).toBe("true");
    expect(signInWithPassword).toHaveBeenCalledExactlyOnceWith(
      ADDRESS,
      PASSWORD,
    );
    expect(screen.queryByRole("checkbox", { name: OPT_IN })).toBeNull();
  });

  it("validates email on blur and focuses it after invalid submit", async () => {
    const signInWithPassword = vi.fn();
    entry(enabled({ signInWithPassword }));
    const user = userEvent.setup();
    await heading("Sign in to Pulse");
    await user.type(email(), "sam@example");
    expect(screen.queryByText(INVALID_EMAIL)).toBeNull();
    await user.tab();
    expect(screen.getByRole("alert").textContent).toBe(INVALID_EMAIL);
    await user.click(button("Show password"));
    await user.click(button("Sign in"));
    expect(document.activeElement).toBe(email());
    expect(password().type).toBe("password");
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it.each([
    [
      401,
      "invalid_credentials",
      "That email and password do not match. If you have just created an account, confirm it from the email we sent first.",
    ],
    [
      429,
      "too_many_attempts",
      "Too many tries. Use 'Forgot your password?' to get an emailed link, or try again later.",
    ],
    [
      429,
      "too_many_requests",
      "Too many tries just now. Try again a little later.",
    ],
    [503, "busy", BUSY],
    [400, "invalid_email", INVALID_EMAIL],
    [400, "bad_request", "That request could not be read."],
    [403, "origin_not_allowed", "That request did not come from Pulse."],
    [404, "not_found", "There is nothing here."],
    [413, "body_too_large", "That request is too large to send."],
    [500, "server_error", "Something went wrong. Try again."],
    [0, undefined, UNREACHABLE],
  ] as const)(
    "shows the %i %s refusal and keeps the fields",
    async (status, code, message) => {
      entry(
        enabled({
          signInWithPassword: async () => {
            throw new ApiError(
              status,
              status === 0 ? "Transport failed." : message,
              code,
            );
          },
        }),
      );
      const user = userEvent.setup();
      await heading("Sign in to Pulse");
      await fill(user);
      await user.click(button("Show password"));
      await user.click(button("Sign in"));
      expect((await screen.findByRole("alert")).textContent).toBe(message);
      expect(email().value).toBe(ADDRESS);
      expect(password().value).toBe(PASSWORD);
      expect(password().type).toBe("password");
      expect(email().getAttribute("aria-invalid")).toBe(
        String(code === "invalid_email"),
      );
      if (code === "too_many_attempts") {
        expect(screen.getByText(/get an emailed link right now/)).toBeTruthy();
        await user.click(button(FALLBACK));
        expect(await heading("Get a sign-in link")).toBe(
          document.activeElement,
        );
        expect(email().value).toBe(ADDRESS);
        expect(screen.queryByText(EMAIL_ONLY)).toBeNull();
        await user.click(button("Back to sign in"));
        expect(await heading("Sign in to Pulse")).toBe(document.activeElement);
        expect(email().value).toBe(ADDRESS);
      } else {
        expect(button(FALLBACK)).toBeTruthy();
      }
    },
  );

  it("opens the reset link form from the default sign-in page", async () => {
    const requestLink = vi.fn(async () => ({ status: "sent" }) as const);
    entry(enabled({ requestLink }), true);
    const user = userEvent.setup();
    await heading("Sign in to Pulse");
    await user.type(email(), ADDRESS);
    await user.click(button(FALLBACK));
    expect(screen.queryByText(EMAIL_ONLY)).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: OPT_IN }));
    await user.click(button("Send sign-in link"));
    expect(requestLink).toHaveBeenCalledExactlyOnceWith(
      ADDRESS,
      true,
      undefined,
      "reset",
    );
  });

  it("refreshes the session and returns to the poll after sign-in", async () => {
    history.replaceState(null, "", "/sign-in?poll=parks");
    let signedIn = false;
    const signInWithPassword = vi.fn(async () => {
      signedIn = true;
    });
    render(
      <App
        api={enabled({
          signInWithPassword,
          me: async () => (signedIn ? ME : null),
        })}
      />,
    );
    const user = userEvent.setup();
    await heading("Sign in to Pulse");
    await fill(user);
    expect(screen.queryByRole("checkbox", { name: OPT_IN })).toBeNull();
    await user.click(button("Sign in"));
    expect(await screen.findByText("Signed in")).toBeTruthy();
    expect(history.state).toBeNull();
    expect(location.search).toBe("?poll=parks");
    expect(localStorage.getItem(SIGNED_IN_KEY)).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Account" })).toBeTruthy();
    expect(signInWithPassword).toHaveBeenCalledExactlyOnceWith(
      ADDRESS,
      PASSWORD,
    );
  });
});

describe("password sign-up", () => {
  it("pairs both credential fields in one form and focuses the heading on each switch", async () => {
    entry(enabled());
    const user = userEvent.setup();
    expect(await signUp(user)).toBe(document.activeElement);
    expect(email().autocomplete).toBe("username");
    expect(password().autocomplete).toBe("new-password");
    expect(email().form).toBe(password().form);
    expect(password().form).toBe(button("Create an account").closest("form"));
    expect(screen.getByText("At least 8 characters.")).toBeTruthy();
    await user.click(button("Show password"));
    expect(password().type).toBe("text");
    await user.click(button("Sign in"));
    expect(await heading("Sign in to Pulse")).toBe(document.activeElement);
    expect(password().value).toBe("");
  });

  it.each([false, true])(
    "confirms mail was sent and applies the opt-in when from poll is %s",
    async (fromPoll) => {
      const signup = vi.fn(async () => sent);
      entry(enabled({ signUp: signup }), fromPoll);
      const user = userEvent.setup();
      await signUp(user);
      await fill(user);
      const optIn = screen.queryByRole("checkbox", { name: OPT_IN });
      if (fromPoll)
        await user.click(screen.getByRole("checkbox", { name: OPT_IN }));
      else expect(optIn).toBeNull();
      await user.click(button("Create an account"));
      expect(await heading(SENT)).toBe(document.activeElement);
      expect(
        screen.getByText(/Open it in this browser within 15 minutes/),
      ).toBeTruthy();
      expect(signup).toHaveBeenCalledExactlyOnceWith(
        ADDRESS,
        PASSWORD,
        fromPoll,
        undefined,
      );
      await user.click(button("Use a different email"));
      expect(await heading("Create an account")).toBe(document.activeElement);
      expect(email().value).toBe("");
      expect(password().value).toBe("");
    },
  );

  it.each([
    ["too_short", "Use at least 8 characters."],
    ["too_long", "Use at most 256 characters."],
    ["invalid_character", "Use letters, numbers, symbols or spaces only."],
    ["too_common", "That password is too common. Choose another."],
    [
      "is_address",
      "Do not include your email address, or the part before the @, in your password.",
    ],
    [
      "has_site_name",
      "Do not include the site's name (Pulse or Online Democracy) in your password.",
    ],
  ])(
    "describes the %s refusal at the password field",
    async (code, message) => {
      entry(
        enabled({
          signUp: async () => {
            throw new ApiError(422, message, code);
          },
        }),
      );
      const user = userEvent.setup();
      await signUp(user);
      await fill(user);
      await user.click(button("Create an account"));
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(message);
      expect(password().getAttribute("aria-invalid")).toBe("true");
      expect(document.activeElement).toBe(password());
      expect(password().getAttribute("aria-describedby")?.split(" ")).toContain(
        alert.id,
      );
    },
  );

  it.each([
    [503, "busy", BUSY],
    [409, undefined, "Try again."],
    [0, undefined, UNREACHABLE],
    [400, "invalid_email", INVALID_EMAIL],
    [
      429,
      "too_many_requests",
      "Too many tries just now. Try again a little later.",
    ],
    [503, "send_failed", "We could not send that email just now. Try again."],
  ] as const)(
    "allows retry after a %i %s failure",
    async (status, code, message) => {
      const signup = vi
        .fn<PulseApi["signUp"]>()
        .mockRejectedValueOnce(
          new ApiError(
            status,
            status === 0 ? "Transport failed." : message,
            code,
          ),
        )
        .mockResolvedValueOnce(sent);
      entry(enabled({ signUp: signup }));
      const user = userEvent.setup();
      await signUp(user);
      await fill(user);
      await user.click(button("Create an account"));
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(message);
      expect(email().getAttribute("aria-invalid")).toBe(
        String(code === "invalid_email"),
      );
      expect(password().getAttribute("aria-invalid")).toBe("false");
      if (code === "invalid_email") {
        expect(email().getAttribute("aria-describedby")?.split(" ")).toContain(
          alert.id,
        );
      }
      expect(screen.queryByRole("heading", { name: SENT })).toBeNull();
      expect(
        screen.queryByRole("heading", {
          name: "No new confirmation link was sent",
        }),
      ).toBeNull();
      await user.click(button("Create an account"));
      expect(await heading(SENT)).toBeTruthy();
      expect(signup).toHaveBeenNthCalledWith(
        2,
        ADDRESS,
        PASSWORD,
        false,
        undefined,
      );
    },
  );

  it("shows recovery for the sign-up cap without promising a confirmation email", async () => {
    entry(
      enabled({
        signUp: async () => {
          throw new ApiError(
            429,
            "A link is already on its way. Check your email.",
            "link_already_sent",
          );
        },
      }),
    );
    const user = userEvent.setup();
    await signUp(user);
    await fill(user);
    await user.click(button("Create an account"));
    expect(await heading("No new confirmation link was sent")).toBe(
      document.activeElement,
    );
    expect(screen.queryByRole("heading", { name: SENT })).toBeNull();
    await user.click(button("Back to sign-up"));
    expect(email().value).toBe(ADDRESS);
    expect(password().value).toBe("");
    await user.type(password(), PASSWORD);
    await user.click(button("Create an account"));
    await user.click(button("Get a sign-in link"));
    expect(email().value).toBe(ADDRESS);
    expect(screen.queryByText(EMAIL_ONLY)).toBeNull();
    await user.click(button("Back to sign in"));
    expect(await heading("Sign in to Pulse")).toBe(document.activeElement);
  });

  it("keeps the chosen password and opt-in through a keyboard community pick", async () => {
    let confirm!: (result: typeof sent) => void;
    const confirmation = new Promise<typeof sent>((resolve) => {
      confirm = resolve;
    });
    const signup = vi
      .fn<PulseApi["signUp"]>()
      .mockResolvedValueOnce({
        status: "choose_community",
        communities: [{ id: "residents" }, { id: "council" }],
      })
      .mockReturnValueOnce(confirmation);
    entry(enabled({ signUp: signup }), true);
    const user = userEvent.setup();
    await signUp(user);
    await fill(user);
    await user.click(screen.getByRole("checkbox", { name: OPT_IN }));
    await user.click(button("Create an account"));
    expect(await heading("Which community are you joining?")).toBe(
      document.activeElement,
    );
    expect(
      screen.getByText(/Choose one and we will send your confirmation link/),
    ).toBeTruthy();
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("radio", { name: "residents" }),
    );
    await user.keyboard(" ");
    await user.tab();
    expect(document.activeElement).toBe(button("Send confirmation link"));
    await user.keyboard("{Enter}{Enter}");
    const sending = button("Sending…");
    expect(sending.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(sending);
    expect(signup).toHaveBeenCalledTimes(2);
    expect(signup).toHaveBeenNthCalledWith(
      2,
      ADDRESS,
      PASSWORD,
      true,
      "residents",
    );
    await act(() => confirm(sent));
    expect(await heading(SENT)).toBeTruthy();
  });
});

describe("same-browser sign-up confirmation", () => {
  it.each(["GET", "POST"])(
    "shows the wrong-browser recovery on %s",
    async (method) => {
      history.replaceState(null, "", "/sign-in?token=confirm");
      const refused = new ApiError(409, WRONG_DEVICE, "open_on_signup_device");
      const redeem = vi.fn().mockRejectedValue(refused);
      render(
        <App
          api={enabled({
            checkLink: async () => {
              if (method === "GET") throw refused;
              return ADDRESS;
            },
            redeem,
          })}
        />,
      );
      const user = userEvent.setup();
      if (method === "POST") {
        await user.click(
          await screen.findByRole("button", { name: "Continue as " + ADDRESS }),
        );
      }
      expect(await heading("Open this link where you signed up")).toBe(
        document.activeElement,
      );
      expect(screen.getByText(WRONG_DEVICE)).toBeTruthy();
      expect(screen.queryByRole("button", { name: /Continue as/ })).toBeNull();
      expect(redeem).toHaveBeenCalledTimes(method === "GET" ? 0 : 1);
      await user.click(button("Back to sign in"));
      expect(await heading("Sign in to Pulse")).toBeTruthy();
      expect(location.search).toBe("");
    },
  );

  it.each([false, true])(
    "continues via the existing confirmation with owner set to %s",
    async (owner) => {
      history.replaceState(null, "", "/sign-in?token=confirm");
      const redeem = vi.fn(async () =>
        owner ? { ...ME, password: "owner" as const } : ME,
      );
      const { container } = render(
        <App api={enabled({ checkLink: async () => ADDRESS, redeem })} />,
      );
      const announcement = container.firstElementChild;
      expect(announcement?.getAttribute("role")).toBe("status");
      expect(announcement?.textContent).toBe("");
      const user = userEvent.setup();
      const confirm = await screen.findByRole("button", {
        name: "Continue as " + ADDRESS,
      });
      expect(redeem).not.toHaveBeenCalled();
      await user.click(confirm);
      await waitFor(() => expect(location.search).not.toContain("token="));
      expect(redeem).toHaveBeenCalledExactlyOnceWith("confirm");
      expect(container.firstElementChild).toBe(announcement);
      expect(announcement?.textContent).toBe(
        owner ? `Signed in. ${OWNER_NOTICE}` : "Signed in",
      );
      const notice = screen.queryByText(OWNER_NOTICE, { exact: true });
      if (owner) {
        expect(notice?.closest("header")).toBeTruthy();
        expect(notice?.closest("[role='status'], [aria-live]")).toBeNull();
      } else {
        expect(notice).toBeNull();
      }
    },
  );
});
