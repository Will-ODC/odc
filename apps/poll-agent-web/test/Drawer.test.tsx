import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Drawer } from "../src/Drawer.js";

afterEach(() => {
  cleanup();
  document.body.style.overflow = "";
});

function Harness({ docked = false }: { docked?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls="test-drawer"
        onClick={() => setOpen((v) => !v)}
      >
        Toggle drawer
      </button>
      <main>Behind content</main>
      <Drawer
        id="test-drawer"
        open={open}
        onClose={() => setOpen(false)}
        title="Side panel"
        docked={docked}
      >
        <input aria-label="First field" />
        <button type="button">Action</button>
        <iframe title="Persistent frame" />
      </Drawer>
    </div>
  );
}

describe("Drawer", () => {
  it("keeps children mounted while closed, traps focus in modal mode, and returns focus on Escape", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const trigger = screen.getByRole("button", { name: "Toggle drawer" });
    const panel = document.getElementById("test-drawer")!;
    const frameBefore = panel.querySelector("iframe")!;
    expect(panel.getAttribute("aria-hidden")).toBe("true");
    expect(panel.hasAttribute("inert")).toBe(true);
    expect(screen.queryByRole("dialog", { name: "Side panel" })).toBeNull();

    await user.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Side panel" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(
      screen.getByText("Behind content").closest("[inert]"),
    ).not.toBeNull();
    expect(document.body.style.overflow).toBe("hidden");

    const closeBtn = screen.getByRole("button", { name: "Close" });
    const actionBtn = screen.getByRole("button", { name: "Action" });
    closeBtn.focus();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(actionBtn);
    await user.tab();
    expect(document.activeElement).toBe(closeBtn);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Side panel" })).toBeNull();
    expect(panel.hasAttribute("inert")).toBe(true);
    expect(panel.getAttribute("aria-hidden")).toBe("true");
    expect(panel.querySelector("iframe")).toBe(frameBefore);
    expect(screen.getByText("Behind content").closest("[inert]")).toBeNull();
    expect(document.body.style.overflow).toBe("");
    expect(document.activeElement).toBe(trigger);

    await user.click(trigger);
    await user.click(panel.parentElement!);
    expect(screen.queryByRole("dialog", { name: "Side panel" })).toBeNull();

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Side panel" })).toBeNull();
    expect(panel.querySelector("iframe")).toBe(frameBefore);
  });

  it("focuses panel when docked opens, keeps focus across docked/modal switch, and closes on Escape only inside", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Harness docked />);

    const trigger = screen.getByRole("button", { name: "Toggle drawer" });
    await user.click(trigger);
    const panel = document.getElementById("test-drawer")!;
    expect(document.activeElement).toBe(panel);
    expect(panel.getAttribute("role")).toBeNull();
    expect(panel.getAttribute("aria-modal")).toBeNull();
    expect(screen.getByText("Behind content").closest("[inert]")).toBeNull();
    expect(document.body.style.overflow).toBe("");

    const field = screen.getByLabelText("First field");
    field.focus();
    rerender(<Harness docked={false} />);
    expect(document.activeElement).toBe(field);
    rerender(<Harness docked />);
    expect(document.activeElement).toBe(field);

    trigger.focus();
    await user.keyboard("{Escape}");
    expect(panel.hasAttribute("inert")).toBe(false);

    field.focus();
    await user.keyboard("{Escape}");
    expect(panel.hasAttribute("inert")).toBe(true);
    expect(panel.getAttribute("aria-hidden")).toBe("true");
  });

  it("forwards ref and supports aria-label", () => {
    const ref = createRef<HTMLElement>();
    render(
      <Drawer
        open
        onClose={() => {}}
        title="Heading"
        aria-label="Custom"
        ref={ref}
      >
        <p>Body</p>
      </Drawer>,
    );
    expect(ref.current).toBe(screen.getByRole("dialog", { name: "Custom" }));
  });
});
