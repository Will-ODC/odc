import {
  useEffect,
  useId,
  useRef,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";

const FOCUSABLE =
  'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),iframe:not([tabindex="-1"]),[tabindex]:not([tabindex="-1"])';

function setInert(el: HTMLElement, on: boolean): void {
  el.toggleAttribute("inert", on);
}

function canRestoreFocus(el: HTMLElement | null): el is HTMLElement {
  return Boolean(
    el &&
    el !== document.body &&
    el.isConnected &&
    !el.closest("[hidden],[inert]"),
  );
}

function trapTab(e: KeyboardEvent, box: HTMLElement | null): void {
  if (e.key !== "Tab" || !box) return;
  const list = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => !el.closest("[hidden],[inert]"),
  );
  if (!list.length) {
    e.preventDefault();
    box.focus({ preventScroll: true });
    return;
  }
  const first = list[0]!;
  const last = list[list.length - 1]!;
  const cur = document.activeElement;
  if (e.shiftKey && (cur === first || cur === box || !box.contains(cur))) {
    e.preventDefault();
    last.focus({ preventScroll: true });
  } else if (!e.shiftKey && (cur === last || !box.contains(cur))) {
    e.preventDefault();
    first.focus({ preventScroll: true });
  }
}

export function PanelToggleIcon({
  side,
  open,
}: {
  side: "left" | "right";
  open: boolean;
}) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-panel-icon={side}
      data-panel-open={open ? "true" : "false"}
    >
      {open &&
        (side === "left" ? (
          <path
            d="M4.25 3H6.5V15H4.25A2.25 2.25 0 0 1 2 12.75V5.25A2.25 2.25 0 0 1 4.25 3Z"
            fill="currentColor"
            fillOpacity="0.18"
            stroke="none"
          />
        ) : (
          <path
            d="M11.5 3H13.75A2.25 2.25 0 0 1 16 5.25V12.75A2.25 2.25 0 0 1 13.75 15H11.5V3Z"
            fill="currentColor"
            fillOpacity="0.18"
            stroke="none"
          />
        ))}
      <rect x="2" y="3" width="14" height="12" rx="2.25" />
      <line
        x1={side === "left" ? 6.5 : 11.5}
        y1="3"
        x2={side === "left" ? 6.5 : 11.5}
        y2="15"
      />
    </svg>
  );
}

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  closeLabel?: string;
  side?: "left" | "right";
  title: string;
  titleIcon?: ReactNode;
  id?: string;
  labelledBy?: string;
  "aria-label"?: string;
  docked?: boolean;
  className?: string;
  ref?: Ref<HTMLElement>;
  returnFocusRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}

export function Drawer(props: DrawerProps) {
  const {
    open,
    onClose,
    closeLabel = "Close",
    side = "right",
    title,
    id,
    docked = false,
    returnFocusRef,
  } = props;
  const autoTitleId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(open && docked);
  const openRef = useRef(open);
  openRef.current = open;
  const closeRequestedRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = () => {
    closeRequestedRef.current = true;
    onClose();
  };

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (!open || wasOpen) return;
    const cur = document.activeElement;
    // A rail opening at a breakpoint must leave focus in the other drawer.
    if (docked && cur?.closest(".drawer-panel")) return;
    prevFocusRef.current = cur instanceof HTMLElement ? cur : null;
    panelRef.current?.focus({ preventScroll: true });
  }, [open, docked]);

  useEffect(() => {
    if (!open) return;
    const inPanel = () =>
      Boolean(panelRef.current?.contains(document.activeElement));
    const inerted: HTMLElement[] = [];
    const prevOverflow = document.body.style.overflow;
    if (!docked) {
      for (const el of rootRef.current?.parentElement?.children ?? []) {
        if (
          el !== rootRef.current &&
          el instanceof HTMLElement &&
          !el.hasAttribute("inert")
        ) {
          setInert(el, true);
          inerted.push(el);
        }
      }
      document.body.style.overflow = "hidden";
      if (!inPanel()) panelRef.current?.focus({ preventScroll: true });
    }
    const onKey = (e: KeyboardEvent) => {
      // Cross-origin LL-Lamb iframe keys never reach window; Close button & backdrop still work.
      if (e.key === "Escape") {
        if (!docked || inPanel()) {
          e.preventDefault();
          onCloseRef.current();
        }
      } else if (!docked) trapTab(e, panelRef.current);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (!docked) {
        document.body.style.overflow = prevOverflow;
        for (const el of inerted) setInert(el, false);
      }
      if (!openRef.current) {
        const opener = prevFocusRef.current;
        const target = canRestoreFocus(opener)
          ? opener
          : (returnFocusRef?.current ?? null);
        if (
          (closeRequestedRef.current || !docked || inPanel()) &&
          canRestoreFocus(target)
        ) {
          // A fixed drawer can close while its opener is above the viewport.
          target.focus();
        }
        closeRequestedRef.current = false;
        prevFocusRef.current = null;
      }
    };
  }, [open, docked, returnFocusRef]);

  const ariaLabel = props["aria-label"];
  const closeButton = (
    <button
      type="button"
      className="drawer-close"
      aria-label={closeLabel}
      title={closeLabel}
      onClick={() => onCloseRef.current()}
    >
      {docked ? (
        <PanelToggleIcon side={side} open />
      ) : (
        <span aria-hidden="true">×</span>
      )}
    </button>
  );
  const heading = (
    <h2 id={autoTitleId} className="drawer-title">
      {props.titleIcon}
      <span>{title}</span>
    </h2>
  );
  return (
    <div
      ref={rootRef}
      className={`drawer-root drawer-${side} ${docked ? "is-docked" : "is-modal"}${open ? " is-open" : ""}`}
      role="presentation"
      onClick={(e) => {
        if (!docked && open && e.target === e.currentTarget)
          onCloseRef.current();
      }}
    >
      <aside
        {...(id ? { id } : {})}
        ref={(node) => {
          panelRef.current = node;
          if (typeof props.ref === "function") props.ref(node);
          else if (props.ref) props.ref.current = node;
        }}
        className={`drawer-panel${docked ? ` drawer-docked drawer-${side}` : ""}${props.className ? ` ${props.className}` : ""}`}
        role={docked ? undefined : "dialog"}
        aria-modal={!docked && open ? true : undefined}
        aria-hidden={open ? undefined : true}
        {...(ariaLabel
          ? { "aria-label": ariaLabel }
          : { "aria-labelledby": props.labelledBy ?? autoTitleId })}
        inert={!open}
        tabIndex={-1}
      >
        <div className="drawer-header">
          {docked && side === "left" ? (
            <>
              {closeButton}
              {heading}
            </>
          ) : (
            <>
              {heading}
              {closeButton}
            </>
          )}
        </div>
        <div className="drawer-body">{props.children}</div>
      </aside>
    </div>
  );
}
