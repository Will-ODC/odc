// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PostedBanner } from "../src/components/PostedBanner.js";

afterEach(cleanup);

const URL_ = "https://pulse.test/?poll=garden";

function useClipboard(clipboard: unknown) {
  Object.defineProperty(globalThis.navigator, "clipboard", {
    value: clipboard,
    configurable: true,
  });
}

describe("the line over a question just posted", () => {
  it("copies the address and says so politely", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(() => Promise.resolve());
    useClipboard({ writeText });
    render(<PostedBanner url={URL_} onDismiss={() => {}} />);
    expect(screen.getByText(/Your question is live/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    expect(writeText).toHaveBeenCalledWith(URL_);
    const copied = await screen.findByRole("button", { name: "Copied" });
    expect(document.activeElement).toBe(copied);
    expect(screen.getByRole("status").textContent).toBe("Copied");
  });

  it("says Copied afresh on a second copy", async () => {
    const user = userEvent.setup();
    let finish: () => void = () => {};
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    useClipboard({ writeText });
    render(<PostedBanner url={URL_} onDismiss={() => {}} />);
    const status = screen.getByRole("status");
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    await act(async () => finish());
    expect(status.textContent).toBe("Copied");
    await user.click(screen.getByRole("button", { name: "Copied" }));
    // Emptied while copying, so "Copied" is new text to read out again.
    expect(status.textContent).toBe("");
    await act(async () => finish());
    expect(status.textContent).toBe("Copied");
  });

  it("restores Copy link after three seconds without moving focus", async () => {
    vi.useFakeTimers();
    try {
      useClipboard({ writeText: () => Promise.resolve() });
      render(<PostedBanner url={URL_} onDismiss={() => {}} />);
      const button = screen.getByRole("button", { name: "Copy link" });
      button.focus();
      await act(async () => fireEvent.click(button));
      expect(screen.getByRole("button", { name: "Copied" })).toBe(button);
      act(() => vi.advanceTimersByTime(2999));
      expect(screen.getByRole("button", { name: "Copied" })).toBe(button);
      act(() => vi.advanceTimersByTime(1));
      expect(screen.getByRole("button", { name: "Copy link" })).toBe(button);
      expect(document.activeElement).toBe(button);
      expect(screen.getByRole("status").textContent).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("selects the address in a read-only field when there is no clipboard", async () => {
    const user = userEvent.setup();
    useClipboard(undefined);
    render(<PostedBanner url={URL_} onDismiss={() => {}} />);
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    const field = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Link to your question",
    });
    expect(field.readOnly).toBe(true);
    expect(field.value).toBe(URL_);
    await waitFor(() => {
      expect(field.selectionStart).toBe(0);
      expect(field.selectionEnd).toBe(URL_.length);
    });
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
  });

  it("falls back to the field when the clipboard refuses", async () => {
    const user = userEvent.setup();
    useClipboard({ writeText: () => Promise.reject(new Error("denied")) });
    render(<PostedBanner url={URL_} onDismiss={() => {}} />);
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    expect(
      await screen.findByRole("textbox", { name: "Link to your question" }),
    ).toBeTruthy();
  });

  it("can be dismissed", async () => {
    const onDismiss = vi.fn();
    render(<PostedBanner url={URL_} onDismiss={onDismiss} />);
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
