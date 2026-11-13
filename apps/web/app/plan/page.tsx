"use client";
/** Plan a launch: choose vehicle, compute the trajectory, play it. Owner: W1 (page) + W2 (scene) + W3 (solver). */
import { useEffect, useState } from "react";
import { spacecraft, sites, siteById } from "@lunar/catalog";
import type { BodiesResponse, TrajectoryResponse } from "@lunar/contracts";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";
import { SpaceScene } from "@/components/scenes";

const DEPARTURE = "2027-03-01T00:00:00Z";
const LAUNCH_SITE = { latDeg: 28.573, lonDeg: -80.649 }; // Kennedy Space Center, placeholder default

export default function PlanPage() {
  const { siteId, spacecraftId, setSpacecraftId, advanced } = useAppState();
  const site = siteById(siteId) ?? sites[0];
  const [bodies, setBodies] = useState<BodiesResponse | null>(null);
  const [traj, setTraj] = useState<TrajectoryResponse | null>(null);
  const [progress, setProgress] = useState(0);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    api.bodies({ utc: [DEPARTURE] }).then(setBodies).catch(console.error);
  }, []);
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => setProgress((p) => (p >= 1 ? (setPlaying(false), 1) : Math.min(1, p + 0.01))), 50);
    return () => clearInterval(id);
  }, [playing]);

  async function launch() {
    const t = await api.trajectory({
      launch: LAUNCH_SITE,
      landing: { latDeg: site.latDeg, lonDeg: site.lonDeg },
      departureUtc: DEPARTURE,
      spacecraftId,
    });
    setTraj(t);
    setProgress(0);
    setPlaying(true);
  }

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
        <p>Destination: {site.name}</p>
        <button onClick={launch}>Launch</button>
        {traj && (
          <dl style={{ marginTop: 16 }}>
            <dt>Arrival</dt><dd>{traj.arrivalUtc.slice(0, 16).replace("T", " ")}</dd>
            <dt>Total Δv</dt><dd>{traj.totalDeltaVKmS.toFixed(2)} km/s</dd>
            <dt>Feasible</dt><dd>{traj.feasible ? "yes" : "no"}</dd>
            {advanced && (<><dt>Solver</dt><dd>{traj.solver}</dd><dt>Points</dt><dd>{traj.points.length}</dd></>)}
          </dl>
        )}
      </aside>
    </>
  );
}
