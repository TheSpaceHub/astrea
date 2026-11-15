"use client";
/**
 * Local risk map centred on the selected landing site (not the south pole).
 */
import { useEffect, useRef, useState, type MouseEvent } from "react";
import type { Layer, Site } from "@lunar/contracts";
import { MAP_BG_RGB, parseRgba, scoreToColor, UNSUITABLE_RGB } from "@/lib/risk-palette";
import type { PolarLandmark } from "@/lib/south-polar-landmarks";

export interface RiskMap2DProps {
  layer: Layer | null;
  imageUrl?: string | null;
  layersBaseUrl?: string;
  sites?: Site[];
  landmarks?: PolarLandmark[];
  selectedSiteId?: string | null;
  diskRadiusM?: number;
  onSelectSite?: (id: string) => void;
}

const R_MOON_M = 1_737_400;
const VIEW_FALLBACK = 900;

function latLonToStereoM(latDeg: number, lonDeg: number): { x: number; y: number } {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const rho = 2 * R_MOON_M * Math.tan(Math.PI / 4 + lat / 2);
  return { x: rho * Math.sin(lon), y: rho * Math.cos(lon) };
}

/** Half-width of the local view (m): wide enough for nearby landmarks + accuracy disk. */
function viewHalfSpanM(diskRadiusM: number): number {
  return Math.max(80_000, (diskRadiusM || 100) * 50, 50_000);
}

function drawAccuracyDisk(ctx: CanvasRenderingContext2D, cx: number, cy: number, rPx: number) {
  const r = Math.max(rPx, 10);
  const fill = ctx.createRadialGradient(cx, cy, r * 0.1, cx, cy, r);
  fill.addColorStop(0, "rgba(255, 220, 140, 0.30)");
  fill.addColorStop(0.7, "rgba(255, 200, 100, 0.12)");
  fill.addColorStop(1, "rgba(255, 180, 80, 0)");
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(255, 226, 150, 0.95)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.7, 0, Math.PI * 2);
  ctx.setLineDash([5, 5]);
  ctx.strokeStyle = "rgba(255, 236, 190, 0.5)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = "rgba(255, 236, 190, 0.9)";
  ctx.lineWidth = 1.5;
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r * 0.86, cy + Math.sin(a) * r * 0.86);
    ctx.lineTo(cx + Math.cos(a) * r * 1.1, cy + Math.sin(a) * r * 1.1);
    ctx.stroke();
  }
  const arm = Math.min(10, r * 0.2);
  ctx.beginPath();
  ctx.moveTo(cx - arm, cy);
  ctx.lineTo(cx + arm, cy);
  ctx.moveTo(cx, cy - arm);
  ctx.lineTo(cx, cy + arm);
  ctx.stroke();
}

function ensureColourised(img: HTMLImageElement, layer: Layer): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext("2d")!;
  ctx.drawImage(img, 0, 0);
  const src = ctx.getImageData(0, 0, c.width, c.height);
  let grayish = 0;
  let samples = 0;
  for (let i = 0; i < src.data.length; i += 64) {
    if (src.data[i + 3]! < 200) continue;
    samples++;
    if (Math.abs(src.data[i]! - src.data[i + 1]!) < 3 && Math.abs(src.data[i + 1]! - src.data[i + 2]!) < 3) grayish++;
  }
  if (samples > 0 && grayish / samples < 0.8) return c;

  const out = ctx.createImageData(c.width, c.height);
  const span = layer.valueMax - layer.valueMin || 100;
  for (let i = 0; i < src.data.length; i += 4) {
    if (src.data[i + 3]! < 16) {
      out.data[i + 3] = 0;
      continue;
    }
    const dn = src.data[i]!;
    const score = layer.valueMin + (dn / 255) * span;
    if (score <= 0 || dn === 0) {
      out.data[i] = UNSUITABLE_RGB.r;
      out.data[i + 1] = UNSUITABLE_RGB.g;
      out.data[i + 2] = UNSUITABLE_RGB.b;
      out.data[i + 3] = 255;
      continue;
    }
    const [r, g, b, a] = parseRgba(scoreToColor(score, layer.valueMax, 1));
    out.data[i] = r;
    out.data[i + 1] = g;
    out.data[i + 2] = b;
    out.data[i + 3] = Math.round(a * 255);
  }
  ctx.putImageData(out, 0, 0);
  return c;
}

export function RiskMap2D({
  layer,
  imageUrl = null,
  layersBaseUrl = "/layers",
  sites = [],
  landmarks = [],
  selectedSiteId,
  diskRadiusM = 0,
  onSelectSite,
}: RiskMap2DProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef({ xmin: 0, ymin: 0, xmax: 0, ymax: 0, pad: 0, box: 0, S: 0 });
  const [status, setStatus] = useState("Loading map…");
  const [layoutPx, setLayoutPx] = useState(VIEW_FALLBACK);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const measure = () => {
      const w = canvas.getBoundingClientRect().width;
      if (w > 0) setLayoutPx(w);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !layer?.extentM) {
      setStatus("No risk layer yet");
      return;
    }
    const [lxmin, lymin, lxmax, lymax] = layer.extentM;
    const selected = sites.find((s) => s.id === selectedSiteId) ?? sites[0];
    if (!selected) return;

    const focus = latLonToStereoM(selected.latDeg, selected.lonDeg);
    const half = viewHalfSpanM(diskRadiusM);
    // Local window centred on the selected site
    const vx0 = focus.x - half;
    const vx1 = focus.x + half;
    const vy0 = focus.y - half;
    const vy1 = focus.y + half;

    const url = imageUrl ?? `${layersBaseUrl.replace(/\/$/, "")}/${layer.url}`;
    let cancelled = false;

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (cancelled) return;
      const data = ensureColourised(img, layer);
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const S = Math.round(Math.max(layoutPx, VIEW_FALLBACK) * dpr);
      canvas.width = S;
      canvas.height = S;
      const ctx = canvas.getContext("2d")!;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";

      ctx.fillStyle = `rgb(${MAP_BG_RGB.r},${MAP_BG_RGB.g},${MAP_BG_RGB.b})`;
      ctx.fillRect(0, 0, S, S);

      const pad = S * 0.06;
      const box = S - pad * 2;
      const cx = S / 2;
      const cy = S / 2;
      const mapR = box / 2;

      // Source crop in the full polar raster
      const sx0 = ((vx0 - lxmin) / (lxmax - lxmin)) * data.width;
      const sx1 = ((vx1 - lxmin) / (lxmax - lxmin)) * data.width;
      const sy0 = ((lymax - vy1) / (lymax - lymin)) * data.height;
      const sy1 = ((lymax - vy0) / (lymax - lymin)) * data.height;

      const glow = ctx.createRadialGradient(cx, cy, mapR * 0.85, cx, cy, mapR * 1.1);
      glow.addColorStop(0, "rgba(70,150,160,0.14)");
      glow.addColorStop(1, "rgba(70,150,160,0)");
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(cx, cy, mapR * 1.1, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, mapR, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(data, sx0, sy0, sx1 - sx0, sy1 - sy0, pad, pad, box, box);
      ctx.restore();

      ctx.beginPath();
      ctx.arc(cx, cy, mapR, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(190, 220, 235, 0.4)";
      ctx.lineWidth = Math.max(1.5, S * 0.003);
      ctx.stroke();

      viewRef.current = { xmin: vx0, ymin: vy0, xmax: vx1, ymax: vy1, pad, box, S };

      const toPx = (x: number, y: number) => ({
        px: pad + ((x - vx0) / (vx1 - vx0)) * box,
        py: pad + ((vy1 - y) / (vy1 - vy0)) * box,
      });
      const metresPerPx = (vx1 - vx0) / box;

      const shortLabel = (name: string) => {
        const cut = name.split(",")[0] ?? name;
        return cut.length <= 22 ? cut : `${cut.slice(0, 20)}…`;
      };

      const inView = (x: number, y: number) =>
        x >= vx0 - half * 0.05 && x <= vx1 + half * 0.05 && y >= vy0 - half * 0.05 && y <= vy1 + half * 0.05;

      // Geographic landmarks (orientation); skip if a catalog site already sits there
      ctx.font = `${Math.round(11 * dpr)}px system-ui, sans-serif`;
      ctx.textBaseline = "middle";
      for (const lm of landmarks) {
        const { x, y } = latLonToStereoM(lm.latDeg, lm.lonDeg);
        if (!inView(x, y)) continue;
        const onSite = sites.some((s) => {
          const p = latLonToStereoM(s.latDeg, s.lonDeg);
          return Math.hypot(p.x - x, p.y - y) < 5_000;
        });
        if (onSite) continue;
        const { px, py } = toPx(x, y);
        const s = 3.5 * dpr;
        ctx.beginPath();
        ctx.moveTo(px, py - s);
        ctx.lineTo(px + s, py);
        ctx.lineTo(px, py + s);
        ctx.lineTo(px - s, py);
        ctx.closePath();
        ctx.fillStyle = "rgba(210, 230, 245, 0.85)";
        ctx.fill();
        ctx.strokeStyle = "rgba(5,8,14,0.55)";
        ctx.lineWidth = 1 * dpr;
        ctx.stroke();
        ctx.lineWidth = 2.5 * dpr;
        ctx.strokeStyle = "rgba(5,8,14,0.7)";
        ctx.fillStyle = "rgba(190, 210, 230, 0.88)";
        ctx.strokeText(lm.name, px + 8 * dpr, py);
        ctx.fillText(lm.name, px + 8 * dpr, py);
      }

      for (const site of sites) {
        const { x, y } = latLonToStereoM(site.latDeg, site.lonDeg);
        if (!inView(x, y)) continue;
        const { px, py } = toPx(x, y);
        const isSel = site.id === selectedSiteId;
        if (isSel && diskRadiusM > 0) {
          drawAccuracyDisk(ctx, px, py, diskRadiusM / metresPerPx);
        }
        ctx.beginPath();
        ctx.arc(px, py, isSel ? 7 * dpr : 4.5 * dpr, 0, Math.PI * 2);
        ctx.fillStyle = isSel ? "#ffe6a8" : "#a8d0ff";
        ctx.fill();
        ctx.strokeStyle = "rgba(0,0,0,0.45)";
        ctx.lineWidth = 1.25 * dpr;
        ctx.stroke();

        ctx.font = `${Math.round(12 * dpr)}px system-ui, sans-serif`;
        ctx.textBaseline = "middle";
        ctx.lineWidth = 3 * dpr;
        ctx.strokeStyle = "rgba(5,8,14,0.75)";
        ctx.fillStyle = isSel ? "#ffe6a8" : "rgba(200,220,240,0.95)";
        ctx.strokeText(shortLabel(site.name), px + 10 * dpr, py);
        ctx.fillText(shortLabel(site.name), px + 10 * dpr, py);
      }

      const km = ((vx1 - vx0) / 1000).toFixed(0);
      setStatus(`Centred on ${selected.name} · ~${km}×${km} km · ring = landing accuracy`);
    };
    img.onerror = () => setStatus("Missing map image");
    img.src = url;
    return () => {
      cancelled = true;
    };
  }, [layer, imageUrl, layersBaseUrl, sites, landmarks, selectedSiteId, diskRadiusM, layoutPx]);

  function onClick(e: MouseEvent<HTMLCanvasElement>) {
    if (!onSelectSite) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { xmin, ymin, xmax, ymax, pad, box } = viewRef.current;
    if (!box) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = canvas.width / rect.width;
    const mx = (e.clientX - rect.left) * dpr;
    const my = (e.clientY - rect.top) * dpr;
    const x = xmin + ((mx - pad) / box) * (xmax - xmin);
    const y = ymax - ((my - pad) / box) * (ymax - ymin);
    let best: Site | null = null;
    let bestD = Infinity;
    for (const site of sites) {
      const p = latLonToStereoM(site.latDeg, site.lonDeg);
      const d = (p.x - x) ** 2 + (p.y - y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = site;
      }
    }
    // pick if within ~15% of the local window
    const half = (xmax - xmin) / 2;
    if (best && bestD < (half * 0.2) ** 2) onSelectSite(best.id);
  }

  return (
    <div className="risk-map-stage">
      <canvas
        ref={canvasRef}
        className="risk-map-stage-canvas"
        onClick={onClick}
      />
      <div className="risk-map-stage-status">{status}</div>
    </div>
  );
}
