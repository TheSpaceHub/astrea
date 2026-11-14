"use client";
/**
 * Plan a launch: the destination is the site picked on the Sites map (a yellow point).
 * Launch computes the trajectory to that site's coordinates, plays the flight, and on
 * landing hands over to Stand on the Moon at the same site.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { spacecraft, sites, siteById } from "@lunar/catalog";
import type { BodiesResponse, TrajectoryResponse } from "@lunar/contracts";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";
import { SpaceScene } from "@/components/scenes";

const DEPARTURE = "2027-03-01T00:00:00Z";
const LAUNCH_SITE = { latDeg: 28.573, lonDeg: -80.649 }; // Kennedy Space Center (fixed)
const FLIGHT_MS = 5000;

const EVENT_LABEL: Record<TrajectoryResponse["events"][number]["name"], string> = {
  launch: "Launch", parking_orbit: "Parking orbit", tli: "Trans-lunar injection", midcourse: "Midcourse correction",
  loi: "Lunar orbit insertion", descent: "Powered descent", landing: "Landing",
};

export default function PlanPage() {
  const router = useRouter();
  const { siteId, spacecraftId, setSpacecraftId, advanced, setLandingPending, setArrivalUtc } = useAppState();
  const site = siteById(siteId) ?? sites[0];
  const [bodies, setBodies] = useState<BodiesResponse | null>(null);
  const [traj, setTraj] = useState<TrajectoryResponse | null>(null);
  const [progress, setProgress] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [landed, setLanded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.bodies({ utc: [DEPARTURE] }).then(setBodies).catch(console.error);
  }, []);

  useEffect(() => {
    if (!playing) return;
    const t0 = performance.now();
    let raf = 0;
    const tick = () => {
      const p = Math.min(1, (performance.now() - t0) / FLIGHT_MS);
      setProgress(p);
      if (p < 1) raf = requestAnimationFrame(tick);
      else { setPlaying(false); setLanded(true); }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  // Touchdown: hand over to the surface view at the same site.
  useEffect(() => {
    if (!landed || !traj) return;
    const id = setTimeout(() => goToSurface(traj), 900);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [landed, traj]);

  function goToSurface(t: TrajectoryResponse) {
    setArrivalUtc(t.arrivalUtc);
    setLandingPending(true);
    router.push("/explore?landing=1");
  }

  async function launch() {
    setError(null);
    setLanded(false);
    try {
      const t = await api.trajectory({
        launch: LAUNCH_SITE,
        landing: { latDeg: site.latDeg, lonDeg: site.lonDeg },
        departureUtc: DEPARTURE,
        spacecraftId,
      });
      setTraj(t);
      setProgress(0);
      setPlaying(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  const lastT = traj?.points.length ? traj.points[traj.points.length - 1].tS : 0;
  const phase = traj
    ? [...traj.events].reverse().find((e) => e.tS <= progress * lastT)?.name ?? "launch"
    : null;

  return (
    <>
      <div className="stage">
        <SpaceScene bodies={bodies} trajectory={traj} trajectoryProgress={progress} focus="earth" />
      </div>
      <aside className="panel">
        <h2>Vehicle</h2>
        <select value={spacecraftId} onChange={(e) => setSpacecraftId(e.target.value)} style={{ width: "100%", marginBottom: 12 }}>
          {spacecraft.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>

        <h2>Destination</h2>
        <dl>
          <dt>Site</dt><dd>{site.name}</dd>
          <dt>Latitude</dt><dd>{site.latDeg.toFixed(3)}°</dd>
          <dt>Longitude</dt><dd>{site.lonDeg.toFixed(3)}°</dd>
        </dl>
        <p style={{ fontSize: 12, opacity: 0.75, marginTop: -8 }}>
          Pick another yellow point on <Link href="/">Sites</Link> to change it.
        </p>

        <button onClick={launch} disabled={playing}>{playing ? "In flight…" : "Launch"}</button>
        {error && <p style={{ color: "#f66" }}>{error}</p>}

        {traj && (
          <>
            <dl style={{ marginTop: 16 }}>
              <dt>Phase</dt><dd>{phase ? EVENT_LABEL[phase] : "—"}</dd>
              <dt>Flight</dt><dd>{Math.round(progress * 100)}%</dd>
              <dt>Arrival</dt><dd>{traj.arrivalUtc.slice(0, 16).replace("T", " ")}</dd>
              <dt>Total Δv</dt><dd>{traj.totalDeltaVKmS.toFixed(2)} km/s</dd>
              <dt>Feasible</dt><dd>{traj.feasible ? "yes" : "no"}</dd>
              {advanced && (<><dt>Solver</dt><dd>{traj.solver}</dd><dt>Points</dt><dd>{traj.points.length}</dd></>)}
            </dl>
            {landed ? (
              <p style={{ fontSize: 13 }}>Touchdown at {site.name} — descending to the surface…</p>
            ) : (
              <button onClick={() => goToSurface(traj)} style={{ fontSize: 12 }}>Skip to surface</button>
            )}
          </>
        )}
      </aside>
    </>
  );
}
