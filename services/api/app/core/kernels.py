"""NAIF kernel paths, coverage, and download (DE440s + lunar orientation).

Kernels are installed ahead of time (`python tools_download_kernels.py`, e.g. in the deploy's
build step). Request handlers never download: if the files are missing they raise
`KernelsMissing`, which the API turns into a 503.
"""
from __future__ import annotations

import urllib.request
from datetime import datetime, timezone
from pathlib import Path

KERNELS = Path(__file__).resolve().parents[2] / "kernels"
NAIF = "https://naif.jpl.nasa.gov/pub/naif/generic_kernels"

FILES = {
    "de440s.bsp": f"{NAIF}/spk/planets/de440s.bsp",
    "moon_pa_de440_200625.bpc": f"{NAIF}/pck/moon_pa_de440_200625.bpc",
    "moon_de440_250416.tf": f"{NAIF}/fk/satellites/moon_de440_250416.tf",
    "pck00011.tpc": f"{NAIF}/pck/pck00011.tpc",
}

REQUIRED = tuple(FILES.keys())

COVERAGE_START = datetime(1850, 1, 1, tzinfo=timezone.utc)
COVERAGE_END = datetime(2150, 1, 1, tzinfo=timezone.utc)


class KernelsMissing(FileNotFoundError):
    """The NAIF kernels are not installed on this server."""


class OutOfCoverage(ValueError):
    """A requested time is outside the ephemeris coverage."""


def check_coverage(*times: datetime) -> None:
    """Raise OutOfCoverage unless every time is inside [COVERAGE_START, COVERAGE_END].

    DE440s covers 1849-12-26 to 2150-01-22; the bounds leave a small margin.
    """
    for t in times:
        if not COVERAGE_START <= t <= COVERAGE_END:
            raise OutOfCoverage(
                f"{t.isoformat()} is outside the ephemeris coverage "
                f"({COVERAGE_START.date()} to {COVERAGE_END.date()})")


def kernels_present() -> bool:
    return all((KERNELS / name).is_file() and (KERNELS / name).stat().st_size > 0 for name in REQUIRED)


def download_one(name: str, url: str) -> Path:
    dest = KERNELS / name
    if dest.is_file() and dest.stat().st_size > 0:
        return dest
    KERNELS.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")
    urllib.request.urlretrieve(url, part)
    part.replace(dest)
    return dest


def ensure_kernels(log=print) -> Path:
    """Download any missing kernels from NAIF. Returns kernels directory."""
    for name, url in FILES.items():
        dest = KERNELS / name
        if dest.is_file() and dest.stat().st_size > 0:
            if log:
                log(f"  skip {name} ({dest.stat().st_size / 1e6:.1f} MB)")
            continue
        if log:
            log(f"  fetch {name} ...")
        download_one(name, url)
        if log:
            log(f"  wrote {dest} ({dest.stat().st_size / 1e6:.1f} MB)")
    return KERNELS
