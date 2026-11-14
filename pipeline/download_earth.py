"""Download earth_img.tif directly into pipeline/earth_img.tif.

Usage:
    python pipeline/download_earth.py --url https://example.com/earth_img.tif
    EARTH_IMG_URL=https://example.com/earth_img.tif python pipeline/download_earth.py
"""
from __future__ import annotations

import argparse
import os
import sys
import time
from pathlib import Path

import requests

PIPELINE = Path(__file__).resolve().parent
DEST = PIPELINE / "earth_img.tif"
CHUNK = 1 << 20  # 1 MiB
HEADERS = {"User-Agent": "lunar-planner-pipeline"}
DEFAULT_URL = os.environ.get(
    "EARTH_IMG_URL",
    "https://svs.gsfc.nasa.gov/vis/a000000/a003600/a003615/flat_earth_Largest_still.0330.tif",
)


def download(url: str, dest: Path = DEST) -> None:
    part = dest.with_name(dest.name + ".part")
    dest.parent.mkdir(parents=True, exist_ok=True)

    with requests.Session() as session:
        session.headers.update(HEADERS)
        head = session.head(url, allow_redirects=True, timeout=60)
        head.raise_for_status()
        length = head.headers.get("Content-Length")
        total = int(length) if length else None

        if dest.exists() and (total is None or dest.stat().st_size == total):
            print(f"skip {dest.name}: already exists ({dest.stat().st_size / 1e6:.1f} MB)")
            return

        have = part.stat().st_size if part.exists() else 0
        if total is not None and have > total:
            part.unlink()
            have = 0
        req_headers = {"Range": f"bytes={have}-"} if have else {}

        with session.get(url, headers=req_headers, stream=True, timeout=60) as r:
            if have and r.status_code != 206:
                have = 0
            r.raise_for_status()
            mode = "ab" if have else "wb"
            done, start, last = have, time.monotonic(), 0.0
            with open(part, mode) as f:
                for chunk in r.iter_content(CHUNK):
                    f.write(chunk)
                    done += len(chunk)
                    now = time.monotonic()
                    if now - last > 1:
                        rate = (done - have) / max(now - start, 1e-6) / 1e6
                        pct = f"{100 * done / total:5.1f}%" if total else ""
                        print(f"\r  {dest.name}: {done / 1e6:.1f} MB {pct} {rate:5.1f} MB/s", end="", flush=True)
                        last = now
        print()

        if total is not None and part.stat().st_size != total:
            raise SystemExit(f"{dest.name}: got {part.stat().st_size} bytes, expected {total}; run again to resume")
        part.replace(dest)
        print(f"done -> {dest}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--url", default=DEFAULT_URL, help="Direct URL to earth_img.tif (or set EARTH_IMG_URL)")
    args = parser.parse_args()

    if not args.url:
        print("Error: specify the download URL with --url or EARTH_IMG_URL.", file=sys.stderr)
        raise SystemExit(2)

    download(args.url)


if __name__ == "__main__":
    main()
