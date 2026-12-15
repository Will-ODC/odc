import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef, useState, type Ref } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Drawer } from "../src/Drawer.js";

afterEach(() => {
  cleanup();
  document.body.style.overflow = "";
});

function Harness(p: {
  docked?: boolean;
  initiallyOpen?: boolean;
  closeLabel?: string;
  side?: "left" | "right";
  refObj?: Ref<HTMLElement>;
}) {
  const [open, setOpen] = useState(p.initiallyOpen ?? false);
  return (
    <div>
      <button type="button" onClick={() => setOpen((v) => !v)}>
        Toggle
      </button>
      <main>Behind</main>
      <Drawer
        id="test-drawer"
        open={open}
        onClose={() => setOpen(false)}
        title="Side panel"
        docked={Boolean(p.docked)}
        {...(p.side ? { side: p.side } : {})}
        {...(p.closeLabel ? { closeLabel: p.closeLabel } : {})}
        {...(p.refObj ? { ref: p.refObj, "aria-label": "Custom panel" } : {})}
      >
        <input aria-label="First field" />
        <button type="button">Action</button>
        <iframe title="Persistent frame" tabIndex={-1} />
      </Drawer>
    </div>
  );
}

describe("Drawer", () => {
  it("leaves focus outside an initially open docked drawer and labels its minimize button", () => {
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    try {
      render(<Harness docked initiallyOpen closeLabel="Minimize AI drawer" />);
      expect(document.activeElement).toBe(input);
      const minimize = screen.getByRole("button", {
        name: "Minimize AI drawer",
      });
      expect(minimize.getAttribute("title")).toBe("Minimize AI drawer");
      const icon = minimize.querySelector(
        'svg[aria-hidden="true"][data-panel-icon="right"][data-panel-open="true"]',
      );
      expect(icon).toBeTruthy();
      const heading = screen.getByRole("heading", { name: "Side panel" });
      expect(
        heading.compareDocumentPosition(minimize) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    } finally {
      input.remove();
    }
  });

  it("opens on the left and uses a split-panel toggle on the far left when docked", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Harness side="left" />);
    const trigger = screen.getByRole("button", { name: "Toggle" });
    await user.click(trigger);
    const panel = screen.getByRole("dialog", { name: "Side panel" });
    expect(panel.closest(".drawer-left.is-modal.is-open")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close" }).textContent).toBe("×");

    rerender(
      <Harness side="left" docked closeLabel="Minimize comments drawer" />,
    );
    expect(panel.closest(".drawer-left.is-docked.is-open")).toBeTruthy();
    const minimize = screen.getByRole("button", {
      name: "Minimize comments drawer",
    });
    expect(
      minimize.querySelector(
        'svg[aria-hidden="true"][data-panel-icon="left"][data-panel-open="true"]',
      ),
    ).toBeTruthy();
    const heading = screen.getByRole("heading", { name: "Side panel" });
    expect(
      minimize.compareDocumentPosition(heading) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await user.click(minimize);
    expect(panel.closest(".is-open")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("keeps closed children mounted, traps modal focus, forwards ref, and restores focus", async () => {
    const user = userEvent.setup();
    const ref = createRef<HTMLElement>();
    render(<Harness refObj={ref} />);
    const trigger = screen.getByRole("button", { name: "Toggle" });
    const panel = document.getElementById("test-drawer")!;
    const focusSpy = vi.spyOn(panel, "focus");
    const frame = panel.querySelector("iframe")!;
    expect(ref.current).toBe(panel);
    expect(panel.getAttribute("aria-hidden")).toBe("true");
    expect(panel.hasAttribute("inert")).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(trigger);
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
    const dialog = screen.getByRole("dialog", { name: "Custom panel" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(screen.getByText("Behind").closest("[inert]")).toBeTruthy();
    expect(document.body.style.overflow).toBe("hidden");

    const closeBtn = screen.getByRole("button", { name: "Close" });
    const actionBtn = screen.getByRole("button", { name: "Action" });
    closeBtn.focus();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(actionBtn);
    await user.tab();
    expect(document.activeElement).toBe(closeBtn);

    await user.keyboard("{Escape}");
    expect(panel.hasAttribute("inert")).toBe(true);
    expect(panel.getAttribute("aria-hidden")).toBe("true");
    expect(panel.querySelector("iframe")).toBe(frame);
    expect(screen.getByText("Behind").closest("[inert]")).toBeNull();
    expect(document.body.style.overflow).toBe("");
    expect(document.activeElement).toBe(trigger);

    await user.click(trigger);
    await user.click(panel.parentElement!);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("focuses docked panel on open, moves outside focus on docked->modal, and scopes Escape", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Harness docked />);
    const trigger = screen.getByRole("button", { name: "Toggle" });
    await user.click(trigger);
    const panel = document.getElementById("test-drawer")!;
    expect(document.activeElement).toBe(panel);
    expect(panel.getAttribute("role")).toBeNull();
    expect(screen.getByText("Behind").closest("[inert]")).toBeNull();
    expect(document.body.style.overflow).toBe("");

    const field = screen.getByLabelText("First field");
    field.focus();
    rerender(<Harness docked={false} />);
    expect(document.activeElement).toBe(field);
    rerender(<Harness docked />);
    expect(document.activeElement).toBe(field);
    trigger.focus();
    rerender(<Harness docked={false} />);
    expect(document.activeElement).toBe(panel);
    rerender(<Harness docked />);

    trigger.focus();
    await user.keyboard("{Escape}");
    expect(panel.hasAttribute("inert")).toBe(false);
  });

  it("closes the docked drawer on Escape and returns focus to its opener", async () => {
    const user = userEvent.setup();
    render(<Harness docked />);
    const trigger = screen.getByRole("button", { name: "Toggle" });
    await user.tab();
    expect(document.activeElement).toBe(trigger);
    await user.keyboard("{Enter}");
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Close" }),
    );

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
