import { useEffect, useId, useRef, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";

const FOCUSABLE =
  'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

function setInert(el: HTMLElement, value: boolean): void {
  if (value) el.setAttribute("inert", "");
  else el.removeAttribute("inert");
  if ("inert" in el) (el as HTMLElement & { inert: boolean }).inert = value;
}

function restoreFocus(el: HTMLElement | null): void {
  if (el && el !== document.body && el.isConnected && !el.closest("[inert]")) {
    el.focus();
  }
}

function trapTab(e: KeyboardEvent, box: HTMLElement | null): void {
  if (e.key !== "Tab" || !box) return;
  const list = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.closest("[hidden],[inert]"),
  );
  if (!list.length) {
    e.preventDefault();
    box.focus();
    return;
  }
  const [first, last] = [list[0]!, list[list.length - 1]!];
  const cur = document.activeElement;
  if (e.shiftKey && (cur === first || cur === box || !box.contains(cur))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (cur === last || !box.contains(cur))) {
    e.preventDefault();
    first.focus();
  }
}

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  side?: "right";
  title: string;
  id?: string;
  labelledBy?: string;
  "aria-label"?: string;
  docked?: boolean;
  className?: string;
  ref?: Ref<HTMLElement>;
  children: ReactNode;
}

export function Drawer({
  open,
  onClose,
  side = "right",
  title,
  id,
  labelledBy,
  "aria-label": ariaLabel,
  docked = false,
  className,
  ref,
  children,
}: DrawerProps) {
  const autoTitleId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (panelRef.current) setInert(panelRef.current, !open);
    if (!open) return;
    prevFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    panelRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (docked) {
      const onKey = (e: KeyboardEvent) => {
        if (
          e.key === "Escape" &&
          panelRef.current?.contains(document.activeElement)
        ) {
          e.preventDefault();
          onCloseRef.current();
        }
      };
      window.addEventListener("keydown", onKey);
      return () => {
        window.removeEventListener("keydown", onKey);
        if (
          !openRef.current &&
          panelRef.current?.contains(document.activeElement)
        ) {
          restoreFocus(prevFocusRef.current);
          prevFocusRef.current = null;
        }
      };
    }

    const inerted: HTMLElement[] = [];
    for (const el of Array.from(
      rootRef.current?.parentElement?.children ?? [],
    )) {
      if (
        el !== rootRef.current &&
        el instanceof HTMLElement &&
        !el.hasAttribute("inert")
      ) {
        setInert(el, true);
        inerted.push(el);
      }
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      // Key events inside the cross-origin LL-Lamb iframe never reach window; Close button and backdrop still dismiss.
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
      } else trapTab(e, panelRef.current);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      for (const el of inerted) setInert(el, false);
      if (!openRef.current) {
        restoreFocus(prevFocusRef.current);
        prevFocusRef.current = null;
      }
    };
  }, [open, docked]);

  const drawer = (
    <div
      ref={rootRef}
      className={`drawer-root drawer-${side} ${docked ? "is-docked" : "is-modal"}${open ? " is-open" : ""}`}
      role="presentation"
      onClick={(e) => {
        if (!docked && open && e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        {...(id ? { id } : {})}
        ref={(node) => {
          panelRef.current = node;
          if (typeof ref === "function") ref(node);
          else if (ref) ref.current = node;
        }}
        className={className ? `drawer-panel ${className}` : "drawer-panel"}
        role={docked ? undefined : "dialog"}
        aria-modal={!docked && open ? true : undefined}
        aria-hidden={open ? undefined : true}
        {...(ariaLabel
          ? { "aria-label": ariaLabel }
          : { "aria-labelledby": labelledBy ?? autoTitleId })}
        inert={!open}
        tabIndex={-1}
      >
        <div className="drawer-header">
          <h2 id={autoTitleId} className="drawer-title">
            {title}
          </h2>
          <button
            type="button"
            className="drawer-close"
            aria-label="Close"
            onClick={onClose}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
        <div className="drawer-body">{children}</div>
      </aside>
    </div>
  );
  return typeof document === "undefined"
    ? drawer
    : createPortal(drawer, document.body);
}
