import {
  act,
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Workspace as App } from "../src/App.js";
import { fetchEmbedToken } from "../src/api.js";
import type { PollResults, VotePair } from "../src/api.js";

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

const COMMENT_EMBED = {
  enabled: true,
  embedToken: "tok",
  appOrigin: "https://ll-lamb.com",
};

function installCommentProposal() {
  let propose: (() => unknown) | undefined;
  window.OnStep = {
    defineTool: (tool) => {
      if (tool.name === "propose_comment") {
        propose = () =>
          tool.handler({
            pollId: SAMPLE_POLL.id,
            content: "A draft comment",
          });
      }
      return tool;
    },
    embed: () => {
      const bridge = {
        setContext: () => bridge,
        defineAgent: () => bridge,
        on: () => bridge,
        openSession: () => bridge,
      };
      return bridge;
    },
  };
  return async () => {
    await waitFor(() => expect(propose).toBeDefined());
    act(() => {
      propose?.();
    });
  };
}

beforeEach(() => {
  // jsdom does not implement window scrolling.
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.localStorage.clear();
  delete window.OnStep;
  delete (Element.prototype as Partial<Element>).scrollIntoView;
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
    expect(
      await screen.findByRole("region", { name: SAMPLE_POLL.prompt }),
    ).toBeTruthy();
    await user.click(screen.getByRole("link", { name: "← All polls" }));
    expect(screen.getByLabelText("Search open polls")).toBeTruthy();
  });

  it.each([
    [true, "No active polls right now."],
    [
      false,
      "Could not reach the poll server. Check your connection and try again.",
    ],
  ] as const)(
    "retries a failed poll list GET once (server recovers: %s)",
    async (recovers, message) => {
      const fetchPollList = vi
        .fn()
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockImplementation(async () => {
          if (!recovers) throw new TypeError("Failed to fetch");
          return jsonResponse({ polls: [] });
        });
      vi.stubGlobal("fetch", (input: RequestInfo | URL) =>
        String(input) === "/api/polls"
          ? fetchPollList()
          : Promise.resolve(jsonResponse({ enabled: false })),
      );

      render(<App />);
      expect(await screen.findByText(message)).toBeTruthy();
      expect(fetchPollList).toHaveBeenCalledTimes(2);
    },
  );

  it("starts a new session on the first vote after the initial session request fails", async () => {
    const start = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(jsonResponse({ session: makeSession() }, 201));
    const ballot = [{ optionId: "lighting", value: 1 }];
    const save = vi.fn<(body: RequestInit["body"]) => Response>(() =>
      jsonResponse({
        session: makeSession({ state: "recorded", recordedBallot: ballot }),
        results: { pollId: SAMPLE_POLL.id, totalVotes: 1, counts: [] },
      }),
    );
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/comments?sort=balanced"))
          return jsonResponse({ comments: [] });
        if (url === "/api/polls") {
          return jsonResponse({
            polls: [{ ...SAMPLE_POLL, method: "approval" }],
          });
        }
        if (url.endsWith("/sessions")) return start();
        if (url.endsWith("/my-vote")) return jsonResponse({ ballot: null });
        if (url === "/api/sessions/sess-1/ballot") return save(init?.body);
        return jsonResponse({ error: "Not found" }, 404);
      },
    );

    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("alert");
    expect(start).toHaveBeenCalledTimes(1);
    const card = within(questionCard());
    await user.click(
      card.getByRole("checkbox", { name: /^Night trail lighting/ }),
    );
    await user.click(card.getByRole("button", { name: "Confirm" }));
    expect(
      await card.findByRole("button", { name: "Change my vote" }),
    ).toBeTruthy();
    expect(start).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({ pairs: ballot }),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(["first lookup", "retry"])(
    "loads the returning voter's approval ballot before enabling edits after a session failure (%s)",
    async (lookupAttempt) => {
      const saved = [
        { optionId: "lighting", value: 1 },
        { optionId: "dog-park", value: 1 },
      ];
      let resolveLookup!: (response: Response) => void;
      const pendingLookup = new Promise<Response>((resolve) => {
        resolveLookup = resolve;
      });
      const lookup = vi.fn(() => pendingLookup);
      if (lookupAttempt === "retry") {
        lookup.mockResolvedValueOnce(
          jsonResponse({ error: "Lookup unavailable" }, 503),
        );
      }
      const start = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ error: "Chat unavailable" }, 503))
        .mockResolvedValueOnce(jsonResponse({ session: makeSession() }, 201));
      const save = vi.fn<(body: RequestInit["body"]) => Response>(() =>
        jsonResponse({
          session: makeSession({
            state: "recorded",
            recordedBallot: [saved[0]],
          }),
          results: { pollId: SAMPLE_POLL.id, totalVotes: 1, counts: [] },
        }),
      );
      const fetchMock = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.endsWith("/comments?sort=balanced"))
            return jsonResponse({ comments: [] });
          if (url === "/api/polls")
            return jsonResponse({
              polls: [{ ...SAMPLE_POLL, method: "approval" }],
            });
          if (url.endsWith("/sessions")) return start();
          if (url.endsWith("/my-vote")) return lookup();
          if (url === "/api/sessions/sess-1/ballot") return save(init?.body);
          return jsonResponse({ error: "Not found" }, 404);
        },
      );
      vi.stubGlobal("fetch", fetchMock);

      const user = userEvent.setup();
      render(<App />);
      const card = within(
        await screen.findByRole("region", { name: SAMPLE_POLL.prompt }),
      );
      const lighting = card.getByRole("checkbox", {
        name: /^Night trail lighting/,
      });
      if (lookupAttempt === "retry") {
        const alert = await screen.findByRole("alert");
        expect(alert.textContent).toContain("Could not check your saved vote");
        expect(lighting).toHaveProperty("disabled", true);
        await user.click(within(alert).getByRole("button", { name: "Retry" }));
      }
      const expectedAttempts = lookupAttempt === "retry" ? 2 : 1;
      await waitFor(() =>
        expect(lookup).toHaveBeenCalledTimes(expectedAttempts),
      );
      expect(fetchMock.mock.calls.map(([url]) => url)).toContain(
        "/api/polls/park-upgrade/my-vote",
      );
      expect(lighting).toHaveProperty("disabled", true);
      await user.click(lighting);
      expect(card.getByRole("button", { name: "Confirm" })).toHaveProperty(
        "disabled",
        true,
      );
      expect(start).toHaveBeenCalledTimes(expectedAttempts);
      expect(save).not.toHaveBeenCalled();

      await act(async () => resolveLookup(jsonResponse({ ballot: saved })));
      await user.click(
        await card.findByRole("button", { name: "Change my vote" }),
      );
      expect(card.getAllByRole("checkbox", { checked: true })).toHaveLength(2);
      await user.click(
        card.getByRole("checkbox", { name: /^Fenced dog park/ }),
      );
      await user.click(card.getByRole("button", { name: "Confirm" }));
      expect(
        await card.findByRole("button", { name: "Change my vote" }),
      ).toBeTruthy();
      expect(start).toHaveBeenCalledTimes(2);
      expect(save).toHaveBeenCalledExactlyOnceWith(
        JSON.stringify({ pairs: [saved[0]] }),
      );
    },
  );

  it("reveals the vote, skips answered polls on Next, and edits a folded answer directly even if reopening its session fails", async () => {
    const next = { ...SAMPLE_POLL, id: "next", prompt: "Next question?" };
    const multi = { ...next, id: "answered", method: "approval" as const };
    const ballots: { pairs: VotePair[] }[] = [];
    let parkSessions = 0;
    let resolveRecovery!: (response: Response) => void;
    const pendingRecovery = new Promise<Response>((resolve) => {
      resolveRecovery = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/comments?sort=balanced"))
          return jsonResponse({ comments: [] });
        if (url === "/api/polls") {
          return jsonResponse({ polls: [SAMPLE_POLL, multi, next] });
        }
        if (url === "/api/polls/answered/my-vote") {
          const p = (optionId: string) => ({ optionId, value: 1 });
          return jsonResponse({ ballot: [p("lighting"), p("dog-park")] });
        }
        if (url === "/api/polls/park-upgrade/my-vote") {
          return jsonResponse({ ballot: ballots.at(-1)?.pairs ?? null });
        }
        if (url === "/api/polls/answered/results") {
          const c = [{ optionId: "lighting", label: "L", count: 3 }];
          return jsonResponse({ results: { totalVotes: 4, counts: c } });
        }
        if (url === "/api/polls/next/sessions") {
          return jsonResponse({
            session: makeSession({ pollId: "next", messages: [] }),
          });
        }
        if (
          url === "/api/polls/park-upgrade/sessions" &&
          init?.method === "POST"
        ) {
          parkSessions += 1;
          if (parkSessions === 2) throw new TypeError("Failed to fetch");
          if (parkSessions === 3) return pendingRecovery;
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
        if (url === "/api/polls/park-upgrade/cards") {
          return jsonResponse({
            pollId: "park-upgrade",
            articles: [
              {
                id: "park-plans",
                title: "Riverside Park plans",
                source: "Park board",
                readTime: "2 min read",
                summary: "A look at the park improvements.",
                body: "Work starts next year.",
              },
            ],
            reference: null,
            copy: {
              hello: "Hi",
              reveal: "You're with {share} of voters on {option}.",
              thanks: "Thanks for voting.",
              next: "Next?",
            },
          });
        }
        if (url === "/api/sessions/sess-1/ballot" && init?.method === "POST") {
          const ballot = JSON.parse(String(init.body)) as { pairs: VotePair[] };
          ballots.push(ballot);
          const optionId = ballot.pairs[0]?.optionId;
          const pickedPickleball = optionId === "pickleball";
          return jsonResponse({
            session: makeSession({
              state: "recorded",
              messages: [
                {
                  role: "assistant",
                  content: pickedPickleball
                    ? 'Vote recorded under "Pickleball courts".'
                    : 'Vote recorded under "Night trail lighting".',
                  createdAt: "2026-12-07T00:00:03Z",
                },
              ],
              recordedOptionId: optionId,
              recordedBallot: ballot.pairs,
            }),
            results: {
              pollId: "park-upgrade",
              totalVotes: 1,
              counts: [
                {
                  optionId: "pickleball",
                  label: "Pickleball courts",
                  count: pickedPickleball ? 1 : 0,
                },
                {
                  optionId: "lighting",
                  label: "Night trail lighting",
                  count: pickedPickleball ? 0 : 1,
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

    // The trending poll opens first. The welcome is inside Ask AI.
    await waitFor(questionCard);
    await user.click(screen.getByRole("button", { name: "Ask AI" }));
    const ai = screen.getByRole("dialog", { name: "Ask AI" });
    expect(
      await within(ai).findByText(/Welcome to Online Democracy Commons/i),
    ).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("region", { name: "Poll snapshot and reference" }),
    ).toBeNull();

    expect(
      (await screen.findAllByText(SAMPLE_POLL.prompt)).length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/tokens used/i)).toBeNull();
    const card = questionCard();

    // Adding an answer highlights it. Tapping the tile votes for it.
    await user.click(
      within(card).getByRole("button", { name: "+ Add an answer" }),
    );
    await user.type(within(card).getByLabelText("New answer"), "Pickleball");
    await user.type(within(card).getByLabelText("New answer"), " courts");
    await user.click(within(card).getByRole("button", { name: "Add" }));
    const added = await within(card).findByRole("button", {
      name: /Pickleball courts/,
    });
    expect(added.getAttribute("aria-pressed")).toBe("false");
    expect(
      within(card).getByText("Tap Pickleball courts to vote."),
    ).toBeTruthy();
    expect(ballots).toEqual([]);

    expect(within(card).queryByRole("button", { name: "Confirm" })).toBeNull();
    await user.click(added);
    expect(ballots).toEqual([
      { pairs: [{ optionId: "pickleball", value: 1 }] },
    ]);
    expect(
      await within(card).findByRole("region", { name: "Poll results" }),
    ).toBeTruthy();
    expect(
      within(card).getByText(
        "You're with 100% of voters on Pickleball courts.",
      ),
    ).toBeTruthy();
    expect(
      within(card).getByText("Pickleball courts · your pick"),
    ).toBeTruthy();
    expect(await screen.findByText("Riverside Park plans")).toBeTruthy();
    expect(document.activeElement).toBe(card);
    await user.click(
      within(card).getByRole("button", { name: "Change my vote" }),
    );
    const savedTile = within(card).getByRole("button", {
      name: /Pickleball courts/,
    });
    expect(document.activeElement).toBe(savedTile);
    await user.click(savedTile);
    expect(
      within(card).getByRole("region", { name: "Poll results" }),
    ).toBeTruthy();
    expect(ballots).toHaveLength(1);
    await user.click(
      await screen.findByRole("button", { name: /^Next poll · 3 of 3/ }),
    );
    const activeCard = screen.getByRole("region", { name: next.prompt });
    const folded = screen.getByRole("button", {
      name: /Riverside Park Upgrade.*You picked Pickleball courts · 100% agree.*Change$/,
    });
    expect(
      folded.compareDocumentPosition(activeCard) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(folded).getByText("Change")).toBeTruthy();
    const approval =
      /You picked Night trail lighting, Fenced dog park, Change$/;
    expect(screen.getByRole("button", { name: approval })).toBeTruthy();
    await user.click(folded);
    await screen.findByRole("alert");
    expect(parkSessions).toBe(2);
    const reopened = within(questionCard());
    expect(reopened.queryByRole("region", { name: "Poll results" })).toBeNull();
    await user.click(
      reopened.getByRole("button", { name: /^Night trail lighting/ }),
    );
    expect(parkSessions).toBe(3);
    expect(reopened.getByText("Saving your vote…")).toBeTruthy();
    const nextButton = screen.getByRole("button", {
      name: /^Next poll · 3 of 3/,
    });
    const foldedButton = screen.getByRole("button", { name: approval });
    const browseWhileSaving = screen.getByRole("link", { name: "← All polls" });
    expect(nextButton.matches(":disabled")).toBe(true);
    expect(foldedButton.matches(":disabled")).toBe(true);
    expect(browseWhileSaving.getAttribute("aria-disabled")).toBe("true");
    await user.click(nextButton);
    await user.click(foldedButton);
    await user.click(browseWhileSaving);
    expect(
      screen.getByRole("region", { name: SAMPLE_POLL.prompt }),
    ).toBeTruthy();
    expect(ballots).toHaveLength(1);
    await act(async () =>
      resolveRecovery(jsonResponse({ session: makeSession() }, 201)),
    );
    expect(
      await reopened.findByText("Night trail lighting · your pick"),
    ).toBeTruthy();
    expect(ballots).toHaveLength(2);
    expect(parkSessions).toBe(3);
    expect(ballots[1]).toEqual({ pairs: [{ optionId: "lighting", value: 1 }] });

    // ← All polls focuses the list heading; Back to poll returns focus.
    const browse = screen.getByRole("link", { name: "← All polls" });
    await user.click(browse);
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0 });
    const heading = screen.getByRole("heading", { name: "Poll Agent" });
    expect(document.activeElement).toBe(heading);
    expect(screen.getByRole("region", { name: "Open polls" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "← Back to poll" }));
    expect(screen.queryByRole("region", { name: "Open polls" })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("link", { name: "← All polls" }),
    );
    expect(questionCard()).toBeTruthy();
  });

  it("mounts LL-Lamb Embedded Chat Bridge without the old header controls when /api/embed/token is enabled", async () => {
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
        if (url.startsWith("/api/embed/token") && init?.method === "POST") {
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

    // Saved open state must not auto-open the modal drawer on narrow screens.
    window.sessionStorage.setItem("odc_poll_agent_ai_drawer_open_v1", "1");
    const user = userEvent.setup();
    render(<App />);

    const header = within(await screen.findByRole("banner"));
    expect(header.getByRole("link", { name: "← All polls" })).toBeTruthy();
    expect(header.queryByRole("button", { name: /Comments/ })).toBeNull();
    expect(screen.getByRole("heading", { name: /^Comments/ })).toBeTruthy();
    expect(document.querySelector(".drawer-edge-toggle")).toBeNull();
    const showNav = header.getByRole("button", { name: "Show navigation" });
    expect(
      showNav.querySelector(
        'svg[aria-hidden="true"][data-panel-icon="left"][data-panel-open="false"]',
      ),
    ).toBeTruthy();
    const askAi = header.getByRole("button", { name: "Ask AI" });
    expect(askAi.matches(".panel-toggle.ai-drawer-toggle")).toBe(true);
    expect(
      askAi.querySelector(
        'svg[aria-hidden="true"][data-panel-icon="right"][data-panel-open="false"]',
      ),
    ).toBeTruthy();
    expect(askAi.getAttribute("aria-expanded")).toBe("false");
    expect(askAi.getAttribute("aria-controls")).toBe("ai-drawer");
    expect(
      header.getByRole("img", { name: "0 of 1 polls answered" }),
    ).toBeTruthy();

    await user.click(askAi);
    expect(
      window.sessionStorage.getItem("odc_poll_agent_ai_drawer_open_v1"),
    ).toBe("1");
    expect(
      await screen.findByRole("region", { name: "LL-Lamb embedded poll chat" }),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Ask AI" }),
    );
  });

  it("reuses one persistent LL-Lamb iframe across poll switches and preloads each poll with the cached token", async () => {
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
            fn({
              scope_key: (target as { key: string }).key,
              has_messages: false,
            });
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
        if (url.startsWith("/api/embed/token") && init?.method === "POST") {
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

    // Auto-selects highest-vote poll (SAMPLE_POLL, 3 votes > secondPoll, 1 vote) and opens its first-visit session.
    await waitFor(() => expect(embedMock).toHaveBeenCalledTimes(1));
    expect(openSessions[0]).toEqual({ key: "welcome:park-upgrade" });
    expect(sentMessages).toEqual([expect.stringContaining(SAMPLE_POLL.title)]);

    // Opening and closing the AI drawer keeps the iframe mounted.
    const askAi = screen.getByRole("button", { name: "Ask AI" });
    await user.click(askAi);
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Ask AI" }));
    expect(embedMock).toHaveBeenCalledTimes(1);
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("link", { name: "← All polls" }));
    await user.click(
      screen.getByRole("button", { name: /Local Transit Priority/i }),
    );

    await waitFor(() => expect(openSessions.length).toBe(2));
    expect(openSessions[1]).toEqual({ key: "poll:transit-priority" });
    expect(embedMock).toHaveBeenCalledTimes(1);
    expect(tokenFetches).toBe(1);
    expect(sentMessages).toEqual([
      expect.stringContaining(SAMPLE_POLL.title),
      expect.stringContaining(secondPoll.title),
    ]);
  });

  it.each(["single", "approval"] as const)(
    "%s: the propose_vote bridge only pre-fills until the voter acts",
    async (method) => {
      const poll = {
        ...SAMPLE_POLL,
        id: "meeting-format",
        title: "Monthly Community Meetings",
        method,
      };
      const ballots: unknown[] = [];
      let tools: Array<{ name: string; handler?: (a: unknown) => unknown }> =
        [];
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
            return jsonResponse({ polls: [poll] });
          }
          if (
            url === "/api/polls/meeting-format/sessions" &&
            init?.method === "POST"
          ) {
            return jsonResponse({
              session: makeSession({ pollId: "meeting-format" }),
            });
          }
          if (url.startsWith("/api/embed/token") && init?.method === "POST") {
            return jsonResponse({
              enabled: true,
              embedToken: "tok_demo",
              appOrigin: "https://ll-lamb.com",
              mode: "bridge",
            });
          }
          if (
            url === "/api/sessions/sess-1/ballot" &&
            init?.method === "POST"
          ) {
            const ballot = JSON.parse(String(init.body)) as {
              pairs: VotePair[];
            };
            ballots.push(ballot);
            return jsonResponse({
              session: makeSession({
                pollId: "meeting-format",
                state: "recorded",
                recordedBallot: ballot.pairs,
              }),
              results: {
                pollId: "meeting-format",
                method,
                totalVotes: 1,
                counts: [
                  {
                    optionId: "lighting",
                    label: "Night trail lighting",
                    count: 1,
                  },
                  {
                    optionId: "dog-park",
                    label: "Fenced dog park",
                    count: method === "approval" ? 1 : 0,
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

      await waitFor(() => expect(tools.length).toBeGreaterThan(0));
      const askAi = screen.getByRole("button", { name: "Ask AI" });
      await user.click(askAi);
      const proposeVote = tools.find((t) => t.name === "propose_vote")!;
      const optionLabels = ["Night trail lighting"];
      await act(async () => {
        await proposeVote.handler!({ pollId: poll.id, optionLabels });
      });
      const card = questionCard();
      expect(document.activeElement).toBe(card);
      expect(askAi.getAttribute("aria-expanded")).toBe("false");
      const suggested = within(card).getByRole(
        method === "single" ? "button" : "checkbox",
        { name: /^Night trail lighting/ },
      );
      const state = method === "single" ? "aria-pressed" : "aria-checked";
      expect(suggested.getAttribute(state)).toBe(
        method === "single" ? "false" : "true",
      );
      expect(ballots).toEqual([]);
      const expected = [{ optionId: "lighting", value: 1 }];
      if (method === "single") {
        expect(
          within(card).getByText("Tap Night trail lighting to vote."),
        ).toBeTruthy();
        await user.click(suggested);
      } else {
        await user.click(
          within(card).getByRole("checkbox", { name: /^Fenced dog park/ }),
        );
        expect(ballots).toEqual([]);
        expected.push({ optionId: "dog-park", value: 1 });
        await user.click(within(card).getByRole("button", { name: "Confirm" }));
      }
      expect(ballots).toEqual([{ pairs: expected }]);
      expect(
        await screen.findByRole("region", { name: "Poll results" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Change my vote" }),
      ).toBeTruthy();

      if (method === "single") {
        await act(async () => {
          await proposeVote.handler!({ pollId: poll.id, optionLabels });
        });
        const question = within(card);
        const suggestionNote = /We filled this in from the chat/;
        expect(question.getByText(suggestionNote)).toBeTruthy();
        await user.click(
          question.getByRole("button", { name: /^Night trail lighting/ }),
        );
        expect(
          question.getByRole("region", { name: "Poll results" }),
        ).toBeTruthy();
        expect(ballots).toEqual([{ pairs: expected }]);
        await user.click(
          question.getByRole("button", { name: "Change my vote" }),
        );
        expect(question.queryByText(suggestionNote)).toBeNull();
      }
    },
  );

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
      await screen.findByRole("button", { name: /Fenced dog park/ }),
    );
    await user.click(
      screen.getByRole("button", { name: /Night trail lighting/ }),
    );
    await user.click(screen.getByRole("button", { name: "Confirm" }));

    const results = await screen.findByRole("region", {
      name: "Poll results",
    });
    expect(results.textContent).toContain("Winner so far: Fenced dog park");

    // Change my answer and fail the save: taps stay, the alert is inside the card.
    await user.click(screen.getByRole("button", { name: "Change my vote" }));
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    const card = questionCard();
    expect((await within(card).findByRole("alert")).textContent).toContain(
      "Your vote didn't save.",
    );
    expect(
      within(card).getByRole("button", {
        name: "Fenced dog park Your 1st choice",
      }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Confirm" })).toBeTruthy();
  });

  it("focuses an AI draft in the inline thread and keeps anonymous drafts after moderation errors", async () => {
    const proposeComment = installCommentProposal();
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
        if (url === "/api/embed/token") {
          return jsonResponse(COMMENT_EMBED);
        }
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
    const thread = within(
      await screen.findByRole("region", { name: "Comments" }),
    );
    expect(
      await thread.findByText("Solar LEDs help everyone after dusk."),
    ).toBeTruthy();
    expect(lastSort).toBe("balanced");
    expect(thread.getByRole("heading", { name: "Comments (1)" })).toBeTruthy();

    const input = thread.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Add your perspective",
    });
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    await user.click(screen.getByRole("button", { name: "Ask AI" }));
    expect(screen.getByRole("dialog", { name: "Ask AI" })).toBeTruthy();
    await proposeComment();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("A draft comment");
    expect(scrollIntoView).toHaveBeenCalledWith({
      behavior: "smooth",
      block: "center",
    });

    // Upvote comment via endorse endpoint.
    const upvoteBtn = screen.getByRole("button", {
      name: /Upvote comment by Maya R./i,
    });
    await user.click(upvoteBtn);
    await waitFor(() =>
      expect(upvoteBtn.getAttribute("aria-pressed")).toBe("true"),
    );
    expect(upvoteBtn.textContent).toContain("6");

    await user.clear(input);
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

    expect(thread.getByRole("heading", { name: "Comments (2)" })).toBeTruthy();
  });

  it.each(["typed", "suggested"])(
    "pre-fills a single pick after a %s question and waits for a tile tap",
    async (source) => {
      let saves = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url === "/api/polls")
            return jsonResponse({ polls: [SAMPLE_POLL] });
          if (url === "/api/polls/park-upgrade/sessions") {
            return jsonResponse({ session: makeSession() }, 201);
          }
          if (url === "/api/embed/token")
            return jsonResponse({ enabled: false });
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
                messages: [
                  { role: "assistant", content: "Lighting may help." },
                ],
                proposal: {
                  optionId: "lighting",
                  optionLabel: "Night trail lighting",
                  summary: "You prioritized evening safety.",
                },
              }),
            });
          }
          if (
            url === "/api/sessions/sess-1/ballot" &&
            init?.method === "POST"
          ) {
            saves += 1;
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
      await waitFor(questionCard);
      expect(screen.queryByRole("dialog")).toBeNull();
      const askAi = screen.getByRole("button", { name: "Ask AI" });
      await user.click(askAi);
      const ai = within(screen.getByRole("dialog", { name: "Ask AI" }));
      const composer = ai.getByLabelText("Ask anything about this poll");
      const scrolled: Element[] = [];
      Element.prototype.scrollIntoView = function (this: Element) {
        scrolled.push(this);
      };
      if (source === "suggested") {
        await user.click(
          ai.getByRole("button", { name: "What are neighbors saying?" }),
        );
      } else {
        await user.type(composer, "I want night trail lighting for safety");
        await user.click(ai.getByRole("button", { name: "Send" }));
      }

      // The card is pre-filled and focused before the voter taps a tile.
      await waitFor(() => expect(document.activeElement).toBe(questionCard()));
      const card = questionCard();
      expect(scrolled).toEqual([card]);
      expect(
        screen
          .getByRole("button", { name: "Ask AI" })
          .getAttribute("aria-expanded"),
      ).toBe("false");
      expect(ai.queryByText("What are neighbors saying?")).toBeNull();
      const tile = within(card).getByRole("button", {
        name: /^Night trail lighting/,
      });
      expect(tile.getAttribute("aria-pressed")).toBe("false");
      expect(
        within(card).getByText("Tap Night trail lighting to vote."),
      ).toBeTruthy();
      expect(saves).toBe(0);
      await user.click(tile);
      expect(
        await within(card).findByRole("region", { name: "Poll results" }),
      ).toBeTruthy();
      expect(saves).toBe(1);
      await user.click(screen.getByRole("button", { name: "Ask AI" }));
      const chip = ai.getByRole("button", {
        name: "What are neighbors saying?",
      });
      expect(chip).toHaveProperty("disabled", false);
    },
  );

  it("starts a new chat after a vote when a suggested question is tapped, and keeps the saved answer", async () => {
    const started: string[] = [];
    const sent: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/polls") return jsonResponse({ polls: [SAMPLE_POLL] });
        if (url === "/api/polls/park-upgrade/sessions") {
          const id = `sess-${started.length + 1}`;
          started.push(id);
          return jsonResponse({ session: makeSession({ id }) }, 201);
        }
        if (url === "/api/embed/token") return jsonResponse({ enabled: false });
        if (url === "/api/sessions/sess-1/ballot" && init?.method === "POST") {
          return jsonResponse({
            session: makeSession({
              state: "recorded",
              recordedOptionId: "lighting",
              recordedBallot: [{ optionId: "lighting", value: 1 }],
              messages: [
                { role: "assistant", content: "Your vote is recorded." },
              ],
            }),
            results: {
              pollId: "park-upgrade",
              method: "single",
              totalVotes: 4,
              counts: [
                {
                  optionId: "lighting",
                  label: "Night trail lighting",
                  count: 3,
                },
                { optionId: "dog-park", label: "Fenced dog park", count: 1 },
              ],
            },
          });
        }
        if (url === "/api/sessions/sess-2/messages") {
          sent.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
          if (sent.length === 1 || sent.length === 4) {
            return jsonResponse({ error: "Upstream is unavailable" }, 502);
          }
          return jsonResponse({
            session: makeSession({
              id: "sess-2",
              turnCount: 1,
              messages: [
                {
                  role: "user",
                  content: "What are neighbors saying?",
                  createdAt: "2026-12-07T00:00:01Z",
                },
                {
                  role: "assistant",
                  content:
                    sent.length === 2
                      ? "Most neighbors want brighter trails."
                      : "Some neighbors asked about cost.",
                  createdAt: "2026-12-07T00:00:02Z",
                },
              ],
            }),
          });
        }
        return jsonResponse({ error: "Not found" }, 404);
      }),
    );
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };

    const user = userEvent.setup();
    render(<App />);
    const card = questionCard;
    await user.click(
      await within(await waitFor(card)).findByRole("button", {
        name: /^Night trail lighting/,
      }),
    );
    expect(
      await within(card()).findByRole("region", { name: "Poll results" }),
    ).toBeTruthy();
    expect(started).toEqual(["sess-1"]);

    await user.click(screen.getByRole("button", { name: "Ask AI" }));
    expect(await screen.findByText("Your vote is recorded.")).toBeTruthy();
    const neighborsChip = () =>
      screen.getByRole("button", { name: "What are neighbors saying?" });
    await user.click(neighborsChip());
    const conversation = screen.getByRole("region", {
      name: "Poll conversation",
    });
    expect(document.activeElement).toBe(neighborsChip());
    const chipError = await within(conversation).findByRole("alert");
    expect(chipError.textContent).toBe("Couldn't send. Try again.");
    expect(scrolled.at(-1)).toBe(chipError);

    const beforeChip = scrolled.length;
    await user.click(neighborsChip());
    const reply = await within(conversation).findByText(
      "Most neighbors want brighter trails.",
    );
    expect(started).toEqual(["sess-1", "sess-2"]);
    expect(sent).toHaveLength(2);
    expect(scrolled.slice(beforeChip)).toEqual([reply.parentElement]);
    expect(document.activeElement).toBe(neighborsChip());
    const scrollCount = scrolled.length;
    const composer = screen.getByRole("textbox", {
      name: "Ask anything about this poll",
    });
    await user.type(composer, "What else did people say?");
    expect(
      screen.queryByRole("button", { name: "What are neighbors saying?" }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "Send" }));
    await within(conversation).findByText("Some neighbors asked about cost.");
    expect(scrolled).toHaveLength(scrollCount);

    await user.type(composer, "Any more details?");
    await user.click(screen.getByRole("button", { name: "Send" }));
    const error = await within(conversation).findByRole("alert");
    expect(error.textContent).toBe("Couldn't send. Try again.");
    expect(scrolled.slice(scrollCount)).toEqual([error]);
    expect(composer).toHaveProperty("value", "Any more details?");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(composer).toHaveProperty("value", ""));
    expect(sent.slice(3).map(({ body }) => body)).toEqual([
      { content: "Any more details?" },
      { content: "Any more details?" },
    ]);
    expect(scrolled.slice(scrollCount)).toEqual([error]);
    await user.keyboard("{Escape}");
    expect(
      within(card()).getByText("Night trail lighting · your pick"),
    ).toBeTruthy();
    expect(
      within(card()).getByRole("region", { name: "Poll results" }),
    ).toBeTruthy();
  });

  it("keeps keyboard focus and scrolls the alert once when the first chip send fails", async () => {
    let failSend!: (response: Response) => void;
    const pendingSend = new Promise<Response>((resolve) => {
      failSend = resolve;
    });
    const send = vi.fn(() => pendingSend);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        switch (String(input)) {
          case "/api/polls/park-upgrade/comments?sort=balanced":
            return jsonResponse({ comments: [] });
          case "/api/polls":
            return jsonResponse({ polls: [SAMPLE_POLL] });
          case "/api/embed/token":
            return jsonResponse({ enabled: false });
          case "/api/polls/park-upgrade/sessions":
            return jsonResponse({ session: makeSession() }, 201);
          case "/api/sessions/sess-1/messages":
            return send();
          default:
            return jsonResponse({}, 404);
        }
      }),
    );
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };

    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Ask AI" }));
    const aiDrawer = screen.getByRole("dialog", { name: "Ask AI" });
    expect(within(aiDrawer).queryByText(/token|cost|\$/i)).toBeNull();
    const chip = await screen.findByRole("button", {
      name: "What are the trade-offs?",
    });
    const composer = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Ask anything about this poll",
    });
    await waitFor(() => expect(composer.disabled).toBe(false));
    act(() => chip.focus());
    await user.keyboard("{Enter}");
    expect(send).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(chip);
    // Enter still targets the chip while the first send is pending.
    await user.keyboard("{Enter}");
    expect(send).toHaveBeenCalledTimes(1);
    expect(scrolled).toEqual([]);

    await act(async () => {
      failSend(jsonResponse({ error: "Upstream is unavailable" }, 502));
    });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("Couldn't send. Try again.");
    expect(scrolled).toEqual([alert]);
    expect(composer.value).toBe("What are the trade-offs?");
    expect(document.activeElement).toBe(chip);
  });

  it("disables the composer at the turn limit and re-enables it for New chat", async () => {
    const start = vi
      .fn()
      .mockReturnValueOnce(makeSession({ maxTurns: 1 }))
      .mockReturnValueOnce(makeSession({ id: "sess-2" }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        switch (String(input)) {
          case "/api/polls":
            return jsonResponse({ polls: [SAMPLE_POLL] });
          case "/api/embed/token":
            return jsonResponse({ enabled: false });
          case "/api/polls/park-upgrade/sessions":
            return jsonResponse({ session: start() }, 201);
          case "/api/sessions/sess-1/messages":
            return jsonResponse({
              session: makeSession({ maxTurns: 1, turnCount: 1 }),
            });
          default:
            return jsonResponse({}, 404);
        }
      }),
    );

    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Ask AI" }));
    const composer = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Ask anything about this poll",
    });
    await waitFor(() => expect(composer.disabled).toBe(false));
    await user.type(composer, "What do neighbors think?");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(composer.placeholder).toBe(
        "Message limit reached. Vote on the card, or start a new chat.",
      ),
    );
    expect(composer.disabled).toBe(true);

    await user.click(screen.getByRole("button", { name: "New chat" }));
    await waitFor(() => expect(composer.disabled).toBe(false));
    expect(composer.placeholder).toBe("Ask anything about this poll");
    expect(
      await within(
        screen.getByRole("region", { name: "Poll conversation" }),
      ).findByText("Ask a question about this poll, or pick one below."),
    ).toBeTruthy();
    await user.type(composer, "A new question");
    expect(composer.value).toBe("A new question");
  });

  it("shows a newly added option in results when the voter keeps their saved answer", async () => {
    const saved = [{ optionId: "lighting", value: 1 }];
    const option = {
      optionId: "pickleball",
      label: "Pickleball courts",
      summary: "",
      rank: 3,
    };
    const counts = SAMPLE_POLL.themes.map(({ optionId, label }) => ({
      optionId,
      label,
      count: optionId === "lighting" ? 3 : 0,
    }));
    let added = false;
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      switch (String(input)) {
        case "/api/polls":
          return jsonResponse({ polls: [SAMPLE_POLL] });
        case "/api/embed/token":
          return jsonResponse({ enabled: false });
        case "/api/polls/park-upgrade/sessions":
          return jsonResponse(
            { session: makeSession({ recordedBallot: saved }) },
            201,
          );
        case "/api/polls/park-upgrade/options":
          added = true;
          return jsonResponse(
            { option, created: true, themes: [...SAMPLE_POLL.themes, option] },
            201,
          );
        case "/api/polls/park-upgrade/results":
          return jsonResponse({
            results: {
              pollId: SAMPLE_POLL.id,
              totalVotes: 3,
              counts: added ? [...counts, { ...option, count: 0 }] : counts,
            },
          });
        default:
          return jsonResponse({}, 404);
      }
    });
    vi.stubGlobal("fetch", fetcher);

    const user = userEvent.setup();
    render(<App />);
    const card = within(await waitFor(questionCard));
    await card.findByText("Night trail lighting · your pick");
    await user.click(card.getByRole("button", { name: "Change my vote" }));
    await user.click(card.getByRole("button", { name: "+ Add an answer" }));
    await user.type(card.getByLabelText("New answer"), option.label);
    await user.click(card.getByRole("button", { name: "Add" }));
    await card.findByText("Tap Pickleball courts to vote.");
    await user.click(
      card.getByRole("button", {
        name: /^Night trail lighting/,
        pressed: true,
      }),
    );

    const results = within(
      await card.findByRole("region", { name: "Poll results" }),
    );
    expect(await results.findByText(option.label)).toBeTruthy();
    expect(results.getByText("Night trail lighting · your pick")).toBeTruthy();
    expect(
      fetcher.mock.calls.some(([url]) => String(url).endsWith("/ballot")),
    ).toBe(false);
  });

  it("keeps an unsaved pick in edit mode when a chip starts a new session and my-vote refetches", async () => {
    const poll = { ...SAMPLE_POLL, method: "approval" as const };
    let sessions = 0;
    let refetches = 0;
    const saved = [{ optionId: "lighting", value: 1 }];
    let resolveRefetch: (response: Response) => void = () => {};
    const pendingRefetch = new Promise<Response>((resolve) => {
      resolveRefetch = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/polls") return jsonResponse({ polls: [poll] });
        if (url === "/api/embed/token") return jsonResponse({ enabled: false });
        if (url === "/api/polls/park-upgrade/sessions") {
          const s =
            ++sessions === 1
              ? { id: "sess-1", state: "recorded", recordedBallot: saved }
              : { id: "sess-2" };
          return jsonResponse({ session: makeSession(s) }, 201);
        }
        if (url === "/api/polls/park-upgrade/my-vote") {
          if (++refetches > 1) return pendingRefetch;
          return jsonResponse({ pollId: "park-upgrade", ballot: [...saved] });
        }
        if (url === "/api/sessions/sess-2/messages") {
          const msg = { role: "assistant", content: "Lighting helps." };
          return jsonResponse({
            session: makeSession({
              id: "sess-2",
              turnCount: 1,
              messages: [msg],
            }),
          });
        }
        return jsonResponse({ error: "Not found" }, 404);
      }),
    );

    const user = userEvent.setup();
    render(<App />);
    const card = await waitFor(questionCard);
    const pick = (name: RegExp) => within(card).getByRole("checkbox", { name });
    await user.click(
      await within(card).findByRole("button", { name: "Change my vote" }),
    );
    await user.click(pick(/^Fenced dog park/));
    await user.click(screen.getByRole("button", { name: "Ask AI" }));
    await user.click(
      screen.getByRole("button", { name: "What are neighbors saying?" }),
    );
    await screen.findByText("Lighting helps.");
    await waitFor(() => expect(refetches).toBeGreaterThanOrEqual(2));
    await user.keyboard("{Escape}");
    expect(pick(/^Fenced dog park/).getAttribute("aria-checked")).toBe("true");
    await act(async () => {
      resolveRefetch(
        jsonResponse({ pollId: "park-upgrade", ballot: [...saved] }),
      );
    });
    expect(within(card).getByRole("button", { name: "Confirm" })).toBeTruthy();
    expect(pick(/^Fenced dog park/).getAttribute("aria-checked")).toBe("true");
  });

  it("blocks Next poll, Home, and quick jumps until the ballot request finishes", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const secondPoll = {
      ...SAMPLE_POLL,
      id: "transit-priority",
      title: "Local Transit Priority",
      prompt: "Which transit upgrade should come first?",
    };
    const parkSession = makeSession();
    const transitSession = makeSession({
      id: "sess-2",
      pollId: secondPoll.id,
    });
    const savedVote = (session: typeof parkSession, optionId: string) =>
      jsonResponse({
        session: {
          ...session,
          state: "recorded",
          recordedBallot: [{ optionId, value: 1 }],
        },
        results: { pollId: session.pollId, totalVotes: 1, counts: [] },
      });
    let resolveParkSave!: (res: Response) => void;
    const pendingParkSave = new Promise<Response>((resolve) => {
      resolveParkSave = resolve;
    });
    let resolveTransitSession!: (res: Response) => void;
    const pendingTransitSession = new Promise<Response>((resolve) => {
      resolveTransitSession = resolve;
    });
    let parkSaves = 0;
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/polls") {
          return jsonResponse({ polls: [SAMPLE_POLL, secondPoll] });
        }
        if (url === "/api/embed/token") return jsonResponse({ enabled: false });
        if (url === "/api/polls/park-upgrade/sessions") {
          return jsonResponse({ session: parkSession }, 201);
        }
        if (url === "/api/polls/transit-priority/sessions") {
          return pendingTransitSession;
        }
        if (url === "/api/sessions/sess-1/ballot" && init?.method === "POST") {
          parkSaves += 1;
          return parkSaves === 1
            ? savedVote(parkSession, "lighting")
            : pendingParkSave;
        }
        if (url === "/api/sessions/sess-2/ballot" && init?.method === "POST") {
          return savedVote(transitSession, "lighting");
        }
        return jsonResponse({ error: "Not found" }, 404);
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<App />);
    const parkCard = within(
      await screen.findByRole("region", { name: SAMPLE_POLL.prompt }),
    );
    const parkOption = parkCard.getByRole("button", {
      name: /^Night trail lighting/,
    });
    await waitFor(() =>
      expect(parkOption.hasAttribute("disabled")).toBe(false),
    );
    await user.click(parkOption);
    await user.click(
      await parkCard.findByRole("button", { name: "Change my vote" }),
    );
    const dogPark = parkCard.getByRole("button", { name: /^Fenced dog park/ });
    await user.click(dogPark);
    expect(parkSaves).toBe(2);

    await user.click(screen.getByRole("button", { name: /Next poll/ }));
    await user.click(screen.getByRole("link", { name: "← All polls" }));
    const nav = within(
      screen.getByRole("navigation", { name: "Primary navigation" }),
    );
    for (const name of ["Home", "Current poll", secondPoll.title]) {
      const item = nav.getByRole("button", { name });
      expect(item).toHaveProperty("disabled", true);
      await user.click(item);
    }
    expect(screen.queryByRole("region", { name: "Open polls" })).toBeNull();
    expect(
      fetchMock.mock.calls.some(
        ([url]) => url === "/api/polls/transit-priority/sessions",
      ),
    ).toBe(false);
    expect(parkCard.getByText("Saving your vote…")).toBeTruthy();
    expect(
      screen.getByRole("region", { name: SAMPLE_POLL.prompt }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("region", { name: secondPoll.prompt }),
    ).toBeNull();
    await act(async () => {
      resolveParkSave(savedVote(parkSession, "dog-park"));
    });
    expect(
      await parkCard.findByRole("button", { name: "Change my vote" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Next poll/ }));
    const transitCard = within(
      screen.getByRole("region", { name: secondPoll.prompt }),
    );
    expect(
      transitCard.queryByRole("button", { name: "Change my vote" }),
    ).toBeNull();
    const transitOption = transitCard.getByRole("button", {
      name: /^Night trail lighting/,
    });
    expect(transitOption).toHaveProperty("disabled", true);
    expect(transitOption.getAttribute("aria-pressed")).toBe("false");

    await act(async () => {
      resolveTransitSession(jsonResponse({ session: transitSession }, 201));
    });
    expect(transitCard.queryByText("Saving your vote…")).toBeNull();
    expect(
      transitCard.queryByRole("region", { name: "Poll results" }),
    ).toBeNull();
    expect(
      transitCard.queryByRole("button", { name: "Change my vote" }),
    ).toBeNull();

    await user.click(transitOption);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/sessions/sess-2/ballot",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ pairs: [{ optionId: "lighting", value: 1 }] }),
      }),
    );
    expect(parkSaves).toBe(2);
  });

  it("loads the selected Home poll and ignores stale comments from the previous poll", async () => {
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
        if (url === "/api/embed/token") {
          return jsonResponse(COMMENT_EMBED);
        }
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
    await user.click(await screen.findByRole("link", { name: "← All polls" }));
    await user.click(
      screen.getByRole("button", { name: /Local Transit Priority/i }),
    );
    const main = within(screen.getByRole("main"));
    const poll = main.getByRole("region", { name: secondPoll.prompt });
    const thread = main.getByRole("region", { name: "Comments" });
    expect(
      poll.compareDocumentPosition(thread) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      await within(thread).findByText("Bus signal priority helps commuters."),
    ).toBeTruthy();

    await act(async () =>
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
      ),
    );
    expect(
      screen.queryByText("Stale park comment should not appear."),
    ).toBeNull();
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
    // The latest context provider the page gave the embed; its liveResults is
    // where results reach the AI now that the strip above the chat is gone.
    let contextProvider: (() => { liveResults: PollResults | null }) | null =
      null;
    const liveResults = () => contextProvider?.().liveResults ?? null;
    window.OnStep = {
      defineTool: (def) => def,
      embed: vi.fn(({ token }: { token: string }) => {
        seenTokens.push(token);
        const ctrl = {
          setContext: vi.fn((provider: typeof contextProvider) => {
            contextProvider = provider;
            return ctrl;
          }),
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
        // Q-003: the embed sees results only after this voter has voted.
        if (url === "/api/polls/transit-priority/my-vote") {
          return jsonResponse({
            ballot: [{ optionId: "bus-lanes", value: 1 }],
          });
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
        if (url.startsWith("/api/embed/token") && init?.method === "POST") {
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
    await user.click(await screen.findByRole("link", { name: "← All polls" }));
    await user.click(
      screen.getByRole("button", { name: /Local Transit Priority/i }),
    );
    expect(
      await screen.findByRole("region", { name: secondPoll.prompt }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(liveResults()).toMatchObject({
        pollId: "transit-priority",
        totalVotes: 2,
      }),
    );

    // Resolve stale park-upgrade results: they must not show for transit-priority.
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
    // Let the stale response settle, then check the transit results survived.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      screen.getByRole("region", { name: secondPoll.prompt }),
    ).toBeTruthy();
    expect(liveResults()).toMatchObject({
      pollId: "transit-priority",
      counts: [{ label: "Dedicated bus lanes", count: 2 }],
    });
    expect(screen.queryByText("Stale Park Option")).toBeNull();

    // Emit an auth error from the embed: clears state/cache and fetches tok_fresh_2.
    for (const fn of handlers.error ?? []) {
      fn({ message: "Embed token expired (401)" });
    }
    await waitFor(() => expect(tokenCalls).toBe(2));
    await waitFor(() => expect(seenTokens).toContain("tok_fresh_2"));
  });

  it("pre-fills new answers from propose_new_option and a chat proposal, keeps option order, and saves nothing", async () => {
    let enableEmbed = true;
    let onError: (error: unknown) => void = () => {};
    let tools: Array<{ name: string; handler?: (a: unknown) => unknown }> = [];
    let context: () => Record<string, unknown> = () => ({});
    window.OnStep = {
      defineTool: (def) => def,
      embed: vi.fn(() => {
        const ctrl = {
          setContext: vi.fn((read: typeof context) => {
            context = read;
            return ctrl;
          }),
          defineAgent: vi.fn((def: { tools: typeof tools }) => {
            tools = def.tools;
            return ctrl;
          }),
          on: vi.fn((event: string, handler: (error: unknown) => void) => {
            if (event === "error") onError = handler;
            return ctrl;
          }),
          openSession: vi.fn(() => ctrl),
          sendMessage: vi.fn(() => ctrl),
          destroy: vi.fn(),
        };
        return ctrl;
      }) as unknown as NonNullable<typeof window.OnStep>["embed"],
    };
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push(`${init?.method ?? "GET"} ${url}`);
        if (url === "/api/polls") return jsonResponse({ polls: [SAMPLE_POLL] });
        if (url === "/api/polls/park-upgrade/sessions") {
          return jsonResponse({ session: makeSession() }, 201);
        }
        if (url.startsWith("/api/embed/token")) {
          return jsonResponse({
            enabled: enableEmbed,
            embedToken: "tok_demo",
            appOrigin: "https://ll-lamb.com",
            mode: "bridge",
          });
        }
        if (url === "/api/polls/park-upgrade/options") {
          const { label } = JSON.parse(String(init?.body)) as {
            label: string;
          };
          const option = { optionId: label, label, summary: "", rank: 3 };
          // Server order is by votes; the card must keep the poll's order.
          return jsonResponse(
            {
              option,
              created: true,
              themes: [option, ...[...SAMPLE_POLL.themes].reverse()],
            },
            201,
          );
        }
        if (url === "/api/sessions/sess-1/messages") {
          return jsonResponse({
            session: makeSession({
              state: "confirming",
              proposal: {
                optionId: "__new__",
                optionLabel: "Splash pad",
                summary: "Cool off in summer.",
                isNewOption: true,
              },
            }),
          });
        }
        return jsonResponse({ error: "Not found" }, 404);
      }),
    );

    const user = userEvent.setup();
    render(<App />);
    await waitFor(() => expect(tools.length).toBeGreaterThan(0));
    const use = async (name: string, args: object) => {
      let result: unknown;
      await act(async () => {
        result = await tools.find((t) => t.name === name)!.handler!({
          pollId: SAMPLE_POLL.id,
          ...args,
        });
      });
      return result;
    };
    const latest = () => context().latestSuggestion;
    const posted = () => calls.filter((c) => c.startsWith("POST /api/polls"));
    const before = posted().length;
    expect(latest()).toBeNull();
    expect(
      await use("propose_new_option", { label: "night trail LIGHTING" }),
    ).toMatchObject({ ok: false });

    // Nothing is added for everyone until the voter taps Add.
    await use("propose_new_option", { label: "Climbing wall" });
    const card = questionCard();
    const addRow = () =>
      within(card).getByRole("form", { name: "Add an answer" });
    expect(document.activeElement).toBe(addRow());
    expect(latest()).toEqual({ kind: "answer", outcome: "waiting" });
    await user.click(
      within(card).getByRole("button", {
        name: "Dismiss the suggested answer",
      }),
    );
    expect(within(card).queryByLabelText("New answer")).toBeNull();
    expect(document.activeElement).toBe(card);
    expect(latest()).toEqual({ kind: "answer", outcome: "dismissed" });
    await use("propose_new_option", { label: "Pickleball courts" });
    expect(posted()).toHaveLength(before);
    await user.click(within(card).getByRole("button", { name: "Add" }));
    expect(posted()).toHaveLength(before + 1);
    await waitFor(() =>
      expect(latest()).toEqual({ kind: "answer", outcome: "saved" }),
    );

    await use("propose_vote", { optionId: "dog-park" });
    expect(latest()).toEqual({ kind: "vote", outcome: "waiting" });
    await user.click(
      within(card).getByRole("button", { name: "Dismiss the suggested vote" }),
    );
    // The card goes back to highlighting the answer the voter just added.
    expect(card.querySelector(".pc-pending")?.textContent).toBe(
      "Pickleball courts",
    );
    expect(latest()).toEqual({ kind: "vote", outcome: "dismissed" });

    await use("propose_comment", { content: "More lamps please" });
    const comment = screen.getByLabelText<HTMLTextAreaElement>(
      "Add your perspective",
    );
    expect(comment.value).toBe("More lamps please");
    await user.click(
      screen.getByRole("button", { name: "Dismiss the suggested comment" }),
    );
    expect(comment.value).toBe("");
    expect(latest()).toEqual({ kind: "comment", outcome: "dismissed" });
    const answers = within(card).getByRole("group", {
      name: SAMPLE_POLL.prompt,
    });
    const tiles = within(answers).getAllByRole("button");
    expect(tiles.map((r) => r.firstChild?.textContent)).toEqual([
      "Night trail lighting",
      "Fenced dog park",
      "Pickleball courts",
    ]);
    expect(tiles[2]!.getAttribute("aria-pressed")).toBe("false");

    // Built-in chat proposes a brand-new answer: the add row is filled in.
    enableEmbed = false;
    act(() => onError({ message: "Token expired" }));
    await user.click(screen.getByRole("button", { name: "Ask AI" }));
    await user.type(
      screen.getByLabelText("Ask anything about this poll"),
      "A splash pad",
    );
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(document.activeElement).toBe(addRow()));
    expect(
      (within(card).getByLabelText("New answer") as HTMLInputElement).value,
    ).toBe("Splash pad");
    await user.click(within(card).getByRole("button", { name: "Add" }));
    expect(
      (
        await within(card).findByRole("button", { name: /^Splash pad/ })
      ).getAttribute("aria-pressed"),
    ).toBe("false");
    expect(calls.some((c) => c.includes("/ballot"))).toBe(false);
  });

  it("shows a returning voter's saved answer from my-vote and leaves score taps alone on a one-option chat suggestion", async () => {
    const scorePoll = {
      ...SAMPLE_POLL,
      method: "score" as const,
      methodParams: { minScore: 1, maxScore: 5 },
    };
    const myVote = [{ optionId: "lighting", value: 4 }];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/polls") return jsonResponse({ polls: [scorePoll] });
        if (url === "/api/polls/park-upgrade/sessions") {
          return jsonResponse({ session: makeSession() }, 201);
        }
        if (url === "/api/polls/park-upgrade/my-vote") {
          return jsonResponse({ pollId: "park-upgrade", ballot: myVote });
        }
        if (url === "/api/polls/park-upgrade/results") {
          return jsonResponse({
            results: {
              pollId: "park-upgrade",
              method: "score",
              totalVotes: 1,
              counts: [
                {
                  optionId: "lighting",
                  label: "Night trail lighting",
                  count: 1,
                  average: 4,
                },
                { optionId: "dog-park", label: "Fenced dog park", count: 0 },
              ],
            },
          });
        }
        if (url === "/api/sessions/sess-1/messages") {
          return jsonResponse({
            session: makeSession({
              state: "confirming",
              proposal: {
                optionId: "dog-park",
                optionLabel: "Fenced dog park",
                summary: "",
              },
            }),
          });
        }
        return jsonResponse({ error: "Not found" }, 404);
      }),
    );

    const user = userEvent.setup();
    render(<App />);
    const results = await screen.findByRole("region", {
      name: "Poll results",
    });
    expect(results.textContent).toContain("4.0 / 5");
    expect(results.textContent).toContain("No ratings yet");
    expect(results.textContent).not.toContain("0.0 / 5");
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Change my vote" }));
    const lighting = screen.getByRole("radiogroup", {
      name: "Rate Night trail lighting",
    });
    expect(
      within(lighting)
        .getByRole("radio", { name: "4 out of 5" })
        .getAttribute("aria-checked"),
    ).toBe("true");

    // A one-option chat suggestion cannot answer a score poll: taps and focus stay.
    await user.click(screen.getByRole("button", { name: "Ask AI" }));
    const composer = screen.getByLabelText("Ask anything about this poll");
    await user.type(composer, "dogs");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.queryByText("Thinking…")).toBeNull());
    await user.keyboard("{Escape}");
    expect(document.activeElement).not.toBe(questionCard());
    expect(
      within(lighting)
        .getByRole("radio", { name: "4 out of 5" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("docks Ask AI on desktop (>=1100px), switches modes across breakpoint without remounting embed, and leaves inline comments available on desktop", async () => {
    let onMediaChange: ((e: MediaQueryListEvent) => void) | undefined;
    vi.stubGlobal(
      "matchMedia",
      vi.fn((q: string) => ({
        matches: q.includes("min-width: 1100px"),
        media: q,
        addEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => {
          if (q.includes("min-width: 1100px")) onMediaChange = fn;
        },
        removeEventListener: vi.fn(),
      })),
    );
    const embedMock = vi.fn(({ el }: { el: HTMLElement }) => {
      el.append(document.createElement("iframe"));
      const c = {
        setContext: () => c,
        defineAgent: () => c,
        on: () => c,
        openSession: () => c,
        destroy: vi.fn(),
      };
      return c;
    });
    window.OnStep = { defineTool: (d) => d, embed: embedMock };
    let resolveToken!: (response: Response) => void;
    const token = new Promise<Response>((resolve) => {
      resolveToken = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/polls") return jsonResponse({ polls: [SAMPLE_POLL] });
        if (url.endsWith("/sessions"))
          return jsonResponse({ session: makeSession() }, 201);
        if (url === "/api/embed/token") return token;
        if (url.includes("/comments"))
          return jsonResponse({ pollId: "park-upgrade", comments: [] });
        return jsonResponse({ error: "Not found" }, 404);
      }),
    );
    const user = userEvent.setup();
    const { unmount } = render(<App />);
    await screen.findByRole("button", { name: "Minimize AI drawer" });
    expect(screen.queryByRole("button", { name: "Ask AI" })).toBeNull();
    expect(questionCard()).toBeTruthy();
    const aiPanel = document.getElementById("ai-drawer")!;
    expect(within(aiPanel).getByText(SAMPLE_POLL.prompt)).toBeTruthy();
    expect(within(aiPanel).getByRole("status").textContent).toBe(
      "Connecting AI assistant…",
    );
    expect(aiPanel.querySelector(".builtin-chat-card")).toBeNull();
    expect(document.activeElement).toBe(document.body);
    expect(aiPanel.getAttribute("role")).toBeNull();
    await act(async () => resolveToken(jsonResponse(COMMENT_EMBED)));
    expect(
      within(aiPanel).getByRole("region", {
        name: "LL-Lamb embedded poll chat",
      }),
    ).toBeTruthy();
    expect(aiPanel.querySelector(".ai-context-bar")?.textContent).toBe(
      `Topic: ${SAMPLE_POLL.title}`,
    );
    expect(
      aiPanel.querySelector(
        '.drawer-title svg.drawer-title-icon[aria-hidden="true"]',
      ),
    ).toBeTruthy();
    expect(embedMock).toHaveBeenCalledTimes(1);

    // Flip docked -> modal with focus outside: focus lands in drawer, embed does not remount.
    const commentInput = screen.getByRole("textbox", {
      name: "Add your perspective",
    });
    commentInput.focus();
    act(() => onMediaChange?.({ matches: false } as MediaQueryListEvent));
    expect(aiPanel.getAttribute("role")).toBe("dialog");
    expect(aiPanel.getAttribute("aria-modal")).toBe("true");
    expect(aiPanel.contains(document.activeElement)).toBe(true);
    expect(embedMock).toHaveBeenCalledTimes(1);

    // Flip modal -> docked with focus inside: focus stays in drawer, embed does not remount.
    const aiClose = within(aiPanel).getByRole("button", { name: "Close" });
    aiClose.focus();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(aiPanel.querySelector("iframe"));
    aiClose.focus();
    act(() => onMediaChange?.({ matches: true } as MediaQueryListEvent));
    expect(aiPanel.getAttribute("role")).toBeNull();
    expect(aiPanel.getAttribute("aria-modal")).toBeNull();
    expect(document.activeElement).toBe(aiClose);
    expect(embedMock).toHaveBeenCalledTimes(1);

    await user.click(commentInput);
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(commentInput);
    expect(aiPanel.closest(".is-docked.is-open")).toBeTruthy();

    aiClose.focus();
    await user.click(
      within(aiPanel).getByRole("button", { name: "Minimize AI drawer" }),
    );
    const headerToggle = within(screen.getByRole("banner")).getByRole(
      "button",
      { name: "Ask AI" },
    );
    expect(headerToggle.getAttribute("aria-expanded")).toBe("false");
    expect(
      headerToggle.querySelector(
        'svg[aria-hidden="true"][data-panel-icon="right"][data-panel-open="false"]',
      ),
    ).toBeTruthy();
    expect(document.activeElement).toBe(headerToggle);
    expect(
      window.sessionStorage.getItem("odc_poll_agent_ai_drawer_open_v1"),
    ).toBe("0");
    unmount();
    render(<App />);
    const remounted = await screen.findByRole("button", { name: "Ask AI" });
    expect(remounted.getAttribute("aria-expanded")).toBe("false");
    await user.click(remounted);
    expect(document.activeElement).toBe(document.getElementById("ai-drawer"));
  });

  it("navigates between Home and polls from the mobile drawer and restores focus on Escape", async () => {
    const secondPoll = {
      ...SAMPLE_POLL,
      id: "transit",
      title: "Local Transit Priority",
      prompt: "Which transit upgrade should come first?",
    };
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/polls")
        return jsonResponse({ polls: [SAMPLE_POLL, secondPoll] });
      if (url.endsWith("/sessions")) {
        const pollId = url.split("/")[3];
        return jsonResponse({ session: makeSession({ pollId }) }, 201);
      }
      if (url === "/api/embed/token") return jsonResponse({ enabled: false });
      return jsonResponse({ error: "Not found" }, 404);
    });
    window.sessionStorage.setItem("odc_poll_agent_left_nav_open_v1", "1");
    const user = userEvent.setup();
    render(<App />);
    const menu = await screen.findByRole("button", { name: "Show navigation" });
    expect(screen.queryByRole("navigation")).toBeNull();
    menu.focus();
    await user.keyboard("{Enter}");
    const dialog = screen.getByRole("dialog", { name: "Navigation" });
    expect(document.activeElement).toBe(dialog);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(menu);

    const openNav = async () => {
      await user.click(screen.getByRole("button", { name: "Show navigation" }));
      return within(
        screen.getByRole("navigation", { name: "Primary navigation" }),
      );
    };
    const pollNav = await openNav();
    expect(
      pollNav
        .getByRole("button", { name: "Current poll" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(
      pollNav
        .getByRole("button", { name: SAMPLE_POLL.title })
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(
      pollNav
        .getByRole("button", { name: secondPoll.title })
        .hasAttribute("aria-current"),
    ).toBe(false);
    await user.click(pollNav.getByRole("button", { name: "Home" }));
    expect(screen.getByRole("region", { name: "Open polls" })).toBeTruthy();
    const homeMenu = screen.getByRole("button", { name: "Show navigation" });
    expect(homeMenu.closest("header")?.querySelector("h1")?.textContent).toBe(
      "Poll Agent",
    );
    await user.click(homeMenu);
    await user.click(screen.getByRole("button", { name: "Close navigation" }));
    expect(document.activeElement).toBe(homeMenu);
    const homeNav = await openNav();
    expect(
      homeNav
        .getByRole("button", { name: "Home" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(
      homeNav
        .getByRole("button", { name: SAMPLE_POLL.title })
        .hasAttribute("aria-current"),
    ).toBe(false);
    await user.click(homeNav.getByRole("button", { name: "Current poll" }));
    expect(questionCard()).toBeTruthy();
    const quickNav = await openNav();
    await user.click(quickNav.getByRole("button", { name: secondPoll.title }));
    expect(
      screen.getByRole("region", { name: secondPoll.prompt }),
    ).toBeTruthy();
    expect(screen.queryByRole("navigation")).toBeNull();
    const secondPollNav = await openNav();
    expect(
      secondPollNav
        .getByRole("button", { name: secondPoll.title })
        .getAttribute("aria-current"),
    ).toBe("true");
  });

  it("loads inline comments beside the docked AI drawer on wide desktops", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches:
        query === "(min-width: 1100px)" || query === "(min-width: 1280px)",
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/polls") return jsonResponse({ polls: [SAMPLE_POLL] });
        if (url.endsWith("/sessions"))
          return jsonResponse({ session: makeSession() }, 201);
        if (url === "/api/embed/token") return jsonResponse({ enabled: false });
        if (url.includes("/comments")) {
          return jsonResponse({
            comments: [
              {
                id: "c-1",
                pollId: SAMPLE_POLL.id,
                authorLabel: "Maya R.",
                anonymous: false,
                content: "Add lights along the river path.",
                endorsements: 0,
                createdAt: "2026-12-10T01:00:00Z",
              },
            ],
          });
        }
        return jsonResponse({ error: "Not found" }, 404);
      }),
    );
    const user = userEvent.setup();
    const { unmount } = render(<App />);
    const comment = await screen.findByText("Add lights along the river path.");
    const mainElement = screen.getByRole("main");
    expect(mainElement.contains(comment)).toBe(true);
    const main = within(mainElement);
    expect(main.getByRole("heading", { name: "Comments (1)" })).toBeTruthy();
    expect(document.getElementById("community-feed-drawer")).toBeNull();
    expect(document.querySelector(".drawer-edge-left")).toBeNull();
    const aiDrawer = document.getElementById("ai-drawer")!;
    const rail = document.getElementById("left-nav")!;
    const railHeading = within(rail).getByRole("heading", {
      name: "Navigation",
    });
    const railHeader = railHeading.parentElement!;
    expect(aiDrawer.parentElement?.parentElement).toBe(
      rail.parentElement?.parentElement,
    );
    expect(aiDrawer.closest(".is-docked.is-open")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Show navigation" }),
    ).toBeNull();
    const hideNav = within(railHeader).getByRole("button", {
      name: "Hide navigation",
    });
    expect(
      hideNav.querySelector(
        'svg[aria-hidden="true"][data-panel-icon="left"][data-panel-open="true"]',
      ),
    ).toBeTruthy();
    expect(
      hideNav.compareDocumentPosition(railHeading) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    screen.getByRole("link", { name: "← All polls" }).focus();
    await user.tab();
    expect(document.activeElement).toBe(hideNav);
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Show navigation" }),
    );
    unmount();
    render(<App />);
    await user.click(
      await screen.findByRole("button", { name: "Show navigation" }),
    );
    expect(
      screen.getByRole("navigation", { name: "Primary navigation" }),
    ).toBeTruthy();
    expect(document.activeElement).toBe(document.getElementById("left-nav"));
    await user.click(screen.getByRole("link", { name: "← All polls" }));
    expect(
      screen.queryByRole("button", { name: "Show navigation" }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "Hide navigation" }));
    const homeMenu = screen.getByRole("button", { name: "Show navigation" });
    expect(homeMenu.closest(".home-header")).toBeTruthy();
    expect(document.activeElement).toBe(homeMenu);
  });

  it("requests a fresh token and remounts a stalled iframe on Retry", async () => {
    const destroy = vi.fn();
    const embed = vi.fn(() => {
      const bridge = {
        setContext: () => bridge,
        defineAgent: () => bridge,
        on: () => bridge,
        openSession: () => bridge,
        destroy,
      };
      return bridge;
    });
    window.OnStep = { defineTool: (tool) => tool, embed };
    const tokenUrls: string[] = [];
    let resolveToken!: (response: Response) => void;
    const initialToken = new Promise<Response>((resolve) => {
      resolveToken = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/polls") return jsonResponse({ polls: [SAMPLE_POLL] });
        if (url.endsWith("/sessions"))
          return jsonResponse({ session: makeSession() }, 201);
        if (url.startsWith("/api/embed/token")) {
          tokenUrls.push(url);
          return url.endsWith("?refresh=1")
            ? jsonResponse(COMMENT_EMBED)
            : initialToken;
        }
        return jsonResponse({ error: "Not found" }, 404);
      }),
    );

    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Ask AI" }));
    const drawer = screen.getByRole("dialog", { name: "Ask AI" });
    vi.useFakeTimers();
    await act(async () => resolveToken(jsonResponse(COMMENT_EMBED)));
    expect(embed).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(8000));
    const alert = within(drawer).getByRole("alert");
    expect(within(drawer).getByText(SAMPLE_POLL.prompt)).toBeTruthy();

    await act(async () => {
      fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    });
    expect(tokenUrls).toEqual([
      "/api/embed/token",
      "/api/embed/token?refresh=1",
    ]);
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(embed).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(drawer);
    expect(within(drawer).getByText("Opening poll chat…")).toBeTruthy();
  });

  it("caps automatic onAuthError retries at 2 with ?refresh=1, shows manual Retry while keeping poll card usable, and resets after ready", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((q: string) => ({
        matches: q.includes("min-width: 1100px"),
        media: q,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    const tokenUrls: string[] = [];
    const submittedBallots: Array<{ pairs: VotePair[] }> = [];
    let tokenSeq = 0;
    const latestHandlers: {
      ready?: () => void;
      error?: (err: unknown) => void;
    } = {};
    const embedMock = vi.fn(() => {
      const ctrl = {
        setContext: () => ctrl,
        defineAgent: () => ctrl,
        setAppearance: () => ctrl,
        on: (ev: string, fn: (...args: unknown[]) => void) => {
          if (ev === "ready") latestHandlers.ready = () => fn();
          if (ev === "error") latestHandlers.error = (e) => fn(e);
          return ctrl;
        },
        openSession: () => ctrl,
        destroy: vi.fn(),
      };
      return ctrl;
    });
    window.OnStep = { defineTool: (d) => d, embed: embedMock };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/polls") return jsonResponse({ polls: [SAMPLE_POLL] });
        if (url.endsWith("/sessions") && init?.method === "POST") {
          return jsonResponse({ session: makeSession() }, 201);
        }
        if (url === "/api/sessions/sess-1/ballot" && init?.method === "POST") {
          const ballot = JSON.parse(String(init.body)) as { pairs: VotePair[] };
          submittedBallots.push(ballot);
          return jsonResponse({
            session: makeSession({
              state: "recorded",
              recordedOptionId: ballot.pairs[0]?.optionId ?? null,
              recordedBallot: ballot.pairs,
            }),
            results: {
              totalVotes: 4,
              counts: [
                {
                  optionId: "lighting",
                  label: "Night trail lighting",
                  count: 3,
                  share: 0.75,
                },
                {
                  optionId: "dog-park",
                  label: "Fenced dog park",
                  count: 1,
                  share: 0.25,
                },
              ],
            },
          });
        }
        if (url.startsWith("/api/embed/token") && init?.method === "POST") {
          tokenUrls.push(url);
          tokenSeq += 1;
          return jsonResponse({
            enabled: true,
            embedToken: `tok_retry_${tokenSeq}`,
            appOrigin: "https://ll-lamb.com",
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            mode: "bridge",
          });
        }
        return jsonResponse({ error: "Not found" }, 404);
      }),
    );

    const user = userEvent.setup();
    render(<App />);
    const aiPanel = document.getElementById("ai-drawer")
      ? document.getElementById("ai-drawer")!
      : (await screen.findByRole("button", { name: "Minimize AI drawer" })) &&
        document.getElementById("ai-drawer")!;
    await within(aiPanel).findByRole("region", {
      name: "LL-Lamb embedded poll chat",
    });
    expect(tokenUrls).toEqual(["/api/embed/token"]);

    // Duplicate onAuthError and late ready callbacks from the same iframe before teardown consume only 1 retry slot and do not reset the retry budget.
    const staleError = latestHandlers.error;
    const staleReady = latestHandlers.ready;
    await act(async () => {
      staleError?.({ message: "401 unauthorized token" });
      staleError?.({ message: "401 unauthorized token" });
      staleReady?.();
    });
    await within(aiPanel).findByRole("region", {
      name: "LL-Lamb embedded poll chat",
    });
    // Late ready/error from the old SDK instance after the replacement renders are attributed to the old token and ignored.
    await act(async () => {
      staleReady?.();
      staleError?.({ message: "401 unauthorized token" });
    });
    expect(tokenUrls).toEqual([
      "/api/embed/token",
      "/api/embed/token?refresh=1",
    ]);
    expect(within(aiPanel).queryByRole("alert")).toBeNull();

    // Automatic retry #2 -> calls ?refresh=1.
    await act(async () => {
      latestHandlers.error?.({ message: "token expired" });
    });
    await within(aiPanel).findByRole("region", {
      name: "LL-Lamb embedded poll chat",
    });
    expect(tokenUrls).toEqual([
      "/api/embed/token",
      "/api/embed/token?refresh=1",
      "/api/embed/token?refresh=1",
    ]);

    // 3rd auth error hits the retry cap: stops auto-retrying, shows error notice + Retry.
    await act(async () => {
      latestHandlers.error?.({ message: "401 unauthorized" });
    });
    const alert = await within(aiPanel).findByRole("alert");
    expect(alert.textContent).toContain(
      "Could not reconnect to the AI assistant.",
    );
    expect(tokenUrls).toHaveLength(3);

    // Q-021: While the terminal embed retry alert is visible, native voting on the poll card still succeeds.
    const card = questionCard();
    await user.click(
      within(card).getByRole("button", { name: /Night trail lighting/i }),
    );
    await waitFor(() => {
      expect(submittedBallots).toEqual([
        { pairs: [{ optionId: "lighting", value: 1 }] },
      ]);
    });
    expect(within(aiPanel).getByRole("alert").textContent).toContain(
      "Could not reconnect to the AI assistant.",
    );

    // Reset check (a): Keyboard-activating manual Retry keeps focus inside #ai-drawer and resets the retry budget even before ready fires.
    const retryBtn = within(alert).getByRole("button", { name: "Retry" });
    act(() => retryBtn.focus());
    await user.keyboard("{Enter}");
    expect(aiPanel.contains(document.activeElement)).toBe(true);
    await within(aiPanel).findByRole("region", {
      name: "LL-Lamb embedded poll chat",
    });
    expect(tokenUrls).toHaveLength(4);
    expect(tokenUrls[3]).toBe("/api/embed/token?refresh=1");

    // Two fresh automatic retries succeed without ready firing first.
    await act(async () => {
      latestHandlers.error?.({ message: "401 unauthorized" });
    });
    await within(aiPanel).findByRole("region", {
      name: "LL-Lamb embedded poll chat",
    });
    await act(async () => {
      latestHandlers.error?.({ message: "token expired" });
    });
    await within(aiPanel).findByRole("region", {
      name: "LL-Lamb embedded poll chat",
    });
    expect(tokenUrls).toHaveLength(6);

    // 3rd auth error hits the cap again.
    await act(async () => {
      latestHandlers.error?.({ message: "401 unauthorized" });
    });
    const alert2 = await within(aiPanel).findByRole("alert");
    expect(alert2.textContent).toContain(
      "Could not reconnect to the AI assistant.",
    );
    expect(tokenUrls).toHaveLength(6);

    // Reset check (b): ready firing after an automatic retry resets the budget so 2 more automatic retries are allowed.
    await user.click(within(alert2).getByRole("button", { name: "Retry" }));
    await within(aiPanel).findByRole("region", {
      name: "LL-Lamb embedded poll chat",
    });
    expect(tokenUrls).toHaveLength(7);

    // Consume 1 automatic retry, then report ready to reset the budget back to 0.
    await act(async () => {
      latestHandlers.error?.({ message: "token expired" });
    });
    await within(aiPanel).findByRole("region", {
      name: "LL-Lamb embedded poll chat",
    });
    expect(tokenUrls).toHaveLength(8);

    await act(async () => {
      latestHandlers.ready?.();
    });

    // Two more automatic retries must now be allowed before hitting the cap.
    await act(async () => {
      latestHandlers.error?.({ message: "token expired" });
    });
    await within(aiPanel).findByRole("region", {
      name: "LL-Lamb embedded poll chat",
    });
    await act(async () => {
      latestHandlers.error?.({ message: "401 unauthorized" });
    });
    await within(aiPanel).findByRole("region", {
      name: "LL-Lamb embedded poll chat",
    });
    expect(tokenUrls).toHaveLength(10);
    expect(tokenUrls[8]).toBe("/api/embed/token?refresh=1");
    expect(tokenUrls[9]).toBe("/api/embed/token?refresh=1");

    await act(async () => {
      latestHandlers.error?.({ message: "401 unauthorized" });
    });
    expect((await within(aiPanel).findByRole("alert")).textContent).toContain(
      "Could not reconnect to the AI assistant.",
    );
    expect(tokenUrls).toHaveLength(10);
  });

  it("falls back once to /api/embed/token on 403 only", async () => {
    const urls: string[] = [];
    let code = 403;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const u = String(input);
      urls.push(u);
      return u.includes("refresh=1")
        ? jsonResponse({ error: "rejected" }, code)
        : jsonResponse({ enabled: true, embedToken: "tok_ok" });
    });
    expect((await fetchEmbedToken({ refresh: true })).embedToken).toBe(
      "tok_ok",
    );
    expect(urls).toEqual(["/api/embed/token?refresh=1", "/api/embed/token"]);
    for (const status of [429, 502]) {
      code = status;
      await expect(fetchEmbedToken({ refresh: true })).rejects.toThrow();
    }
    expect(urls).toHaveLength(4);
  });
});
