"use client";
/**
 * Site comparison dock (bottom of the home view): up to 4 sites, one colour each (the same colour
 * marks the site on the Moon). Numbers come from /mission/site over the stay, like the landing check.
 * Two layouts while one is chosen: "table" (sites as columns, best value per row highlighted) and
 * "cards" (one card per site).
 */
import { useEffect, useRef, useState } from "react";
import { MISSION_WINDOW_MAX_DAYS, type MissionSiteResponse } from "@lunar/contracts";
import { api } from "@/lib/api";

/** Landable % at a slope limit, interpolated between the tabulated limits (clamped at the ends). */
function landablePctAt(table: { maxSlopeDeg: number; landablePct: number }[], limitDeg: number): number | null {
  const t = [...table].sort((a, b) => a.maxSlopeDeg - b.maxSlopeDeg);
  if (t.length === 0) return null;
  if (limitDeg <= t[0].maxSlopeDeg) return t[0].landablePct;
  for (let k = 1; k < t.length; k++) {
    if (limitDeg <= t[k].maxSlopeDeg) {
      const a = t[k - 1];
      const b = t[k];
      return a.landablePct + ((limitDeg - a.maxSlopeDeg) / (b.maxSlopeDeg - a.maxSlopeDeg)) * (b.landablePct - a.landablePct);
    }
  }
  return t[t.length - 1].landablePct;
}

export const COMPARE_MAX = 4;
export const COMPARE_COLORS = ["#2ecc9a", "#8b7cf6", "#f08a5d", "#4fb3f6"] as const;

export interface CompareSite {
  key: string;
  name: string;
  latDeg: number;
  lonDeg: number;
  color: string;
}

interface Row {
  label: string;
  hint: string;
  /** Raw value per site (null: not loaded). */
  get: (r: MissionSiteResponse, slopeDeg: number) => number | null;
  fmt: (v: number) => string;
  better: "high" | "low";
}

const fmtH = (h: number) => (h < 48 ? `${Math.round(h)} h` : `${(h / 24).toFixed(1)} d`);
const pct = (v: number) => `${Math.round(v)}%`;

const ROWS: Row[] = [
  { label: "Sun", hint: "Share of the stay in sunlight", get: (r) => r.sun.visibleFraction * 100, fmt: pct, better: "high" },
  { label: "Longest darkness", hint: "Longest stretch without the Sun", get: (r) => r.sun.longestHiddenHours, fmt: fmtH, better: "low" },
  { label: "Earth", hint: "Share of the stay with Earth in view", get: (r) => r.earth.visibleFraction * 100, fmt: pct, better: "high" },
  { label: "Longest blackout", hint: "Longest stretch without Earth in view", get: (r) => r.earth.longestHiddenHours, fmt: fmtH, better: "low" },
  {
    label: "Landable area", hint: "Share of 60 m pixels under the slope limit in the 1 km cell",
    get: (r, slope) => (r.landable ? landablePctAt(r.landable, slope) : null), fmt: pct, better: "high",
  },
];

const fmtLatLon = (lat: number, lon: number) =>
  `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? "N" : "S"} · ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? "E" : "W"}`;

/** Text colours by rank within a row: Astrea gold, silver, bronze, dark brown (ties share a rank). */
const RANK_COLORS = ["#fbbf24", "#c9d1dc", "#cd8a4f", "#8a5a3b"] as const;

export function CompareDock({ sites, startUtc, days, slopeDeg, risk, onRemove }: {
  sites: CompareSite[];
  startUtc: string;
  days: number;
  slopeDeg: number;
  /** Landing viability (0-100) per site key; live = from the API, else a local estimate. */
  risk: Record<string, { value: number; live: boolean }>;
  onRemove: (key: string) => void;
}) {
  // Results per window ("startUtc|days"), so a window change never mixes in stale answers.
  const win = `${startUtc}|${days}`;
  const [store, setStore] = useState<Record<string, Record<string, MissionSiteResponse | "error">>>({});
  const asked = useRef(new Set<string>());
  const data = store[win] ?? {};

  useEffect(() => {
    const d = Math.min(MISSION_WINDOW_MAX_DAYS, Math.max(1 / 24, days));
    for (const s of sites) {
      const id = `${win}#${s.key}`;
      if (asked.current.has(id)) continue;
      asked.current.add(id);
      const put = (v: MissionSiteResponse | "error") =>
        setStore((x) => ({ ...x, [win]: { ...(x[win] ?? {}), [s.key]: v } }));
      api
        .missionSite({ site: { latDeg: s.latDeg, lonDeg: s.lonDeg }, startUtc, days: d })
        .then(put)
        .catch(() => {
          asked.current.delete(id); // allow a retry on the next change
          put("error");
        });
    }
  }, [sites, win, startUtc, days]);

  // The dock always keeps room for COMPARE_MAX sites; unused columns are one frosted slot.
  const freeCols = Math.max(0, COMPARE_MAX - sites.length);

  /** Colour of each value by its rank in the row (best = gold); none when fewer than 2 values. */
  const rankColor = (vals: (number | null)[], better: "high" | "low") => {
    const uniq = [...new Set(vals.filter((v): v is number => v !== null))].sort((a, b) => (better === "high" ? b - a : a - b));
    return (v: number | null) =>
      v === null || uniq.length < 2 ? undefined : RANK_COLORS[Math.min(uniq.indexOf(v), RANK_COLORS.length - 1)];
  };
  const value = (row: Row, s: CompareSite) => {
    const r = data[s.key];
    return r && r !== "error" ? row.get(r, slopeDeg) : null;
  };
  const riskVals = sites.map((s) => (risk[s.key] ? Math.round(risk[s.key].value) : null));
  const riskColor = rankColor(riskVals, "high");

  return (
    <section className="compare-dock" aria-label="Site comparison">
      <table className="cmp-table">
        <tbody>
          <tr>
            <th />
            {sites.map((s) => (
              <th key={s.key}>
                <div className="cmp-head" style={{ borderBottomColor: s.color }}>
                  <span className="cmp-name" title={s.name}>{s.name}</span>
                  <button type="button" className="cmp-x" onClick={() => onRemove(s.key)} aria-label={`Stop comparing ${s.name}`} title="Remove">
                    ×
                  </button>
                </div>
                {/* Custom points are already named by their coordinates: no second copy. */}
                {!s.name.includes("°") && <span className="cmp-coords">{fmtLatLon(s.latDeg, s.lonDeg)}</span>}
              </th>
            ))}
            {freeCols > 0 && (
              <th className="cmp-slot-cell" colSpan={freeCols} rowSpan={ROWS.length + 2}>
                <div className="cmp-slot">Select a site, then Compare</div>
              </th>
            )}
          </tr>
          {ROWS.map((row) => {
            const vals = sites.map((s) => value(row, s));
            const color = rankColor(vals, row.better);
            return (
              <tr key={row.label}>
                <td className="cmp-label" title={row.hint}>{row.label}</td>
                {sites.map((s, k) => {
                  const r = data[s.key];
                  const v = vals[k];
                  return (
                    <td key={s.key}>
                      {!r ? <span className="cmp-wait">…</span> : v === null ? <span className="cmp-wait">—</span> : (
                        <span style={{ color: color(v) }}>{row.fmt(v)}</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
          <tr className="cmp-risk">
            <td className="cmp-label" title="Landing viability, 0-100 (slope, roughness, power, comms)">Landing viability</td>
            {sites.map((s, k) => {
              const r = risk[s.key];
              return (
                <td key={s.key} title={r && !r.live ? "Local estimate; select the site for its live score" : undefined}>
                  {r ? <span style={{ color: riskColor(riskVals[k]) }}>{riskVals[k]}</span> : <span className="cmp-wait">…</span>}
                </td>
              );
            })}
          </tr>
        </tbody>
      </table>
    </section>
  );
}
