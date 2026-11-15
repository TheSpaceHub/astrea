"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAppState } from "@/lib/app-state";
import { api } from "@/lib/api";

/** Astrea wordmark, apps/web/public/brand. */
const LOGO_SRC = "/brand/astrea-logo.svg";

/** Line icons for the nav squares, 24px grid, drawn with currentColor. */
const ICONS = {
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
 * The three main actions, as icon squares down the left edge.
 * New Launch opens the mission setup (parameters) over the main page, which keeps the
 * sites, risk map and launch controls. Confirming it plays the launch animation there;
 * closing it without confirming does not.
 */
const MAIN_ACTIONS = [
  { href: "/", label: "New Launch", icon: "launch", opensSetup: true },
  { href: "/explore", label: "Stand on the Moon", icon: "surface", opensSetup: false },
  { href: "/learn", label: "Learn", icon: "learn", opensSetup: false },
] as const;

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
  } = useAppState();

  // Vehicle config when New Launch opened the setup; null = setup not opened by New Launch.
  const pendingFrom = useRef<typeof launchVehicle | undefined>(undefined);
  useEffect(() => {
    if (vehicleModalOpen || pendingFrom.current === undefined) return;
    // The setup just closed. Confirm stores a new config object; Close/Esc leaves it as is.
    if (launchVehicle && launchVehicle !== pendingFrom.current) requestLaunch();
    pendingFrom.current = undefined;
  }, [vehicleModalOpen, launchVehicle, requestLaunch]);

  // With a trajectory on screen the square hides it; otherwise it opens the mission setup.
  const startNewLaunch = () => {
    if (trajectoryShown) {
      setTrajectoryShown(false);
      return;
    }
    pendingFrom.current = launchVehicle;
    setVehicleModalOpen(true);
  };

  return (
    <nav className={isFullBleed ? "side-nav floating" : "side-nav"}>
      <Link href="/" className="brand" onClick={() => resetView()} aria-label="Astrea, home">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={LOGO_SRC} alt="Astrea" className="brand-logo" width={154} height={36} />
      </Link>

      <div className="nav-main" aria-label="Main navigation">
        {MAIN_ACTIONS.map((a) => {
          const active = a.opensSetup ? vehicleModalOpen || trajectoryShown : pathname === a.href;
          return (
            <Link
              key={a.href}
              href={a.href}
              className={active ? "nav-main-btn active" : "nav-main-btn"}
              aria-current={pathname === a.href ? "page" : undefined}
              onClick={a.opensSetup ? startNewLaunch : undefined}
              aria-label={a.opensSetup && trajectoryShown ? "Hide trajectory" : a.label}
              title={a.opensSetup && trajectoryShown ? "Hide trajectory" : a.label}
            >
              <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {ICONS[a.icon]}
              </svg>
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
