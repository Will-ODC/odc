// @vitest-environment jsdom
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChoosePassword } from "../src/screens/ChoosePassword.js";
import { App } from "../src/App.js";
import {
  ApiError,
  type AccountSession,
  type PulseApi,
} from "../src/api/types.js";
import { rememberReturn } from "../src/flow/sign-in-return.js";
import { AuthEntry } from "../src/screens/AuthEntry.js";
import { stubApi } from "./stub-api.js";

const me: AccountSession = {
  email: "sam@example.org",
  id: "sam",
  community: null,
  hasPassword: false,
  owner: false,
};
const password = " maple-river-bench ";
const sent = { status: "sent" } as const;
const fallback = "Forgot your password, or never set one?";
const network =
  "We could not reach Pulse. Check your connection and try again.";
const owner = "The owner account signs in with an emailed link.";
const reauth = new ApiError(
  403,
  "Sign in again to set, change or remove your password.",
  "reauth_required",
);

const button = (name: string) => screen.getByRole("button", { name });
const heading = (name: string) => screen.findByRole("heading", { name });
const field = () => screen.getByLabelText("New password") as HTMLInputElement;
const enabled = (over: Partial<PulseApi> = {}) =>
  stubApi({
    signInProviders: async () => ({ password: true }),
    me: async () => me,
    account: async () => {
      const session = over.me ? await over.me() : me;
      return session ? { ...me, ...session } : null;
    },
    ...over,
  });

function visit(url: string, over: Partial<PulseApi> = {}) {
  history.replaceState(null, "", url);
  return render(<App api={enabled(over)} />);
}

async function openFallback(over: Partial<PulseApi>) {
  render(<AuthEntry api={enabled(over)} onSignedIn={vi.fn()} />);
  const user = userEvent.setup();
  await heading("Sign in to Pulse");
  await user.type(screen.getByLabelText("Email"), me.email);
  await user.click(button(fallback));
  expect(await heading("Get a sign-in link")).toBe(document.activeElement);
  expect(
    screen.getByText(
      "Enter your email and we will send a one-time link. It works on any device, and you can choose a new password once you are in.",
    ),
  ).toBeTruthy();
  return user;
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  history.replaceState(null, "", "/");
});

describe("email fallback", () => {
  it("keeps the latest email through Back and both mode switches", async () => {
    const user = await openFallback({});
    const email = screen.getByLabelText("Email") as HTMLInputElement;
    await user.clear(email);
    await user.type(email, "second@example.org");
    await user.click(button("Back to sign in"));
    await user.click(button("Create an account"));
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe(
      "second@example.org",
    );
    await user.click(button("Sign in"));
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe(
      "second@example.org",
    );
  });

  it("keeps reset intent through a keyboard community pick and focuses the sent state", async () => {
    let deliver!: (value: typeof sent) => void;
    const requestLink = vi
      .fn<PulseApi["requestLink"]>()
      .mockResolvedValueOnce({
        status: "choose_community",
        communities: [{ id: "residents" }, { id: "staff" }],
      })
      .mockReturnValueOnce(
        new Promise((resolve) => {
          deliver = resolve;
        }),
      );
    const user = await openFallback({ requestLink });
    await user.tab();
    expect(document.activeElement).toBe(screen.getByLabelText("Email"));
    await user.keyboard("{Enter}");
    expect(await heading("Which community are you signing in to?")).toBe(
      document.activeElement,
    );
    await user.tab();
    await user.keyboard(" ");
    await user.tab();
    await user.keyboard("{Enter}{Enter}");
    expect(button("Sending…").getAttribute("aria-disabled")).toBe("true");
    expect(requestLink.mock.calls).toEqual([
      [me.email, false, undefined, "reset"],
      [me.email, false, "residents", "reset"],
    ]);
    await act(() => deliver(sent));
    expect(await heading("Check your email.")).toBe(document.activeElement);
    expect(
      screen.getByText(
        /Open it on any device to sign in and choose a password\.$/,
      ),
    ).toBeTruthy();
    expect(screen.getByText(/The link expires in 15 minutes/)).toBeTruthy();
    await user.click(button("Use a different email"));
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe(
      me.email,
    );
  });

  it("finds an earlier email after the outstanding-link limit", async () => {
    const user = await openFallback({
      requestLink: async () => {
        throw new ApiError(429, "Already sent.", "link_already_sent");
      },
    });
    await user.click(button("Send sign-in link"));
    expect(await heading("Look for an earlier sign-in email")).toBe(
      document.activeElement,
    );
    expect(screen.getByText(/No new link was sent/)).toBeTruthy();
    await user.click(button("Back to sign in"));
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe(
      me.email,
    );
  });

  it("shows a failed request without claiming a link was sent and permits retry", async () => {
    const requestLink = vi
      .fn<PulseApi["requestLink"]>()
      .mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce(sent);
    const user = await openFallback({ requestLink });
    await user.click(button("Send sign-in link"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "We could not send the link. Try again in a moment.",
    );
    expect(screen.queryByText("Check your email.")).toBeNull();
    await user.click(button("Send sign-in link"));
    await heading("Check your email.");
  });
});

describe("Choose a password", () => {
  it("clears the form and email and focuses the heading after signing out from the account menu", async () => {
    let account: AccountSession | null = me;
    const signOut = vi.fn(async () => {
      account = null;
    });
    visit("/choose-password", { me: async () => account, signOut });
    const user = userEvent.setup();
    await screen.findByLabelText("New password");
    expect(within(screen.getByRole("main")).getByText(me.email)).toBeTruthy();

    const banner = within(screen.getByRole("banner"));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(
      banner.getByRole("button", { name: "Account" }),
    );
    await user.keyboard("{Enter}{Tab}{Tab}{Tab}");
    expect(document.activeElement).toBe(
      banner.getByRole("button", { name: "Sign out" }),
    );
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(
      banner.getByRole("button", { name: "Sign out everywhere" }),
    );
    await user.keyboard("{Enter}");

    await screen.findByText("Sign in to choose a password.");
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText("New password")).toBeNull();
    expect(document.body.textContent).not.toContain(me.email);
    expect(await heading("Choose a password")).toBe(document.activeElement);
    await user.tab();
    expect(button("Sign in")).toBe(document.activeElement);
  });

  it("checks the link before signing in and Not now returns to the original destination", async () => {
    rememberReturn({ kind: "newPoll" }, localStorage);
    const redeem = vi.fn(async () => me);
    visit("/sign-in?token=reset&then=password", {
      checkLink: async () => me.email,
      redeem,
    });
    const user = userEvent.setup();
    await heading("Sign in to Pulse");
    expect(redeem).not.toHaveBeenCalled();
    await user.tab();
    await user.keyboard("{Enter}");
    const passwordHeading = await heading("Choose a password");
    await waitFor(() => expect(document.activeElement).toBe(passwordHeading));
    expect(location.pathname).toBe("/choose-password");
    const input = await screen.findByLabelText("New password");
    await user.tab();
    expect(document.activeElement).toBe(input);
    await user.click(button("Not now"));
    expect(location.pathname).toBe("/new");
    expect(location.search).toBe("");
  });

  it("saves a password and returns to Account after redeeming an Account reset link", async () => {
    rememberReturn({ kind: "account" }, localStorage);
    const savePassword = vi.fn(async () => {});
    visit("/sign-in?token=reset&then=password", {
      checkLink: async () => me.email,
      redeem: async () => me,
      savePassword,
    });
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Continue as " + me.email }),
    );
    await heading("Choose a password");
    expect(location.pathname + location.search).toBe(
      "/choose-password?next=account",
    );
    await user.type(await screen.findByLabelText("New password"), password);
    await user.click(button("Save password"));
    await heading("Account");
    expect(location.pathname + location.search).toBe("/account");
    expect(savePassword).toHaveBeenCalledExactlyOnceWith(password);
  });

  it("skips Choose for an owner and allows dismissing the notice", async () => {
    visit("/sign-in?token=reset&then=password", {
      checkLink: async () => me.email,
      redeem: async () => ({ ...me, password: "owner" }),
    });
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Continue as " + me.email }),
    );
    await screen.findByText(owner);
    expect(screen.queryByText("Choose a password")).toBeNull();
    await user.click(button("Dismiss"));
    expect(screen.queryByText(owner)).toBeNull();
  });

  it.each([
    ["owner", true, true, [owner]],
    ["switch off", false, false, []],
  ] as const)(
    "leaves once when blocked by %s, even if onDone changes",
    async (_reason, isOwner, featureOn, args) => {
      const api = enabled({
        account: async () => ({ ...me, owner: isOwner }),
        signInProviders: async () => ({ password: featureOn }),
      });
      const onDone = vi.fn();
      const onSignIn = vi.fn();
      const { rerender } = render(
        <ChoosePassword api={api} onDone={onDone} onSignIn={onSignIn} />,
      );
      await waitFor(() =>
        expect(onDone).toHaveBeenCalledExactlyOnceWith(...args),
      );
      const onDoneAfterRender = vi.fn();
      rerender(
        <ChoosePassword
          api={api}
          onDone={onDoneAfterRender}
          onSignIn={onSignIn}
        />,
      );
      expect(onDoneAfterRender).not.toHaveBeenCalled();
    },
  );

  it("shows loading until the session is known, and gives signed-out visitors a way in", async () => {
    let check!: (value: null) => void;
    visit("/choose-password", {
      me: async () => null,
      account: () =>
        new Promise((resolve) => {
          check = resolve;
        }),
    });
    expect(screen.getByText("Loading…")).toBeTruthy();
    await act(() => check(null));
    await screen.findByText("Sign in to choose a password.");
    expect(screen.queryByLabelText("New password")).toBeNull();
    await userEvent.click(button("Sign in"));
    expect(location.search).toBe("?choose=password");
  });

  it("shows a provider error with retry", async () => {
    const providers = vi
      .fn<PulseApi["signInProviders"]>()
      .mockRejectedValueOnce(new Error())
      .mockResolvedValue({ password: true });
    visit("/choose-password", { signInProviders: providers });
    await screen.findByText(network);
    await userEvent.click(button("Try again"));
    await screen.findByLabelText("New password");
  });

  it("saves through the keyboard without a double submission and announces success", async () => {
    let save!: () => void;
    const savePassword = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          save = resolve;
        }),
    );
    visit("/choose-password?next=account", { savePassword });
    const user = userEvent.setup();
    const input = await screen.findByLabelText("New password");
    const form = input.closest("form");
    expect(
      form
        ?.querySelector('input[autocomplete="username"][hidden]')
        ?.getAttribute("value"),
    ).toBe(me.email);
    expect(input.getAttribute("autocomplete")).toBe("new-password");
    await user.tab();
    await user.keyboard(password + "{Enter}{Enter}");
    await waitFor(() =>
      expect(savePassword).toHaveBeenCalledExactlyOnceWith(password),
    );
    expect(button("Saving…").getAttribute("aria-disabled")).toBe("true");
    await act(() => save());
    await heading("Account");
    expect(screen.getByRole("banner").textContent).toContain("Password saved.");
  });

  it.each([
    [422, "too_short", "Use at least 8 characters."],
    [422, "too_common", "That password is too common. Choose another."],
    [
      422,
      "is_address",
      "Do not include your email address, or the part before the @, in your password.",
    ],
    [503, "busy", "Pulse is busy just now. Try again in a moment."],
    [429, "too_many_requests", "Try again later."],
    [
      409,
      "email_required",
      "This account has no email address, so it cannot have a password.",
    ],
  ])(
    "shows %s %s and keeps the typed password to correct or retry",
    async (status, code, message) => {
      visit("/choose-password", {
        savePassword: async () => {
          throw new ApiError(status, message, code);
        },
      });
      const user = userEvent.setup();
      await user.type(await screen.findByLabelText("New password"), password);
      await user.click(button("Save password"));
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(message);
      expect(alert.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
      if (status === 422) {
        expect(field().getAttribute("aria-describedby")?.split(" ")).toContain(
          alert.id,
        );
      }
      expect(field().value).toBe(password);
      expect(field().getAttribute("aria-invalid")).toBe(String(status === 422));
    },
  );

  it("closes the form if the server identifies the owner during save", async () => {
    visit("/choose-password", {
      savePassword: async () => {
        throw new ApiError(403, owner, "owner_no_password");
      },
    });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("New password"), password);
    await user.click(button("Save password"));
    await screen.findByText(owner);
    expect(screen.queryByLabelText("New password")).toBeNull();
    expect(button("Not now")).toBeTruthy();
  });

  it("offers emailed links when the password switch turns off during a save", async () => {
    visit("/choose-password", {
      savePassword: async () => {
        throw new ApiError(404, "Not found.", "not_found");
      },
    });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("New password"), password);
    await user.click(button("Save password"));
    await screen.findByText(
      "Passwords are turned off right now. You can still sign in with an emailed link.",
    );
    expect(screen.queryByLabelText("New password")).toBeNull();
  });

  it("returns after reauthentication with the destination intact and a blank password", async () => {
    const savePassword = vi.fn().mockRejectedValue(reauth);
    const signInWithPassword = vi.fn(async () => {});
    visit("/choose-password?next=new", { savePassword, signInWithPassword });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("New password"), password);
    await user.click(button("Save password"));
    const again = await screen.findByRole("button", { name: "Sign in again" });
    expect(again).toBe(document.activeElement);
    await user.keyboard("{Enter}");
    await heading("Sign in to Pulse");
    expect(location.search).toContain("choose=password");
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe(
      me.email,
    );
    await user.type(screen.getByLabelText("Password"), password);
    await user.click(button("Sign in"));
    expect(
      ((await screen.findByLabelText("New password")) as HTMLInputElement)
        .value,
    ).toBe("");
    expect(savePassword).toHaveBeenCalledTimes(1);
    await user.click(button("Not now"));
    expect(location.pathname).toBe("/new");
  });
});

describe("Account password row", () => {
  it("shows loading, then a signed-out next step", async () => {
    let check!: (value: null) => void;
    visit("/account", {
      me: () =>
        new Promise((resolve) => {
          check = resolve;
        }),
    });
    expect(
      screen.getByText("Loading…").closest(".viewstate--compact"),
    ).not.toBeNull();
    expect(
      screen.getByText(
        "Manage how you sign in to Pulse. Your email address is never shown on polls or profiles.",
      ),
    ).toBeTruthy();
    await act(() => check(null));
    await screen.findByText("Sign in to manage your account.");
    await userEvent.click(button("Sign in"));
    expect(location.search).toBe("?next=account");
  });

  it("focuses Account when sign-out everywhere empties the view", async () => {
    const signOut = vi.fn(async () => {});
    visit("/account", { signOut });
    const user = userEvent.setup();
    const start = await screen.findByRole("button", { name: "Sign out" });
    start.focus();
    await user.keyboard("{Enter}");
    await user.keyboard("{Enter}");
    await screen.findByText("Sign in to manage your account.");
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(await heading("Account")).toBe(document.activeElement);
    await user.tab();
    expect(button("Sign in")).toBe(document.activeElement);
  });

  it("prefills the emailed-link form when password sign-in is off", async () => {
    visit("/sign-in?next=account", {
      signInProviders: async () => ({ password: false }),
    });
    const email = await screen.findByLabelText<HTMLInputElement>("Your email");
    expect(email.value).toBe(me.email);
  });

  it("shows a session error and reads the row on retry", async () => {
    let works = false;
    visit("/account", {
      me: async () => {
        if (!works) throw new Error();
        return me;
      },
    });
    expect(
      (await screen.findByText(network)).closest(".viewstate--compact"),
    ).not.toBeNull();
    works = true;
    await userEvent.click(button("Try again"));
    await screen.findByText("Not set. You sign in with emailed links.");
  });

  it("sets a password inline and confirms removal through two keyboard presses", async () => {
    let account = me;
    const savePassword = vi.fn(async () => {
      account = { ...me, hasPassword: true };
    });
    const removePassword = vi.fn(async () => {
      account = me;
    });
    visit("/account", {
      me: async () => account,
      savePassword,
      removePassword,
    });
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Set a password" }),
    );
    expect(field()).toBe(document.activeElement);
    await user.keyboard(password + "{Enter}");
    expect(savePassword).toHaveBeenCalledExactlyOnceWith(password);
    await screen.findByRole("button", { name: "Change password" });
    const accountView = within(screen.getByRole("main"));
    const status = accountView.getByRole("status");
    expect(status.textContent).toBe("Password saved.");
    expect(status.classList.contains("account__panel-note")).toBe(true);
    await user.click(button("Remove password"));
    expect(removePassword).not.toHaveBeenCalled();
    const group = screen.getByRole("group", { name: "Remove password" });
    expect(within(group).getByRole("button", { name: "Remove password" })).toBe(
      document.activeElement,
    );
    await user.keyboard("{Enter}");
    expect(await accountView.findByText("Password removed.")).toBe(status);
    expect(status.classList.contains("account__panel-note")).toBe(true);
    expect(removePassword).toHaveBeenCalledTimes(1);
    expect(button("Set a password")).toBeTruthy();
  });

  it.each([false, true])(
    "hides owner set/change controls with hasPassword=%s",
    async (hasPassword) => {
      visit("/account", {
        me: async () => ({ ...me, owner: true, hasPassword }),
      });
      await screen.findByText(new RegExp(owner));
      expect(
        screen.queryByRole("button", { name: "Set a password" }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Change password" }),
      ).toBeNull();
      expect(
        Boolean(screen.queryByRole("button", { name: "Remove password" })),
      ).toBe(hasPassword);
    },
  );

  it("can remove a saved password while the feature is off", async () => {
    let hasPassword = true;
    const removePassword = vi.fn(async () => {
      hasPassword = false;
    });
    visit("/account", {
      me: async () => ({ ...me, hasPassword }),
      signInProviders: async () => ({ password: false }),
      removePassword,
    });
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Remove password" }),
    );
    expect(
      screen.queryByRole("button", { name: "Change password" }),
    ).toBeNull();
    await user.click(button("Remove password"));
    await screen.findByText("Password removed.");
    expect(removePassword).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Set a password" })).toBeNull();
  });

  it("discards an open form if another tab has signed into a different account", async () => {
    let account = me;
    const savePassword = vi.fn(async () => {});
    visit("/account", { me: async () => account, savePassword });
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Set a password" }),
    );
    await user.type(field(), password);
    account = { ...me, id: "other", email: "other@example.org" };
    await user.click(button("Save password"));
    await within(screen.getByRole("main")).findByText(account.email);
    expect(screen.queryByLabelText("New password")).toBeNull();
    expect(savePassword).not.toHaveBeenCalled();
  });

  it("lets keyboard users cancel inline reauthentication and restores focus", async () => {
    const removePassword = vi.fn().mockRejectedValue(reauth);
    visit("/account", {
      me: async () => ({ ...me, hasPassword: true }),
      removePassword,
    });
    const user = userEvent.setup();
    const remove = await screen.findByRole("button", {
      name: "Remove password",
    });
    remove.focus();
    await user.keyboard("{Enter}{Enter}");
    const again = await screen.findByRole("button", { name: "Sign in again" });
    expect(again.classList.contains("btn--primary")).toBe(true);
    expect(again.classList.contains("btn--small")).toBe(true);
    expect(again).toBe(document.activeElement);
    const note = screen.getByText(reauth.message);
    expect(again.getAttribute("aria-describedby")).toBe(note.id);
    expect(note.id).not.toBe("");
    const cancel = button("Cancel");
    expect(cancel.classList.contains("btn--quiet")).toBe(true);
    expect(cancel.classList.contains("btn--touch")).toBe(true);
    await user.tab();
    expect(cancel).toBe(document.activeElement);
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(button("Change password")).toBe(document.activeElement),
    );
    expect(screen.queryByText(reauth.message)).toBeNull();
    expect(location.pathname).toBe("/account");
    expect(removePassword).toHaveBeenCalledTimes(1);
  });

  it("reauthenticates removal by email and returns to Account after Not now", async () => {
    const removePassword = vi.fn().mockRejectedValue(reauth);
    visit("/account", {
      me: async () => ({ ...me, hasPassword: true }),
      removePassword,
      requestLink: async () => sent,
      checkLink: async () => me.email,
      redeem: async () => me,
    });
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Remove password" }),
    );
    await user.click(button("Remove password"));
    await user.click(
      await screen.findByRole("button", { name: "Sign in again" }),
    );
    await heading("Sign in to Pulse");
    expect(location.search).toBe("?next=account");
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe(
      me.email,
    );
    await user.click(button(fallback));
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe(
      me.email,
    );
    await user.click(button("Send sign-in link"));
    await heading("Check your email.");
    act(() => {
      history.pushState(null, "", "/sign-in?token=reauth&then=password");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await user.click(
      await screen.findByRole("button", { name: "Continue as " + me.email }),
    );
    await heading("Choose a password");
    expect(location.pathname + location.search).toBe(
      "/choose-password?next=account",
    );
    await screen.findByLabelText("New password");
    await user.click(button("Not now"));
    await heading("Account");
    expect(location.pathname + location.search).toBe("/account");
    await screen.findByRole("button", { name: "Remove password" });
    expect(screen.queryByRole("group", { name: "Remove password" })).toBeNull();
    expect(removePassword).toHaveBeenCalledTimes(1);
  });
});
