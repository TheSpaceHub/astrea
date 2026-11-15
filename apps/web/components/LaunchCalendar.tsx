"use client";
/**
 * Launch date picker for the mission setup: a trigger showing the date and a month calendar
 * popover that previews the whole mission (launch, transfer, days on the Moon). Owner: W1.
 *
 * The popover is portalled to <body> with fixed positioning so the selector's scrolling and
 * blurred panels never clip it. Dates are ISO "YYYY-MM-DD" in UTC.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import s from "./LaunchCalendar.module.css";

const DAY_MS = 86_400_000;
const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(" ");

const toMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const toIso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const addDays = (iso: string, n: number) => toIso(toMs(iso) + n * DAY_MS);
const monthLabel = (y: number, m: number) =>
  new Date(Date.UTC(y, m, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const longLabel = (iso: string) =>
  new Date(toMs(iso)).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "2-digit", year: "numeric", timeZone: "UTC" });

export interface LaunchCalendarProps {
  value: string;
  onChange(iso: string): void;
  /** Landing day (UTC); days between launch and landing are shown dashed. */
  landDate: string;
  /** Lift-off day from the Moon (UTC); the stay is shaded up to it. */
  liftoffDate: string;
  /** Transfer duration for the legend, e.g. "3 d 3 h 0 m 36 s". */
  transferLabel: string;
  /** Days on the Moon, for the legend. */
  stayDays: number;
}

export function LaunchCalendar({ value, onChange, landDate, liftoffDate, transferLabel, stayDays }: LaunchCalendarProps) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(() => ({ y: +value.slice(0, 4), m: +value.slice(5, 7) - 1 }));
  const [focus, setFocus] = useState(value);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  // The calendar previews with the launch day the user is pointing at, keeping the same offsets.
  const land = landDate;
  const liftoff = liftoffDate;
  const today = toIso(Date.now());

  const show = useCallback((iso: string) => setView({ y: +iso.slice(0, 4), m: +iso.slice(5, 7) - 1 }), []);

  const openPop = () => {
    show(value);
    setFocus(value);
    setOpen(true);
  };
  const close = useCallback((refocus = true) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  }, []);
  const pick = (iso: string) => {
    onChange(iso);
    close();
  };

  // Place the popover under the trigger, flipped above / shifted left when it would overflow.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const t = triggerRef.current?.getBoundingClientRect();
      const pop = popRef.current;
      if (!t || !pop) return;
      const w = pop.offsetWidth;
      const h = pop.offsetHeight;
      let top = t.bottom + 6;
      if (top + h > window.innerHeight - 8) top = Math.max(8, t.top - h - 6);
      const left = Math.min(Math.max(8, t.right - w), window.innerWidth - w - 8);
      setPos({ top, left });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, view]);

  // Outside click closes; Esc closes the calendar only (captured before the selector's handler).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (popRef.current?.contains(t) || triggerRef.current?.contains(t)) return;
      close(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, close]);

  // Keep keyboard focus on the focused day.
  useEffect(() => {
    if (!open) return;
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-day="${focus}"]`)?.focus({ preventScroll: true });
  }, [open, focus, view]);

  const moveFocus = (n: number) => {
    const next = addDays(focus, n);
    setFocus(next);
    if (next.slice(0, 7) !== `${view.y}-${String(view.m + 1).padStart(2, "0")}`) show(next);
  };
  const onGridKey = (e: ReactKeyboardEvent) => {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, PageUp: -30, PageDown: 30 };
    if (e.key in step) {
      e.preventDefault();
      e.stopPropagation();
      moveFocus(step[e.key]);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      pick(focus);
    }
  };

  const shiftMonth = (n: number) =>
    setView((v) => {
      const d = new Date(Date.UTC(v.y, v.m + n, 1));
      return { y: d.getUTCFullYear(), m: d.getUTCMonth() };
    });

  // 6-week grid starting on Monday.
  const first = Date.UTC(view.y, view.m, 1);
  const lead = (new Date(first).getUTCDay() + 6) % 7;
  const cells = Array.from({ length: 42 }, (_, i) => toIso(first + (i - lead) * DAY_MS));
  const inMonth = (iso: string) => +iso.slice(5, 7) - 1 === view.m;

  const kind = (iso: string) => {
    if (iso === value) return "launch";
    if (iso > value && iso < land) return "transit";
    if (iso === land) return "land";
    if (iso > land && iso < liftoff) return "stay";
    if (iso === liftoff) return "liftoff";
    return null;
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={cx(s.trigger, open && s.triggerOpen)}
        onClick={() => (open ? close() : openPop())}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Launch date ${longLabel(value)}. Change`}
      >
        <svg className={s.icon} viewBox="0 0 16 16" aria-hidden="true">
          <rect x="1.5" y="3" width="13" height="11.5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.1" />
          <line x1="1.5" y1="6.5" x2="14.5" y2="6.5" stroke="currentColor" strokeWidth="1.1" />
          <line x1="5" y1="1.5" x2="5" y2="4.5" stroke="currentColor" strokeWidth="1.1" />
          <line x1="11" y1="1.5" x2="11" y2="4.5" stroke="currentColor" strokeWidth="1.1" />
          <rect x="4" y="8.5" width="2.5" height="2" fill="currentColor" />
        </svg>
        <span>{longLabel(value)}</span>
        <span className={s.caret} aria-hidden="true">▾</span>
      </button>

      {open &&
        createPortal(
          <div
            ref={popRef}
            className={s.pop}
            role="dialog"
            aria-label="Choose launch date"
            style={pos ? { top: pos.top, left: pos.left } : { visibility: "hidden", top: 0, left: 0 }}
          >
            <div className={s.head}>
              <button type="button" className={s.nav} onClick={() => shiftMonth(-12)} aria-label="Previous year">«</button>
              <button type="button" className={s.nav} onClick={() => shiftMonth(-1)} aria-label="Previous month">‹</button>
              <span className={s.month} aria-live="polite">{monthLabel(view.y, view.m)}</span>
              <button type="button" className={s.nav} onClick={() => shiftMonth(1)} aria-label="Next month">›</button>
              <button type="button" className={s.nav} onClick={() => shiftMonth(12)} aria-label="Next year">»</button>
            </div>

            <div className={s.grid} ref={gridRef} role="grid" onKeyDown={onGridKey}>
              {WEEKDAYS.map((d) => (
                <span key={d} className={s.wd} role="columnheader">{d}</span>
              ))}
              {cells.map((iso) => {
                const k = kind(iso);
                return (
                  <button
                    key={iso}
                    type="button"
                    role="gridcell"
                    data-day={iso}
                    tabIndex={iso === focus ? 0 : -1}
                    aria-selected={iso === value}
                    aria-label={`${longLabel(iso)}${k ? ` · ${k}` : ""}`}
                    className={cx(
                      s.day,
                      !inMonth(iso) && s.out,
                      iso === today && s.today,
                      k === "launch" && s.launch,
                      k === "transit" && s.transit,
                      (k === "land" || k === "stay" || k === "liftoff") && s.stay,
                      k === "land" && s.land,
                      k === "liftoff" && s.liftoff,
                      iso === focus && s.focus,
                    )}
                    onClick={() => pick(iso)}
                    onMouseEnter={() => setFocus(iso)}
                  >
                    {+iso.slice(8, 10)}
                  </button>
                );
              })}
            </div>

            <div className={s.legend}>
              <span><i className={cx(s.sw, s.swLaunch)} />Launch</span>
              <span><i className={cx(s.sw, s.swTransit)} />Transfer {transferLabel}</span>
              <span><i className={cx(s.sw, s.swStay)} />On the Moon {stayDays} d</span>
            </div>
            <div className={s.foot}>
              <span>
                Land {longLabel(land).slice(5)} · lift-off {longLabel(liftoff).slice(5)}
              </span>
              <button type="button" className={s.todayBtn} onClick={() => { show(today); setFocus(today); }}>
                Today
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
