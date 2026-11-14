"use client";
import { api } from "@/lib/api";
import { useAppState } from "@/lib/app-state";
import {
  RANGE_PRESETS,
  clampStepMinutes,
  daysBetween,
  estimateSamples,
  MAX_SPAN_DAYS,
} from "@/lib/time-range";

function toDateInput(utc: string): string {
  return utc.slice(0, 10);
}

function fromDateInput(date: string, endOfDay = false): string {
  return endOfDay ? `${date}T23:59:00Z` : `${date}T00:00:00Z`;
}

export function TimeRangeControls() {
  const { startUtc, endUtc, stepMinutes, setTimeWindow, applyPreset } = useAppState();
  const spanDays = daysBetween(startUtc, endUtc);
  const effectiveStep = clampStepMinutes(startUtc, endUtc, stepMinutes);
  const n = estimateSamples(startUtc, endUtc, effectiveStep);

  return (
    <div style={{ marginBottom: 14, fontSize: 13 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
        {RANGE_PRESETS.map((p) => (
          <button key={p.id} type="button" onClick={() => applyPreset(p.id)} style={{ fontSize: 12 }}>
            {p.label}
          </button>
        ))}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 8 }}>
        <label>
          From
          <input
            type="date"
            value={toDateInput(startUtc)}
            onChange={(e) => setTimeWindow(fromDateInput(e.target.value), endUtc, stepMinutes)}
            style={{ width: "100%" }}
          />
        </label>
        <label>
          To
          <input
            type="date"
            value={toDateInput(endUtc)}
            onChange={(e) => setTimeWindow(startUtc, fromDateInput(e.target.value, true), stepMinutes)}
            style={{ width: "100%" }}
          />
        </label>
      </div>
      <label style={{ display: "block", marginBottom: 6 }}>
        Step
        <select
          value={stepMinutes}
          onChange={(e) => setTimeWindow(startUtc, endUtc, Number(e.target.value))}
          style={{ width: "100%" }}
        >
          <option value={360}>6 hours</option>
          <option value={720}>12 hours</option>
          <option value={1440}>1 day</option>
          <option value={10080}>1 week</option>
        </select>
      </label>
      <p style={{ margin: 0, opacity: 0.75, fontSize: 12 }}>
        ~{n} samples · {spanDays.toFixed(0)} days
        {effectiveStep > stepMinutes ? ` · step raised to ${effectiveStep} min (cap)` : ""}
        {spanDays > MAX_SPAN_DAYS + 1 ? " · over ~10y, expect a long load" : ""}
        {api.mock ? " · mock mode: fixture window only (start API for any site / 10y)" : ""}
      </p>
    </div>
  );
}
