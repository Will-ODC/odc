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
  themes: [{ optionId: "trees", label: "Shade trees", summary: "", rank: 1 }],
};
const DRAFT = {
  title: "Library Sunday hours",
  prompt: "Should the library open on Sunday?",
  method: "single" as const,
  labels: ["Yes", "No"],
};
const CONFIRM = "I’ve reviewed this poll and want to publish it now";
const j = (d: unknown, status = 200) => Response.json(d, { status });
type Handler = (url: string, body: Record<string, unknown>) => Response;
type User = ReturnType<typeof userEvent.setup>;

function setupApp(authStatus = 200, signedIn = true, onCreate?: Handler) {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  const polls = [SEEDED];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/me") return j({ signedIn }, authStatus);
    if (url === "/api/polls" && (!init?.method || init.method === "GET"))
      return j({ polls });
    if (
      url.startsWith("/api/poll-drafts") ||
      (url === "/api/polls" && init?.method === "POST")
    ) {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      if (onCreate) return onCreate(url, body);
      if (url === "/api/poll-drafts/session") return j({ proof: "p1" });
      if (url === "/api/poll-drafts") return j({ draft: DRAFT });
      polls.push({ ...SEEDED, id: "new-1", title: DRAFT.title, totalVotes: 0 });
      return j({ id: "new-1" });
    }
    if (url.endsWith("/sessions")) {
      const s = { pollId: "park", id: "s1", messages: [], state: "conversing" };
      return j({ session: s });
    }
    if (url.includes("/comments")) return j({ comments: [] });
    return j({ enabled: false, ballot: null });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<App />);
  return fetchMock;
}

const btn = (name: string | RegExp) => screen.getByRole("button", { name });
const fBtn = (name: string | RegExp) => screen.findByRole("button", { name });
const lbl = (name: string) => screen.getByLabelText(name);
const postPolls = (m: ReturnType<typeof vi.fn>) =>
  m.mock.calls.filter(
    ([u, i]) => u === "/api/polls" && (i as RequestInit)?.method === "POST",
  );
const openCreator = async (user: User) =>
  user.click(
    (await screen.findAllByRole("button", { name: "Create a poll" }))[0]!,
  );
async function openIdea(user: User, text: string) {
  await openCreator(user);
  const box = await screen.findByLabelText(/neighbors to decide/i);
  await user.type(box, text);
  return box;
}
async function draftAndConfirm(user: User, text = DRAFT.prompt) {
  await openIdea(user, text);
  await user.click(btn("Draft poll"));
  await user.click(await screen.findByLabelText(CONFIRM));
}

describe("Q-047 CreatePoll integration", () => {
  it("leaves the create screen from Home in the navigation", async () => {
    setupApp(200, true);
    const user = userEvent.setup();
    await openCreator(user);
    await screen.findByLabelText(/neighbors to decide/i);
    await user.click(btn("Home"));
    expect(screen.queryByLabelText(/neighbors to decide/i)).toBeNull();
  });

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

  it("handles Retry, disclosures, preview, keyboard confirm/publish, and client validation", async () => {
    const user = userEvent.setup();
    let tries = 0;
    const fetchMock = setupApp(200, true, (url) =>
      url === "/api/poll-drafts/session"
        ? ++tries === 1
          ? j({ error: "boom" }, 500)
          : j({ proof: "p1" })
        : url === "/api/poll-drafts"
          ? j({ draft: DRAFT })
          : j({ id: "new-1" }),
    );
    await openCreator(user);
    expect(await screen.findByText("Could not open poll creator")).toBeTruthy();
    await user.click(btn("Retry"));
    const ideaBox = await screen.findByLabelText(/neighbors to decide/i);
    await user.type(ideaBox, DRAFT.prompt);
    expect(screen.getByText(/sent to the AI assistant/i)).toBeTruthy();
    await user.click(btn("Draft poll"));
    expect(await screen.findByText(/screens your final title/i)).toBeTruthy();
    const c2 = lbl("Choice 2");
    await user.clear(c2);
    await user.type(c2, "Other");
    const confirmBox = lbl(CONFIRM);
    confirmBox.focus();
    await user.keyboard(" ");
    btn("Publish poll").focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByText(/Leave out Other \/ Unsure/i)).toBeTruthy();
    expect(postPolls(fetchMock)).toHaveLength(0);
    await user.clear(c2);
    await user.type(c2, "No");
    const before = fetchMock.mock.calls.length;
    await user.selectOptions(lbl("Voting format"), "ranked");
    await user.click(btn("Move No up"));
    expect(fetchMock.mock.calls.length).toBe(before);
    confirmBox.focus();
    await user.keyboard(" ");
    btn("Publish poll").focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(location.search).toBe("?poll=new-1"));
    expect(
      JSON.stringify(localStorage) + JSON.stringify(sessionStorage),
    ).not.toContain("Library");
  });

  it("blocks exact duplicates, clarifies similar matches at draft and publish, and cancels cleanly", async () => {
    const user = userEvent.setup();
    const draftDistinct: unknown[] = [];
    const pubBodies: Array<Record<string, unknown>> = [];
    const match = { id: "park", prompt: SEEDED.prompt };
    const fetchMock = setupApp(200, true, (url, body) => {
      if (url === "/api/poll-drafts/session") return j({ proof: "p1" });
      if (url === "/api/poll-drafts") {
        draftDistinct.push(body.distinctFrom);
        if (String(body.idea).includes("exact"))
          return j({ error: "duplicate", match }, 409);
        if (!body.distinctFrom) return j({ error: "similar", match }, 409);
        return j({ draft: { ...DRAFT, prompt: String(body.idea) } });
      }
      pubBodies.push(body);
      const sim = { id: "newer-sim", prompt: "Newer?" };
      return pubBodies.length === 1
        ? j({ error: "similar", match: sim }, 409)
        : j({ id: "p-2" });
    });
    const box = await openIdea(user, "exact park improvements question");
    await user.click(btn("Draft poll"));
    expect(await screen.findByText(/exact question/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /different/i })).toBeNull();
    await user.clear(box);
    await user.type(box, "Which north park improvements should we fund?");
    await user.click(btn("Draft poll"));
    await user.click(await fBtn(/My question is different/i));
    expect(draftDistinct).toEqual([undefined, undefined, "park"]);
    await user.click(await screen.findByLabelText(CONFIRM));
    await user.click(btn("Publish poll"));
    await user.click(await fBtn("Publish as distinct question"));
    await waitFor(() => expect(pubBodies).toHaveLength(2));
    expect(pubBodies[1]?.distinctFrom).toBe("newer-sim");
    expect(pubBodies[1]?.requestId).toBe(pubBodies[0]?.requestId);
    await openIdea(user, "Another temporary idea");
    await user.click(btn("Cancel"));
    expect(postPolls(fetchMock)).toHaveLength(2);
  });

  it("reuses requestId across publish retries and mints a fresh requestId when edited", async () => {
    const user = userEvent.setup();
    const ids: string[] = [];
    let n = 0;
    setupApp(200, true, (url, body) => {
      if (url === "/api/poll-drafts/session") return j({ proof: "p1" });
      if (url === "/api/poll-drafts") return j({ draft: DRAFT });
      ids.push(String(body.requestId));
      if (++n === 1) return j({ error: "screening_unavailable" }, 503);
      if (n === 2) return j({ error: "poll_rejected" }, 422);
      return j({ id: "ok-1" });
    });
    await draftAndConfirm(user);
    await user.click(btn("Publish poll"));
    expect(await screen.findByText(/screening is unavailable/i)).toBeTruthy();
    await user.click(btn("Publish poll"));
    expect(await screen.findByText(/not pass safety screening/i)).toBeTruthy();
    expect(ids[0]).toBe(ids[1]);
    await user.type(lbl("Title"), " downtown");
    const box = lbl(CONFIRM) as HTMLInputElement;
    expect(box.checked).toBe(false);
    await user.click(box);
    await user.click(btn("Publish poll"));
    await waitFor(() => expect(ids).toHaveLength(3));
    expect(ids[2]).not.toBe(ids[1]);
  });

  it("clears draft on focus proof change, 409 session_changed on publish, and 401 on draft", async () => {
    const user = userEvent.setup();
    let calls = 0;
    setupApp(200, true, (url) =>
      url === "/api/poll-drafts/session"
        ? j({ proof: ++calls === 1 ? "a" : "b" })
        : j({ draft: { ...DRAFT, title: "Private draft" } }),
    );
    await openIdea(user, "Should we add weekend market stalls?");
    await user.click(btn("Draft poll"));
    expect(await screen.findByDisplayValue("Private draft")).toBeTruthy();
    act(() => window.dispatchEvent(new Event("focus")));
    expect(await screen.findByText(/Your sign-in changed/)).toBeTruthy();
    expect(screen.queryByDisplayValue("Private draft")).toBeNull();
    cleanup();
    setupApp(200, true, (url) =>
      url === "/api/poll-drafts/session"
        ? j({ proof: "p1" })
        : url === "/api/poll-drafts"
          ? j({ draft: { ...DRAFT, title: "Secret draft" } })
          : j({ error: "session_changed" }, 409),
    );
    await draftAndConfirm(user);
    await user.click(btn("Publish poll"));
    expect(await screen.findByText(/Your sign-in changed/)).toBeTruthy();
    expect(screen.queryByDisplayValue("Secret draft")).toBeNull();
    cleanup();
    setupApp(200, true, (url) =>
      url === "/api/poll-drafts/session"
        ? j({ proof: "p1" })
        : j({ error: "sign_in_required" }, 401),
    );
    await openIdea(user, "Private unsubmitted idea");
    await user.click(btn("Draft poll"));
    expect(
      await screen.findByText("Your session ended. Sign in again."),
    ).toBeTruthy();
    expect(screen.queryByDisplayValue("Private unsubmitted idea")).toBeNull();
  });
});
