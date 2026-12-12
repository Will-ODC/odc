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
import { App } from "../src/App.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const SAMPLE_POLL = {
  id: "park-upgrade",
  title: "Riverside Park Upgrade",
  prompt: "What should we fund first at Riverside Park?",
  optionCount: 2,
  totalVotes: 3,
  themes: [
    {
      optionId: "lighting",
      label: "Night trail lighting",
      summary: "Solar LED lamps along the walking loop.",
      rank: 1,
    },
    {
      optionId: "dog-park",
      label: "Fenced dog park",
      summary: "Off-leash enclosure for pets.",
      rank: 2,
    },
  ],
};

function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    id: "sess-1",
    pollId: "park-upgrade",
    state: "conversing",
    turnCount: 0,
    maxTurns: 6,
    messages: [
      {
        role: "assistant",
        content: SAMPLE_POLL.prompt,
        createdAt: "2026-12-07T00:00:00Z",
      },
    ],
    proposal: null,
    recordedOptionId: null,
    ...overrides,
  };
}

const questionCard = () =>
  screen.getByRole("region", { name: SAMPLE_POLL.prompt });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  window.localStorage.clear();
  delete window.OnStep;
});

describe("Poll Agent Web UI", () => {
  it("renders loading state while polls fetch is pending, then empty state with Refresh action", async () => {
    let resolvePolls: (value: Response) => void = () => {};
    const pendingPolls = new Promise<Response>((resolve) => {
      resolvePolls = resolve;
    });

    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        if (String(input) === "/api/embed/token") {
          return Promise.resolve(jsonResponse({ enabled: false }));
        }
        return pendingPolls;
      }),
    );

    render(<App />);
    expect(screen.getByText("Loading polls…")).toBeTruthy();
    expect(screen.getByRole("main").getAttribute("aria-busy")).toBe("true");

    resolvePolls(jsonResponse({ polls: [] }));
    expect(await screen.findByText("No active polls right now.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
  });

  it("shows error banner with Retry and recovers to Home page when Retry succeeds", async () => {
    let attempt = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/polls") {
          attempt += 1;
          if (attempt === 1)
            return jsonResponse({ error: "Backend offline" }, 503);
          return jsonResponse({ polls: [SAMPLE_POLL] });
        }
        return jsonResponse({ error: "Not found" }, 404);
      }),
    );

    const user = userEvent.setup();
    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(
        "Backend offline",
      );
    });

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Riverside Park Upgrade")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /All polls/i }));
    expect(screen.getByLabelText("Search open polls")).toBeTruthy();
  });

  it("auto-lands on the trending poll with welcome intro, visual snapshot, reference link, and locks in an answer inline", async () => {
    const ballots: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/polls") {
          return jsonResponse({ polls: [SAMPLE_POLL] });
        }
        if (
          url === "/api/polls/park-upgrade/sessions" &&
          init?.method === "POST"
        ) {
          return jsonResponse({ session: makeSession() }, 201);
        }
        if (
          url === "/api/polls/park-upgrade/options" &&
          init?.method === "POST"
        ) {
          const newTheme = {
            optionId: "pickleball",
            label: "Pickleball courts",
            summary: "Voter-added option: Pickleball courts.",
            rank: 3,
          };
          return jsonResponse(
            {
              option: newTheme,
              created: true,
              themes: [...SAMPLE_POLL.themes, newTheme],
            },
            201,
          );
        }
        if (url === "/api/sessions/sess-1/ballot" && init?.method === "POST") {
          ballots.push(JSON.parse(String(init.body ?? "{}")));
          return jsonResponse({
            session: makeSession({
              state: "recorded",
              messages: [
                {
                  role: "assistant",
                  content: 'Vote recorded under "Pickleball courts".',
                  createdAt: "2026-12-07T00:00:03Z",
                },
              ],
              recordedOptionId: "pickleball",
              recordedBallot: [{ optionId: "pickleball", value: 1 }],
            }),
            results: {
              pollId: "park-upgrade",
              totalVotes: 1,
              counts: [
                {
                  optionId: "pickleball",
                  label: "Pickleball courts",
                  count: 1,
                },
                {
                  optionId: "lighting",
                  label: "Night trail lighting",
                  count: 0,
                },
              ],
            },
          });
        }
        return jsonResponse({ error: "Not found" }, 404);
      }),
    );

    const user = userEvent.setup();
    render(<App />);

    // Auto-opens directly into the trending poll with first-time welcome + reference link.
    expect(
      await screen.findByText(/Welcome to Online Democracy Commons/i),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", {
        name: /Learn more: Parks for People \(Trust for Public Land\)/i,
      }),
    ).toBeTruthy();

    expect(
      (await screen.findAllByText(SAMPLE_POLL.prompt)).length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/token|cost|\$/i)).toBeNull();
    // Vote scrolls to the inline Question card; there is no vote dialog.
    await user.click(await screen.findByRole("button", { name: "Vote" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    const card = questionCard();
    expect(document.activeElement).toBe(card);

    // Tap an option, then add a new one inline: the new one becomes the pick.
    await user.click(
      within(card).getByRole("button", { name: "Night trail lighting" }),
    );
    await user.click(
      within(card).getByRole("button", { name: "+ Add an answer" }),
    );
    await user.type(within(card).getByLabelText("New answer"), "Pickleball");
    await user.type(within(card).getByLabelText("New answer"), " courts");
    await user.click(within(card).getByRole("button", { name: "Add" }));
    const added = await within(card).findByRole("button", {
      name: /Pickleball courts/,
    });
    expect(added.getAttribute("aria-pressed")).toBe("true");
    expect(ballots).toEqual([]);

    await user.click(within(card).getByRole("button", { name: "Lock it in" }));
    expect(ballots).toEqual([
      { pairs: [{ optionId: "pickleball", value: 1 }] },
    ]);
    expect(
      await within(card).findByRole("region", { name: "Live poll results" }),
    ).toBeTruthy();
    expect(within(card).getByText("Your vote")).toBeTruthy();
    expect(document.activeElement).toBe(card);
    await user.click(
      within(card).getByRole("button", { name: "Change my answer" }),
    );
    expect(
      within(card)
        .getByRole("button", { name: /Pickleball courts/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("mounts LL-Lamb Embedded Chat Bridge with mode switcher when /api/embed/token is enabled", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/polls") return jsonResponse({ polls: [SAMPLE_POLL] });
        if (
          url === "/api/polls/park-upgrade/sessions" &&
          init?.method === "POST"
        ) {
          return jsonResponse({ session: makeSession() }, 201);
        }
        if (url === "/api/embed/token" && init?.method === "POST") {
          return jsonResponse({
            enabled: true,
            embedToken: "tok_demo",
            appOrigin: "https://ll-lamb.com",
            mode: "bridge",
          });
        }
        return jsonResponse({ error: "Not found" }, 404);
      }),
    );

    render(<App />);

    expect(
      await screen.findByRole("region", { name: "LL-Lamb embedded poll chat" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Vote" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "LL-Lamb Chat" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Built-in Chat" })).toBeTruthy();
  });

  it("reuses one persistent LL-Lamb iframe across poll switches, caches the token, and preloads chat", async () => {
    const secondPoll = {
      ...SAMPLE_POLL,
      id: "transit-priority",
      title: "Local Transit Priority",
      prompt: "Which transit upgrade should come first?",
      totalVotes: 1,
    };
    const openSessions: Array<unknown> = [];
    const sentMessages: string[] = [];
    const handlers: Record<string, Array<(...args: unknown[]) => void>> = {};
    const embedMock = vi.fn(() => {
      const ctrl = {
        setContext: vi.fn(() => ctrl),
        defineAgent: vi.fn(() => ctrl),
        setAppearance: vi.fn(() => ctrl),
        on: vi.fn((ev: string, fn: (...args: unknown[]) => void) => {
          handlers[ev] = handlers[ev] ?? [];
          handlers[ev]!.push(fn);
          return ctrl;
        }),
        openSession: vi.fn((target: unknown) => {
          openSessions.push(target);
          for (const fn of handlers.sessionOpened ?? []) {
            fn({ created: true, messageCount: 0 });
          }
          return ctrl;
        }),
        sendMessage: vi.fn((text: string) => {
          sentMessages.push(text);
          return ctrl;
        }),
        destroy: vi.fn(),
      };
      return ctrl;
    });
    window.OnStep = {
      defineTool: (def) => def,
      embed: embedMock as unknown as NonNullable<typeof window.OnStep>["embed"],
    };

    let tokenFetches = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/polls") {
          return jsonResponse({ polls: [secondPoll, SAMPLE_POLL] });
        }
        if (url === "/api/polls/park-upgrade/sessions") {
          return jsonResponse({ session: makeSession() }, 201);
        }
        if (url === "/api/polls/transit-priority/sessions") {
          return jsonResponse(
            { session: makeSession({ pollId: "transit-priority" }) },
            201,
          );
        }
        if (url === "/api/embed/token" && init?.method === "POST") {
          tokenFetches += 1;
          return jsonResponse({
            enabled: true,
            embedToken: "tok_cached",
            appOrigin: "https://ll-lamb.com",
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            mode: "bridge",
          });
        }
        if (url.endsWith("/comments?sort=balanced")) {
          return jsonResponse({
            pollId: "park-upgrade",
            sort: "balanced",
            framing: "",
            comments: [],
          });
        }
        return jsonResponse({ error: "Not found" }, 404);
      }),
    );

    const user = userEvent.setup();
    render(<App />);

    // Auto-selects highest-vote poll (SAMPLE_POLL, 3 votes > secondPoll, 1 vote) and preloads first-visit intro.
    await waitFor(() => expect(embedMock).toHaveBeenCalledTimes(1));
    expect(openSessions[0]).toEqual({ key: "welcome:park-upgrade" });
    expect(sentMessages[0]).toContain("new here");
    expect(sentMessages[0]).toContain("visual chart");

    // Switch to second poll via Feed drawer: iframe is NOT remounted and token is NOT re-fetched.
    await user.click(await screen.findByRole("button", { name: "Feed" }));
    await user.click(screen.getByRole("button", { name: "Polls" }));
    await user.click(
      screen.getByRole("button", { name: /Local Transit Priority/i }),
    );

    await waitFor(() => expect(openSessions.length).toBe(2));
    expect(openSessions[1]).toEqual({ key: "poll:transit-priority" });
    expect(embedMock).toHaveBeenCalledTimes(1);
    expect(tokenFetches).toBe(1);
    expect(sentMessages[1]).toContain("Local Transit Priority");
  });

  it("pre-fills the inline card from the propose_vote bridge tool and saves only on Lock it in", async () => {
    const approvalPoll = {
      ...SAMPLE_POLL,
      id: "meeting-format",
      title: "Monthly Community Meetings",
      method: "approval" as const,
    };
    let submittedPairs: unknown = null;
    let tools: Array<{ name: string; handler?: (a: unknown) => unknown }> = [];
    window.OnStep = {
      defineTool: (def) => def,
      embed: vi.fn(() => {
        const ctrl = {
          setContext: vi.fn(() => ctrl),
          defineAgent: vi.fn((def: { tools: typeof tools }) => {
            tools = def.tools;
            return ctrl;
          }),
          on: vi.fn(() => ctrl),
          openSession: vi.fn(() => ctrl),
          sendMessage: vi.fn(() => ctrl),
          destroy: vi.fn(),
        };
        return ctrl;
      }) as unknown as NonNullable<typeof window.OnStep>["embed"],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/polls") {
          return jsonResponse({ polls: [approvalPoll] });
        }
        if (
          url === "/api/polls/meeting-format/sessions" &&
          init?.method === "POST"
        ) {
          return jsonResponse({
            session: makeSession({ pollId: "meeting-format" }),
          });
        }
        if (url === "/api/embed/token" && init?.method === "POST") {
          return jsonResponse({
            enabled: true,
            embedToken: "tok_demo",
            appOrigin: "https://ll-lamb.com",
            mode: "bridge",
          });
        }
        if (url === "/api/sessions/sess-1/ballot" && init?.method === "POST") {
          submittedPairs = JSON.parse(String(init.body ?? "{}")) as unknown;
          return jsonResponse({
            session: makeSession({
              pollId: "meeting-format",
              state: "recorded",
              recordedBallot: [
                { optionId: "lighting", value: 1 },
                { optionId: "dog-park", value: 1 },
              ],
            }),
            results: {
              pollId: "meeting-format",
              method: "approval",
              totalVotes: 1,
              counts: [
                {
                  optionId: "lighting",
                  label: "Night trail lighting",
                  count: 1,
                },
                { optionId: "dog-park", label: "Fenced dog park", count: 1 },
              ],
            },
          });
        }
        return jsonResponse({ error: "Not found" }, 404);
      }),
    );

    const user = userEvent.setup();
    render(<App />);

    // The agent proposes one answer: the card is pre-filled and focused, nothing saved.
    await waitFor(() => expect(tools.length).toBeGreaterThan(0));
    const proposeVote = tools.find((t) => t.name === "propose_vote")!;
    await act(async () => {
      await proposeVote.handler!({ optionLabels: ["Night trail lighting"] });
    });
    const card = questionCard();
    expect(document.activeElement).toBe(card);
    expect(card.textContent).toContain("Tap every answer you like.");
    expect(submittedPairs).toBeNull();

    // The voter adds a second answer and locks it in.
    await user.click(
      within(card).getByRole("button", { name: "Fenced dog park" }),
    );
    await user.click(within(card).getByRole("button", { name: "Lock it in" }));

    expect(submittedPairs).toEqual({
      pairs: [
        { optionId: "lighting", value: 1 },
        { optionId: "dog-park", value: 1 },
      ],
    });
    expect(
      await screen.findByRole("region", { name: "Live poll results" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Change my answer" }),
    ).toBeTruthy();
  });

  it("ranks options, shows IRV winner, and keeps the taps with an inline retry if Change my answer fails", async () => {
    const rankedPoll = {
      ...SAMPLE_POLL,
      id: "transit-priority",
      title: "Local Transit Priority",
      method: "ranked" as const,
    };
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/polls") return jsonResponse({ polls: [rankedPoll] });
        if (url.startsWith("/api/polls/transit-priority/comments")) {
          return jsonResponse({
            pollId: "transit-priority",
            sort: "balanced",
            framing: "",
            comments: [],
          });
        }
        if (url === "/api/polls/transit-priority/sessions") {
          return jsonResponse({
            session: makeSession({ pollId: "transit-priority" }),
          });
        }
        if (url === "/api/embed/token") {
          return jsonResponse({
            enabled: true,
            embedToken: "tok_demo",
            appOrigin: "https://ll-lamb.com",
            mode: "bridge",
          });
        }
        if (url === "/api/sessions/sess-1/ballot" && init?.method === "POST") {
          attempts += 1;
          if (attempts === 2) {
            return jsonResponse({ error: "Save failed" }, 500);
          }
          return jsonResponse({
            session: makeSession({
              pollId: "transit-priority",
              state: "recorded",
              recordedBallot: [
                { optionId: "dog-park", value: 1 },
                { optionId: "lighting", value: 2 },
              ],
            }),
            results: {
              pollId: "transit-priority",
              method: "ranked",
              totalVotes: 1,
              counts: [
                { optionId: "dog-park", label: "Fenced dog park", count: 1 },
                {
                  optionId: "lighting",
                  label: "Night trail lighting",
                  count: 0,
                },
              ],
              methodResults: { kind: "ranked", winnerOptionId: "dog-park" },
            },
          });
        }
        return jsonResponse({ error: "Not found" }, 404);
      }),
    );

    const user = userEvent.setup();
    render(<App />);
    await user.click(
      await screen.findByRole("button", { name: "Fenced dog park" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Night trail lighting" }),
    );
    await user.click(screen.getByRole("button", { name: "Lock it in" }));

    const results = await screen.findByRole("region", {
      name: "Live poll results",
    });
    expect(results.textContent).toContain("Winner: Fenced dog park");

    // Change my answer and fail the save: taps stay, the alert is inside the card.
    await user.click(screen.getByRole("button", { name: "Change my answer" }));
    await user.click(screen.getByRole("button", { name: "Lock it in" }));
    const card = questionCard();
    expect((await within(card).findByRole("alert")).textContent).toContain(
      "Save failed",
    );
    expect(
      within(card).getByRole("button", { name: /Fenced dog park.*#1/ }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Lock it in" })).toBeTruthy();
  });

  it("loads Conversation feed with Balanced/Trending/Random sort, anonymous posting, and moderation error retention", async () => {
    let lastSort = "";
    let postAttempt = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/polls") return jsonResponse({ polls: [SAMPLE_POLL] });
        if (url === "/api/polls/park-upgrade/sessions") {
          return jsonResponse({ session: makeSession() }, 201);
        }
        if (url === "/api/embed/token") return jsonResponse({ enabled: false });
        if (
          url === "/api/polls/park-upgrade/comments/c-1/endorse" &&
          init?.method === "POST"
        ) {
          return jsonResponse({
            endorsed: true,
            comment: {
              id: "c-1",
              pollId: "park-upgrade",
              optionId: "lighting",
              authorLabel: "Maya R.",
              anonymous: false,
              content: "Solar LEDs help everyone after dusk.",
              endorsements: 6,
              createdAt: "2026-12-10T01:00:00Z",
            },
          });
        }
        if (url.startsWith("/api/polls/park-upgrade/comments")) {
          if (init?.method === "POST") {
            postAttempt += 1;
            if (postAttempt === 1) {
              return jsonResponse(
                { error: "Personal attacks cannot be posted." },
                422,
              );
            }
            const body = JSON.parse(String(init.body ?? "{}")) as {
              content: string;
              anonymous: boolean;
            };
            return jsonResponse(
              {
                comment: {
                  id: "c-new",
                  pollId: "park-upgrade",
                  optionId: null,
                  authorLabel: body.anonymous ? "Anonymous" : "Neighbor",
                  anonymous: body.anonymous,
                  content: body.content,
                  endorsements: 0,
                  createdAt: "2026-12-10T02:00:00Z",
                },
              },
              201,
            );
          }
          lastSort = new URL(`http://x${url}`).searchParams.get("sort") ?? "";
          return jsonResponse({
            pollId: "park-upgrade",
            sort: lastSort,
            framing: "Goal: collective action — agree to disagree.",
            comments: [
              {
                id: "c-1",
                pollId: "park-upgrade",
                optionId: "lighting",
                authorLabel: "Maya R.",
                anonymous: false,
                content: "Solar LEDs help everyone after dusk.",
                endorsements: 5,
                createdAt: "2026-12-10T01:00:00Z",
              },
            ],
          });
        }
        return jsonResponse({ error: "Not found" }, 404);
      }),
    );

    const user = userEvent.setup();
    render(<App />);
    // Feed drawer starts closed for chat-first layout; open it via Feed button.
    expect(screen.queryByRole("dialog", { name: "Community feed" })).toBeNull();
    const feedBtn = await screen.findByRole("button", { name: "Feed" });
    expect(feedBtn.getAttribute("aria-expanded")).toBe("false");
    await user.click(feedBtn);
    expect(feedBtn.getAttribute("aria-expanded")).toBe("true");
    const drawer = screen.getByRole("dialog", { name: "Community feed" });
    expect(drawer.getAttribute("aria-modal")).toBe("true");
    expect(drawer.contains(document.activeElement)).toBe(true);
    expect(
      await screen.findByText("Solar LEDs help everyone after dusk."),
    ).toBeTruthy();
    expect(lastSort).toBe("balanced");

    // Upvote comment via endorse endpoint.
    const upvoteBtn = screen.getByRole("button", {
      name: /Upvote comment by Maya R./i,
    });
    await user.click(upvoteBtn);
    await waitFor(() =>
      expect(upvoteBtn.getAttribute("aria-pressed")).toBe("true"),
    );
    expect(upvoteBtn.textContent).toContain("6");

    const input = screen.getByLabelText("Add your perspective");
    await user.type(input, "Blocked draft text");
    await user.click(screen.getByLabelText("Post anonymously"));
    await user.click(screen.getByRole("button", { name: "Post" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Personal attacks cannot be posted.",
    );
    // Draft is preserved after moderation rejection so user can revise.
    expect((input as HTMLTextAreaElement).value).toBe("Blocked draft text");

    await user.click(screen.getByRole("button", { name: "Post" }));
    expect(await screen.findByText("Anonymous")).toBeTruthy();

    // Pressing Escape dismisses the Feed drawer and restores focus to Feed button.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Community feed" })).toBeNull();
    expect(feedBtn.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(feedBtn);

    // Reopen and dismiss via Close button, then via backdrop click.
    await user.click(feedBtn);
    const reopened = screen.getByRole("dialog", { name: "Community feed" });
    await user.click(within(reopened).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Community feed" })).toBeNull();
    expect(document.activeElement).toBe(feedBtn);

    await user.click(feedBtn);
    const backdrop = screen.getByRole("dialog", {
      name: "Community feed",
    }).parentElement!;
    await user.click(backdrop);
    expect(screen.queryByRole("dialog", { name: "Community feed" })).toBeNull();
    expect(document.activeElement).toBe(feedBtn);

    // Vote from inside the Feed drawer closes the drawer and focuses the Question card.
    await user.click(feedBtn);
    const drawerForVote = screen.getByRole("dialog", {
      name: "Community feed",
    });
    await user.click(
      within(drawerForVote).getByRole("button", { name: "Vote on this poll" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(questionCard());
  });

  it("pre-fills the inline card when chat proposes a vote and updates the header button after Lock it in", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/polls") return jsonResponse({ polls: [SAMPLE_POLL] });
        if (url === "/api/polls/park-upgrade/sessions") {
          return jsonResponse({ session: makeSession() }, 201);
        }
        if (url === "/api/embed/token") return jsonResponse({ enabled: false });
        if (url.startsWith("/api/polls/park-upgrade/comments")) {
          return jsonResponse({
            pollId: "park-upgrade",
            sort: "balanced",
            framing: "",
            comments: [],
          });
        }
        if (
          url === "/api/sessions/sess-1/messages" &&
          init?.method === "POST"
        ) {
          return jsonResponse({
            session: makeSession({
              state: "confirming",
              proposal: {
                optionId: "lighting",
                optionLabel: "Night trail lighting",
                summary: "You prioritized evening safety.",
              },
            }),
          });
        }
        if (url === "/api/sessions/sess-1/ballot" && init?.method === "POST") {
          return jsonResponse({
            session: makeSession({
              state: "recorded",
              recordedOptionId: "lighting",
              recordedBallot: [{ optionId: "lighting", value: 1 }],
            }),
            results: {
              pollId: "park-upgrade",
              method: "single",
              totalVotes: 6,
              counts: [
                { optionId: "dog-park", label: "Fenced dog park", count: 3 },
                {
                  optionId: "lighting",
                  label: "Night trail lighting",
                  count: 3,
                },
              ],
            },
          });
        }
        return jsonResponse({ error: "Not found" }, 404);
      }),
    );

    const user = userEvent.setup();
    render(<App />);
    const composer = await screen.findByLabelText(
      "Share your view in your own words",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.type(composer, "I want night trail lighting for safety");
    await user.click(screen.getByRole("button", { name: "Send" }));

    // The card is pre-filled and focused; the voter still taps Lock it in.
    await waitFor(() => expect(document.activeElement).toBe(questionCard()));
    const card = questionCard();
    expect(
      within(card)
        .getByRole("button", { name: "Night trail lighting" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    await user.click(within(card).getByRole("button", { name: "Lock it in" }));
    expect(
      await within(card).findByRole("region", { name: "Live poll results" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Vote / Results" })).toBeTruthy();
  });

  it("ignores stale comment responses when switching polls rapidly from the feed", async () => {
    const secondPoll = {
      ...SAMPLE_POLL,
      id: "transit-priority",
      title: "Local Transit Priority",
      prompt: "Which transit upgrade should come first?",
    };
    let resolveFirstComments!: (res: Response) => void;
    const firstCommentsPromise = new Promise<Response>((resolve) => {
      resolveFirstComments = resolve;
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/polls") {
          return jsonResponse({ polls: [SAMPLE_POLL, secondPoll] });
        }
        if (url === "/api/polls/park-upgrade/sessions") {
          return jsonResponse({ session: makeSession() }, 201);
        }
        if (url === "/api/polls/transit-priority/sessions") {
          return jsonResponse(
            { session: makeSession({ pollId: "transit-priority" }) },
            201,
          );
        }
        if (url === "/api/embed/token") return jsonResponse({ enabled: false });
        if (url.startsWith("/api/polls/park-upgrade/comments")) {
          return firstCommentsPromise;
        }
        if (url.startsWith("/api/polls/transit-priority/comments")) {
          return jsonResponse({
            pollId: "transit-priority",
            sort: "balanced",
            framing: "",
            comments: [
              {
                id: "c-transit",
                pollId: "transit-priority",
                optionId: null,
                authorLabel: "Alex T.",
                anonymous: false,
                content: "Bus signal priority helps commuters.",
                endorsements: 4,
                createdAt: "2026-12-10T01:00:00Z",
              },
            ],
          });
        }
        return jsonResponse({ error: "Not found" }, 404);
      }),
    );

    const user = userEvent.setup();
    render(<App />);
    // Open Feed drawer and switch immediately to the second poll while first comments are pending.
    await user.click(await screen.findByRole("button", { name: "Feed" }));
    await user.click(screen.getByRole("button", { name: "Polls" }));
    await user.click(
      screen.getByRole("button", { name: /Local Transit Priority/i }),
    );
    // Selecting a poll closes the drawer; reopen Feed to inspect the newer poll's comments.
    await user.click(await screen.findByRole("button", { name: "Feed" }));
    await user.click(screen.getByRole("button", { name: "Comments" }));
    expect(
      await screen.findByText("Bus signal priority helps commuters."),
    ).toBeTruthy();

    // Now resolve the stale first poll's comments: they must NOT overwrite the newer poll's feed.
    resolveFirstComments(
      jsonResponse({
        pollId: "park-upgrade",
        sort: "balanced",
        framing: "",
        comments: [
          {
            id: "c-stale",
            pollId: "park-upgrade",
            optionId: null,
            authorLabel: "Stale User",
            anonymous: false,
            content: "Stale park comment should not appear.",
            endorsements: 1,
            createdAt: "2026-12-10T00:00:00Z",
          },
        ],
      }),
    );
    await waitFor(() =>
      expect(
        screen.queryByText("Stale park comment should not appear."),
      ).toBeNull(),
    );
    expect(
      screen.getByText("Bus signal priority helps commuters."),
    ).toBeTruthy();
  });

  it("ignores stale fetchResults across poll switches and refreshes expired/rejected embed tokens", async () => {
    const secondPoll = {
      ...SAMPLE_POLL,
      id: "transit-priority",
      title: "Local Transit Priority",
      prompt: "Which transit upgrade should come first?",
      totalVotes: 1,
      themes: [
        {
          optionId: "bus-lanes",
          label: "Dedicated bus lanes",
          summary: "Faster buses",
          rank: 1,
        },
      ],
    };
    let resolveParkResults!: (res: Response) => void;
    const parkResultsPromise = new Promise<Response>((resolve) => {
      resolveParkResults = resolve;
    });

    // Seed an expired token in sessionStorage so ensureEmbedToken must refresh immediately.
    window.sessionStorage.setItem(
      "odc_poll_agent_embed_token_v1",
      JSON.stringify({
        enabled: true,
        embedToken: "tok_expired",
        appOrigin: "https://ll-lamb.com",
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
        mode: "bridge",
      }),
    );

    const handlers: Record<string, Array<(...args: unknown[]) => void>> = {};
    const seenTokens: string[] = [];
    window.OnStep = {
      defineTool: (def) => def,
      embed: vi.fn(({ token }: { token: string }) => {
        seenTokens.push(token);
        const ctrl = {
          setContext: vi.fn(() => ctrl),
          defineAgent: vi.fn(() => ctrl),
          setAppearance: vi.fn(() => ctrl),
          on: vi.fn((ev: string, fn: (...args: unknown[]) => void) => {
            handlers[ev] = handlers[ev] ?? [];
            handlers[ev]!.push(fn);
            return ctrl;
          }),
          openSession: vi.fn(() => ctrl),
          sendMessage: vi.fn(() => ctrl),
          destroy: vi.fn(),
        };
        return ctrl;
      }) as unknown as NonNullable<typeof window.OnStep>["embed"],
    };

    let tokenCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/polls") {
          return jsonResponse({ polls: [SAMPLE_POLL, secondPoll] });
        }
        if (url === "/api/polls/park-upgrade/sessions") {
          return jsonResponse({ session: makeSession() }, 201);
        }
        if (url === "/api/polls/transit-priority/sessions") {
          return jsonResponse(
            { session: makeSession({ pollId: "transit-priority" }) },
            201,
          );
        }
        if (url === "/api/polls/park-upgrade/results") {
          return parkResultsPromise;
        }
        if (url === "/api/polls/transit-priority/results") {
          return jsonResponse({
            results: {
              pollId: "transit-priority",
              method: "single",
              totalVotes: 2,
              counts: [
                {
                  optionId: "bus-lanes",
                  label: "Dedicated bus lanes",
                  count: 2,
                },
              ],
            },
          });
        }
        if (url === "/api/embed/token" && init?.method === "POST") {
          tokenCalls += 1;
          return jsonResponse({
            enabled: true,
            embedToken: `tok_fresh_${tokenCalls}`,
            appOrigin: "https://ll-lamb.com",
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            mode: "bridge",
          });
        }
        if (url.includes("/comments")) {
          return jsonResponse({
            pollId: "transit-priority",
            sort: "balanced",
            framing: "",
            comments: [],
          });
        }
        return jsonResponse({ error: "Not found" }, 404);
      }),
    );

    const user = userEvent.setup();
    render(<App />);

    // Expired cached token was discarded and refreshed to tok_fresh_1.
    await waitFor(() => expect(seenTokens).toEqual(["tok_fresh_1"]));

    // Switch immediately to transit-priority while park-upgrade results are still pending.
    await user.click(await screen.findByRole("button", { name: "Feed" }));
    await user.click(screen.getByRole("button", { name: "Polls" }));
    await user.click(
      screen.getByRole("button", { name: /Local Transit Priority/i }),
    );
    const strip = await screen.findByRole("region", {
      name: "Poll snapshot and reference",
    });
    expect(await within(strip).findByText("Dedicated bus lanes")).toBeTruthy();

    // Resolve stale park-upgrade results: must NOT overwrite transit-priority snapshot strip.
    resolveParkResults(
      jsonResponse({
        results: {
          pollId: "park-upgrade",
          method: "single",
          totalVotes: 5,
          counts: [
            {
              optionId: "lighting",
              label: "Stale Park Option",
              count: 5,
            },
          ],
        },
      }),
    );
    await waitFor(() =>
      expect(screen.queryByText("Stale Park Option")).toBeNull(),
    );
    expect(within(strip).getByText("Dedicated bus lanes")).toBeTruthy();

    // Emit an auth error from the embed: clears state/cache and fetches tok_fresh_2.
    for (const fn of handlers.error ?? []) {
      fn({ message: "Embed token expired (401)" });
    }
    await waitFor(() => expect(tokenCalls).toBe(2));
    await waitFor(() => expect(seenTokens).toContain("tok_fresh_2"));
  });
});
