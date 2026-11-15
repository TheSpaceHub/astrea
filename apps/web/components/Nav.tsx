"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAppState } from "@/lib/app-state";
import { api } from "@/lib/api";

/** Logo file in apps/web/public/brand. PLACEHOLDER mark until the final Astrea logo arrives. */
const LOGO_SRC = "/brand/astrea-logo.svg";

/**
 * The three main actions, same size, centred in the top bar.
 * New Launch opens the mission setup (parameters) over the main page, which keeps the
 * sites, risk map and launch controls. Confirming it plays the launch animation there;
 * closing it without confirming does not.
 */
const MAIN_ACTIONS = [
  { href: "/", label: "New Launch", opensSetup: true },
  { href: "/explore", label: "Stand on the Moon", opensSetup: false },
  { href: "/learn", label: "Learn", opensSetup: false },
] as const;

export function Nav() {
  const pathname = usePathname();
  const isFullBleed = pathname === "/" || pathname === "/plan" || pathname === "/moon";

  const { advanced, setAdvanced, resetView, vehicleModalOpen, setVehicleModalOpen, launchVehicle, requestLaunch } =
    useAppState();

  // Vehicle config when New Launch opened the setup; null = setup not opened by New Launch.
  const pendingFrom = useRef<typeof launchVehicle | undefined>(undefined);
  useEffect(() => {
    if (vehicleModalOpen || pendingFrom.current === undefined) return;
    // The setup just closed. Confirm stores a new config object; Close/Esc leaves it as is.
    if (launchVehicle && launchVehicle !== pendingFrom.current) requestLaunch();
    pendingFrom.current = undefined;
  }, [vehicleModalOpen, launchVehicle, requestLaunch]);

  const startNewLaunch = () => {
    pendingFrom.current = launchVehicle;
    setVehicleModalOpen(true);
  };

  return (
    <nav className={isFullBleed ? "top-nav floating" : "top-nav"}>
      <Link href="/" className="brand" onClick={() => resetView()} aria-label="Astrea, home">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={LOGO_SRC} alt="" className="brand-logo" width={28} height={28} />
        <span className="brand-name">Astrea</span>
      </Link>

      <div className="nav-main" aria-label="Main navigation">
        {MAIN_ACTIONS.map((a) => {
          const active = a.opensSetup ? vehicleModalOpen : pathname === a.href;
          return (
            <Link
              key={a.href}
              href={a.href}
              className={active ? "nav-main-btn active" : "nav-main-btn"}
              aria-current={pathname === a.href ? "page" : undefined}
              onClick={a.opensSetup ? startNewLaunch : undefined}
            >
              {a.label}
            </Link>
          );
        })}
      </div>

      <div className="nav-actions">
        {api.mock && <span className="tag">mock data</span>}
        <label className="advanced-toggle">
          <input type="checkbox" checked={advanced} onChange={(e) => setAdvanced(e.target.checked)} />
          <span>Advanced</span>
        </label>
      </div>
    </nav>
  );
}
