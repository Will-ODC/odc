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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VotePair } from "../src/api.js";
import { Workspace } from "../src/App.js";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const poll = (id: string) => ({
  id,
  title: `Poll ${id}`,
  prompt: `Question ${id}?`,
  optionCount: 2,
  totalVotes: 3,
  themes: ["Alpha", "Beta"].map((name, i) => ({
    optionId: `${id}-${name.toLowerCase()}`,
    label: `${id} ${name}`,
    summary: "",
    rank: i + 1,
  })),
});

type Tool = { name: string; handler: (args: object) => unknown };
let tools: Tool[];
let context: () => Record<string, unknown>;
let calls: string[];
/** The voter's saved vote on poll "one", if any. */
let saved: VotePair[] | null;
/** Writes wait here until the test lets them finish, with ok or not. */
let finish: (ok?: boolean) => Promise<void>;

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  // Wide enough to show the list of polls beside the page.
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  tools = [];
  calls = [];
  saved = null;
  window.OnStep = {
    defineTool: (tool: Tool) => tool,
    embed: () => {
      const bridge = {
        setContext: (read: typeof context) => ((context = read), bridge),
        defineAgent: (agent: { tools: Tool[] }) => (
          (tools = agent.tools),
          bridge
        ),
        on: () => bridge,
        openSession: () => bridge,
        sendMessage: () => bridge,
        destroy: () => undefined,
      };
      return bridge;
    },
  } as unknown as NonNullable<typeof window.OnStep>;
  const written = () =>
    new Promise<boolean>((resolve) => {
      finish = async (ok = true) => {
        await act(async () => resolve(ok));
      };
    });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      const body = init?.body
        ? (JSON.parse(String(init.body)) as Record<string, unknown>)
        : {};
      const id = /\/(?:polls\/|sessions\/s-)(\w+)/.exec(url)?.[1] ?? "";
      if (url === "/api/polls") {
        return json({ polls: [poll("one"), poll("two")] });
      }
      if (url.startsWith("/api/embed/token")) {
        return json({
          enabled: true,
          embedToken: "t",
          appOrigin: "https://ll-lamb.com",
          mode: "bridge",
        });
      }
      const session = {
        id: `s-${id}`,
        pollId: id,
        state: "conversing",
        turnCount: 0,
        maxTurns: 6,
        messages: [],
        proposal: null,
        recordedOptionId: null,
        recordedBallot: id === "one" ? saved : null,
      };
      if (url === `/api/polls/${id}/sessions`) return json({ session }, 201);
      if (url.endsWith("/results")) {
        return json({ results: { pollId: id, totalVotes: 3, counts: [] } });
      }
      if (init?.method !== "POST") {
        return url.includes("/comments")
          ? json({ comments: [], endorsedCommentIds: [] })
          : json({ error: "Not found" }, 404);
      }
      if (!(await written())) return json({ error: "Down" }, 500);
      if (url.endsWith("/options")) {
        const option = { optionId: "new", label: body.label, summary: "" };
        return json({ option, themes: [...poll(id).themes, option] }, 201);
      }
      if (url.endsWith("/comments")) {
        const comment = {
          id: "c1",
          pollId: id,
          content: body.content,
          authorLabel: "Anonymous",
          endorsements: 0,
        };
        return json({ comment }, 201);
      }
      return json({
        session: { ...session, state: "recorded", recordedBallot: body.pairs },
        results: { pollId: id, totalVotes: 4, counts: [] },
      });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
  delete window.OnStep;
});

async function open(access: "anonymous" | "guest" = "anonymous") {
  render(<Workspace access={access} />);
  await waitFor(() => expect(tools.length).toBeGreaterThan(0));
  return screen.getByRole("region", { name: "Question one?" });
}

async function use(name: string, args: object) {
  let result: unknown;
  await act(async () => {
    result = await tools
      .find((t) => t.name === name)!
      .handler({ pollId: "one", ...args });
  });
  return result;
}

const latest = () => context().latestSuggestion;
const button = (name: string | RegExp) => screen.getByRole("button", { name });

const SUGGEST = {
  vote: () => use("propose_vote", { optionId: "one-beta" }),
  answer: () => use("propose_new_option", { label: "Climbing wall" }),
  comment: () => use("propose_comment", { content: "More shade" }),
};
const ACCEPT = {
  vote: () => button(/^one Beta/),
  answer: () => button("Add"),
  comment: () => button("Post"),
};
const DISMISS = {
  vote: () => button("Dismiss the suggested vote"),
  answer: () => button("Dismiss the suggested answer"),
  comment: () => button("Dismiss the suggested comment"),
};
const KINDS = ["vote", "answer", "comment"] as const;

describe("chat suggestions", () => {
  it.each(KINDS)("%s: saves nothing until accepted", async (kind) => {
    const user = userEvent.setup();
    await open();
    const posts = () => calls.filter((c) => c.startsWith("POST /api/")).length;
    const before = posts();
    expect(await SUGGEST[kind]()).toMatchObject({ ok: true });
    expect(latest()).toEqual({ kind, outcome: "waiting" });
    expect(posts()).toBe(before);
    await user.click(ACCEPT[kind]());
    expect(posts()).toBe(before + 1);
    expect(latest()).toEqual({ kind, outcome: "waiting" });
    // A second suggestion would be lost under the save, so it is refused.
    expect(await SUGGEST[kind]()).toMatchObject({ ok: false });
    await finish();
    expect(latest()).toEqual({ kind, outcome: "saved" });
    expect(screen.queryByText(/We filled this in/)).toBeNull();
  });

  it.each(KINDS)("%s: Dismiss saves nothing and is reported", async (kind) => {
    const user = userEvent.setup();
    await open();
    const before = calls.length;
    await SUGGEST[kind]();
    await user.click(DISMISS[kind]());
    expect(latest()).toEqual({ kind, outcome: "dismissed" });
    expect(screen.queryByText(/We filled this in/)).toBeNull();
    // Not even results, which this voter may not see yet (Q-003).
    expect(calls).toHaveLength(before);
  });

  it.each(KINDS)("%s: ignored for a poll not on screen", async (kind) => {
    const user = userEvent.setup();
    await open();
    await SUGGEST[kind]();
    await user.click(button("Poll two"));
    await screen.findByRole("region", { name: "Question two?" });
    expect(latest()).toBeNull();
    expect(screen.queryByText(/We filled this in/)).toBeNull();
    // The chat's reply about poll one arrives after the voter moved on.
    expect(await SUGGEST[kind]()).toEqual({
      ok: false,
      error: "The voter has moved to another poll, so this was ignored.",
    });
    expect(latest()).toBeNull();
    expect(screen.queryByText(/We filled this in/)).toBeNull();
  });

  it.each(KINDS)("%s: refused without a poll or a sign-in", async (kind) => {
    await open("guest");
    expect(await SUGGEST[kind]()).toMatchObject({
      ok: false,
      error: "Sign in to vote or comment.",
    });
    const args = { pollId: undefined, optionId: "one-beta", label: "Wall" };
    const name = { vote: "vote", answer: "new_option", comment: "comment" };
    expect(
      await use(`propose_${name[kind]}`, { ...args, content: "More shade" }),
    ).toEqual({ ok: false, error: "Pass the pollId this suggestion is for." });
    expect(latest()).toBeNull();
  });

  it("answer: cannot be dismissed while it is being added", async () => {
    const user = userEvent.setup();
    await open();
    await SUGGEST.answer();
    await user.click(ACCEPT.answer());
    expect(DISMISS.answer()).toHaveProperty("disabled", true);
    // Browsers drop focus from a disabled button. jsdom does not.
    const other = screen.getByLabelText("Add your perspective");
    other.focus();
    other.blur();
    expect(document.activeElement).toBe(document.body);
    await finish(false);
    expect(document.activeElement).toBe(ACCEPT.answer());
    expect(DISMISS.answer()).toHaveProperty("disabled", false);
    await user.click(DISMISS.answer());
    expect(latest()).toEqual({ kind: "answer", outcome: "dismissed" });
  });

  it("answer: an add that finishes after a poll switch leaves the new poll's suggestion alone", async () => {
    const user = userEvent.setup();
    await open();
    await SUGGEST.answer();
    await user.click(ACCEPT.answer());
    const finishAdd = finish;
    await user.click(button("Poll two"));
    await screen.findByRole("region", { name: "Question two?" });
    await use("propose_new_option", { pollId: "two", label: "Slide" });
    await finishAdd();
    expect(latest()).toEqual({ kind: "answer", outcome: "waiting" });
    expect(screen.getByLabelText<HTMLInputElement>("New answer").value).toBe(
      "Slide",
    );
  });

  it("is refused until every running write has finished", async () => {
    const user = userEvent.setup();
    await open();
    await SUGGEST.answer();
    await user.click(ACCEPT.answer());
    const finishAdd = finish;
    await user.type(screen.getByLabelText("Add your perspective"), "My own");
    await user.click(ACCEPT.comment());
    await finish();
    // The voter's own comment says nothing about the suggested answer.
    expect(latest()).toEqual({ kind: "answer", outcome: "waiting" });
    expect(await SUGGEST.answer()).toMatchObject({ ok: false });
    await finishAdd();
    expect(latest()).toEqual({ kind: "answer", outcome: "saved" });
    expect(await SUGGEST.vote()).toMatchObject({ ok: true });
  });

  describe("for a voter who has already voted", () => {
    beforeEach(() => {
      saved = [{ optionId: "one-alpha", value: 1 }];
    });

    it("answer: shows the row beside the results, and Dismiss leaves the results", async () => {
      const user = userEvent.setup();
      const card = within(await open());
      await SUGGEST.answer();
      expect(card.getByRole("region", { name: "Poll results" })).toBeTruthy();
      // The row can sit below the screen, so it takes focus itself.
      const row = card.getByRole("form", { name: "Add an answer" });
      expect(document.activeElement).toBe(row);
      expect(
        card.getByText(/“Climbing wall” will be added for everyone/),
      ).toBeTruthy();
      await user.click(DISMISS.answer());
      expect(screen.queryByLabelText("New answer")).toBeNull();
      expect(card.getByRole("region", { name: "Poll results" })).toBeTruthy();

      await SUGGEST.answer();
      await user.click(ACCEPT.answer());
      await finish();
      // Added, and offered as the new pick. The saved vote is untouched.
      expect(document.activeElement).toBe(button("Climbing wall"));
      expect(card.getByText("Tap Climbing wall to vote.")).toBeTruthy();
      expect(calls.some((c) => c.includes("/ballot"))).toBe(false);
    });

    it("answer: Change my vote keeps the voter's edits to the suggestion", async () => {
      const user = userEvent.setup();
      await open();
      await SUGGEST.answer();
      const field = () => screen.getByLabelText<HTMLInputElement>("New answer");
      await user.type(field(), " and net");
      await user.click(button("Change my vote"));
      expect(field().value).toBe("Climbing wall and net");
      await user.click(DISMISS.answer());
      expect(screen.queryByLabelText("New answer")).toBeNull();
    });

    it("vote: tapping the suggested answer counts as accepted when it is the saved one", async () => {
      const user = userEvent.setup();
      await open();
      await use("propose_vote", { optionId: "one-alpha" });
      expect(screen.getByText(/This is already your vote/)).toBeTruthy();
      await user.click(button(/^one Alpha/));
      expect(latest()).toEqual({ kind: "vote", outcome: "saved" });
      await SUGGEST.vote();
      await user.click(button(/^one Alpha/));
      expect(latest()).toEqual({ kind: "vote", outcome: "dismissed" });
    });

    it("vote: Dismiss still returns to the results after a failed save", async () => {
      const user = userEvent.setup();
      const card = within(await open());
      await SUGGEST.vote();
      await user.click(ACCEPT.vote());
      await finish(false);
      expect(await card.findByRole("alert")).toBeTruthy();
      await user.click(DISMISS.vote());
      expect(card.getByRole("region", { name: "Poll results" })).toBeTruthy();
      expect(latest()).toEqual({ kind: "vote", outcome: "dismissed" });
    });
  });
});
