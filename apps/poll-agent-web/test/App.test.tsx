import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
  themes: [
    {
      optionId: "lighting",
      label: "Night trail lighting",
      summary: "Solar LED lamps along the walking loop.",
    },
    {
      optionId: "dog-park",
      label: "Fenced dog park",
      summary: "Off-leash enclosure for pets.",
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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Poll Agent Web UI", () => {
  it("renders loading state while polls fetch is pending, then empty state with Refresh action", async () => {
    let resolvePolls: (value: Response) => void = () => {};
    const pendingPolls = new Promise<Response>((resolve) => {
      resolvePolls = resolve;
    });

    const fetchMock = vi.fn(() => pendingPolls);
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);
    expect(screen.getByText("Loading polls…")).toBeTruthy();
    expect(screen.getByRole("main").getAttribute("aria-busy")).toBe("true");

    resolvePolls(jsonResponse({ polls: [] }));
    expect(await screen.findByText("No active polls right now.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
  });

  it("shows error banner with Retry and recovers when Retry succeeds", async () => {
    let attempt = 0;
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/polls") {
          attempt += 1;
          if (attempt === 1)
            return jsonResponse({ error: "Backend offline" }, 503);
          return jsonResponse({ polls: [SAMPLE_POLL] });
        }
        if (
          url === "/api/polls/park-upgrade/sessions" &&
          init?.method === "POST"
        ) {
          return jsonResponse({ session: makeSession() }, 201);
        }
        return jsonResponse({ error: "Not found" }, 404);
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(
        "Backend offline",
      );
    });

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(SAMPLE_POLL.prompt)).toBeTruthy();
  });

  it("supports keyboard Shift+Enter/Enter, Edit/Clarify revise, confirm card, and inline results without cost UI", async () => {
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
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
          url === "/api/sessions/sess-1/messages" &&
          init?.method === "POST"
        ) {
          return jsonResponse({
            session: makeSession({
              state: "confirming",
              turnCount: 1,
              messages: [
                {
                  role: "assistant",
                  content: SAMPLE_POLL.prompt,
                  createdAt: "2026-12-07T00:00:00Z",
                },
                {
                  role: "user",
                  content: "Trail lights\nfor night walks",
                  createdAt: "2026-12-07T00:00:01Z",
                },
                {
                  role: "assistant",
                  content: 'Sounds like "Night trail lighting".',
                  createdAt: "2026-12-07T00:00:02Z",
                },
              ],
              proposal: {
                optionId: "lighting",
                optionLabel: "Night trail lighting",
                summary: "Matched your response to Night trail lighting.",
              },
            }),
          });
        }
        if (url === "/api/sessions/sess-1/confirm" && init?.method === "POST") {
          const body = JSON.parse(String(init.body ?? "{}")) as {
            action?: string;
          };
          if (body.action === "revise") {
            return jsonResponse({
              session: makeSession({
                state: "conversing",
                turnCount: 1,
                messages: [
                  {
                    role: "assistant",
                    content: "Tell me what I missed.",
                    createdAt: "2026-12-07T00:00:02Z",
                  },
                ],
              }),
              results: null,
            });
          }
          return jsonResponse({
            session: makeSession({
              state: "recorded",
              turnCount: 2,
              messages: [
                {
                  role: "assistant",
                  content: 'Vote recorded under "Night trail lighting".',
                  createdAt: "2026-12-07T00:00:03Z",
                },
              ],
              recordedOptionId: "lighting",
            }),
            results: {
              pollId: "park-upgrade",
              totalVotes: 1,
              counts: [
                {
                  optionId: "lighting",
                  label: "Night trail lighting",
                  count: 1,
                },
                { optionId: "dog-park", label: "Fenced dog park", count: 0 },
              ],
            },
          });
        }
        return jsonResponse({ error: "Not found" }, 404);
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText(SAMPLE_POLL.prompt)).toBeTruthy();
    expect(screen.getByText("Emerging themes")).toBeTruthy();
    expect(screen.queryByText(/token|cost|\$/i)).toBeNull();

    const input = screen.getByLabelText("Share your view in your own words");
    // Shift+Enter inserts a newline without sending; Enter submits.
    await user.type(
      input,
      "Trail lights{Shift>}{Enter}{/Shift}for night walks{Enter}",
    );

    expect(
      await screen.findByRole("region", {
        name: "Confirm your categorized vote",
      }),
    ).toBeTruthy();

    // Test Edit / Clarify path.
    await user.click(screen.getByRole("button", { name: "Edit / Clarify" }));
    expect(await screen.findByText("Tell me what I missed.")).toBeTruthy();

    // Send again via Enter and confirm vote.
    await user.type(input, "Definitely night trail lighting.{Enter}");
    expect(
      await screen.findByRole("region", {
        name: "Confirm your categorized vote",
      }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Confirm vote" }));

    expect(
      await screen.findByRole("region", { name: "Live poll results" }),
    ).toBeTruthy();
    expect(screen.getByText("1 (100%)")).toBeTruthy();
  });
});
