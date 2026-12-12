import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  PollResults,
  PollSession,
  PollSummary,
  VotePair,
  VotingMethodName,
} from "../src/api.js";
import { QuestionCard, type SaveOutcome } from "../src/QuestionCard.js";
import {
  answerFromPairs,
  pairsFromAnswer,
  scoreFace,
  tapOption,
  tapScore,
} from "../src/questionAnswer.js";

const THEMES = [
  { optionId: "lighting", label: "Night trail lighting", summary: "" },
  { optionId: "dog-park", label: "Fenced dog park", summary: "" },
  { optionId: "benches", label: "Shaded benches", summary: "" },
  { optionId: "other", label: "Other / Unsure", summary: "" },
];

function makePoll(method: VotingMethodName): PollSummary {
  return {
    id: `poll-${method}`,
    title: "Riverside Park",
    prompt: "What should we fund first?",
    method,
    ...(method === "score"
      ? { methodParams: { minScore: 1, maxScore: 5 } }
      : {}),
    optionCount: THEMES.length,
    themes: THEMES,
  };
}

function makeSession(overrides: Partial<PollSession> = {}): PollSession {
  return {
    id: "sess-1",
    pollId: "poll",
    state: "conversing",
    turnCount: 0,
    maxTurns: 6,
    messages: [],
    proposal: null,
    recordedOptionId: null,
    ...overrides,
  };
}

const RESULTS: PollResults = {
  pollId: "poll",
  totalVotes: 1,
  counts: THEMES.map((t, i) => ({
    optionId: t.optionId,
    label: t.label,
    count: i === 0 ? 1 : 0,
  })),
};

function renderCard(
  method: VotingMethodName,
  opts: {
    onLockIn?: (pairs: VotePair[]) => Promise<SaveOutcome>;
    draftPairs?: VotePair[] | null;
    session?: PollSession | null;
    results?: PollResults | null;
  } = {},
) {
  const onLockIn =
    opts.onLockIn ?? vi.fn(async (): Promise<SaveOutcome> => ({ ok: true }));
  const onAddOption = vi.fn(async () => ({
    ok: true as const,
    optionId: "new",
  }));
  const utils = render(
    <QuestionCard
      poll={makePoll(method)}
      session={opts.session === undefined ? makeSession() : opts.session}
      results={opts.results ?? null}
      draftPairs={opts.draftPairs ?? null}
      suggestedOption={null}
      focusRequest={0}
      busy={false}
      onLockIn={onLockIn}
      onAddOption={onAddOption}
    />,
  );
  return { ...utils, onLockIn, onAddOption };
}

const lockIn = () => screen.getByRole("button", { name: "Lock it in" });

afterEach(() => {
  cleanup();
});

describe("Question card answers", () => {
  it("single: one tap replaces the last, pointer saves exactly that pick", async () => {
    const user = userEvent.setup();
    const { onLockIn } = renderCard("single");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(lockIn()).toHaveProperty("disabled", true);
    expect(screen.getByText("Pick an answer first.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Fenced dog park/ }));
    await user.click(screen.getByRole("button", { name: /Other \/ Unsure/ }));
    expect(screen.queryByText("Pick an answer first.")).toBeNull();
    await user.click(lockIn());
    expect(onLockIn).toHaveBeenCalledWith([{ optionId: "other", value: 1 }]);
  });

  it("approval: keyboard taps several answers and saves them", async () => {
    const user = userEvent.setup();
    const { onLockIn } = renderCard("approval");
    expect(screen.getByText("Pick at least one answer first.")).toBeTruthy();

    screen.getByRole("button", { name: /Night trail lighting/ }).focus();
    await user.keyboard("{Enter}");
    await user.tab();
    await user.keyboard(" ");
    expect(
      screen
        .getByRole("button", { name: /Fenced dog park/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    await user.tab(); // Shaded benches
    await user.tab(); // Other / Unsure
    await user.tab(); // + Add an answer
    await user.tab(); // Lock it in
    expect(document.activeElement).toBe(lockIn());
    await user.keyboard("{Enter}");
    expect(onLockIn).toHaveBeenCalledWith([
      { optionId: "lighting", value: 1 },
      { optionId: "dog-park", value: 1 },
    ]);
  });

  it("ranked: shows numbers in tap order, re-numbers on undo, and saves ranks", async () => {
    const user = userEvent.setup();
    const { onLockIn } = renderCard("ranked");
    await user.click(screen.getByRole("button", { name: /Fenced dog park/ }));
    await user.click(screen.getByRole("button", { name: /Night trail/ }));
    await user.click(screen.getByRole("button", { name: /Shaded benches/ }));
    expect(
      screen.getByRole("button", { name: /Shaded benches.*#3/ }),
    ).toBeTruthy();

    // Undo #1: the others move up.
    await user.click(screen.getByRole("button", { name: /Fenced dog park/ }));
    expect(
      screen.getByRole("button", { name: /Night trail.*#1/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Shaded benches.*#2/ }),
    ).toBeTruthy();

    await user.click(lockIn());
    expect(onLockIn).toHaveBeenCalledWith([
      { optionId: "lighting", value: 1 },
      { optionId: "benches", value: 2 },
    ]);
  });

  it("score: taps a face per answer with pointer and keyboard, and saves the scores", async () => {
    const user = userEvent.setup();
    const { onLockIn } = renderCard("score");
    expect(screen.getByText("Rate at least one answer first.")).toBeTruthy();
    const lighting = screen.getByRole("group", {
      name: "Rate Night trail lighting",
    });
    await user.click(
      within(lighting).getByRole("button", { name: "4 out of 5" }),
    );
    const other = screen.getByRole("group", { name: "Rate Shaded benches" });
    within(other).getByRole("button", { name: "2 out of 5" }).focus();
    await user.keyboard("{Enter}");
    expect(
      within(other)
        .getByRole("button", { name: "2 out of 5" })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    await user.click(lockIn());
    expect(onLockIn).toHaveBeenCalledWith([
      { optionId: "lighting", value: 4 },
      { optionId: "benches", value: 2 },
    ]);
  });

  it("keeps the taps and shows an inline retry message when saving fails", async () => {
    const user = userEvent.setup();
    const onLockIn = vi
      .fn<(pairs: VotePair[]) => Promise<SaveOutcome>>()
      .mockResolvedValueOnce({ ok: false, error: "Save failed" })
      .mockResolvedValueOnce({ ok: true });
    renderCard("approval", { onLockIn });
    await user.click(screen.getByRole("button", { name: /Fenced dog park/ }));
    await user.click(lockIn());

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Not saved: Save failed. Your taps are still here.",
    );
    expect(
      screen
        .getByRole("button", { name: /Fenced dog park/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    await user.click(lockIn());
    expect(onLockIn).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("pre-fills a suggestion without saving it, and Change my answer reopens a saved ballot", async () => {
    const user = userEvent.setup();
    const { onLockIn, unmount } = renderCard("single", {
      draftPairs: [{ optionId: "dog-park", value: 1 }],
    });
    expect(screen.getByText(/We filled this in from the chat/)).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: /Fenced dog park/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(onLockIn).not.toHaveBeenCalled();
    unmount();

    renderCard("ranked", {
      session: makeSession({
        state: "recorded",
        recordedBallot: [
          { optionId: "benches", value: 2 },
          { optionId: "lighting", value: 1 },
        ],
      }),
      results: RESULTS,
    });
    expect(
      screen.getByRole("region", { name: "Live poll results" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Change my answer" }));
    expect(
      screen.getByRole("button", { name: /Night trail.*#1/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Shaded benches.*#2/ }),
    ).toBeTruthy();
  });

  it("adds a new answer from the inline row and picks it", async () => {
    const user = userEvent.setup();
    const { onAddOption } = renderCard("approval");
    await user.click(screen.getByRole("button", { name: "+ Add an answer" }));
    await user.type(screen.getByLabelText("New answer"), "Pickleball courts");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onAddOption).toHaveBeenCalledWith("Pickleball courts", undefined);
    expect(screen.queryByLabelText("New answer")).toBeNull();
  });

  it("explains why Lock it in is disabled before the session is ready", () => {
    renderCard("single", { session: null });
    expect(lockIn()).toHaveProperty("disabled", true);
    expect(lockIn().getAttribute("aria-describedby")).toBeTruthy();
    expect(screen.getByText("Getting the question ready…")).toBeTruthy();
  });
});

describe("Other / Unsure", () => {
  it.each([
    ["single", 1],
    ["approval", 1],
    ["ranked", 1],
    ["score", 1],
  ] as const)(
    "%s: is shown once below the others, is exclusive, and saves alone",
    async (method, value) => {
      const user = userEvent.setup();
      const { onLockIn } = renderCard(method);
      const buttons = screen.getAllByRole("button", {
        name: /Other \/ Unsure/,
      });
      expect(buttons).toHaveLength(1);
      expect(
        screen.queryByRole("group", { name: "Rate Other / Unsure" }),
      ).toBeNull();

      // Pick something else first, then Unsure clears it.
      if (method === "score") {
        const g = screen.getByRole("group", { name: "Rate Fenced dog park" });
        await user.click(within(g).getByRole("button", { name: "3 out of 5" }));
      } else {
        await user.click(
          screen.getByRole("button", { name: /Fenced dog park/ }),
        );
      }
      await user.click(buttons[0]!);
      expect(screen.queryAllByRole("button", { pressed: true })).toHaveLength(
        1,
      );
      await user.click(lockIn());
      expect(onLockIn).toHaveBeenLastCalledWith([{ optionId: "other", value }]);

      // Picking another answer clears Unsure.
      if (method === "score") {
        const g = screen.getByRole("group", { name: "Rate Shaded benches" });
        await user.click(within(g).getByRole("button", { name: "5 out of 5" }));
      } else {
        await user.click(
          screen.getByRole("button", { name: /Shaded benches/ }),
        );
      }
      expect(buttons[0]!.getAttribute("aria-pressed")).toBe("false");
    },
  );
});

describe("questionAnswer helpers", () => {
  it("round-trips pairs for every method and drops unknown options", () => {
    const valid = new Set(["a", "b"]);
    const ranked = answerFromPairs(
      "ranked",
      [
        { optionId: "b", value: 1 },
        { optionId: "zz", value: 2 },
        { optionId: "a", value: 3 },
      ],
      valid,
    );
    expect(pairsFromAnswer("ranked", ranked)).toEqual([
      { optionId: "b", value: 1 },
      { optionId: "a", value: 2 },
    ]);
    const score = answerFromPairs(
      "score",
      [{ optionId: "a", value: 3 }],
      valid,
    );
    expect(pairsFromAnswer("score", score)).toEqual([
      { optionId: "a", value: 3 },
    ]);
  });

  it("respects maxSelections and lets a second face tap clear a score", () => {
    expect(tapOption("approval", ["a", "b"], "c", 2)).toEqual(["a", "b"]);
    expect(tapOption("single", ["a"], "b")).toEqual(["b"]);
    expect(tapScore({ picked: [], scores: { a: 3 } }, "a", 3)).toEqual({
      picked: [],
      scores: {},
    });
    expect(scoreFace(1, 1, 5)).not.toBe(scoreFace(5, 1, 5));
  });
});
