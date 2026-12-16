// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../src/App.js";
import { HttpPulseApi } from "../src/api/http.js";
import { pathOf, routeFrom } from "../src/flow/route.js";
import { takeReturn } from "../src/flow/sign-in-return.js";
import { ConnectPollAgent } from "../src/screens/ConnectPollAgent.js";
import { stubApi } from "./stub-api.js";

const state = "abc_123-X";
const path = "/connect/poll-agent?state=" + state;
const info = { enabled: true as const, cancelUrl: "https://agent.test/" };
const me = { id: "one", email: "private@example.test", community: null };
const session = { status: "signedIn" as const, me };
const url = info.cancelUrl + "callback?code=code&state=" + state;
afterEach(() => {
  cleanup();
  localStorage.clear();
  history.replaceState(null, "", "/");
});

it("shows loading while checking availability and never mints on arrival", async () => {
  const connectPollAgent = vi.fn();
  const api = stubApi({
    pollAgentInfo: () => new Promise(() => {}),
    connectPollAgent,
  });
  render(<App api={api} route={routeFrom(path)} />);
  expect(await screen.findByText("Loading…")).toBeTruthy();
  expect(connectPollAgent).not.toHaveBeenCalled();
});

it("leaves a signed-out visitor on the unavailable screen when off", async () => {
  history.replaceState(null, "", path);
  render(
    <App api={stubApi({ pollAgentInfo: async () => ({ enabled: false }) })} />,
  );
  expect(await screen.findByText(/not available/)).toBeTruthy();
  expect(location.pathname).toBe("/connect/poll-agent");
  expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
});

it("goes to normal sign-in and remembers only the validated state and time for one return", async () => {
  history.replaceState(null, "", path + "&url=https://elsewhere.test");
  render(<App api={stubApi({ pollAgentInfo: async () => info })} />);
  await screen.findByLabelText("Your email");
  const to = { kind: "connect", state };
  expect(routeFrom(location.href)).toEqual({ kind: "signIn", returnTo: to });
  expect(JSON.parse(localStorage.getItem("pulse.signInReturn")!)).toEqual({
    ...to,
    at: expect.any(Number),
  });
  const destination = takeReturn(localStorage);
  expect(destination).toEqual(to);
  expect(pathOf(destination!)).toBe(path);
  expect(takeReturn(localStorage)).toBeNull();
});

it("does not start sign-in or accept an invalid stored state", async () => {
  history.replaceState(null, "", path + "&state=other");
  render(<App api={stubApi({ pollAgentInfo: async () => info })} />);
  expect(await screen.findByText(/incomplete/)).toBeTruthy();
  localStorage.setItem(
    "pulse.signInReturn",
    JSON.stringify({ kind: "connect", state: "//other", at: Date.now() }),
  );
  expect(takeReturn(localStorage)).toBeNull();
});

it("names the account, offers a plain Cancel link and mints only on explicit Continue", async () => {
  const navigate = vi.fn();
  const connectPollAgent = vi.fn(async () => url);
  const api = stubApi({
    pollAgentInfo: async () => info,
    connectPollAgent,
    myProfile: async () => ({
      displayName: "Ada",
      bio: "",
      visible: false,
      publicId: "id",
      createdAt: "",
      updatedAt: "",
    }),
  });
  render(
    <ConnectPollAgent
      api={api}
      session={session}
      state={state}
      onSignIn={vi.fn()}
      navigate={navigate}
    />,
  );
  await screen.findByRole("heading", { name: "Continue to Poll Agent as Ada" });
  expect(
    screen.getByRole("link", { name: "Cancel" }).getAttribute("href"),
  ).toBe(info.cancelUrl);
  expect(connectPollAgent).not.toHaveBeenCalled();
  await userEvent.dblClick(screen.getByRole("button", { name: "Continue" }));
  expect(connectPollAgent).toHaveBeenCalledExactlyOnceWith(state, me.id);
  expect(navigate).toHaveBeenCalledExactlyOnceWith(url);
});

it("uses the account fallback and keeps Cancel available after a failed POST", async () => {
  const api = stubApi({
    me: async () => me,
    myProfile: async () => null,
    pollAgentInfo: async () => info,
    connectPollAgent: vi.fn().mockRejectedValue(new Error("private")),
  });
  render(<App api={api} route={routeFrom(path)} />);
  await screen.findByRole("heading", {
    name: "Continue to Poll Agent as your Pulse account",
  });
  await userEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "couldn’t continue",
  );
  expect(screen.getByRole("link", { name: "Cancel" })).toBeTruthy();
});

it("offers retry on a failed availability check", async () => {
  render(
    <App
      api={stubApi({ pollAgentInfo: vi.fn().mockRejectedValue(new Error()) })}
      route={routeFrom(path)}
    />,
  );
  expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
});

it("uses the same-origin endpoints and supplies the displayed account as a precondition", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(info))
    .mockResolvedValueOnce(Response.json({ url }));
  const api = new HttpPulseApi("/api", fetch);
  expect(await api.pollAgentInfo()).toEqual(info);
  expect(await api.connectPollAgent(state, me.id)).toBe(url);
  expect(fetch).toHaveBeenNthCalledWith(
    1,
    "/api/connect/poll-agent",
    expect.objectContaining({ method: "GET" }),
  );
  expect(fetch).toHaveBeenNthCalledWith(
    2,
    "/api/connect/poll-agent",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ state }),
      headers: expect.objectContaining({ "X-Pulse-Account": me.id }),
    }),
  );
});

it("returns from an emailed link to confirmation without automatically continuing", async () => {
  history.replaceState(null, "", path);
  const first = render(
    <App api={stubApi({ pollAgentInfo: async () => info })} />,
  );
  await screen.findByLabelText("Your email");
  first.unmount();
  history.replaceState(null, "", "/sign-in?token=example");
  let signedIn = false;
  const connectPollAgent = vi.fn();
  const api = stubApi({
    pollAgentInfo: async () => info,
    connectPollAgent,
    checkLink: async () => me.email,
    redeem: async () => {
      signedIn = true;
      return me;
    },
    me: async () => (signedIn ? me : null),
    myProfile: async () => null,
  });
  render(<App api={api} />);
  await userEvent.click(
    await screen.findByRole("button", { name: "Continue as " + me.email }),
  );
  await screen.findByRole("heading", {
    name: "Continue to Poll Agent as your Pulse account",
  });
  expect(location.pathname + location.search).toBe(path);
  expect(connectPollAgent).not.toHaveBeenCalled();
  expect(takeReturn(localStorage)).toBeNull();
});
