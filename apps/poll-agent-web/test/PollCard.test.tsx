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
import type {
  MethodParams,
  PollResults,
  VotePair,
  VotingMethodName,
} from "../src/api.js";
import { PollCard, type SaveOutcome } from "../src/PollCard.js";

const THEMES = [
  { optionId: "lighting", label: "Night trail lighting", summary: "" },
  { optionId: "dog-park", label: "Fenced dog park", summary: "" },
  { optionId: "benches", label: "Shaded benches", summary: "" },
  { optionId: "other", label: "Other / Unsure", summary: "" },
];

const COPY = {
  hello: "Hi",
  reveal: "You're with {share} of voters on {option}.",
  thanks: "Thanks for voting.",
  next: "Ready for the next poll?",
};

function renderCard(
  method: VotingMethodName,
  opts: {
    params?: MethodParams;
    onSaveVote?: (pairs: VotePair[]) => Promise<SaveOutcome>;
    draftPairs?: VotePair[];
    savedBallot?: VotePair[];
    results?: PollResults | null;
    startEditing?: boolean;
    busy?: boolean;
  } = {},
) {
  const onSaveVote =
    opts.onSaveVote ?? vi.fn(async (): Promise<SaveOutcome> => ({ ok: true }));
  const onClearDraft = vi.fn();
  const onAddOption = vi.fn(async () => ({
    ok: true as const,
    optionId: "benches",
  }));
  const card = (savedBallot = opts.savedBallot ?? null) => (
    <PollCard
      poll={{
        id: `poll-${method}`,
        title: "Riverside Park",
        prompt: "What should we fund first?",
        method,
        ...(opts.params ? { methodParams: opts.params } : {}),
        optionCount: THEMES.length,
        themes: THEMES,
      }}
      savedBallot={savedBallot}
      results={opts.results ?? null}
      copy={COPY}
      draftPairs={opts.draftPairs ?? null}
      suggestedOption={null}
      focusRequest={0}
      startEditing={opts.startEditing ?? false}
      busy={opts.busy ?? false}
      onSaveVote={onSaveVote}
      onClearDraft={onClearDraft}
      onDismissOption={vi.fn()}
      onAddOption={onAddOption}
    />
  );
  const { rerender } = render(card());
  return {
    onSaveVote,
    onAddOption,
    onClearDraft,
    updateVote: (ballot: VotePair[]) => rerender(card(ballot)),
  };
}

const confirmVote = () => screen.getByRole("button", { name: /Confirm/ });
const status = () => document.querySelector(".pc-status")!;
/** After an async add or save, focus moves one render later. */
const focused = (el: HTMLElement) =>
  waitFor(() => expect(document.activeElement).toBe(el));
const checked = (el: HTMLElement) =>
  el.getAttribute("aria-checked") ?? el.getAttribute("aria-pressed");

afterEach(cleanup);

describe("Poll card answers", () => {
  it.each(["{Enter}", "[Space]"])(
    "single: %s saves the tabbed-to tile",
    async (key) => {
      const user = userEvent.setup();
      const { onSaveVote } = renderCard("single");
      const group = screen.getByRole("group", {
        name: "What should we fund first?",
        description: "Tap an answer to vote.",
      });
      expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();

      const tile = within(group).getByRole("button", {
        name: /Night trail lighting/,
        pressed: false,
      });
      await user.tab();
      expect(document.activeElement).toBe(tile);
      await user.keyboard(key);
      expect(onSaveVote).toHaveBeenCalledWith([
        { optionId: "lighting", value: 1 },
      ]);
      expect(onSaveVote).toHaveBeenCalledTimes(1);
    },
  );

  it("single: double-tapping Other / Unsure saves once while tiles are disabled", async () => {
    const user = userEvent.setup();
    let finishSave!: (outcome: SaveOutcome) => void;
    const pending = new Promise<SaveOutcome>((resolve) => {
      finishSave = resolve;
    });
    const onSaveVote = vi.fn(() => pending);
    renderCard("single", { onSaveVote });

    const unsure = screen.getByRole("button", { name: /Other \/ Unsure/ });
    await user.dblClick(unsure);
    expect(onSaveVote).toHaveBeenCalledTimes(1);
    expect(onSaveVote).toHaveBeenCalledWith([{ optionId: "other", value: 1 }]);
    const tiles = within(screen.getByRole("group")).getAllByRole("button");
    for (const tile of tiles) {
      expect(tile).toHaveProperty("disabled", true);
    }
    expect(status().textContent).toBe("Saving your vote…");
    await act(async () => finishSave({ ok: true }));
  });

  it("single: a failed save clears the highlight and allows a tile retry", async () => {
    const user = userEvent.setup();
    const onSaveVote = vi
      .fn<(pairs: VotePair[]) => Promise<SaveOutcome>>()
      .mockImplementationOnce(async () => {
        // Browsers drop focus from a disabled tile. jsdom does not.
        (document.activeElement as HTMLElement).blur();
        return { ok: false, error: "Request failed (500)" };
      })
      .mockResolvedValueOnce({ ok: true });
    renderCard("single", {
      onSaveVote,
      draftPairs: [{ optionId: "dog-park", value: 1 }],
    });
    const tile = screen.getByRole("button", { name: /Fenced dog park/ });
    await user.click(tile);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Your vote didn't save.",
    );
    expect(screen.queryAllByRole("button", { pressed: true })).toHaveLength(0);
    expect(tile).toHaveProperty("disabled", false);
    await focused(tile);
    await user.click(tile);
    expect(onSaveVote).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("approval: checkboxes by keyboard, and a tap past the limit explains itself", async () => {
    const user = userEvent.setup();
    const { onSaveVote } = renderCard("approval", {
      params: { maxSelections: 2 },
    });
    expect(status().textContent).toBe("Pick an answer to confirm.");
    expect(confirmVote()).toHaveProperty("disabled", true);
    screen.getByRole("checkbox", { name: /Night trail lighting/ }).focus();
    await user.keyboard("{Enter}");
    await user.tab();
    await user.keyboard(" ");
    await user.tab();
    await user.keyboard(" ");
    expect(status().textContent).toBe(
      "2 of 2 picked. Untick one to pick another.",
    );
    expect(
      checked(screen.getByRole("checkbox", { name: /Shaded benches/ })),
    ).toBe("false");
    await user.tab(); // Other / Unsure
    await user.tab(); // + Add an answer
    await user.tab(); // Confirm
    expect(document.activeElement).toBe(confirmVote());
    expect(onSaveVote).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(onSaveVote).toHaveBeenCalledWith([
      { optionId: "lighting", value: 1 },
      { optionId: "dog-park", value: 1 },
    ]);
  });

  it("ranked: shows 1st/2nd and the next number, re-numbers on undo, saves ranks", async () => {
    const user = userEvent.setup();
    const { onSaveVote } = renderCard("ranked");
    const row = (name: RegExp) => screen.getByRole("button", { name });
    expect(row(/Shaded benches Tap to make it 1st/)).toBeTruthy();
    await user.click(row(/Fenced dog park/));
    await user.click(row(/Night trail/));
    await user.click(row(/Shaded benches/));
    expect(row(/Shaded benches Your 3rd choice/)).toBeTruthy();

    await user.click(row(/Fenced dog park/));
    expect(row(/Night trail lighting Your 1st choice/)).toBeTruthy();
    expect(row(/Fenced dog park Tap to make it 3rd/)).toBeTruthy();
    expect(onSaveVote).not.toHaveBeenCalled();
    await user.click(confirmVote());
    expect(onSaveVote).toHaveBeenCalledWith([
      { optionId: "lighting", value: 1 },
      { optionId: "benches", value: 2 },
    ]);
  });

  it("score: line faces from the poll's own range, by pointer and keyboard", async () => {
    const user = userEvent.setup();
    const { onSaveVote } = renderCard("score", {
      params: { minScore: 1, maxScore: 5 },
    });
    expect(status().textContent).toBe("Rate at least one to confirm.");
    const rate = (label: string) =>
      screen.getByRole("radiogroup", { name: `Rate ${label}` });
    const lighting = rate("Night trail lighting");
    expect(within(lighting).getAllByRole("radio")).toHaveLength(5);
    expect(lighting.querySelector("svg")).toBeTruthy();
    await user.click(
      within(lighting).getByRole("radio", { name: "4 out of 5" }),
    );
    within(rate("Shaded benches"))
      .getByRole("radio", { name: "2 out of 5" })
      .focus();
    await user.keyboard("{Enter}");
    expect(status().textContent).toBe("2 of 3 rated.");
    expect(onSaveVote).not.toHaveBeenCalled();
    await user.click(confirmVote());
    expect(onSaveVote).toHaveBeenCalledWith([
      { optionId: "lighting", value: 4 },
      { optionId: "benches", value: 2 },
    ]);
  });

  it("score 0 to 10: eleven faces, and Other / Unsure saves the minimum", async () => {
    const user = userEvent.setup();
    const { onSaveVote } = renderCard("score", {
      params: { minScore: 0, maxScore: 10 },
    });
    const group = screen.getByRole("radiogroup", {
      name: "Rate Fenced dog park",
    });
    const faces = within(group).getAllByRole("radio");
    expect(faces).toHaveLength(11);
    expect(faces[0]!.getAttribute("aria-label")).toBe("0 out of 10");
    expect(faces[10]!.getAttribute("aria-label")).toBe("10 out of 10");
    await user.click(faces[7]!);
    await user.click(screen.getByRole("checkbox", { name: /Other \/ Unsure/ }));
    expect(checked(faces[7]!)).toBe("false");
    await user.click(confirmVote());
    expect(onSaveVote).toHaveBeenCalledWith([{ optionId: "other", value: 0 }]);
  });

  it("score: each scale is one tab stop, and arrow keys move the rating", async () => {
    const user = userEvent.setup();
    renderCard("score", { params: { minScore: 1, maxScore: 3 } });
    const faces = (label: string) =>
      within(
        screen.getByRole("radiogroup", { name: `Rate ${label}` }),
      ).getAllByRole("radio");
    const [one, two, three] = faces("Night trail lighting");
    const press = async (key: string, face: HTMLElement | undefined) => {
      await user.keyboard(key);
      expect(document.activeElement).toBe(face);
      expect(checked(face!)).toBe("true");
      expect(status().textContent).toBe("1 of 3 rated.");
    };
    await user.tab();
    expect(document.activeElement).toBe(one);
    expect(checked(one!)).toBe("false");
    await press("{ArrowRight}", two);
    await press("{ArrowDown}", three);
    await press("{ArrowRight}", one);
    await press("{ArrowLeft}", three);
    await press("{ArrowUp}", two);
    // Cmd, Alt and Ctrl with an arrow belong to the browser, such as Back.
    await press("{Meta>}{ArrowLeft}{/Meta}", two);
    await press("{Alt>}{ArrowLeft}{/Alt}", two);
    await press("{Control>}{ArrowLeft}{/Control}", two);
    await user.tab();
    expect(document.activeElement).toBe(faces("Fenced dog park")[0]);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(two);
  });

  it("score: an arrow key keeps a rating it lands on, and a one-step scale ignores arrows", async () => {
    const user = userEvent.setup();
    renderCard("score", { params: { minScore: 1, maxScore: 2 } });
    const [one, two] = screen.getAllByRole("radio");
    await user.click(two!);
    one!.focus();
    await user.keyboard("{ArrowRight}");
    expect(checked(two!)).toBe("true");
    cleanup();
    renderCard("score", { params: { minScore: 3, maxScore: 3 } });
    const only = screen.getAllByRole("radio")[0]!;
    only.focus();
    await user.keyboard("{ArrowRight}");
    expect(checked(only)).toBe("false");
  });

  it("score: moves focus to the scale of an answer just added", async () => {
    const user = userEvent.setup();
    const { onAddOption } = renderCard("score");
    await user.click(screen.getByRole("button", { name: "+ Add an answer" }));
    await user.type(screen.getByLabelText("New answer"), "Shaded benches");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onAddOption).toHaveBeenCalledTimes(1);
    const scale = screen.getByRole("radiogroup", {
      name: "Rate Shaded benches",
    });
    await focused(within(scale).getAllByRole("radio")[0]!);
  });

  it("keeps the taps and shows a plain retry message when saving fails", async () => {
    const user = userEvent.setup();
    const onSaveVote = vi
      .fn<(pairs: VotePair[]) => Promise<SaveOutcome>>()
      .mockImplementationOnce(async () => {
        (document.activeElement as HTMLElement).blur();
        return { ok: false, error: "Request failed (500)" };
      })
      .mockResolvedValueOnce({ ok: true });
    renderCard("approval", { onSaveVote });
    await user.click(screen.getByRole("checkbox", { name: /Fenced dog park/ }));
    await user.click(confirmVote());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "Your vote didn't save. Check your connection and tap Confirm again.",
    );
    await focused(confirmVote());
    expect(
      checked(screen.getByRole("checkbox", { name: /Fenced dog park/ })),
    ).toBe("true");
    await user.click(confirmVote());
    expect(onSaveVote).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["single", { ok: true }],
    ["single", { ok: false, error: "Request failed (500)" }],
    ["approval", { ok: true }],
    ["approval", { ok: false, error: "Request failed (500)" }],
  ] as const)(
    "%s: leaves focus where the voter moved it during a save (%o)",
    async (method, outcome) => {
      const user = userEvent.setup();
      let finish!: (outcome: SaveOutcome) => void;
      renderCard(method, {
        onSaveVote: () => new Promise((resolve) => (finish = resolve)),
      });
      render(<input aria-label="Elsewhere" />);
      await user.click(screen.getByText("Fenced dog park"));
      if (method === "approval") await user.click(confirmVote());
      const elsewhere = screen.getByLabelText("Elsewhere");
      await user.click(elsewhere);
      await act(async () => finish(outcome));
      expect(document.activeElement).toBe(elsewhere);
    },
  );

  it("a failed save leaves focus in an open New answer field", async () => {
    const user = userEvent.setup();
    let finish!: (outcome: SaveOutcome) => void;
    renderCard("approval", {
      onSaveVote: () => new Promise((resolve) => (finish = resolve)),
    });
    await user.click(screen.getByRole("button", { name: "+ Add an answer" }));
    await user.click(screen.getByText("Fenced dog park"));
    await user.click(confirmVote());
    const field = screen.getByLabelText("New answer");
    await user.click(field);
    await act(async () => finish({ ok: false, error: "Request failed (500)" }));
    expect(document.activeElement).toBe(field);
  });

  it("describes a chat suggestion without saving it", () => {
    const { onSaveVote } = renderCard("single", {
      draftPairs: [{ optionId: "dog-park", value: 1 }],
    });
    const note = screen.getByText(/We filled this in from the chat/);
    const group = screen.getByRole("group");
    expect(group.getAttribute("aria-describedby")).toContain(note.id);
    const tile = screen.getByRole("button", {
      name: /Fenced dog park/,
      pressed: false,
    });
    expect(tile.querySelector(".pc-mark")).toBeNull();
    expect(screen.queryByText("Tap an answer to vote.")).toBeNull();
    expect(status().textContent).toBe("Tap Fenced dog park to vote.");
    expect(onSaveVote).not.toHaveBeenCalled();
  });

  it("clears a pending chat draft and returns to results when the voter taps their saved pick", async () => {
    const user = userEvent.setup();
    const { onSaveVote, onClearDraft } = renderCard("single", {
      savedBallot: [{ optionId: "lighting", value: 1 }],
      draftPairs: [{ optionId: "dog-park", value: 1 }],
    });
    expect(
      screen.getByRole("button", { name: /Fenced dog park/, pressed: false }),
    ).toBeTruthy();
    await user.click(
      screen.getByRole("button", {
        name: /Night trail lighting/,
        pressed: true,
      }),
    );
    expect(onClearDraft).toHaveBeenCalledTimes(1);
    expect(onSaveVote).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Change my vote" })).toBeTruthy();
  });

  it("drops the pick-limit note once the vote is saved", async () => {
    const user = userEvent.setup();
    const { updateVote } = renderCard("approval", {
      params: { maxSelections: 2 },
    });
    for (const name of [/lighting/, /dog park/, /benches/]) {
      await user.click(screen.getByRole("checkbox", { name }));
    }
    expect(status().textContent).toContain("Untick one");
    await user.click(confirmVote());
    updateVote([
      { optionId: "lighting", value: 1 },
      { optionId: "dog-park", value: 1 },
    ]);
    await user.click(screen.getByRole("button", { name: "Change my vote" }));
    expect(status().textContent).toBe("2 picked.");
    expect(screen.queryByText("Results after you vote")).toBeNull();
  });

  it("shows a saved ballot as results; Change my vote focuses the first ticked answer", async () => {
    const user = userEvent.setup();
    renderCard("ranked", {
      savedBallot: [
        { optionId: "benches", value: 2 },
        { optionId: "dog-park", value: 1 },
      ],
      results: {
        pollId: "poll-ranked",
        totalVotes: 4,
        counts: [
          { optionId: "dog-park", label: "Fenced dog park", count: 3 },
          { optionId: "benches", label: "Shaded benches", count: 1 },
        ],
      },
    });
    expect(screen.getByText("Thanks for voting.")).toBeTruthy();
    expect(screen.getByText("4 votes")).toBeTruthy();
    const region = screen.getByRole("region", { name: "Poll results" });
    expect(region.textContent).toContain("Fenced dog park · your 1st");
    expect(screen.queryByRole("button", { name: /Confirm/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Change my vote" }));
    expect(document.activeElement?.textContent).toContain(
      "Fenced dog park1Your 1st choice",
    );
  });

  it("reveals the share agreeing with a single pick, with bars and the pick marked", () => {
    renderCard("single", {
      savedBallot: [{ optionId: "lighting", value: 1 }],
      results: {
        pollId: "poll-single",
        totalVotes: 3,
        counts: [
          {
            optionId: "lighting",
            label: "Night trail lighting",
            count: 2,
            share: 0.6667,
          },
          {
            optionId: "dog-park",
            label: "Fenced dog park",
            count: 1,
            share: 0.3333,
          },
        ],
      },
    });
    expect(
      screen.getByText("You're with 67% of voters on Night trail lighting."),
    ).toBeTruthy();
    const mine = document.querySelector(".pc-bar.mine")!;
    expect(mine.textContent).toContain("Night trail lighting · your pick67%");
    expect(
      document.querySelector<HTMLElement>(".pc-bar.mine .pc-bar-fill")!.style
        .width,
    ).toBe("67%");
  });

  it("ticks and focuses a newly added answer", async () => {
    const user = userEvent.setup();
    const { onAddOption } = renderCard("approval");
    await user.click(screen.getByRole("button", { name: "+ Add an answer" }));
    await user.type(screen.getByLabelText("New answer"), "Pickleball courts");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onAddOption).toHaveBeenCalledWith("Pickleball courts", undefined);
    const added = screen.getByRole("checkbox", { name: /Shaded benches/ });
    await focused(added);
    expect(checked(added)).toBe("true");
  });

  it("starts editing a saved single pick and saves the replacement on tap", async () => {
    const user = userEvent.setup();
    const { onSaveVote } = renderCard("single", {
      savedBallot: [{ optionId: "lighting", value: 1 }],
      startEditing: true,
    });
    expect(
      screen.getByRole("button", { name: /Night trail/, pressed: true }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Change my vote" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /Fenced dog park/ }));
    expect(onSaveVote).toHaveBeenCalledWith([
      { optionId: "dog-park", value: 1 },
    ]);
  });

  it.each([true, false])(
    "keeps approval changes when the saved ballot arrives late (opened directly: %s)",
    async (startEditing) => {
      const user = userEvent.setup();
      const { onSaveVote, updateVote } = renderCard("approval", {
        startEditing,
        ...(startEditing
          ? {}
          : { savedBallot: [{ optionId: "lighting", value: 1 }] }),
      });
      if (!startEditing) {
        await user.click(
          screen.getByRole("button", { name: "Change my vote" }),
        );
        await user.click(screen.getByRole("checkbox", { name: /Night trail/ }));
      }
      const lighting = screen.getByRole("checkbox", { name: /Night trail/ });
      const dogPark = screen.getByRole("checkbox", { name: /Fenced dog park/ });
      await user.click(dogPark);
      updateVote([{ optionId: "benches", value: 1 }]);
      expect(checked(lighting)).toBe("false");
      expect(checked(dogPark)).toBe("true");
      await user.click(confirmVote());
      expect(onSaveVote).toHaveBeenCalledWith([
        { optionId: "dog-park", value: 1 },
      ]);
    },
  );

  it("shows a loading message while busy and for pending results", () => {
    renderCard("single", { busy: true });
    expect(status().textContent).toBe("Getting the question ready…");
    expect(
      screen.getByRole("button", { name: /Fenced dog park/ }),
    ).toHaveProperty("disabled", true);
    cleanup();
    renderCard("single", { savedBallot: [{ optionId: "other", value: 1 }] });
    expect(screen.getByText("Thanks for voting.")).toBeTruthy();
    expect(screen.getByText("Loading results…")).toBeTruthy();
  });
});

describe("Other / Unsure", () => {
  it.each(["approval", "ranked"] as const)(
    "%s: shown once, last, clears the others and saves alone",
    async (method) => {
      const user = userEvent.setup();
      const { onSaveVote } = renderCard(method);
      const rows = Array.from(document.querySelectorAll(".pc-answers button"));
      expect(rows.at(-1)!.textContent).toContain(
        "Other / UnsurePicking this clears the others.",
      );
      const other = rows.at(-1) as HTMLElement;
      await user.click(rows[1] as HTMLElement);
      await user.click(other);
      expect(
        document.querySelectorAll("[aria-checked=true],[aria-pressed=true]"),
      ).toHaveLength(1);
      await user.click(confirmVote());
      expect(onSaveVote).toHaveBeenLastCalledWith([
        { optionId: "other", value: 1 },
      ]);
      await user.click(rows[2] as HTMLElement);
      expect(checked(other)).toBe("false");
    },
  );
});
