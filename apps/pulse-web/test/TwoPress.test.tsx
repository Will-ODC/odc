// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { TwoPress } from "../src/components/TwoPress.js";

afterEach(cleanup);

it("uses the shared small and quiet buttons and restores focus when cancelled", async () => {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(
    <TwoPress
      variant="secondary"
      label="Sign out"
      question="Sign out on every device?"
      confirmLabel="Sign out everywhere"
      pendingLabel="Signing out…"
      progress={{ status: "idle" }}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />,
  );
  const user = userEvent.setup();
  const start = () => screen.getByRole("button", { name: "Sign out" });
  expect(start().classList.contains("btn--small")).toBe(true);
  await user.tab();
  await user.keyboard("{Enter}");
  const group = within(screen.getByRole("group", { name: "Sign out" }));
  const confirm = group.getByRole("button", { name: "Sign out everywhere" });
  expect(confirm.classList.contains("btn--small")).toBe(true);
  expect(document.activeElement).toBe(confirm);
  await user.tab();
  const cancel = group.getByRole("button", { name: "Cancel" });
  expect(document.activeElement).toBe(cancel);
  expect(cancel.classList.contains("btn--quiet")).toBe(true);
  expect(cancel.classList.contains("two-press__cancel")).toBe(true);
  await user.keyboard("{Enter}");
  expect(onConfirm).not.toHaveBeenCalled();
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(start());
});
