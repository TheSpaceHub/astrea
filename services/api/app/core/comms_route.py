"""Earth contact route: from a site, at a time and a travel speed, the earliest way to get at least
`minContactMin` minutes with Earth above the skyline: travel somewhere, wait where you stand, or both.

The search only goes as far as it can still win:
1. Waiting here first: the site's own contact time H. Nothing reached after H can beat it, so the
   travel budget is min(maxTravelHours, H).
2. Possible cells: moving d km changes Earth's elevation by at most d / R (radians), so a cell can only
   ever see Earth if its lowest skyline is below Earth's highest elevation at the site (until H) plus
   that change. Everything else is dropped before any routing.
3. Iterative deepening: travel-time budgets 30 min, 1 h, 2 h, ... up to the budget. Each level runs a
   shortest-time search (Dijkstra, 16 neighbours) over the slope maps around the site, coarsened so the
   grid stays about 1100 x 1100 pixels (60 m near, a few hundred metres for long rover trips). Speed falls
   with slope, v = v0 exp(-3.5 tan(slope)); steeper than the limit cannot be crossed.
4. Possible cells reached are checked in order of arrival (step 14's first_contact, exact rise/set),
   stopping as soon as the next arrival is later than the best contact found. A level whose best contact
   is within its own budget is final; otherwise the next, longer level runs.
"""
from __future__ import annotations

import math
import time
from datetime import timedelta
from pathlib import Path

import numpy as np

from . import mission_window as mw

R_MOON_M = 1_737_400.0
_DATASETS: dict[str, object] = {}

# 16-neighbourhood: 8 neighbours plus the knight moves, so paths are not limited to 45 deg turns.
_NB = np.array([(-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1),
                (-1, -2), (-1, 2), (1, -2), (1, 2), (-2, -1), (-2, 1), (2, -1), (2, 1)], dtype=np.int64)


def _numba():
    """The routing kernels, compiled once (numba is imported with the pipeline, not at API start)."""
    if "route_kernels" in mw._STATE:
        return mw._STATE["route_kernels"]
    from numba import njit

    @njit(cache=True)
    def dijkstra(slope, dx_row, dy, v0, max_slope, sr, sc, max_t, nb):
        """Travel time (s) from (sr, sc) to every pixel, and each pixel's predecessor (flat index)."""
        ny, nx = slope.shape
        n = ny * nx
        tt = np.full(n, np.inf)
        pred = np.full(n, -1, dtype=np.int64)
        done = np.zeros(n, dtype=np.bool_)
        cap = 4096
        hk = np.empty(cap)
        hv = np.empty(cap, dtype=np.int64)
        size = 0
        s0 = sr * nx + sc
        tt[s0] = 0.0
        hk[0] = 0.0
        hv[0] = s0
        size = 1
        while size > 0:
            # pop the smallest
            k0 = hk[0]
            u = hv[0]
            size -= 1
            hk[0] = hk[size]
            hv[0] = hv[size]
            i = 0
            while True:
                l = 2 * i + 1
                if l >= size:
                    break
                m = l
                if l + 1 < size and hk[l + 1] < hk[l]:
                    m = l + 1
                if hk[m] < hk[i]:
                    hk[i], hk[m] = hk[m], hk[i]
                    hv[i], hv[m] = hv[m], hv[i]
                    i = m
                else:
                    break
            if done[u] or k0 > tt[u]:
                continue
            done[u] = True
            if k0 > max_t:
                break
            ur = u // nx
            uc = u - ur * nx
            su = slope[ur, uc]
            if su < 0 or su > max_slope:
                if u != s0:
                    continue
            for j in range(nb.shape[0]):
                dr = nb[j, 0]
                dc = nb[j, 1]
                vr = ur + dr
                vc = uc + dc
                if vr < 0 or vr >= ny or vc < 0 or vc >= nx:
                    continue
                sv = slope[vr, vc]
                if sv < 0 or sv > max_slope:
                    continue
                sm = 0.5 * (max(su, 0.0) + sv)
                # knight moves also touch the two pixels they pass between
                if abs(dr) + abs(dc) == 3:
                    if abs(dr) == 2:
                        a1 = slope[ur + dr // 2, uc]
                        a2 = slope[ur + dr // 2, vc]
                    else:
                        a1 = slope[ur, uc + dc // 2]
                        a2 = slope[vr, uc + dc // 2]
                    if a1 < 0 or a2 < 0 or a1 > max_slope or a2 > max_slope:
                        continue
                    sm = max(sm, 0.5 * (a1 + a2))
                ex = dc * 0.5 * (dx_row[ur] + dx_row[vr])
                ey = dr * dy
                dist = math.sqrt(ex * ex + ey * ey)
                speed = v0 * math.exp(-3.5 * math.tan(math.radians(sm / 100.0)))
                nt = k0 + dist / speed
                w = vr * nx + vc
                if nt < tt[w]:
                    tt[w] = nt
                    pred[w] = u
                    if size >= cap:
                        cap *= 2
                        nk = np.empty(cap)
                        nv = np.empty(cap, dtype=np.int64)
                        nk[:size] = hk[:size]
                        nv[:size] = hv[:size]
                        hk = nk
                        hv = nv
                    if True:
                        # push
                        i = size
                        hk[i] = nt
                        hv[i] = w
                        size += 1
                        while i > 0:
                            p = (i - 1) // 2
                            if hk[p] > hk[i]:
                                hk[i], hk[p] = hk[p], hk[i]
                                hv[i], hv[p] = hv[p], hv[i]
                                i = p
                            else:
                                break
        return tt, pred

    from numba import prange

    @njit(cache=True, parallel=True)
    def earliest(lo, d, brg, e_site, az_site, ts):
        """Per cell, the first hour its Earth elevation can reach its lowest skyline: the site's elevation
        plus d cos(azimuth - bearing) (first order), + d^2 (second order) + 0.6 deg (hourly gaps)."""
        out = np.full(lo.size, np.inf)
        for c in prange(lo.size):
            for k in range(ts.size):
                if e_site[k] + math.degrees(d[c] * math.cos(az_site[k] - brg[c]) + d[c] * d[c]) + 0.6 >= lo[c]:
                    out[c] = ts[k] - 60.0
                    break
        return out

    mw._STATE["route_earliest"] = earliest
    mw._STATE["route_kernels"] = dijkstra
    return dijkstra


def _slope_file(m, lat: float) -> Path:
    normals = m.S15.NORMALS
    if lat <= -60:
        return normals / "slope_south_60m.tif"
    if lat >= 60:
        return normals / "slope_north_60m.tif"
    return normals / "slope_global_59m.tif"


PYRAMID = (4, 16)  # coarser copies of each slope map: pixel size x4 and x16 (step: build_pyramid)


def _pyramid_path(path: Path, f: int) -> Path:
    return path.with_name(f"{path.stem}_x{f}.tif")


def build_pyramid() -> None:
    """One-time job: averaged copies of the slope maps at 4x and 16x the pixel size, so long trips read a
    small file instead of averaging the full map on every request."""
    import rasterio
    from rasterio.enums import Resampling
    from rasterio.windows import Window
    m = mw._step14()
    for name in ("slope_south_60m.tif", "slope_north_60m.tif", "slope_global_59m.tif"):
        src_path = m.S15.NORMALS / name
        if not src_path.exists():
            print("skip (missing)", src_path)
            continue
        with rasterio.open(src_path) as ds:
            for f in PYRAMID:
                dst = _pyramid_path(src_path, f)
                if dst.exists():
                    continue
                t0 = time.perf_counter()
                h, w = ds.height // f, ds.width // f
                prof = ds.profile.copy()
                prof.update(height=h, width=w, transform=ds.transform * ds.transform.scale(f, f), tiled=True,
                            blockxsize=256, blockysize=256, compress="zstd", predictor=2, BIGTIFF="IF_SAFER")
                tmp = dst.with_suffix(".partial.tif")
                with rasterio.open(tmp, "w", **prof) as out:
                    strip = 64
                    for r in range(0, h, strip):
                        n = min(strip, h - r)
                        a = ds.read(1, window=Window(0, r * f, w * f, n * f), out_shape=(n, w),
                                    resampling=Resampling.average, masked=True)
                        out.write(np.ma.filled(a, ds.nodata).astype(np.int16), 1, window=Window(0, r, w, n))
                tmp.rename(dst)
                print(f"{dst.name}: {w} x {h} in {time.perf_counter() - t0:.0f} s", flush=True)


def _dataset(path: Path):
    import rasterio
    key = str(path)
    if key not in _DATASETS:
        if not path.exists():
            raise mw.MissionDataUnavailable(f"no slope map at {path} (pipeline step 10)")
        _DATASETS[key] = rasterio.open(path)
    return _DATASETS[key]


MAX_PX = 1100  # routing grid side (pixels); coarser pixels beyond that


def _slope_window(m, lat: float, lon: float, reach_m: float):
    """The slope map (centidegrees, -1 = no data) around the site out to reach_m, coarsened by an integer
    factor so the grid stays about MAX_PX wide; the ground spacing per row (x) and for y; the site pixel;
    and functions pixel <-> lat/lon."""
    from rasterio.crs import CRS
    from rasterio.enums import Resampling
    from rasterio.warp import transform as warp
    from rasterio.windows import Window
    path = _slope_file(m, lat)
    ds = _dataset(path)
    # long trips: start from a coarser copy when one exists (same grid, pixels PYRAMID x larger)
    full_px = 2 * reach_m / abs(ds.transform.a)
    for pf in sorted(PYRAMID, reverse=True):
        if full_px / pf >= MAX_PX and _pyramid_path(path, pf).exists():
            path = _pyramid_path(path, pf)
            ds = _dataset(path)
            break
    geo = CRS.from_proj4(m.S13.GEO_WKT)
    xs, ys = warp(geo, ds.crs, [lon], [lat])
    inv = ~ds.transform
    fc, fr = inv * (xs[0], ys[0])
    res = abs(ds.transform.a)
    polar = abs(lat) > 60
    # ground metres per pixel: stereographic scale k = 2 / (1 + sin|lat|) (true at the pole);
    # simple cylindrical: x shrinks with cos(lat)
    ks = 2.0 / (1.0 + math.sin(math.radians(abs(lat)))) if polar else 1.0
    gy = res / ks
    half_r = int(math.ceil(reach_m / gy)) + 2
    half_c = half_r if polar else int(math.ceil(reach_m / max(res * math.cos(math.radians(lat)), 1.0))) + 2
    f = max(1, int(math.ceil(2 * max(half_r, half_c) / MAX_PX)))
    r0 = max(0, int(fr) - half_r)
    c0 = max(0, int(fc) - half_c)
    r1 = min(ds.height, int(fr) + half_r + 1)
    c1 = min(ds.width, int(fc) + half_c + 1)
    h, w = (r1 - r0) // f, (c1 - c0) // f
    r1, c1 = r0 + h * f, c0 + w * f
    if f == 1:
        a = ds.read(1, window=Window(c0, r0, w, h)).astype(np.float32)
        a[a == ds.nodata] = -1.0
    else:
        raw = ds.read(1, window=Window(c0, r0, w * f, h * f), out_shape=(h, w), resampling=Resampling.average,
                      masked=True)
        a = np.where(np.ma.getmaskarray(raw), -1.0, np.ma.getdata(raw)).astype(np.float32)
    rows_full = r0 + (np.arange(h) + 0.5) * f
    if polar:
        dx_row = np.full(h, gy * f)
    else:
        lat_row = np.degrees((ds.transform.f + rows_full * ds.transform.e) / R_MOON_M)
        dx_row = res * f * np.cos(np.radians(lat_row))
    tr = ds.transform

    def to_latlon(pr: np.ndarray, pc: np.ndarray):
        x = tr.c + (c0 + (np.asarray(pc) + 0.5) * f) * tr.a
        y = tr.f + (r0 + (np.asarray(pr) + 0.5) * f) * tr.e
        lo, la = warp(ds.crs, geo, list(map(float, x)), list(map(float, y)))
        return np.array(la), np.array(lo)

    def to_pixel(la: np.ndarray, lo: np.ndarray):
        x, y = warp(geo, ds.crs, list(map(float, lo)), list(map(float, la)))
        cc, rr = inv * (np.array(x), np.array(y))
        return (np.floor((np.asarray(rr) - r0) / f).astype(np.int64),
                np.floor((np.asarray(cc) - c0) / f).astype(np.int64))

    sr, sc = int((fr - r0) // f), int((fc - c0) // f)
    return a, dx_row.astype(np.float64), float(gy * f), sr, sc, to_latlon, to_pixel, path.name, float(gy * f)


def _dist_m(la1, lo1, la2, lo2):
    p1, p2 = np.radians(la1), np.radians(la2)
    d = np.sin((p2 - p1) / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(np.radians(lo2 - lo1) / 2) ** 2
    return 2 * R_MOON_M * np.arcsin(np.sqrt(np.clip(d, 0, 1)))


def _bearing(la1, lo1, la2, lo2) -> float:
    p1, p2 = math.radians(la1), math.radians(la2)
    dl = math.radians(lo2 - lo1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def _bearings(la1, lo1, la2, lo2) -> np.ndarray:
    """Initial bearing (deg from north through east) from one point to many."""
    p1, p2 = math.radians(la1), np.radians(la2)
    dl = np.radians(lo2 - lo1)
    y = np.sin(dl) * np.cos(p2)
    x = math.cos(p1) * np.sin(p2) - math.sin(p1) * np.cos(p2) * np.cos(dl)
    return (np.degrees(np.arctan2(y, x)) + 360) % 360


def _candidates(m, lat: float, lon: float, reach_m: float, spacing_m: float):
    """Skyline cells within reach_m, about spacing_m apart (fewer per row towards the poles)."""
    S13 = m.S13
    srow = min(S13.H - 1, max(0, int((90 - lat) * S13.PPD)))
    scol = int(((lon + 180) % 360) * S13.PPD) % S13.W
    cell_m = R_MOON_M * math.radians(1.0 / S13.PPD)
    step_r = max(1, int(round(spacing_m / cell_m)))
    dr = int(math.ceil(reach_m / cell_m)) + 1
    rr, cc = [], []
    for r in range(max(0, srow - dr), min(S13.H, srow + dr + 1)):
        if (r - srow) % step_r:
            continue
        la = 90.0 - (r + 0.5) / S13.PPD
        cl = max(math.cos(math.radians(la)), 1e-9)
        stride = max(1, int(round(spacing_m / (cell_m * cl))))
        span = min(S13.W // 2, int(math.ceil(reach_m / (cell_m * cl))) + 1)
        k = np.arange(-span, span + 1, stride)
        rr.append(np.full(k.size, r))
        cc.append((scol + k) % S13.W)
    rows = np.concatenate(rr).astype(np.int64)
    cols = np.concatenate(cc).astype(np.int64)
    _, first = np.unique(rows * S13.W + cols, return_index=True)
    rows, cols = rows[np.sort(first)], cols[np.sort(first)]
    clat, clon = S13.cell_latlon(rows, cols)
    d = _dist_m(lat, lon, clat, clon)
    near = d <= reach_m
    return rows[near], cols[near], clat[near], clon[near], d[near]


def _lowest(m, store, rows, cols):
    """Lowest skyline value (deg) of each cell (reduced store: from its stored summary, no rebuild)."""
    S13 = m.S13
    out = np.empty(rows.size)
    band = rows // S13.BAND_ROWS
    for b in np.unique(band):
        i = np.nonzero(band == b)[0]
        a = int(b) * S13.BAND_ROWS
        if store.mode == "reduced":
            lo = np.asarray(store._reduced(a)["lo"])[(rows[i] - a) * S13.W + cols[i]]
        else:
            lo = _skylines(m, store, rows[i], cols[i]).min(1)
        out[i] = np.where(lo == S13.HORIZON_NODATA, -90.0, lo * S13.HORIZON_SCALE)
    return out


def _skylines(m, store, rows, cols):
    """(n, 360) int16 skylines of the given cells, read band by band."""
    S13 = m.S13
    out = np.empty((rows.size, S13.N_AZ), dtype=np.int16)
    band = rows // S13.BAND_ROWS
    for b in np.unique(band):
        i = np.nonzero(band == b)[0]
        r0, r1 = int(rows[i].min()), int(rows[i].max()) + 1
        c0, c1 = int(cols[i].min()), int(cols[i].max()) + 1
        sel = (rows[i] - r0) * (c1 - c0) + (cols[i] - c0)
        out[i] = store.read(r0, r1, c0, c1, sel=sel.astype(np.int64))
    return out


def _simplify(pts: np.ndarray, tol: float) -> np.ndarray:
    """Douglas-Peucker on pixel coordinates (keeps the ends)."""
    if len(pts) < 3:
        return np.arange(len(pts))
    keep = np.zeros(len(pts), dtype=bool)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        if b <= a + 1:
            continue
        p, q = pts[a], pts[b]
        d = q - p
        L = math.hypot(*d) or 1.0
        seg = pts[a + 1:b]
        dist = np.abs(d[0] * (seg[:, 1] - p[1]) - d[1] * (seg[:, 0] - p[0])) / L
        k = int(np.argmax(dist))
        if dist[k] > tol:
            j = a + 1 + k
            keep[j] = True
            stack += [(a, j), (j, b)]
    return np.nonzero(keep)[0]


def route(req) -> dict:
    try:
        return _route(req)
    except SystemExit as exc:
        raise mw.MissionDataUnavailable(str(exc)) from exc


def _route(req) -> dict:
    t_start = time.perf_counter()
    m = mw._step14()
    S13 = m.S13
    store = mw._store(m, need_files=True)
    lat, lon = req.site.latDeg, req.site.lonDeg
    v0 = req.speedKmh / 3.6
    need = float(req.minContactMin)
    start = mw._parse(req.utc).replace(second=0, microsecond=0)
    end = start + timedelta(days=req.horizonDays)
    tracks = m.body_tracks(start, end)
    earth = tracks[1]
    t_a = (start - earth.t0).total_seconds() / 60
    t_b = (end - earth.t0).total_seconds() / 60

    def contact(rows, cols, clat, clon, arrive_min, t_to):
        """(n, 2) first contact / Earth set (absolute minutes) after arriving at t_a + arrive_min."""
        hor = _skylines(m, store, rows, cols)
        hgt = np.asarray(m.TERRAIN()[rows, cols], dtype=np.float64)
        out = np.empty((rows.size, 2))
        m.first_contact(earth.coef, earth.omega, earth.lon_rate, earth.lat_rate, np.asarray(clat, dtype=np.float64),
                        np.asarray(clon, dtype=np.float64), hgt, np.ascontiguousarray(hor), S13.HORIZON_SCALE,
                        t_a + np.asarray(arrive_min, dtype=np.float64), t_to, need, out)
        return out

    def at(minutes: float) -> str:
        return mw._iso(earth.t0 + timedelta(minutes=float(minutes)))

    def option(c, s) -> dict:
        return {"contactUtc": at(c), "earthUpUntilUtc": at(s), "earthUpHours": float((s - c) / 60.0),
                "contactInHours": float((c - t_a) / 60.0)}

    srow = min(S13.H - 1, max(0, int((90 - lat) * S13.PPD)))
    scol = int(((lon + 180) % 360) * S13.PPD) % S13.W
    missing = mw._missing_bands(m, store, max(0, srow - 1), min(S13.H, srow + 2))
    if missing:
        raise mw.MissionDataUnavailable(f"skylines not prepared yet for latitudes {', '.join(missing)} (pipeline step 15)")
    reach_cap_m = v0 * req.maxTravelHours * 3600.0
    base = {"site": {"latDeg": lat, "lonDeg": lon}, "utc": mw._iso(start), "speedKmh": req.speedKmh,
            "maxSlopeDeg": req.maxSlopeDeg, "minContactMin": need, "maxTravelHours": req.maxTravelHours,
            "reachKm": reach_cap_m / 1000.0}

    with mw._LOCK:
        # 1) waiting here
        slat, slon = S13.cell_latlon(np.array([srow]), np.array([scol]))
        h_out = contact(np.array([srow]), np.array([scol]), slat, slon, np.zeros(1), t_b)[0]
        here = option(*h_out) if np.isfinite(h_out[0]) else None
        if here is not None and h_out[0] <= t_a + 1e-6:
            return {**base, "earthUpNow": True, "here": here, "best": None, "cellsSearched": 1, "slopeMap": "",
                    "seconds": round(time.perf_counter() - t_start, 3)}
        best_abs = h_out[0] if np.isfinite(h_out[0]) else t_b  # contact must beat this
        budget_s = min(req.maxTravelHours * 3600.0, (best_abs - t_a) * 60.0)

        # 2) Earth's elevation at the site, hourly until the bound; its running maximum gives each cell an
        #    earliest possible contact: a cell d km away sees Earth only once the site's Earth elevation
        #    plus d / R (and a margin for the hourly gaps) reaches the cell's lowest skyline
        f = m._frame(float(slat[0]), float(slon[0]), float(m.TERRAIN()[srow, scol]))
        ts = np.arange(t_a, best_abs + 60.0, 60.0)
        ea = np.array([m._body(earth.coef, float(t), *f[:12]) for t in ts])  # (elevation, azimuth) at the site
        e_site, az_site = ea[:, 0], np.radians(ea[:, 1])

        # 3) before any routing: the earliest any cell could give contact, from two bounds (Earth clearing its
        #    lowest skyline; reaching it no faster than in a straight line at full speed). If no cell can beat
        #    waiting here, stop; otherwise start the deepening at that time instead of 30 min.
        _numba()
        earliest_fn = mw._STATE["route_earliest"]
        reach_all = v0 * budget_s
        rows, cols, clat, clon, dist = _candidates(m, lat, lon, reach_all, max(1000.0, reach_all / 550.0))
        lb0 = earliest_fn(_lowest(m, store, rows, cols), dist / R_MOON_M, np.radians(_bearings(lat, lon, clat, clon)),
                          e_site, az_site, ts)
        first = float(np.min(np.maximum(lb0, t_a + dist / v0 / 60.0))) if rows.size else np.inf
        best = None  # (contact_abs, set_abs, arrive_s, idx, level)
        checked = 0
        done = np.empty(0, dtype=np.int64)
        T = min(max(1800.0, (first - t_a) * 60.0), budget_s)
        if not first < best_abs:
            T = -1.0  # nothing reachable can beat waiting here
        slope_name = ""
        while T > 0:
            reach_m = v0 * T
            slope, dx_row, dy, sr, sc, to_latlon, to_pixel, slope_name, px_m = _slope_window(m, lat, lon, reach_m)
            t_route = min(T, ((best[0] if best else best_abs) - t_a) * 60.0)
            tt, pred = _numba()(slope, dx_row, dy, v0, req.maxSlopeDeg * 100.0, sr, sc, t_route, _NB)
            ny, nx = slope.shape
            rows, cols, clat, clon, dist = _candidates(m, lat, lon, reach_m, max(1000.0, 2.0 * px_m))
            brg = np.radians(_bearings(lat, lon, clat, clon))
            _numba()
            lb = mw._STATE["route_earliest"](_lowest(m, store, rows, cols), dist / R_MOON_M, brg, e_site, az_site, ts)
            bound = best[0] if best else best_abs
            keep = lb < bound
            rows, cols, clat, clon, lb = rows[keep], cols[keep], clat[keep], clon[keep], lb[keep]
            if rows.size:
                pr, pc = to_pixel(clat, clon)
                ok = (pr >= 0) & (pr < ny) & (pc >= 0) & (pc < nx)
                arr = np.full(rows.size, np.inf)
                arr[ok] = tt[pr[ok] * nx + pc[ok]]
                key = rows * S13.W + cols
                fresh = np.isfinite(arr) & (arr <= T) & ~np.isin(key, done)
                order = np.nonzero(fresh)[0]
                # earliest possible contact of each cell: not before arriving, not before Earth can clear its skyline
                prio = np.maximum(t_a + arr / 60.0, lb)
                order = order[np.argsort(prio[order], kind="stable")]
                b0, size = 0, 64
                while b0 < order.size:
                    bound = best[0] if best else best_abs
                    idx = order[b0:b0 + size]
                    idx = idx[prio[idx] < bound]  # cannot beat the best so far
                    if idx.size == 0:
                        break
                    out = contact(rows[idx], cols[idx], clat[idx], clon[idx], arr[idx] / 60.0, min(t_b, bound + need))
                    checked += idx.size
                    done = np.concatenate([done, key[idx]])
                    hit = np.isfinite(out[:, 0]) & (out[:, 0] < bound)
                    if hit.any():
                        j = int(np.argmin(np.where(hit, out[:, 0] + 1e-3 * arr[idx] / 60.0, np.inf)))
                        i = int(idx[j])
                        best = (out[j, 0], out[j, 1], arr[i], i,
                                dict(pred=pred, nx=nx, dx_row=dx_row, dy=dy, pr=int(pr[i]), pc=int(pc[i]),
                                     to_latlon=to_latlon, target=(float(clat[i]), float(clon[i]))))
                    b0 += size
                    size = min(4096, size * 2)
            # final when the best contact is within this level's budget, or the budget is spent
            if (best and (best[0] - t_a) * 60.0 <= T) or T >= budget_s:
                break
            T = min(2.0 * T, budget_s)

    res = {**base, "earthUpNow": False, "here": here, "best": None, "cellsSearched": checked + 1,
           "slopeMap": slope_name}
    if best is not None:
        c_abs, s_abs, arrive_s, _, L = best
        nx, dx_row, dy = L["nx"], L["dx_row"], L["dy"]
        w = L["pr"] * nx + L["pc"]
        seq = []
        while w >= 0 and len(seq) < 2_000_000:
            seq.append(w)
            w = int(L["pred"][w])
        seq = np.array(seq[::-1])
        px = np.stack([seq // nx, seq % nx], axis=1).astype(np.float64)
        step = np.hypot(np.diff(px[:, 1]) * dx_row[seq[1:] // nx], np.diff(px[:, 0]) * dy)
        cum = np.concatenate([[0.0], np.cumsum(step)])
        keep = _simplify(px, 1.0)
        la, lo = L["to_latlon"](px[keep, 0], px[keep, 1])
        j = int(np.searchsorted(cum, min(200.0, cum[-1])))
        hla, hlo = L["to_latlon"](px[[j], 0], px[[j], 1])
        tla, tlo = L["target"]
        res["best"] = {**option(c_abs, s_abs), "target": {"latDeg": tla, "lonDeg": tlo},
                       "walkKm": float(cum[-1] / 1000.0), "walkHours": float(arrive_s / 3600.0),
                       "waitAfterArrivalHours": float(max(0.0, (c_abs - t_a) / 60.0 - arrive_s / 3600.0)),
                       "headingDeg": _bearing(lat, lon, float(hla[0]), float(hlo[0])),
                       "path": [{"latDeg": float(a), "lonDeg": float(b)} for a, b in zip(la, lo)]}
    res["seconds"] = round(time.perf_counter() - t_start, 3)
    return res


if __name__ == "__main__":
    import sys
    if "--pyramid" in sys.argv:
        build_pyramid()
