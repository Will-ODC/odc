import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../src/App.js";

afterEach(() => {
  cleanup();
  delete window.OnStep;
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

function setup(
  status = 200,
  member = false,
  expired = false,
  failed = !member,
) {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  const poll = {
    id: "bus",
    title: "Transit",
    prompt: "Which route?",
    optionCount: 1,
    totalVotes: 0,
    themes: [{ optionId: "east", label: "East", summary: "", rank: 1 }],
  };
  const requests = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/me")
      return Response.json({ signedIn: member }, { status });
    if (url === "/api/auth/sign-out" && init?.method === "POST") {
      member = false;
      return new Response(null, { status: 204 });
    }
    if (url === "/api/polls")
      return Response.json({
        polls: [
          {
            ...poll,
            id: "park",
            title: "Park",
            prompt: "Which park?",
            totalVotes: 10,
          },
          poll,
        ],
      });
    if (url.endsWith("/sessions"))
      return expired
        ? Response.json({ error: "sign_in_required" }, { status: 401 })
        : Response.json({
            session: {
              pollId: "bus",
              id: "s",
              messages: [],
              state: "conversing",
            },
          });
    if (url.includes("/comments"))
      return Response.json({
        comments: [
          {
            id: "a",
            pollId: "bus",
            content: "East, please",
            authorLabel: "Neighbor",
            createdAt: "2026-12-01T00:00:00Z",
            endorsements: 1,
          },
        ],
      });
    if (url === "/api/auth/pulse/start")
      return Response.json({}, { status: 429 });
    return Response.json({ enabled: false, ballot: null });
  });
  vi.stubGlobal("fetch", requests);
  history.replaceState(
    null,
    "",
    "/?poll=bus" + (failed ? "&signIn=failed" : ""),
  );
  render(<App />);
  return requests;
}

it("keeps guests on the requested poll with public comments and a retryable sign-in prompt", async () => {
  const requests = setup();
  expect(await screen.findByText("East, please")).toBeTruthy();
  expect(screen.getByText(/Sign-in failed/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Which route?" })).toBeTruthy();
  expect(document.querySelector(".comment-input")).toBeNull();
  expect(screen.queryByRole("button", { name: "Ask AI" })).toBeNull();
  expect(
    requests.mock.calls.some(([url]) => /\/(sessions|my-vote)$/.test(url)),
  ).toBe(false);
  await userEvent.click(
    screen.getByRole("button", { name: "Sign in with Pulse" }),
  );
  expect(await screen.findByText(/Couldn’t open Pulse/)).toBeTruthy();
  expect(requests).toHaveBeenCalledWith(
    "/api/auth/pulse/start",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ returnTo: "/?poll=bus#connected" }),
    }),
  );
});

it("clears private edits on sign out and checks the cookie again", async () => {
  const requests = setup(200, true);
  await screen.findByText("Signed in with Pulse");
  await waitFor(() =>
    expect(document.querySelector(".comment-input")).toBeTruthy(),
  );
  await userEvent.type(document.querySelector(".comment-input")!, "Draft");
  await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(await screen.findByText("Sign in with Pulse")).toBeTruthy();
  expect(screen.queryByDisplayValue("Draft")).toBeNull();
  expect(
    requests.mock.calls.filter(([url]) => url === "/api/auth/me"),
  ).toHaveLength(2);
});

it("returns to read-only browsing on session expiry", async () => {
  setup(200, true, true);
  expect(await screen.findByText(/Your session ended/)).toBeTruthy();
  expect(screen.queryByText("Sign out")).toBeNull();
});

it("fails closed on a server error and lets the visitor retry", async () => {
  const requests = setup(503);
  await screen.findByText(/Couldn’t check sign-in/);
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText(/Couldn’t check sign-in/);
  expect(
    requests.mock.calls.filter(([url]) => url === "/api/auth/me"),
  ).toHaveLength(2);
  expect(requests.mock.calls.some(([url]) => url.endsWith("/sessions"))).toBe(
    false,
  );
});

it("keeps voting available on anonymous deployments", async () => {
  const requests = setup(404);
  await waitFor(() =>
    expect(requests.mock.calls.some(([url]) => url.endsWith("/sessions"))).toBe(
      true,
    ),
  );
  expect(screen.queryByText("Sign in with Pulse")).toBeNull();
});

it("moves focus to a guest question chosen by keyboard from All polls", async () => {
  setup();
  const user = userEvent.setup();
  await user.click(await screen.findByRole("link", { name: "← All polls" }));
  screen.getByRole("button", { name: /Which park/ }).focus();
  await user.keyboard("{Enter}");
  const region = await screen.findByRole("region", { name: "Which park?" });
  expect(document.activeElement === region).toBe(true);
});

it("rechecks access on back-forward cache restore after leaving for Pulse", async () => {
  const requests = setup();
  await screen.findByText("Sign in with Pulse");
  act(() => {
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );
  });
  await waitFor(() =>
    expect(
      requests.mock.calls.filter(([url]) => url === "/api/auth/me"),
    ).toHaveLength(2),
  );
});

it.each(["/api/auth/me", "/api/auth/pulse/start", "/api/auth/sign-out"])(
  "recovers from a stalled %s",
  async (path) => {
    const member = path.endsWith("out");
    const requests = setup(200, member);
    const respond = requests.getMockImplementation()!;
    requests.mockImplementation(async (url, options) => {
      if (url !== path) return respond(url, options);
      const signal = options?.signal;
      if (!signal) return new Promise<Response>(() => {});
      return new Promise<Response>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)),
      );
    });
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const controller = new AbortController();
      queueMicrotask(() => controller.abort());
      return controller.signal;
    });
    if (path.endsWith("/me")) {
      // Retry the probe after a cached page restoration.
      await screen.findByText("Sign in with Pulse");
      act(() => {
        window.dispatchEvent(
          new PageTransitionEvent("pageshow", { persisted: true }),
        );
      });
      expect(await screen.findByText(/Couldn’t check sign-in/)).toBeTruthy();
    } else {
      const action = await screen.findByRole("button", {
        name: member ? "Sign out" : "Sign in with Pulse",
      });
      await userEvent.click(action);
      expect(
        await screen.findByText(
          member ? /Couldn’t sign out/ : /Couldn’t open Pulse/,
        ),
      ).toBeTruthy();
      expect(action.hasAttribute("disabled")).toBe(false);
    }
    expect(timeout).toHaveBeenCalledWith(10000);
  },
);

it("drops the previous member's draft when another tab changes the account", async () => {
  const requests = setup(200, true);
  await screen.findByText("Signed in with Pulse");
  await userEvent.type(document.querySelector(".comment-input")!, "Private");
  act(() => {
    window.dispatchEvent(
      new StorageEvent("storage", { key: "poll-agent:auth-change" }),
    );
  });
  await waitFor(() =>
    expect(
      requests.mock.calls.filter(([url]) => url === "/api/auth/me"),
    ).toHaveLength(2),
  );
  await screen.findByText("Signed in with Pulse");
  expect(screen.queryByDisplayValue("Private")).toBeNull();
});

it("clears stale sign-in notices after a cached guest page restores as a member", async () => {
  const requests = setup();
  await screen.findByText(/Sign-in failed/);
  requests.mockResolvedValueOnce(Response.json({ signedIn: true }));
  act(() => {
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );
  });
  await screen.findByText("Signed in with Pulse");
  expect(screen.queryByText(/Sign-in failed/)).toBeNull();
});

it("reports a failed callback even when a previous sign-in is still valid", async () => {
  setup(200, true, false, true);
  await screen.findByText("Signed in with Pulse");
  expect(screen.getByText(/Sign-in failed/)).toBeTruthy();
});

function stubDesktop() {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

function stubEmbed() {
  const state: {
    getResults?: () => unknown;
    readContext?: () => Record<string, unknown>;
    systemPrompt: string;
    onError?: (err: { message: string }) => void;
  } = { systemPrompt: "" };
  window.OnStep = {
    defineTool: (tool) => {
      if (tool.name === "get_results")
        state.getResults = () => tool.handler({});
      return tool;
    },
    embed: () => {
      const bridge = {
        setContext: (fn: () => Record<string, unknown>) => {
          state.readContext = fn;
          return bridge;
        },
        defineAgent: (cfg: { system_prompt: string }) => {
          state.systemPrompt = cfg.system_prompt;
          return bridge;
        },
        on: (ev: string, fn: (err: { message: string }) => void) => {
          if (ev === "error") state.onError = fn;
          return bridge;
        },
        openSession: () => bridge,
      };
      return bridge;
    },
  };
  return state;
}

const embedRes = (embedToken = "token") =>
  Response.json({
    enabled: true,
    embedToken,
    appOrigin: "https://ll-lamb.com",
  });

it("keeps live tallies out of guest chat tools even with the embed enabled", async () => {
  const embed = stubEmbed();
  const requests = setup();
  const respond = requests.getMockImplementation()!;
  requests.mockImplementation(async (url, options) =>
    url === "/api/embed/token" ? embedRes() : respond(url, options),
  );
  await waitFor(() => expect(embed.getResults).toBeDefined());
  expect(await embed.getResults?.()).toMatchObject({
    ok: false,
    error: "Results show after you vote",
  });
  expect(requests.mock.calls.some(([url]) => url.endsWith("/results"))).toBe(
    false,
  );
});

it("keeps live tallies out of embed prompt and context until a signed-in voter votes", async () => {
  const liveResults = {
    pollId: "bus",
    totalVotes: 7,
    counts: [{ optionId: "east", label: "East", count: 7, share: 1 }],
  };
  const embed = stubEmbed();
  let resultsLoaded = false;
  let releaseEmbed!: () => void;
  const waitForResults = new Promise<void>((resolve) => {
    releaseEmbed = resolve;
  });
  const requests = setup(200, true, false, false);
  const respond = requests.getMockImplementation()!;
  requests.mockImplementation(async (url, options) => {
    if (url === "/api/polls/bus/results") {
      resultsLoaded = true;
      releaseEmbed();
      return Response.json({ results: liveResults });
    }
    if (url === "/api/embed/token") {
      await waitForResults;
      return embedRes();
    }
    if (url === "/api/sessions/s/ballot" && options?.method === "POST") {
      return Response.json({
        session: {
          pollId: "bus",
          id: "s",
          messages: [],
          state: "recorded",
          recordedOptionId: "east",
          recordedBallot: [{ optionId: "east", value: 1 }],
        },
        results: liveResults,
      });
    }
    return respond(url, options);
  });
  await waitFor(() => {
    expect(resultsLoaded).toBe(true);
    expect(embed.readContext).toBeDefined();
    expect(embed.systemPrompt.length).toBeGreaterThan(0);
  });
  expect(embed.readContext?.().liveResults).toBeNull();
  expect(embed.systemPrompt).not.toContain("Live votes");
  expect(await embed.getResults?.()).toMatchObject({
    ok: false,
    error: "Results show after you vote",
  });

  await userEvent.click(screen.getByRole("button", { name: "East" }));
  await waitFor(() =>
    expect(embed.readContext?.().liveResults).toMatchObject({ totalVotes: 7 }),
  );
  expect(await embed.getResults?.()).toMatchObject({
    ok: true,
    results: { totalVotes: 7 },
  });
});

it("keeps the guest AI drawer closed while embed availability is still loading", async () => {
  stubDesktop();
  const requests = setup(200, false, false, false);
  const respond = requests.getMockImplementation()!;
  let releaseEmbed!: () => void;
  const pendingEmbed = new Promise<Response>((resolve) => {
    releaseEmbed = () => resolve(Response.json({ enabled: false }));
  });
  requests.mockImplementation((url, options) =>
    url === "/api/embed/token" ? pendingEmbed : respond(url, options),
  );
  expect(await screen.findByText("East, please")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Ask AI" })).toBeNull();
  const drawer = document.querySelector("#ai-drawer");
  expect(drawer?.getAttribute("aria-hidden")).toBe("true");
  await act(async () => {
    releaseEmbed();
    await pendingEmbed;
  });
  expect(drawer?.getAttribute("aria-hidden")).toBe("true");
});

it("keeps the guest AI drawer open and focused while reconnecting after Retry", async () => {
  stubDesktop();
  const embed = stubEmbed();
  let tokenCount = 0;
  let releaseRetry!: () => void;
  const retryToken = new Promise<Response>((resolve) => {
    releaseRetry = () => resolve(embedRes("tok-4"));
  });
  const requests = setup(200, false, false, false);
  const respond = requests.getMockImplementation()!;
  requests.mockImplementation((url, options) => {
    if (url.startsWith("/api/embed/token")) {
      tokenCount++;
      return tokenCount === 4
        ? retryToken
        : Promise.resolve(embedRes(`tok-${tokenCount}`));
    }
    return respond(url, options);
  });
  for (let n = 1; n <= 3; n++) {
    // The chat attaches a new handler a moment after each token arrives.
    await waitFor(() => expect(embed.onError).toBeDefined());
    expect(tokenCount).toBe(n);
    const reject = embed.onError!;
    delete embed.onError;
    await act(async () => reject({ message: "401" }));
  }
  const drawer = document.querySelector("#ai-drawer")!;
  await userEvent.click(await screen.findByRole("button", { name: "Retry" }));
  expect(drawer.getAttribute("aria-hidden")).not.toBe("true");
  expect(drawer.hasAttribute("inert")).toBe(false);
  expect(drawer.contains(document.activeElement)).toBe(true);
  expect(screen.getByText(/Connecting AI assistant/)).toBeTruthy();
  await act(async () => {
    releaseRetry();
    await retryToken;
  });
});
