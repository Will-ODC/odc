import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  generatePollDraft,
  publishPollDraft,
  startCreationSession,
  type CreationApiError,
} from "../src/api.js";
import { PollPreview } from "../src/PollPreview.js";

const PROMPT = "Which park improvements should we fund first?";
const LABELS = ["Shade trees", "Bench seating", "Trail lighting"];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("PollPreview", () => {
  it("supports single-choice switching, exclusive Other / Unsure, and makes zero network requests", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const user = userEvent.setup();
    render(<PollPreview method="single" prompt={PROMPT} labels={LABELS} />);

    expect(screen.getByText("Practice only. No votes are saved.")).toBeTruthy();
    const trees = screen.getByLabelText("Shade trees") as HTMLInputElement;
    const benches = screen.getByLabelText("Bench seating") as HTMLInputElement;
    const unsure = screen.getByLabelText("Other / Unsure") as HTMLInputElement;

    await user.click(trees);
    expect(trees.checked).toBe(true);
    await user.click(benches);
    expect(trees.checked).toBe(false);
    expect(benches.checked).toBe(true);
    await user.click(unsure);
    expect(unsure.checked).toBe(true);
    expect(benches.checked).toBe(false);
    await user.click(trees);
    expect(trees.checked).toBe(true);
    expect(unsure.checked).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("supports approval multi-select with exclusive Other / Unsure", async () => {
    const user = userEvent.setup();
    render(<PollPreview method="approval" prompt={PROMPT} labels={LABELS} />);

    const trees = screen.getByLabelText("Shade trees") as HTMLInputElement;
    const lighting = screen.getByLabelText(
      "Trail lighting",
    ) as HTMLInputElement;
    const unsure = screen.getByLabelText("Other / Unsure") as HTMLInputElement;

    await user.click(trees);
    await user.click(lighting);
    expect(trees.checked).toBe(true);
    expect(lighting.checked).toBe(true);
    await user.click(unsure);
    expect(unsure.checked).toBe(true);
    expect(trees.checked).toBe(false);
    expect(lighting.checked).toBe(false);
    await user.click(trees);
    expect(trees.checked).toBe(true);
    expect(unsure.checked).toBe(false);
  });

  it("supports ranked keyboard/button moves with live announcements, drag-and-drop, and exclusive Other / Unsure", async () => {
    const user = userEvent.setup();
    render(<PollPreview method="ranked" prompt={PROMPT} labels={LABELS} />);

    expect(
      (
        screen.getByRole("button", {
          name: "Move Shade trees up",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      (
        screen.getByRole("button", {
          name: "Move Trail lighting down",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    // Keyboard activation moves Bench seating up to position 1 and announces it.
    const moveBenchUp = screen.getByRole("button", {
      name: "Move Bench seating up",
    });
    moveBenchUp.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("status").textContent).toBe(
      "Bench seating moved to position 1",
    );
    expect(screen.getByText("1. Bench seating")).toBeTruthy();
    expect(screen.getByText("2. Shade trees")).toBeTruthy();

    // Pointer drag-and-drop moves item at index 2 (Trail lighting) to index 0.
    const rows = document.querySelectorAll(".create-choice-row[draggable]");
    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (k: string, v: string) => data.set(k, v),
      getData: (k: string) => data.get(k) ?? "",
    };
    fireEvent.dragStart(rows[2]!, { dataTransfer });
    fireEvent.dragOver(rows[0]!, { dataTransfer });
    fireEvent.drop(rows[0]!, { dataTransfer });
    expect(screen.getByRole("status").textContent).toBe(
      "Trail lighting moved to position 1",
    );

    // Other / Unsure hides rank numbers; moving clears Other / Unsure.
    const unsure = screen.getByLabelText("Other / Unsure") as HTMLInputElement;
    await user.click(unsure);
    expect(unsure.checked).toBe(true);
    expect(screen.queryByText(/^1\. /)).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Move Trail lighting down" }),
    );
    expect(unsure.checked).toBe(false);
    expect(screen.getByText("2. Trail lighting")).toBeTruthy();
  });

  it("supports score ratings 1-5, exclusive Other / Unsure, and resets trial ballot on format or option count changes", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <PollPreview method="score" prompt={PROMPT} labels={LABELS} />,
    );

    const treesRate = screen.getByLabelText(
      "Rate Shade trees from 1 to 5",
    ) as HTMLSelectElement;
    const unsure = screen.getByLabelText("Other / Unsure") as HTMLInputElement;

    await user.selectOptions(treesRate, "4");
    expect(treesRate.value).toBe("4");
    await user.click(unsure);
    expect(unsure.checked).toBe(true);
    expect(treesRate.value).toBe("0");
    await user.selectOptions(treesRate, "5");
    expect(unsure.checked).toBe(false);
    expect(treesRate.value).toBe("5");

    // Switching format resets the trial ballot cleanly.
    rerender(<PollPreview method="single" prompt={PROMPT} labels={LABELS} />);
    expect(
      (screen.getByLabelText("Shade trees") as HTMLInputElement).checked,
    ).toBe(false);

    // Changing only the choice count while keeping the same format resets order.
    rerender(<PollPreview method="ranked" prompt={PROMPT} labels={LABELS} />);
    await user.click(
      screen.getByRole("button", { name: "Move Bench seating up" }),
    );
    expect(screen.getByText("1. Bench seating")).toBeTruthy();
    rerender(
      <PollPreview
        method="ranked"
        prompt={PROMPT}
        labels={[...LABELS, "Water fountain"]}
      />,
    );
    expect(screen.getByText("1. Shade trees")).toBeTruthy();
    expect(screen.getByText("4. Water fountain")).toBeTruthy();
    rerender(
      <PollPreview
        method="ranked"
        prompt={PROMPT}
        labels={["Only A", "Only B"]}
      />,
    );
    expect(screen.getByText("1. Only A")).toBeTruthy();
    expect(screen.getByText("2. Only B")).toBeTruthy();
    expect(screen.queryByText(/Choice 3/)).toBeNull();
  });
});

describe("Q-047 creation API helpers", () => {
  it("sends no-store same-origin POSTs, surfaces 409 match conflicts, and emits signed-out on 401", async () => {
    const signedOut = vi.fn();
    window.addEventListener("poll-agent:signed-out", signedOut);
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/poll-drafts/session") {
        return Response.json({ proof: "hmac-proof" });
      }
      if (url === "/api/poll-drafts") {
        return Response.json(
          { error: "similar", match: { id: "p-1", prompt: PROMPT } },
          { status: 409 },
        );
      }
      return Response.json({ error: "sign_in_required" }, { status: 401 });
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      const session = await startCreationSession("nonce-1");
      expect(session.proof).toBe("hmac-proof");
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/poll-drafts/session",
        expect.objectContaining({
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
        }),
      );

      let conflict: CreationApiError | undefined;
      try {
        await generatePollDraft({
          nonce: "nonce-1",
          proof: "hmac-proof",
          idea: PROMPT,
        });
      } catch (err) {
        conflict = err as CreationApiError;
      }
      expect(conflict?.status).toBe(409);
      expect(conflict?.code).toBe("similar");
      expect(conflict?.match).toEqual({ id: "p-1", prompt: PROMPT });

      await expect(
        publishPollDraft({
          nonce: "nonce-1",
          proof: "hmac-proof",
          requestId: "req-1",
          draft: {
            title: "Parks",
            prompt: PROMPT,
            method: "single",
            labels: LABELS,
          },
          confirmed: true,
        }),
      ).rejects.toMatchObject({ status: 401, code: "sign_in_required" });
      expect(signedOut).toHaveBeenCalledTimes(1);

      fetchMock.mockRejectedValueOnce(new TypeError("offline"));
      await expect(startCreationSession("nonce-2")).rejects.toMatchObject({
        status: 0,
        message:
          "Could not reach the poll server. Check your connection and try again.",
      });
    } finally {
      window.removeEventListener("poll-agent:signed-out", signedOut);
    }
  });
});
