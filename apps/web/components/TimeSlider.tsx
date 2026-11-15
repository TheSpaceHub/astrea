"use client";
/** Shared date/time scrubber for ephemeris + bodies samples. */
export function TimeSlider(props: {
  label?: string;
  index: number;
  count: number;
  utc?: string;
  compact?: boolean;
  onChange: (i: number) => void;
}) {
  const { label = "Date / time", index, count, utc, compact = false, onChange } = props;
  if (count <= 0) return null;
  const max = Math.max(0, count - 1);
  return (
    <label style={{ display: "block", fontSize: compact ? 11 : 13, marginBottom: compact ? 0 : 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, lineHeight: compact ? 1.2 : undefined }}>
        <span>{label}</span>
        <span style={{ opacity: 0.75 }}>
          {index + 1}/{count}
          {utc ? ` · ${utc.replace("T", " ").replace(/:00Z$/, " UTC").replace("Z", " UTC")}` : ""}
        </span>
      </div>
      <input
        type="range"
        min={0}
        max={max}
        value={Math.min(index, max)}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ width: "100%", margin: compact ? "3px 0 0" : undefined, height: compact ? 18 : undefined }}
      />
    </label>
  );
}
