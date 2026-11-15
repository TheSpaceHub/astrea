"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAppState } from "@/lib/app-state";
import { api } from "@/lib/api";
import { BrandLogo } from "./BrandLogo";

/** Line icons for the nav squares, 24px grid, drawn with currentColor. */
const ICONS = {
  compare: (
    <>
      {/* Two side-by-side columns with rows: a comparison table. */}
      <rect x="3.5" y="5" width="7.5" height="14" rx="1.5" />
      <rect x="13" y="5" width="7.5" height="14" rx="1.5" />
      <path d="M5.5 9h3.5M5.5 12h3.5M5.5 15h3.5M15 9h3.5M15 12h3.5M15 15h3.5" />
    </>
  ),
  mission: (
    <>
      <rect x="5" y="4" width="14" height="17" rx="2" />
      <path d="M9 4V3h6v1" />
      <path d="M8.5 9.5l1.2 1.2 2.3-2.4M13.5 9.8H16M8.5 14.5l1.2 1.2 2.3-2.4M13.5 14.8H16" />
    </>
  ),
  launch: (
    <>
      <path d="M12 2.5c3.2 2.4 4.6 6 4.4 10.7L12 17.6l-4.4-4.4C7.4 8.5 8.8 4.9 12 2.5Z" />
      <circle cx="12" cy="9.2" r="1.7" />
      <path d="M7.6 13.2 5 15.6l1 3.4 3.1-1.9M16.4 13.2 19 15.6l-1 3.4-3.1-1.9M10.4 19.2 12 21.5l1.6-2.3" />
    </>
  ),
  surface: (
    <>
      {/* Small astronaut standing on a curved lunar surface. */}
      <path d="M2.5 21.2c3-1.7 6.2-2.5 9.5-2.5s6.5.8 9.5 2.5" />
      <circle cx="12" cy="5.6" r="2.7" />
      <path d="M10.6 5.4c.8-.5 2-.5 2.8 0" />
      <rect x="9.3" y="8.9" width="5.4" height="5.4" rx="1.3" />
      <path d="M9.3 9.9H8.1v3.3h1.2M14.7 10.2l1.7 1.9" />
      <path d="M10.7 14.3v4.2M13.3 14.3v4.2" />
    </>
  ),
  learn: (
    <>
      <path d="M4 5.2c2.9-.9 5.6-.6 8 1v13c-2.4-1.6-5.1-1.9-8-1V5.2Z" />
      <path d="M20 5.2c-2.9-.9-5.6-.6-8 1v13c2.4-1.6 5.1-1.9 8-1V5.2Z" />
    </>
  ),
} as const;

/**
 * The nav squares down the left edge.
 * - Mission: opens the mission setup (launch date, stay, landing limits). Confirming only stores it.
 * - Trajectory: shows / hides the launched trajectory (inverted while shown). With no mission set
 *   yet it opens the setup first, and confirming that launches.
 */
type Action =
  | { kind: "mission"; label: string; text: string; icon: keyof typeof ICONS }
  | { kind: "trajectory"; label: string; text: string; icon: keyof typeof ICONS }
  | { kind: "compare"; label: string; text: string; icon: keyof typeof ICONS }
  | { kind: "page"; href: string; label: string; text: string; icon: keyof typeof ICONS };

const MAIN_ACTIONS: readonly Action[] = [
  { kind: "mission", label: "Mission setup", text: "Mission", icon: "mission" },
  { kind: "trajectory", label: "Show trajectory", text: "Launch", icon: "launch" },
  { kind: "page", href: "/explore", label: "Stand on the Moon", text: "Stand", icon: "surface" },
  { kind: "compare", label: "Compare sites", text: "Compare", icon: "compare" },
  { kind: "page", href: "/learn", label: "Learn", text: "Learn", icon: "learn" },
];

/**
 * "lat, lon" in degrees, also "45.4S 177.6E" / "-45.4 177.6". Latitude -90..90, longitude wrapped to
 * -180..180. Null when it cannot be read.
 */
function parseCoords(text: string): { latDeg: number; lonDeg: number } | null {
  const m = text
    .trim()
    .toUpperCase()
    .match(/^([+-]?\d+(?:\.\d+)?)\s*°?\s*([NS])?\s*[,;\s]\s*([+-]?\d+(?:\.\d+)?)\s*°?\s*([EW])?$/);
  if (!m) return null;
  let lat = parseFloat(m[1]);
  let lon = parseFloat(m[3]);
  if (m[2] === "S") lat = -Math.abs(lat);
  if (m[4] === "W") lon = -Math.abs(lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90) return null;
  lon = ((((lon + 180) % 360) + 360) % 360) - 180;
  return { latDeg: lat, lonDeg: lon };
}

/** Coordinates as shown in the field: one decimal (display only; the point keeps full precision). */
const fmtCoords = (p: { latDeg: number; lonDeg: number }) => `${p.latDeg.toFixed(1)}, ${p.lonDeg.toFixed(1)}`;

/**
 * Field under the logo. Shows the selected point (also when it is picked on the Moon or in a list);
 * typing coordinates and pressing Enter selects that point. Submitting the shown text unchanged does
 * nothing, so the rounded display never replaces the precise point.
 */
function CoordsField() {
  const { point, selectPoint } = useAppState();
  const shown = fmtCoords(point);
  /** What the user is typing; null when not editing (the field then shows the selected point). */
  const [draft, setDraft] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // A new point selected elsewhere (click on the Moon, a list) replaces an unsent edit.
  useEffect(() => {
    setDraft(null);
    setBad(false);
  }, [point.latDeg, point.lonDeg]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (draft === null || draft.trim() === shown) {
      setDraft(null);
      inputRef.current?.blur();
      return;
    }
    const p = parseCoords(draft);
    if (!p) {
      setBad(true);
      return;
    }
    setBad(false);
    setDraft(null);
    selectPoint(p);
    inputRef.current?.blur();
  };
  return (
    <form className={`nav-coords${bad ? " invalid" : ""}`} onSubmit={submit} role="search" aria-label="Go to coordinates">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="7" />
        <path d="M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4" />
      </svg>
      <input
        ref={inputRef}
        type="text"
        value={draft ?? shown}
        onChange={(e) => {
          setDraft(e.target.value);
          if (bad) setBad(false);
        }}
        onFocus={(e) => e.target.select()}
        onBlur={() => {
          if (!bad) setDraft(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setDraft(null);
            setBad(false);
            e.currentTarget.blur();
          }
        }}
        placeholder="lat, lon"
        aria-label="Coordinates (latitude, longitude in degrees)"
        title={bad ? "Write it as: latitude, longitude (e.g. -45.44, 177.6 or 45.4S 177.6E)" : "Latitude, longitude in degrees; Enter to go there"}
        spellCheck={false}
        autoComplete="off"
      />
    </form>
  );
}

export function Nav() {
  const pathname = usePathname();
  const isFullBleed = pathname === "/" || pathname === "/plan";

  const {
    resetView,
    vehicleModalOpen,
    setVehicleModalOpen,
    launchVehicle,
    requestLaunch,
    trajectoryShown,
    setTrajectoryShown,
    longTermAnalysis,
    compareOpen,
    setCompareOpen,
    compareCount,
    launchStatus,
    setLaunchStatus,
  } = useAppState();

  // An error message on LAUNCH fades after a few seconds.
  useEffect(() => {
    if (launchStatus.kind !== "error") return;
    const t = window.setTimeout(() => setLaunchStatus({ kind: "idle" }), 8000);
    return () => window.clearTimeout(t);
  }, [launchStatus, setLaunchStatus]);

  // Long-term analysis has no launch: hide any trajectory and grey out LAUNCH.
  useEffect(() => {
    if (longTermAnalysis && trajectoryShown) setTrajectoryShown(false);
  }, [longTermAnalysis, trajectoryShown, setTrajectoryShown]);

  // Set when the trajectory square had to open the setup first: confirming it then launches.
  const launchAfterSetup = useRef<typeof launchVehicle | undefined>(undefined);
  useEffect(() => {
    if (vehicleModalOpen || launchAfterSetup.current === undefined) return;
    // The setup just closed. Confirm stores a new config object; Close/Esc leaves it as is.
    if (launchVehicle && launchVehicle !== launchAfterSetup.current && !longTermAnalysis) requestLaunch();
    launchAfterSetup.current = undefined;
  }, [vehicleModalOpen, launchVehicle, requestLaunch, longTermAnalysis]);

  const openMission = () => setVehicleModalOpen(true);

  const toggleTrajectory = () => {
    if (longTermAnalysis) return;
    if (trajectoryShown) {
      setTrajectoryShown(false);
    } else if (launchVehicle) {
      requestLaunch();
    } else {
      launchAfterSetup.current = null;
      setVehicleModalOpen(true);
    }
  };

  return (
    <nav className={isFullBleed ? "side-nav floating" : "side-nav"}>
      <Link href="/" className="brand" onClick={() => resetView()} aria-label="Astrea, home">
        <BrandLogo expandable={isFullBleed} />
      </Link>

      {pathname === "/" && <CoordsField />}

      <div className="nav-main" aria-label="Main navigation">
        {MAIN_ACTIONS.map((a) => {
          const active =
            a.kind === "mission"
              ? vehicleModalOpen
              : a.kind === "trajectory"
                ? trajectoryShown
                : a.kind === "compare"
                  ? compareOpen
                  : pathname === a.href;
          const launchOff = a.kind === "trajectory" && longTermAnalysis;
          const waiting = a.kind === "trajectory" && launchStatus.kind === "waiting";
          const launchError = a.kind === "trajectory" && launchStatus.kind === "error" ? launchStatus.message : null;
          const label = launchOff
            ? "Launch is off during long-term analysis (confirm a mission to launch)"
            : waiting
              ? "Computing the trajectory… the launch starts when it is ready"
              : launchError ?? (a.kind === "trajectory" && trajectoryShown ? "Hide trajectory" : a.label);
          return (
            <Link
              key={a.label}
              href={a.kind === "page" ? a.href : "/"}
              className={`nav-main-btn${active ? " active" : ""}${launchOff ? " disabled" : ""}${waiting ? " waiting" : ""}${launchError ? " failed" : ""}`}
              aria-disabled={launchOff || undefined}
              aria-current={a.kind === "page" && pathname === a.href ? "page" : undefined}
              aria-pressed={a.kind === "trajectory" ? trajectoryShown : a.kind === "compare" ? compareOpen : undefined}
              onClick={
                a.kind === "mission"
                  ? openMission
                  : a.kind === "trajectory"
                    ? toggleTrajectory
                    : a.kind === "compare"
                      ? () => setCompareOpen(!compareOpen)
                      : undefined
              }
              aria-label={label}
              title={label}
            >
              <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {ICONS[a.icon]}
              </svg>
              <span className="nav-main-text">{a.text}</span>
              {waiting && <span className="nav-launch-status">Computing trajectory…</span>}
              {launchError && <span className="nav-launch-status error">{launchError}</span>}
              {a.kind === "compare" && compareCount > 0 && (
                <span className="nav-badge" aria-hidden="true">{compareCount}/4</span>
              )}
            </Link>
          );
        })}
      </div>

      <div className="nav-actions">
        {api.mock && <span className="tag">mock data</span>}
      </div>
    </nav>
  );
}
