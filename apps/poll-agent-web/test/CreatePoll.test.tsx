import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

const SEEDED = {
  id: "park",
  title: "Park Upgrade",
  prompt: "Which park improvements should we fund first?",
  method: "single" as const,
  optionCount: 3,
  totalVotes: 2,
  themes: [
    { optionId: "trees", label: "Shade trees", summary: "", rank: 1 },
    { optionId: "other", label: "Other / Unsure", summary: "", rank: 2 },
  ],
};

const DRAFT = {
  title: "Library Sunday hours",
  prompt: "Should the library open on Sunday?",
  method: "single" as const,
  labels: ["Yes", "No"],
};

type CreateHandler = (url: string, body: Record<string, unknown>) => Response;

function setupApp(authStatus = 200, signedIn = true, onCreate?: CreateHandler) {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  const polls = [SEEDED];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/me")
      return Response.json({ signedIn }, { status: authStatus });
    if (url === "/api/polls" && (!init?.method || init.method === "GET"))
      return Response.json({ polls });
    if (
      url.startsWith("/api/poll-drafts") ||
      (url === "/api/polls" && init?.method === "POST")
    ) {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      if (onCreate) return onCreate(url, body);
      if (url === "/api/poll-drafts/session")
        return Response.json({ proof: "p1" });
      if (url === "/api/poll-drafts") return Response.json({ draft: DRAFT });
      polls.push({ ...SEEDED, id: "new-1", title: DRAFT.title, totalVotes: 0 });
      return Response.json({ id: "new-1" });
    }
    if (url.endsWith("/sessions")) {
      return Response.json({
        session: {
          pollId: "park",
          id: "s1",
          messages: [],
          state: "conversing",
        },
      });
    }
    if (url.includes("/comments")) return Response.json({ comments: [] });
    return Response.json({ enabled: false, ballot: null });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<App />);
  return fetchMock;
}

async function openIdea(
  user: ReturnType<typeof userEvent.setup>,
  text: string,
) {
  await user.click(
    (await screen.findAllByRole("button", { name: "Create a poll" }))[0]!,
  );
  const box = await screen.findByLabelText(
    "What do you want neighbors to decide?",
  );
  await user.type(box, text);
  return box;
}

describe("Q-047 CreatePoll integration", () => {
  it("shows Create a poll only for signed-in Pulse members", async () => {
    setupApp(404, false);
    await screen.findAllByText("Park Upgrade");
    expect(screen.queryByRole("button", { name: "Create a poll" })).toBeNull();
    cleanup();
    setupApp(200, false);
    await screen.findByText("Sign in with Pulse");
    expect(screen.queryByRole("button", { name: "Create a poll" })).toBeNull();
    cleanup();
    setupApp(200, true);
    expect(
      await screen.findAllByRole("button", { name: "Create a poll" }),
    ).not.toHaveLength(0);
  });

  it("handles session Retry, disclosures, preview without API calls, confirmation, and publish", async () => {
    const user = userEvent.setup();
    let tries = 0;
    const fetchMock = setupApp(200, true, (url) => {
      if (url === "/api/poll-drafts/session") {
        return ++tries === 1
          ? Response.json({ error: "boom" }, { status: 500 })
          : Response.json({ proof: "p1" });
      }
      if (url === "/api/poll-drafts") return Response.json({ draft: DRAFT });
      return Response.json({ id: "new-1" });
    });
    await user.click(
      (await screen.findAllByRole("button", { name: "Create a poll" }))[0]!,
    );
    expect(await screen.findByText("Could not open poll creator")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await user.type(
      await screen.findByLabelText("What do you want neighbors to decide?"),
      DRAFT.prompt,
    );
    expect(
      screen.getByText(/idea text is sent to the AI assistant/i),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Draft poll" }));
    expect(
      await screen.findByText(
        /screens your final title, question, and choices/i,
      ),
    ).toBeTruthy();
    const before = fetchMock.mock.calls.length;
    await user.selectOptions(screen.getByLabelText("Voting format"), "ranked");
    await user.click(screen.getByRole("button", { name: "Move No up" }));
    expect(fetchMock.mock.calls.length).toBe(before);
    const pub = screen.getByRole("button", {
      name: "Publish poll",
    }) as HTMLButtonElement;
    expect(pub.disabled).toBe(true);
    await user.click(
      screen.getByLabelText(
        "I’ve reviewed this poll and want to publish it now",
      ),
    );
    expect(pub.disabled).toBe(false);
    await user.click(pub);
    await waitFor(() => expect(location.search).toBe("?poll=new-1"));
    expect(JSON.stringify(localStorage)).not.toContain("Library");
    expect(JSON.stringify(sessionStorage)).not.toContain("Library");
  });

  it("blocks exact duplicates, clarifies similar matches, and discards cleanly on Cancel", async () => {
    const user = userEvent.setup();
    const distinct: unknown[] = [];
    const fetchMock = setupApp(200, true, (url, body) => {
      if (url === "/api/poll-drafts/session")
        return Response.json({ proof: "p1" });
      if (url === "/api/poll-drafts") {
        distinct.push(body.distinctFrom);
        if (String(body.idea).includes("exact"))
          return Response.json(
            {
              error: "duplicate",
              match: { id: "park", prompt: SEEDED.prompt },
            },
            { status: 409 },
          );
        if (!body.distinctFrom)
          return Response.json(
            { error: "similar", match: { id: "park", prompt: SEEDED.prompt } },
            { status: 409 },
          );
        return Response.json({
          draft: { ...DRAFT, prompt: String(body.idea) },
        });
      }
      return Response.json({ id: "p-2" });
    });
    const box = await openIdea(user, "exact park improvements question");
    await user.click(screen.getByRole("button", { name: "Draft poll" }));
    expect(
      await screen.findByText(/already asks this exact question/i),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /different/i })).toBeNull();
    await user.clear(box);
    await user.type(box, "Which north park improvements should we fund?");
    await user.click(screen.getByRole("button", { name: "Draft poll" }));
    await user.click(
      await screen.findByRole("button", { name: /My question is different/i }),
    );
    expect(
      await screen.findByRole("heading", { name: "Review and try your poll" }),
    ).toBeTruthy();
    expect(distinct).toEqual([undefined, undefined, "park"]);
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(
      screen.queryByRole("heading", { name: "Review and try your poll" }),
    ).toBeNull();
    expect(
      fetchMock.mock.calls.some(
        ([u, i]) => u === "/api/polls" && (i as RequestInit)?.method === "POST",
      ),
    ).toBe(false);
  });

  it("reuses requestId across publish retries and mints a fresh requestId when edited", async () => {
    const user = userEvent.setup();
    const ids: string[] = [];
    let n = 0;
    setupApp(200, true, (url, body) => {
      if (url === "/api/poll-drafts/session")
        return Response.json({ proof: "p1" });
      if (url === "/api/poll-drafts") return Response.json({ draft: DRAFT });
      ids.push(String(body.requestId));
      if (++n === 1)
        return Response.json(
          { error: "screening_unavailable" },
          { status: 503 },
        );
      if (n === 2)
        return Response.json({ error: "poll_rejected" }, { status: 422 });
      return Response.json({ id: "ok-1" });
    });
    await openIdea(user, DRAFT.prompt);
    await user.click(screen.getByRole("button", { name: "Draft poll" }));
    await user.click(
      await screen.findByLabelText(
        "I’ve reviewed this poll and want to publish it now",
      ),
    );
    await user.click(screen.getByRole("button", { name: "Publish poll" }));
    expect(
      await screen.findByText(/Safety screening is unavailable/i),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Publish poll" }));
    expect(
      await screen.findByText(/did not pass safety screening/i),
    ).toBeTruthy();
    expect(ids[0]).toBe(ids[1]);
    await user.type(screen.getByLabelText("Title"), " downtown");
    const box = screen.getByLabelText(
      "I’ve reviewed this poll and want to publish it now",
    ) as HTMLInputElement;
    expect(box.checked).toBe(false);
    await user.click(box);
    await user.click(screen.getByRole("button", { name: "Publish poll" }));
    await waitFor(() => expect(ids).toHaveLength(3));
    expect(ids[2]).not.toBe(ids[1]);
  });

  it("clears draft immediately when focus recheck sees a different sign-in proof", async () => {
    const user = userEvent.setup();
    let calls = 0;
    setupApp(200, true, (url) =>
      url === "/api/poll-drafts/session"
        ? Response.json({ proof: ++calls === 1 ? "acct-a" : "acct-b" })
        : Response.json({ draft: { ...DRAFT, title: "Private draft" } }),
    );
    await openIdea(user, "Should we add weekend market stalls?");
    await user.click(screen.getByRole("button", { name: "Draft poll" }));
    expect(await screen.findByDisplayValue("Private draft")).toBeTruthy();
    act(() => window.dispatchEvent(new Event("focus")));
    expect(
      await screen.findByText("Your sign-in changed. Your draft was cleared."),
    ).toBeTruthy();
    expect(screen.queryByDisplayValue("Private draft")).toBeNull();
  });
});
