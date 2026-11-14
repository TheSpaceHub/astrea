"""Ad-hoc local viewer for the whole-Moon horizon grid of step 13.

Shows the 1 km global height map (hillshade), which latitude bands of horizons_global/ are
already on disk, and - when zoomed in - every grid cell centre that gets a stored skyline.
Click anywhere: the cell's skyline is plotted. It is read from the stored files when its band is
there, otherwise computed on the spot from the same height map with step 13's own CPU kernel
(labelled "computed live"), so the view works before the GPU results arrive.

Run (pipeline venv), then open http://localhost:8765 :
    python analysis/horizon_viewer.py [--port 8765]
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import math
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import numpy as np

PIPELINE = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("step13", PIPELINE / "steps" / "13_global_horizons.py")
S13 = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(S13)
HILLSHADE = S13.TERRAIN.with_name("hillshade_8192.jpg")
Z = None


def terrain():
    global Z
    if Z is None:
        Z = S13.load_terrain()
    return Z


def build_hillshade() -> None:
    """8192 x 4096 grey hillshade (sun from the north-west, 35 deg up) of the 32 px/deg height map."""
    from PIL import Image
    z = terrain().astype(np.float64)
    lat = np.radians(90.0 - (np.arange(S13.H) + 0.5) / S13.PPD)
    dy = S13.CELL_M
    dx = S13.CELL_M * np.maximum(np.cos(lat), 1e-3)[:, None]
    gx = (np.roll(z, -1, 1) - np.roll(z, 1, 1)) / (2 * dx)
    gy = np.empty_like(z)
    gy[1:-1] = (z[:-2] - z[2:]) / (2 * dy)
    gy[0], gy[-1] = gy[1], gy[-2]
    az, alt = math.radians(315), math.radians(35)
    slope = np.arctan(np.hypot(gx, gy))
    aspect = np.arctan2(-gx, gy)
    shade = np.sin(alt) * np.cos(slope) + np.cos(alt) * np.sin(slope) * np.cos(az - aspect)
    zn = (z - np.percentile(z, 1)) / (np.percentile(z, 99) - np.percentile(z, 1))
    img = np.clip(0.75 * np.clip(shade, 0, 1) + 0.25 * np.clip(zn, 0, 1), 0, 1)
    Image.fromarray((img * 255).astype(np.uint8)).resize((8192, 4096), Image.LANCZOS).save(HILLSHADE, quality=85)


def band_status():
    bands = []
    for a in range(0, S13.H, S13.BAND_ROWS):
        b = min(S13.H, a + S13.BAND_ROWS)
        p = S13.band_path(a)
        partial = p.with_suffix(".partial").exists()
        bands.append({"row0": a, "lat_top": 90 - a / S13.PPD, "lat_bottom": 90 - b / S13.PPD,
                      "state": "done" if p.exists() else "writing" if partial else "missing",
                      "mb": round(p.stat().st_size / 1e6, 1) if p.exists() else None})
    progress = json.loads(S13.PROGRESS.read_text()) if S13.PROGRESS.exists() else None
    return {"bands": bands, "progress": progress, "ppd": S13.PPD, "width": S13.W, "height": S13.H,
            "n_az": S13.N_AZ, "max_dist_km": S13.MAX_DIST_M / 1000, "cell_m": round(S13.CELL_M, 1)}


def skyline(lat: float, lon: float):
    row = min(S13.H - 1, max(0, int((90.0 - lat) * S13.PPD)))
    col = int(((lon + 180.0) % 360.0) * S13.PPD) % S13.W
    clat, clon = S13.cell_latlon(np.array([row]), np.array([col]))
    got = S13.read_horizon(float(clat[0]), float(clon[0]))
    if got is not None:
        elev, source = got[1], "stored"
    else:
        h = S13.horizons_cpu(terrain(), clat, clon, S13.N_AZ, S13.MAX_DIST_M, S13.CELL_M)[0]
        elev, source = np.round(np.degrees(h) / S13.HORIZON_SCALE) * S13.HORIZON_SCALE, "computed live"
    z = float(terrain()[row, col])
    return {"lat": float(clat[0]), "lon": float(clon[0]), "row": row, "col": col,
            "band_file": S13.band_path((row // S13.BAND_ROWS) * S13.BAND_ROWS).name, "source": source,
            "height_m": round(z, 1), "elev_deg": [round(float(v), 2) for v in elev]}


PAGE = r"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Horizon Grid</title>
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css">
<style>
:root{--bg:#0d1016;--panel:#151a23;--line:#273041;--text:#e6e9ef;--muted:#8d97a8;--accent:#6cb6ff;--done:#3fb950;--writing:#d29922;--missing:#6e7681;--terrain:#a8b3c4}
*{box-sizing:border-box}html,body{margin:0;height:100%;background:var(--bg);color:var(--text);font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif}
#app{display:grid;grid-template-columns:1fr 380px;height:100%}
#map{background:#000}
aside{background:var(--panel);border-left:1px solid var(--line);padding:16px;overflow:auto;display:flex;flex-direction:column;gap:14px}
h1{font-size:15px;margin:0}.sub{color:var(--muted);font-size:12px}
.card{border:1px solid var(--line);border-radius:8px;padding:12px}
.kv{display:grid;grid-template-columns:auto 1fr;gap:2px 12px;font-size:12.5px}.kv span:nth-child(odd){color:var(--muted)}
.legend{display:flex;gap:12px;font-size:12px;color:var(--muted)}.sw{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:4px;vertical-align:-1px}
.tag{font-size:11px;padding:1px 7px;border-radius:9px;border:1px solid var(--line);color:var(--muted)}.tag.stored{color:var(--done);border-color:var(--done)}.tag.live{color:var(--writing);border-color:var(--writing)}
svg text{fill:var(--muted);font-size:10px}
.leaflet-container{background:#000}
@media (max-width:800px){#app{grid-template-columns:1fr;grid-template-rows:55vh auto}aside{border-left:0;border-top:1px solid var(--line)}}
</style></head><body><div id="app"><div id="map"></div><aside>
<div><h1>Whole-Moon horizon grid</h1><div class="sub" id="gridinfo"></div></div>
<div class="card"><div class="kv" id="status"></div><div class="legend" style="margin-top:8px">
<span><i class="sw" style="background:var(--done)"></i>on disk</span><span><i class="sw" style="background:var(--writing)"></i>writing</span><span><i class="sw" style="background:var(--missing)"></i>not yet</span></div></div>
<div class="sub">Zoom in to see the individual cell centres that get a skyline. Click anywhere to plot that cell's skyline.</div>
<div class="card" id="sky" hidden><div style="display:flex;justify-content:space-between;align-items:center"><strong id="skytitle"></strong><span id="skysrc" class="tag"></span></div>
<div class="kv" id="skykv" style="margin:8px 0"></div><svg id="chart" viewBox="0 0 350 190" width="100%"></svg>
<div class="sub">Horizon elevation by azimuth (from north through east), 360 directions, terrain out to <span id="maxd"></span> km. Below 0 = the land falls away (high point).</div></div>
</aside></div>
<script src="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js"></script>
<script>
const map = L.map('map', {crs: L.CRS.Simple, minZoom: -1, maxZoom: 11, zoomSnap: 0.25, attributionControl: false});
const B = [[-90, -180], [90, 180]];
L.imageOverlay('/hillshade.jpg', B).addTo(map);
map.fitBounds(B);
const bandLayer = L.layerGroup().addTo(map);
const pts = L.layerGroup().addTo(map);
const canvas = L.canvas({padding: 0.2});
let info = null, marker = null;
const color = s => getComputedStyle(document.documentElement).getPropertyValue(s === 'done' ? '--done' : s === 'writing' ? '--writing' : '--missing');
async function loadStatus() {
  info = await (await fetch('/api/status')).json();
  document.getElementById('gridinfo').textContent = `${info.width} × ${info.height} cells (${info.ppd} per degree, ${info.cell_m} m), ${info.n_az} azimuths each`;
  document.getElementById('maxd').textContent = info.max_dist_km;
  bandLayer.clearLayers();
  const done = info.bands.filter(b => b.state === 'done');
  info.bands.forEach(b => { if (b.state !== 'done') L.rectangle([[b.lat_bottom, -180], [b.lat_top, 180]], {color: color(b.state), weight: 0, fillOpacity: 0.28, interactive: false}).addTo(bandLayer);
    else L.rectangle([[b.lat_bottom, -180], [b.lat_top, 180]], {color: color('done'), weight: 1, fill: false, opacity: 0.5, interactive: false}).addTo(bandLayer); });
  const gb = done.reduce((s, b) => s + (b.mb || 0), 0) / 1000;
  const p = info.progress;
  document.getElementById('status').innerHTML = `<span>Band files</span><span>${done.length} / ${info.bands.length} on disk (${gb.toFixed(1)} GB)</span>` +
    `<span>Run</span><span>${p ? `${p.state}, ${p.percent}%${p.eta_utc ? ', ETA ' + p.eta_utc : ''}${p.backend ? ' · ' + p.backend : ''}` : 'no run in this folder yet'}</span>` +
    `<span>Cells total</span><span>${(info.width * info.height).toLocaleString('en-US')}</span>`;
  drawPoints();
}
function drawPoints() {
  pts.clearLayers();
  if (!info) return;
  const b = map.getBounds(), ppd = info.ppd;
  const la0 = Math.max(-90, b.getSouth()), la1 = Math.min(90, b.getNorth()), lo0 = Math.max(-180, b.getWest()), lo1 = Math.min(180, b.getEast());
  const r0 = Math.max(0, Math.floor((90 - la1) * ppd)), r1 = Math.min(info.height - 1, Math.ceil((90 - la0) * ppd));
  const c0 = Math.max(0, Math.floor((lo0 + 180) * ppd)), c1 = Math.min(info.width - 1, Math.ceil((lo1 + 180) * ppd));
  if ((r1 - r0 + 1) * (c1 - c0 + 1) > 12000) return;
  const st = r => info.bands[Math.floor(r / 180)].state;
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++)
    L.circleMarker([90 - (r + 0.5) / ppd, -180 + (c + 0.5) / ppd], {renderer: canvas, radius: 2, weight: 0, fillOpacity: 0.9, fillColor: color(st(r)), interactive: false}).addTo(pts);
}
map.on('moveend zoomend', drawPoints);
map.on('click', async e => {
  const lat = Math.max(-90, Math.min(90, e.latlng.lat)), lon = ((e.latlng.lng + 540) % 360) - 180;
  const s = await (await fetch(`/api/skyline?lat=${lat}&lon=${lon}`)).json();
  if (marker) marker.remove();
  marker = L.circleMarker([s.lat, s.lon], {radius: 6, color: '#fff', weight: 2, fillColor: '#6cb6ff', fillOpacity: 1}).addTo(map);
  document.getElementById('sky').hidden = false;
  document.getElementById('skytitle').textContent = `${Math.abs(s.lat).toFixed(3)}° ${s.lat < 0 ? 'S' : 'N'}, ${Math.abs(s.lon).toFixed(3)}° ${s.lon < 0 ? 'W' : 'E'}`;
  const src = document.getElementById('skysrc'); src.textContent = s.source; src.className = 'tag ' + (s.source === 'stored' ? 'stored' : 'live');
  const el = s.elev_deg, mx = Math.max(...el), mn = Math.min(...el), mean = el.reduce((a, v) => a + v, 0) / el.length;
  document.getElementById('skykv').innerHTML = `<span>Cell</span><span>row ${s.row}, col ${s.col} · ${s.band_file}</span><span>Height</span><span>${s.height_m.toLocaleString('en-US')} m (vs 1737.4 km sphere)</span>` +
    `<span>Horizon</span><span>max ${mx.toFixed(2)}° at ${el.indexOf(mx)}° az · min ${mn.toFixed(2)}° · mean ${mean.toFixed(2)}°</span>`;
  chart(el);
});
function chart(el) {
  const W = 350, H = 190, l = 34, r = 8, t = 8, b = 22, w = W - l - r, h = H - t - b;
  const top = Math.max(2, Math.ceil(Math.max(...el) / 2) * 2), bot = Math.min(-1, Math.floor(Math.min(...el)));
  const x = a => l + a / 360 * w, y = v => t + (top - v) / (top - bot) * h;
  let d = `M${x(0)},${y(bot)}`; el.forEach((v, a) => d += `L${x(a)},${y(v)}`); d += `L${x(359)},${y(bot)}Z`;
  let g = '';
  for (let v = bot; v <= top; v += Math.max(1, Math.round((top - bot) / 5))) g += `<line x1="${l}" x2="${W - r}" y1="${y(v)}" y2="${y(v)}" stroke="#273041"/><text x="${l - 4}" y="${y(v) + 3}" text-anchor="end">${v}°</text>`;
  ['N', 'E', 'S', 'W', 'N'].forEach((n, i) => g += `<text x="${x(i * 90)}" y="${H - 6}" text-anchor="middle">${n}</text>`);
  document.getElementById('chart').innerHTML = g + `<line x1="${l}" x2="${W - r}" y1="${y(0)}" y2="${y(0)}" stroke="#8d97a8" stroke-dasharray="3 3"/>` +
    `<path d="${d}" fill="#a8b3c4" fill-opacity="0.35" stroke="#a8b3c4" stroke-width="1.2"/>`;
}
loadStatus(); setInterval(loadStatus, 30000);
</script></body></html>"""


class Handler(BaseHTTPRequestHandler):
    def _send(self, body: bytes, ctype: str, code: int = 200):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urlparse(self.path)
        try:
            if u.path == "/":
                self._send(PAGE.encode(), "text/html; charset=utf-8")
            elif u.path == "/hillshade.jpg":
                self._send(HILLSHADE.read_bytes(), "image/jpeg")
            elif u.path == "/api/status":
                self._send(json.dumps(band_status()).encode(), "application/json")
            elif u.path == "/api/skyline":
                q = parse_qs(u.query)
                self._send(json.dumps(skyline(float(q["lat"][0]), float(q["lon"][0]))).encode(), "application/json")
            else:
                self._send(b"not found", "text/plain", 404)
        except Exception as exc:  # show the error in the browser rather than dropping the connection
            self._send(json.dumps({"error": f"{type(exc).__name__}: {exc}"}).encode(), "application/json", 500)

    def log_message(self, *args):
        pass


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=8765)
    a = ap.parse_args()
    if not HILLSHADE.exists():
        print("building the hillshade (once)...", flush=True)
        build_hillshade()
    print("warming up the horizon kernel...", flush=True)
    skyline(-89.45, -137.0)
    print(f"horizon viewer on http://localhost:{a.port}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", a.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
