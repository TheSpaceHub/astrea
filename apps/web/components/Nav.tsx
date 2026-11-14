"use client";
import Link from "next/link";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";

export function Nav() {
  const { advanced, setAdvanced } = useAppState();
  return (
    <nav>
      <strong>Lunar Planner</strong>
      <Link href="/">Sites</Link>
      <Link href="/plan">Plan a launch</Link>
      <Link href="/moon">Moon view</Link>
      <Link href="/explore">Stand on the Moon</Link>
      <Link href="/learn">How it works</Link>
      <span className="spacer" />
      {api.mock && <span className="tag">mock data</span>}
      <label>
        <input type="checkbox" checked={advanced} onChange={(e) => setAdvanced(e.target.checked)} /> Advanced
      </label>
    </nav>
  );
}
