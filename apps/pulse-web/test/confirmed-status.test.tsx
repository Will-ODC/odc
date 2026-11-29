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
import { VoteCard } from "../src/components/VoteCard.js";
import type { VoteCardProps } from "../src/components/VoteCard.js";
import { countedNote } from "../src/flow/vote-card.js";
import { SIGNED_IN_KEY } from "../src/flow/sign-in-return.js";
import { Conversation } from "../src/screens/Conversation.js";
import type { Me, Results } from "../src/api/types.js";
import { poll, results, stubApi } from "./stub-api.js";

/*
 * #353: a counted vote says whether it is confirmed by email (ADR-0040), and
 * offers the way to confirm it when nobody is signed in here.
 */
afterEach(cleanup);

const ME: Me = { id: "v1", email: "jo@student.ubc.ca", community: "ubc" };
const ANSWERED: VoteCardProps["status"] = {
  kind: "answered",
  changed: false,
  results: results({ voters: 3 }),
};
const base: VoteCardProps = {
  question: "What should we build?",
  why: "Closes Wednesday.",
  method: "single",
  choices: [
    { index: 0, label: "No" },
    { index: 1, label: "Yes" },
  ],
  picked: [1],
  status: ANSWERED,
  privacyNote: "Your answer is private.",
  collapsed: false,
  onPick: vi.fn(),
  onSubmit: vi.fn(),
  onCollapse: vi.fn(),
  onClose: vi.fn(),
};
/** The note saying what became of the vote (the card's first status). */
const note = () => screen.getAllByRole("status")[0]?.textContent;
const confirmLink = () =>
  screen.queryByRole("link", {
    name: /^Sign in to confirm your vote \(opens in a new tab\)$/,
  });

describe("what the card says about a counted vote", () => {
  it("words each state, and a replacement after it", () => {
    expect(countedNote(false, "unknown")).toBe("Counted");
    expect(countedNote(false, "offer")).toBe("Counted");
    expect(countedNote(false, "confirmed")).toBe(
      "Counted · confirmed by email",
    );
    expect(countedNote(true, "confirmed")).toBe(
      "Counted · confirmed by email. That replaces your earlier answer.",
    );
  });

  it("says only Counted, and offers nothing, while it cannot tell", () => {
    render(<VoteCard {...base} confirmHref="/sign-in?poll=p" />);
    expect(note()).toBe("Counted");
    expect(confirmLink()).toBeNull();
  });

  it("offers to confirm, in a new tab, when nobody is signed in", () => {
    render(
      <VoteCard {...base} confirmation="offer" confirmHref="/sign-in?poll=p" />,
    );
    expect(note()).toBe("Counted");
    const link = confirmLink();
    expect(link?.getAttribute("href")).toBe("/sign-in?poll=p");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("says confirmed by email, with nothing to press, when signed in", () => {
    render(
      <VoteCard
        {...base}
        confirmation="confirmed"
        confirmHref="/sign-in?poll=p"
      />,
    );
    expect(note()).toBe("Counted · confirmed by email");
    expect(confirmLink()).toBeNull();
  });

  it("keeps focus on the card when the Confirm link goes", async () => {
    const { rerender } = render(
      <VoteCard {...base} confirmation="offer" confirmHref="/sign-in?poll=p" />,
    );
    confirmLink()?.focus();
    expect(document.activeElement).toBe(confirmLink());
    rerender(
      <VoteCard
        {...base}
        confirmation="confirmed"
        confirmHref="/sign-in?poll=p"
      />,
    );
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe(
        "Counted · confirmed by email",
      ),
    );
  });

  it("leaves focus alone when it was somewhere else", () => {
    const { rerender } = render(
      <>
        <button type="button">elsewhere</button>
        <VoteCard
          {...base}
          confirmation="offer"
          confirmHref="/sign-in?poll=p"
        />
      </>,
    );
    screen.getByRole("button", { name: "elsewhere" }).focus();
    rerender(
      <>
        <button type="button">elsewhere</button>
        <VoteCard
          {...base}
          confirmation="confirmed"
          confirmHref="/sign-in?poll=p"
        />
      </>,
    );
    expect(document.activeElement?.textContent).toBe("elsewhere");
  });

  it("never says verified", () => {
    render(
      <VoteCard
        {...base}
        confirmation="confirmed"
        trustHref="/trust"
        status={{
          ...ANSWERED,
          results: results({ voters: 3, confirmedVoters: 1 }),
        }}
      />,
    );
    expect((document.body.textContent ?? "").toLowerCase()).not.toContain(
      "verif",
    );
  });

  it("keeps the vote's status when fresh results fail, and can ask again", async () => {
    const onRetry = vi.fn();
    render(
      <VoteCard
        {...base}
        confirmation="confirmed"
        resultsProblem={{ message: "We could not load the results.", onRetry }}
      />,
    );
    expect(note()).toBe("Counted · confirmed by email");
    // Said the way every failed view says it (ViewState), inside the results.
    const results = screen.getByRole("group", { name: "How people answered" });
    expect(within(results).getByRole("status").textContent).toBe(
      "We could not load the results.",
    );
    expect(screen.queryByText(/votes so far/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe("signing in while a counted vote is on screen", () => {
  const p = poll();
  function counts(confirmedVoters: number): Results {
    return results({
      pollId: p.id,
      voters: 1,
      confirmedVoters,
      choices: p.choices.map((label, index) => ({
        index,
        label,
        count: index === 1 ? 1 : 0,
        share: index === 1 ? 100 : 0,
        confirmedCount: index === 1 ? confirmedVoters : 0,
        confirmedShare: index === 1 && confirmedVoters ? 100 : 0,
      })),
    });
  }
  /**
   * The statuses with something to say. The page keeps its account-changed
   * status region mounted, empty, ahead of the card (#714).
   */
  function saying(main: ReturnType<typeof within>) {
    return main
      .getAllByRole("status")
      .filter((status: HTMLElement) => status.textContent !== "");
  }
  async function vote() {
    const user = userEvent.setup();
    const main = within(await screen.findByRole("main"));
    await main.findByRole("radio", { name: p.choices[1]! });
    await user.click(main.getByRole("radio", { name: p.choices[1]! }));
    await user.click(main.getByRole("button", { name: "Submit" }));
    await main.findByText(/^Counted/);
    return main;
  }
  function cast() {
    return Promise.resolve({
      status: "counted" as const,
      ballot: [1],
      results: counts(0),
    });
  }

  it("links Confirm to sign-in for this question", async () => {
    render(<Conversation api={stubApi({ cast })} pollId={p.id} />);
    const main = await vote();
    expect(
      main
        .getByRole("link", {
          name: /^Sign in to confirm your vote \(opens in a new tab\)$/,
        })
        .getAttribute("href"),
    ).toBe(`/sign-in?poll=${p.id}`);
    expect(main.getByText("1 vote so far · 0 confirmed by email")).toBeTruthy();
  });

  it("turns confirmed, with the new numbers, when the page is come back to", async () => {
    let me: Me | null = null;
    const fetched = vi.fn(() => Promise.resolve(counts(1)));
    render(
      <Conversation
        api={stubApi({
          cast,
          me: () => Promise.resolve(me),
          results: fetched,
        })}
        pollId={p.id}
      />,
    );
    const main = await vote();
    // Signed in in another tab: this page only learns when it is looked at.
    me = ME;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(await main.findByText("Counted · confirmed by email")).toBeTruthy();
    expect(
      await main.findByText("1 vote so far · 1 confirmed by email"),
    ).toBeTruthy();
    expect(fetched).toHaveBeenCalledWith(p.id);
    expect(
      main.queryByRole("link", {
        name: /^Sign in to confirm your vote \(opens in a new tab\)$/,
      }),
    ).toBe(null);
  });

  it("turns confirmed when another tab announces a sign-in, without focus", async () => {
    let me: Me | null = null;
    const fetchMe = vi.fn(() => Promise.resolve(me));
    const fetchResults = vi.fn(() => Promise.resolve(counts(1)));
    render(
      <Conversation
        api={stubApi({
          cast,
          me: fetchMe,
          results: fetchResults,
        })}
        pollId={p.id}
      />,
    );
    const main = await vote();
    me = ME;
    // Some other key changing says nothing about signing in.
    fetchMe.mockClear();
    fetchResults.mockClear();
    vi.useFakeTimers();
    try {
      await act(async () => {
        window.dispatchEvent(new StorageEvent("storage", { key: "other" }));
        await vi.runAllTimersAsync();
      });
    } finally {
      vi.useRealTimers();
    }
    expect(fetchMe).not.toHaveBeenCalled();
    expect(fetchResults).not.toHaveBeenCalled();
    expect(
      await main.findByText("Counted", { selector: '[role="status"]' }),
    ).toBeTruthy();
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: SIGNED_IN_KEY }));
    });
    expect(await main.findByText("Counted · confirmed by email")).toBeTruthy();
    expect(
      await main.findByText("1 vote so far · 1 confirmed by email"),
    ).toBeTruthy();
  });

  it("keeps the status and says so when the new numbers fail", async () => {
    let me: Me | null = null;
    const { ApiError } = await import("../src/api/types.js");
    const fetched = vi
      .fn<(id: string) => Promise<Results>>()
      .mockRejectedValueOnce(
        new ApiError(503, "Results are not available.", "unavailable"),
      )
      .mockResolvedValue(counts(1));
    render(
      <Conversation
        api={stubApi({
          cast,
          me: () => Promise.resolve(me),
          results: fetched,
        })}
        pollId={p.id}
      />,
    );
    const main = await vote();
    me = ME;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(await main.findByText("Results are not available.")).toBeTruthy();
    expect(saying(main)[0]?.textContent).toBe("Counted · confirmed by email");
    await userEvent.click(main.getByRole("button", { name: "Try again" }));
    expect(
      await main.findByText("1 vote so far · 1 confirmed by email"),
    ).toBeTruthy();
    expect(main.queryByText("Results are not available.")).toBeNull();
  });

  /*
   * Signing in confirms every vote already given on this page, not only the
   * one on screen: a question answered earlier shows fresh numbers when it is
   * revisited (the stale mark and `staleOnArrival`).
   */
  it("refreshes an earlier question's numbers when it is revisited after signing in", async () => {
    const first = poll({ next: ["second", "second"] });
    const second = poll({
      id: "second",
      question: "And then?",
      next: [null, null],
    });
    let me: Me | null = null;
    const fetched = vi.fn((id: string) =>
      Promise.resolve(id === first.id ? counts(1) : counts(0)),
    );
    const castAny = vi.fn(async (id: string) => ({
      status: "counted" as const,
      ballot: [1],
      results: id === first.id ? counts(0) : counts(0),
    }));
    render(
      <Conversation
        api={stubApi({
          poll: (id) => Promise.resolve(id === first.id ? first : second),
          cast: castAny,
          me: () => Promise.resolve(me),
          results: fetched,
        })}
        pollId={first.id}
      />,
    );
    const main = await vote();
    expect(main.getByText("1 vote so far · 0 confirmed by email")).toBeTruthy();
    await userEvent.click(main.getByRole("button", { name: "Next question" }));
    await main.findByRole("heading", { name: "And then?", level: 1 });
    // Signed in elsewhere while the second question is showing, unanswered.
    me = ME;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull(),
    );
    expect(fetched).not.toHaveBeenCalled();
    await userEvent.click(
      within(screen.getByRole("navigation", { name: "My votes" })).getByRole(
        "link",
        { name: first.question },
      ),
    );
    await main.findByRole("heading", { name: first.question, level: 1 });
    expect(
      await main.findByText("1 vote so far · 1 confirmed by email"),
    ).toBeTruthy();
    expect(fetched).toHaveBeenCalledWith(first.id);
  });

  it("offers nothing when the server could not say who is signed in", async () => {
    render(
      <Conversation
        api={stubApi({
          cast,
          me: () => Promise.reject(new Error("offline")),
        })}
        pollId={p.id}
      />,
    );
    const main = await vote();
    expect(saying(main)[0]?.textContent).toBe("Counted");
    expect(
      main.queryByRole("link", {
        name: /^Sign in to confirm your vote \(opens in a new tab\)$/,
      }),
    ).toBe(null);
  });

  /* ADR-0040: signing in after a question closed confirms nothing there. */
  it("does not claim confirmed when signing in after the question closed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date"] });
    try {
      const soon = new Date(Date.now() + 60_000).toISOString();
      const closing = poll({ closesAt: soon });
      let me: Me | null = null;
      const fetched = vi.fn(() => Promise.resolve(counts(1)));
      render(
        <Conversation
          api={stubApi({
            poll: () => Promise.resolve(closing),
            cast,
            me: () => Promise.resolve(me),
            results: fetched,
          })}
          pollId={closing.id}
        />,
      );
      const main = await vote();
      vi.setSystemTime(Date.now() + 120_000);
      me = ME;
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() =>
        expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull(),
      );
      // The account menu hides Sign in even before the async session update.
      // Wait for the card itself to stop offering confirmation instead.
      await waitFor(() =>
        expect(
          main.queryByRole("link", {
            name: /^Sign in to confirm your vote \(opens in a new tab\)$/,
          }),
        ).toBeNull(),
      );
      expect(saying(main)[0]?.textContent).toBe("Counted");
      expect(fetched).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not ask again once someone is signed in", async () => {
    const me = vi.fn(() => Promise.resolve(ME));
    render(<Conversation api={stubApi({ cast, me })} pollId={p.id} />);
    const main = await vote();
    expect(
      saying(main).map((status: HTMLElement) => status.textContent),
    ).toEqual(["Counted · confirmed by email"]);
    const asked = me.mock.calls.length;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(me.mock.calls.length).toBe(asked));
  });
});
