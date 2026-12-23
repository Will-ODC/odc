import {
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PollResults, RankedRound, VotePair } from "../src/api.js";
import { AddAnswer } from "../src/AddAnswer.js";
import { resultLine } from "../src/cardCopy.js";
import {
  answerFromPairs,
  ordinal,
  pairsFromAnswer,
  tapOption,
} from "../src/questionAnswer.js";
import { ResultBars } from "../src/ResultBars.js";
import { useCards } from "../src/useCards.js";
import { useMyVote } from "../src/useMyVote.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const COPY = {
  hello: "Hi",
  reveal: "{share} of voters also chose {option}.",
  thanks: "Thanks for voting.",
  next: "Next?",
};

const SINGLE: PollResults = {
  pollId: "p",
  totalVotes: 5,
  counts: [
    { optionId: "a", label: "Trails", count: 2, share: 0.4 },
    { optionId: "b", label: "Parks", count: 2 },
    { optionId: "other", label: "Other / Unsure", count: 1 },
  ],
};

describe("resultLine", () => {
  it("fills reveal from the share for single and the first approval pick", () => {
    const one = [{ optionId: "a", value: 1 }];
    expect(resultLine(COPY, "single", one, SINGLE)).toBe(
      "40% of voters also chose Trails.",
    );
    const two = [
      { optionId: "b", value: 1 },
      { optionId: "a", value: 1 },
    ];
    expect(resultLine(COPY, "approval", two, SINGLE)).toBe(
      "40% of voters also chose Parks.",
    );
  });

  it("uses thanks for ranked, score, Other / Unsure and missing results", () => {
    const one = [{ optionId: "a", value: 1 }];
    expect(resultLine(COPY, "ranked", one, SINGLE)).toBe("Thanks for voting.");
    expect(resultLine(COPY, "score", one, SINGLE)).toBe("Thanks for voting.");
    expect(
      resultLine(COPY, "single", [{ optionId: "other", value: 1 }], SINGLE),
    ).toBe("Thanks for voting.");
    expect(resultLine(COPY, "single", one, null)).toBe("Thanks for voting.");
  });
});

describe("ResultBars", () => {
  it("score: shows how many gave each score, your score, and no 0.0 for unrated items", () => {
    const { container, getByRole, getAllByRole } = render(
      <ResultBars
        method="score"
        params={{ minScore: 1, maxScore: 3 }}
        results={{
          pollId: "p",
          method: "score",
          totalVotes: 4,
          counts: [
            {
              optionId: "a",
              label: "Trails",
              count: 3,
              average: 2.33,
              distribution: { 1: 1, 2: 0, 3: 2 },
            },
            {
              optionId: "b",
              label: "Parks",
              count: 0,
              average: 0,
              distribution: { 1: 0, 2: 0, 3: 0 },
            },
            { optionId: "other", label: "Other / Unsure", count: 1 },
          ],
        }}
        ballot={[{ optionId: "a", value: 3 }]}
      />,
    );
    const text = getByRole("region", { name: "Poll results" }).textContent;
    expect(text).toContain("Trails · you gave 32.3 / 3");
    expect(text).toContain("No ratings yet");
    expect(text).toContain("1 not sure");
    expect(text).not.toContain("0.0");
    expect(
      getAllByRole("img").map((e) => e.getAttribute("aria-label")),
    ).toEqual(["Trails, people per score. 1: 1, 2: 0, 3: 2."]);
    const bars = [...container.querySelectorAll<HTMLElement>(".pc-spread-bar")];
    expect(bars.map((b) => b.style.height)).toEqual(["50%", "0%", "100%"]);
    expect(container.querySelectorAll(".pc-spread-col.mine")).toHaveLength(1);
  });

  it("ranked: names the winner and the voter's ranks", () => {
    const { getByRole } = render(
      <ResultBars
        method="ranked"
        params={undefined}
        results={{
          ...SINGLE,
          methodResults: { kind: "ranked", winnerOptionId: "a" },
        }}
        ballot={[
          { optionId: "a", value: 1 },
          { optionId: "b", value: 2 },
        ]}
      />,
    );
    const text = getByRole("region").textContent;
    expect(text).toContain("Winner so far: Trails.");
    expect(text).toContain("Trails · your 1st40%");
    expect(text).toContain("Parks · your 2nd40%");
  });

  describe("ranked rounds", () => {
    const ranked = (
      rounds: RankedRound[],
      ballot: VotePair[] = [],
      totalVotes = 5,
    ) => (
      <ResultBars
        method="ranked"
        params={undefined}
        results={{
          ...SINGLE,
          totalVotes,
          methodResults: { kind: "ranked", rounds },
        }}
        ballot={ballot}
      />
    );
    // What the server counts for the ballots a, a, b, b>a and other.
    const COUNT: RankedRound[] = [
      {
        round: 1,
        counts: { a: 2, b: 2, other: 1 },
        eliminatedOptionId: "other",
      },
      { round: 2, counts: { a: 2, b: 2 }, eliminatedOptionId: "b" },
      { round: 3, counts: { a: 3 }, winnerOptionId: "a" },
    ];
    const rows = () =>
      [...document.querySelectorAll(".pc-bar")].map((r) => r.textContent);
    const step = (name: string) =>
      userEvent.click(screen.getByRole("button", { name }));

    it("opens on the final round and steps back by keyboard", async () => {
      const user = userEvent.setup();
      render(ranked(COUNT, [{ optionId: "b", value: 1 }]));
      expect(
        screen.getByRole("button", { name: "Final", pressed: true }),
      ).toBeTruthy();
      expect(screen.getByText("3 of 5 votes still counting.")).toBeTruthy();
      expect(screen.getByText("Trails is the last one left.")).toBeTruthy();
      expect(rows()).toEqual([
        "Trails3 votes · 100%",
        "Parks · your 1stOut in round 2",
        "Other / UnsureOut in round 1",
      ]);
      await user.tab();
      await user.keyboard("{Enter}");
      expect(
        screen.getByRole("button", { name: "Round 1", pressed: true }),
      ).toBeTruthy();
      expect(screen.getByText("5 of 5 votes still counting.")).toBeTruthy();
      expect(rows()).toEqual([
        "Trails2 votes · 40%",
        "Parks · your 1st2 votes · 40%",
        "Other / Unsure1 vote · 20%",
      ]);
    });

    it("says where an eliminated answer's votes went", async () => {
      const { rerender } = render(ranked(COUNT));
      await step("Round 1");
      const note = screen.getByText(
        "Other / Unsure has the fewest votes, so it is out. That vote has no next choice, so it leaves the count.",
      );
      expect(note.getAttribute("aria-live")).toBe("polite");
      await step("Round 2");
      expect(note.textContent).toBe(
        "Parks tied for the fewest votes, and one of them has to go out. 1 vote moves to a next choice and 1 leaves the count.",
      );

      const from = (b: number, after: number, a = 4): RankedRound[] => [
        { round: 1, counts: { a, b }, eliminatedOptionId: "b" },
        { round: 2, counts: { a: after }, winnerOptionId: "a" },
      ];
      for (const [rounds, text] of [
        [from(3, 7), "Those 3 votes move to the voters' next choices."],
        [from(1, 5), "That vote moves to the voter's next choice."],
        [from(2, 4), "Those 2 votes have no next choice, so they leave"],
        [from(3, 5), "1 vote moves to a next choice and 2 leave the count."],
        [from(3, 6), "2 votes move to a next choice and 1 leaves the count."],
      ] as const) {
        rerender(ranked([...rounds]));
        await step("Round 1");
        expect(note.textContent).toContain(text);
      }
    });

    it("says when an answer goes out with no votes", async () => {
      render(
        ranked([
          {
            round: 1,
            counts: { a: 2, b: 2, d: 0, c: 0 },
            eliminatedOptionId: "c",
          },
          { round: 2, counts: { a: 2, b: 2 }, eliminatedOptionId: "b" },
          { round: 3, counts: { a: 2 }, winnerOptionId: "a" },
        ]),
      );
      await step("Round 1");
      expect(screen.getByText("c has no votes, so it is out.")).toBeTruthy();
    });

    it("keeps to the chosen round, or the final one, when new votes change the rounds", async () => {
      const { rerender } = render(ranked(COUNT.slice(1)));
      await step("Round 2");
      await step("Final");
      rerender(ranked(COUNT));
      expect(
        screen.getByRole("button", { name: "Final", pressed: true }),
      ).toBeTruthy();
      await step("Round 2");
      rerender(ranked([COUNT[2]!]));
      expect(screen.getByText("Trails is the last one left.")).toBeTruthy();
    });

    it.each([
      [
        { a: 2, b: 1 },
        "a",
        "Trails has more than half of the votes still counting.",
      ],
      [{ a: 1 }, "a", "Trails is the last one left."],
      [{ a: 0, b: 0 }, undefined, "No votes are left to count."],
    ])("one round needs no steps (%o)", (counts, winnerOptionId, note) => {
      render(
        ranked([
          { round: 1, counts, ...(winnerOptionId ? { winnerOptionId } : {}) },
        ]),
      );
      expect(screen.queryByRole("button")).toBeNull();
      expect(screen.getByText(note)).toBeTruthy();
    });
  });
});

describe("useCards", () => {
  it("loads per poll, reports errors, and ignores a stale reply", async () => {
    let release!: (r: Response) => void;
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        calls.push(String(input));
        if (calls.length === 1) {
          return new Promise<Response>((resolve) => (release = resolve));
        }
        if (calls.length === 3) {
          return Promise.resolve(new Response("{}", { status: 500 }));
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              pollId: "q",
              articles: [],
              reference: null,
              copy: COPY,
            }),
          ),
        );
      }),
    );
    const { result, rerender } = renderHook(
      ({ poll }: { poll: string | null }) => useCards(poll),
      { initialProps: { poll: "p" } as { poll: string | null } },
    );
    expect(result.current.status).toBe("loading");
    rerender({ poll: "q" });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    release(new Response(JSON.stringify({ pollId: "p" })));
    await new Promise((r) => setTimeout(r, 0));
    expect(result.current).toMatchObject({ cards: { pollId: "q" } });
    rerender({ poll: "r" });
    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(calls).toEqual([
      "/api/polls/p/cards",
      "/api/polls/q/cards",
      "/api/polls/r/cards",
    ]);
  });
});

describe("useMyVote", () => {
  it("loads the saved ballot per session and ignores a stale reply", async () => {
    let release!: (r: Response) => void;
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        calls.push(String(input));
        if (calls.length === 1) {
          return new Promise<Response>((resolve) => (release = resolve));
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              pollId: "q",
              ballot: [{ optionId: "x", value: 1 }],
            }),
          ),
        );
      }),
    );
    const { result, rerender } = renderHook(
      ({ poll, sess }: { poll: string | null; sess: string | null }) =>
        useMyVote(poll, sess),
      {
        initialProps: { poll: "p", sess: "s1" } as {
          poll: string | null;
          sess: string | null;
        },
      },
    );
    rerender({ poll: "q", sess: "s2" });
    await waitFor(() =>
      expect(result.current).toEqual([{ optionId: "x", value: 1 }]),
    );
    release(
      new Response(
        JSON.stringify({
          pollId: "p",
          ballot: [{ optionId: "stale", value: 1 }],
        }),
      ),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(result.current).toEqual([{ optionId: "x", value: 1 }]);
    expect(calls).toEqual(["/api/polls/p/my-vote", "/api/polls/q/my-vote"]);

    rerender({ poll: null, sess: null });
    expect(result.current).toBeNull();
  });
});

describe("questionAnswer helpers", () => {
  it("round-trips pairs and drops unknown options, out-of-range scores and extra picks", () => {
    const valid = new Set(["a", "b", "c"]);
    const p = (optionId: string, value: number) => ({ optionId, value });
    const ranked = [p("b", 1), p("zz", 2), p("a", 3), p("c", 4)];
    const rankedAnswer = answerFromPairs("ranked", ranked, valid, {
      maxSelections: 2,
    });
    expect(pairsFromAnswer("ranked", rankedAnswer)).toEqual([
      p("b", 1),
      p("a", 2),
    ]);
    const params = { minScore: 1, maxScore: 5 };
    const score = answerFromPairs(
      "score",
      [p("a", 3), p("b", 9)],
      valid,
      params,
    );
    expect(pairsFromAnswer("score", score)).toEqual([p("a", 3)]);
  });

  it("respects maxSelections and names ranks", () => {
    expect(tapOption("approval", ["a", "b"], "c", 2)).toEqual(["a", "b"]);
    expect(tapOption("single", ["a"], "b")).toEqual(["b"]);
    expect([1, 2, 3, 4, 11, 22].map(ordinal).join()).toBe(
      "1st,2nd,3rd,4th,11th,22nd",
    );
  });
});

describe("AddAnswer", () => {
  it("opens with labelled fields, adds for everyone, and reports the new id", async () => {
    const user = userEvent.setup();
    const onAdd = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: "Too similar" })
      .mockResolvedValueOnce({ ok: true, optionId: "pickleball" });
    const onAdded = vi.fn();
    render(
      <AddAnswer
        suggestion={null}
        resetKey="p"
        disabled={false}
        onAdd={onAdd}
        onAdded={onAdded}
        onClosed={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "+ Add an answer" }));
    const field = screen.getByLabelText("New answer");
    expect(document.activeElement).toBe(field);
    expect(screen.getByText("It will be added for everyone.")).toBeTruthy();
    await user.type(field, "Pickleball courts");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Not added: Too similar",
    );
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onAdd).toHaveBeenLastCalledWith("Pickleball courts", undefined);
    expect(onAdded).toHaveBeenCalledWith("pickleball");
    expect(screen.queryByLabelText("New answer")).toBeNull();
  });

  it("pre-fills a chat suggestion without adding it, and Dismiss restores what was typed", async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn();
    const onClosed = vi.fn();
    const row = (suggestion: { label: string; summary?: string } | null) => (
      <AddAnswer
        suggestion={suggestion}
        resetKey="p"
        disabled={false}
        onAdd={onAdd}
        onAdded={vi.fn()}
        onClosed={onClosed}
      />
    );
    const { rerender } = render(row(null));
    await user.click(screen.getByRole("button", { name: "+ Add an answer" }));
    await user.type(screen.getByLabelText("New answer"), "Mine");
    rerender(row({ label: "Bike racks", summary: "Near the gate" }));
    expect(screen.getByLabelText<HTMLInputElement>("New answer").value).toBe(
      "Bike racks",
    );
    expect(
      screen.getByLabelText<HTMLInputElement>("Short note (optional)").value,
    ).toBe("Near the gate");
    expect(screen.getByText(/We filled this in from the chat/)).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "Dismiss the suggested answer" }),
    );
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(onAdd).not.toHaveBeenCalled();
    rerender(row(null));
    expect(screen.getByLabelText<HTMLInputElement>("New answer").value).toBe(
      "Mine",
    );
  });
});
