"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAppState } from "@/lib/app-state";
import { api } from "@/lib/api";

export function Nav() {
  const pathname = usePathname();
  const isFullBleed = pathname === "/" || pathname === "/plan" || pathname === "/moon";

  const { advanced, setAdvanced, resetView, vehicleModalOpen, setVehicleModalOpen } = useAppState();

  return (
    <nav className={isFullBleed ? "top-nav floating" : "top-nav"}>
      <Link href="/" className="brand" onClick={() => resetView()}>
        <span className="brand-dot" aria-hidden="true" />
        <span>Lunar Planner</span>
      </Link>

      <div className="nav-links" aria-label="Main navigation">
        <Link
          href="/"
          className={pathname === "/" ? "nav-link active" : "nav-link"}
          onClick={() => resetView()}
        >
          Moon
        </Link>
        <Link href="/moon" className={pathname === "/moon" ? "nav-link active" : "nav-link"}>
          Orbit &amp; Phases
        </Link>
        <Link
          href="/spacecraft"
          className={pathname === "/spacecraft" || vehicleModalOpen ? "nav-link active" : "nav-link"}
          onClick={(e) => {
            if (isFullBleed) {
              e.preventDefault();
              setVehicleModalOpen(true);
            }
          }}
        >
          Spacecraft
        </Link>
        <Link href="/plan" className={pathname === "/plan" ? "nav-link active" : "nav-link"}>
          Plan a launch
        </Link>
        <Link href="/risk" className={pathname === "/risk" ? "nav-link active" : "nav-link"}>
          Risk map
        </Link>
        <Link href="/explore" className={pathname === "/explore" ? "nav-link active" : "nav-link"}>
          Surface
        </Link>
        <Link href="/learn" className={pathname === "/learn" ? "nav-link active" : "nav-link"}>
          Learn
        </Link>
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
