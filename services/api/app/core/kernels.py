"""NAIF kernel paths and download (DE440s + lunar orientation)."""
from __future__ import annotations

import urllib.request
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
