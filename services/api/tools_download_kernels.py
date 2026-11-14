"""Download the DE421 + lunar orientation kernels needed by /ephemeris.

Run from services/api:
    python tools_download_kernels.py
"""
from __future__ import annotations

import urllib.request
from pathlib import Path

KERNELS = Path(__file__).resolve().parent / "kernels"
NAIF = "https://naif.jpl.nasa.gov/pub/naif/generic_kernels"
# Skyfield also hosts de421.bsp; NAIF path is the canonical SPK location.
FILES = {
    "de421.bsp": f"{NAIF}/spk/planets/a_old_versions/de421.bsp",
    "moon_pa_de421_1900-2050.bpc": f"{NAIF}/pck/moon_pa_de421_1900-2050.bpc",
    "moon_080317.tf": f"{NAIF}/fk/satellites/moon_080317.tf",
    "pck00010.tpc": f"{NAIF}/pck/pck00010.tpc",
}


def download(name: str, url: str) -> None:
    dest = KERNELS / name
    if dest.is_file() and dest.stat().st_size > 0:
        print(f"  skip {name} ({dest.stat().st_size / 1e6:.1f} MB)")
        return
    print(f"  fetch {name} ...")
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")
    urllib.request.urlretrieve(url, part)
    part.replace(dest)
    print(f"  wrote {dest} ({dest.stat().st_size / 1e6:.1f} MB)")


def main() -> None:
    print(f"kernels -> {KERNELS}")
    for name, url in FILES.items():
        download(name, url)
    print("done")


if __name__ == "__main__":
    main()
