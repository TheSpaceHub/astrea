"use client";
/**
 * Moon-centred view of the Earth-Moon-Sun system. Owner: W2 (scene) + W1 (panel).
 * PLACEHOLDER geometry from `@lunar/scene3d`'s built-in model; no API calls yet. When W3's
 * /bodies is real, feed it in instead of `computeSystemState`.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { siteById, sites } from "@lunar/catalog";
// The pure model is imported by path so the server bundle never pulls in three.js.
import {
  computeSystemState, dateFromDays, daysSinceJ2000, localSky,
  type Frame, type LatLon, type PhaseName,
} from "@lunar/scene3d/src/moon-centric/model";
import type { CameraPreset } from "@lunar/scene3d/src/moon-centric/system";
import { MoonCentricScene } from "@/components/scenes";
import { useAppState } from "@/lib/app-state";

const SPEEDS = [
  { label: "Paused", v: 0 }, { label: "1 h/s", v: 1 / 24 }, { label: "6 h/s", v: 0.25 },
  { label: "1 day/s", v: 1 }, { label: "3 days/s", v: 3 }, { label: "10 days/s", v: 10 },
];
const PHASE: Record<PhaseName, string> = {
  new: "New Moon", waxingCrescent: "Waxing crescent", firstQuarter: "First quarter", waxingGibbous: "Waxing gibbous",
  full: "Full Moon", waningGibbous: "Waning gibbous", lastQuarter: "Last quarter", waningCrescent: "Waning crescent",
};
const fmtLL = (p: LatLon) =>
  `${Math.abs(p.latDeg).toFixed(2)}°${p.latDeg >= 0 ? "N" : "S"} ${Math.abs(p.lonDeg).toFixed(2)}°${p.lonDeg >= 0 ? "E" : "W"}`;

export default function MoonPage() {
  const { siteId, setSiteId, stayStartDate } = useAppState();
  const initialDate = useMemo(() => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(stayStartDate)) {
      const parsed = new Date(`${stayStartDate}T00:00:00Z`);
      if (!Number.isNaN(parsed.getTime())) return parsed;
    }
    return new Date();
  }, [stayStartDate]);
  const activeCatalogSite = siteById(siteId) ?? sites[0];

  const tRef = useRef(daysSinceJ2000(initialDate));       // live clock, read by the scene every frame
  const [tDays, setTDaysState] = useState(tRef.current);  // panel copy, refreshed ~8x per second
  const setTDays = (t: number) => { tRef.current = t; setTDaysState(t); };
  const [speed, setSpeed] = useState(1);
  const [frame, setFrame] = useState<Frame>("inertial");
  const [layers, setLayers] = useState({ grid: false, eclipses: true, orbit: true, earthshine: true });
  const [preset, setPreset] = useState<{ kind: CameraPreset; nonce: number }>({ kind: "moon", nonce: 0 });
  const [follow, setFollow] = useState(false);
  const [brightness, setBrightness] = useState(0.72);
  const [picked, setPicked] = useState<LatLon | null>({
    latDeg: activeCatalogSite.latDeg,
    lonDeg: activeCatalogSite.lonDeg,
  });

  useEffect(() => {
    const s = siteById(siteId);
    if (s) {
      setPicked({ latDeg: s.latDeg, lonDeg: s.lonDeg });
    }
  }, [siteId]);

  // time loop
  const speedRef = useRef(speed);
  speedRef.current = speed;
  useEffect(() => {
    let raf = 0, last = performance.now(), lastPanel = 0;
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (speedRef.current) {
        tRef.current += dt * speedRef.current;
        if (now - lastPanel > 120) { lastPanel = now; setTDaysState(tRef.current); }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // the panel only needs ~5 updates per second
  const s = useMemo(() => computeSystemState(tDays), [tDays]);
  const sky = useMemo(() => (picked ? localSky(s, picked.latDeg, picked.lonDeg) : null), [s, picked]);
  const fly = (kind: CameraPreset) => setPreset((p) => ({ kind, nonce: p.nonce + 1 }));

  function nextEclipse() {
    const t0 = tRef.current;
    for (let d = t0 + 0.5; d < t0 + 800; d += 0.02) {
      const e = computeSystemState(d);
      if (e.lunarEclipse > 0.5 || e.solarEclipseGeocentric > 0.3) {
        let best = d, bestV = 0;
        for (let x = d; x < d + 0.5; x += 0.002) {
          const ex = computeSystemState(x);
          const v = Math.max(ex.lunarEclipse, ex.solarEclipseGeocentric);
          if (v > bestV) { bestV = v; best = x; }
        }
        setSpeed(0);
        setTDays(best);
        fly(e.lunarEclipse > 0.5 ? "fromEarth" : "earth");
        return;
      }
    }
  }

  const eclipse = s.lunarEclipse > 0.001
    ? `Lunar (${(s.lunarEclipse * 100).toFixed(0)}% of Sun hidden)`
    : s.solarEclipseSomewhere ? "Solar, somewhere on Earth" : "—";
  const toggle = (k: keyof typeof layers) => setLayers((l) => ({ ...l, [k]: !l[k] }));

  return (
    <>
      <div className="stage">
        <MoonCentricScene
          tDays={tDays} timeRef={tRef} frame={frame} cameraPreset={preset} followEarth={follow}
          showGrid={layers.grid} showEclipses={layers.eclipses} showOrbit={layers.orbit} showEarthshine={layers.earthshine}
          picked={picked} onPickSurface={setPicked} brightness={brightness}
        />
      </div>
      <aside className="panel">
        <h2>Time (UTC) <span className="tag">approx. model</span></h2>
        <div className="row">
          <input
            type="datetime-local"
            value={dateFromDays(tDays).toISOString().slice(0, 16)}
            onChange={(e) => { const d = new Date(e.target.value + ":00Z"); if (!isNaN(d.getTime())) setTDays(daysSinceJ2000(d)); }}
          />
          <button onClick={() => setTDays(daysSinceJ2000(new Date()))}>Now</button>
        </div>
        <div className="row">
          <select value={speed} onChange={(e) => setSpeed(parseFloat(e.target.value))}>
            {SPEEDS.map((o) => <option key={o.label} value={o.v}>{o.label}</option>)}
          </select>
          <button onClick={nextEclipse}>Next eclipse</button>
        </div>

        <h2>Reference frame</h2>
        <label><input type="radio" checked={frame === "inertial"} onChange={() => setFrame("inertial")} /> Inertial (axes fixed to the stars)</label>
        <label><input type="radio" checked={frame === "moonFixed"} onChange={() => setFrame("moonFixed")} /> Moon-fixed (Earth barely moves)</label>

        <h2 style={{ marginTop: 16 }}>Camera</h2>
        <div className="row">
          <button onClick={() => fly("moon")}>Moon</button>
          <button onClick={() => fly("fromEarth")}>From Earth</button>
          <button onClick={() => fly("fromSun")}>From Sun</button>
          <button onClick={() => fly("system")}>System</button>
          <button onClick={() => fly("earth")}>Earth</button>
        </div>
        <label><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Keep the Earth&apos;s point of view</label>

        <h2 style={{ marginTop: 16 }}>Layers</h2>
        <label>Moon brightness <input type="range" min={0.3} max={1.3} step={0.01} value={brightness} onChange={(e) => setBrightness(parseFloat(e.target.value))} style={{ flex: 1 }} /></label>
        <label><input type="checkbox" checked={layers.eclipses} onChange={() => toggle("eclipses")} /> Eclipse shadows</label>
        <label><input type="checkbox" checked={layers.earthshine} onChange={() => toggle("earthshine")} /> Earthshine</label>
        <label><input type="checkbox" checked={layers.orbit} onChange={() => toggle("orbit")} /> Earth&apos;s path</label>
        <label><input type="checkbox" checked={layers.grid} onChange={() => toggle("grid")} /> Grid + sub-solar / sub-Earth points</label>

        <h2 style={{ marginTop: 16 }}>System</h2>
        <dl>
          <dt>Phase (from Earth)</dt><dd>{PHASE[s.phase]} · {(s.moonIllum * 100).toFixed(1)}%</dd>
          <dt>Moon age</dt><dd>{s.moonAgeDays.toFixed(1)} d</dd>
          <dt>Earth seen from Moon</dt><dd>{(s.earthIllum * 100).toFixed(1)}% lit</dd>
          <dt>Earth-Moon distance</dt><dd>{Math.round(s.earthMoonDistKm).toLocaleString("en-US")} km</dd>
          <dt>Libration (sub-Earth)</dt><dd>{fmtLL(s.subEarth)}</dd>
          <dt>Sub-solar point</dt><dd>{fmtLL(s.subSolar)}</dd>
          <dt>Eclipse</dt><dd>{eclipse}</dd>
        </dl>

        <h2>Surface point (click the Moon)</h2>
        <div className="row">
          <select
            aria-label="Catalog landing site"
            value={activeCatalogSite.id}
            onChange={(e) => {
              const nextId = e.target.value;
              setSiteId(nextId);
              const nextSite = siteById(nextId);
              if (nextSite) {
                setPicked({ latDeg: nextSite.latDeg, lonDeg: nextSite.lonDeg });
              }
            }}
            style={{ width: "100%" }}
          >
            {sites.map((site) => (
              <option key={site.id} value={site.id}>
                {site.name}
              </option>
            ))}
          </select>
        </div>
        {picked && sky && (
          <dl>
            <dt>Point</dt><dd>{fmtLL(picked)}</dd>
            <dt>Sun</dt><dd>{sky.sun.elDeg.toFixed(2)}° el · az {sky.sun.azDeg.toFixed(0)}°</dd>
            <dt>Sunlight</dt><dd>{sky.sunlight >= 0.999 ? "day" : sky.sunlight <= 0.001 ? "night" : `${(sky.sunlight * 100).toFixed(0)}%`}</dd>
            <dt>Earth</dt><dd>{sky.earth.elDeg.toFixed(2)}° el · az {sky.earth.azDeg.toFixed(0)}°</dd>
            <dt>Earth visible</dt><dd>{sky.earthVisible ? "yes" : "no"}</dd>
          </dl>
        )}
      </aside>
    </>
  );
}
