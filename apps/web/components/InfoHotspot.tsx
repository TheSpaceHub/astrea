"use client";
/**
 * Small circular "i" / "+" hotspot that hides secondary data (sources, resolutions, formulas)
 * behind a floating rounded tooltip. Opens on hover / focus, pins on click or tap.
 * The tooltip is portalled to <body> so scrolling panels and modals never clip it.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";

const TIP_W = 248;
const EDGE = 10;

export interface InfoHotspotProps {
  children: ReactNode;
  /** Accessible name of the hotspot. */
  label?: string;
  /** "i" for information (default), "+" for extra detail. */
  icon?: "i" | "+";
  /** Optional bold first line inside the tooltip. */
  title?: string;
  className?: string;
}

export function InfoHotspot({ children, label = "More information", icon = "i", title, className }: InfoHotspotProps) {
  const anchor = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; below: boolean } | null>(null);
  const [mounted, setMounted] = useState(false);
  const id = useId();
  const open = hover || pinned;

  useEffect(() => setMounted(true), []);

  const place = useCallback(() => {
    const r = anchor.current?.getBoundingClientRect();
    if (!r) return;
    const left = Math.min(Math.max(EDGE, r.left + r.width / 2 - TIP_W / 2), window.innerWidth - TIP_W - EDGE);
    const below = r.top < 160;
    setPos({ left, top: below ? r.bottom + 8 : r.top - 8, below });
  }, []);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      const t = e.target as Node | null;
      if (t && (anchor.current?.contains(t) || tip.current?.contains(t))) return;
      setPinned(false);
      setHover(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPinned(false);
        setHover(false);
      }
    };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, place]);

  const toggle = (e: SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setPinned((p) => !p);
  };

  return (
    <>
      <span
        ref={anchor}
        role="button"
        tabIndex={0}
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        className={`info-hotspot${open ? " open" : ""}${className ? ` ${className}` : ""}`}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        onFocus={() => setHover(true)}
        onBlur={() => setHover(false)}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") toggle(e);
        }}
      >
        {icon}
      </span>
      {mounted && open && pos &&
        createPortal(
          <div
            ref={tip}
            id={id}
            role="tooltip"
            className={`info-tip${pos.below ? " below" : ""}`}
            style={{ left: pos.left, top: pos.top, width: TIP_W }}
            onMouseEnter={() => setHover(true)}
            onMouseLeave={() => setHover(false)}
          >
            {title && <strong className="info-tip-title">{title}</strong>}
            <div className="info-tip-body">{children}</div>
          </div>,
          document.body,
        )}
    </>
  );
}

/** Discreet status dot (live / busy / estimate / error); the detail shows on hover. */
export function StatusDot({ kind, title }: { kind: "live" | "busy" | "est" | "error"; title?: string }) {
  const name = { live: "Live", busy: "Loading", est: "Estimate", error: "Unavailable" }[kind];
  return (
    <span className={`status-dot ${kind}`} role="status" aria-label={title ? `${name}: ${title}` : name} title={title ? `${name} · ${title}` : name} />
  );
}
