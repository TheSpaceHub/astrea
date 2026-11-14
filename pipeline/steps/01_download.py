"""Step 01: download the files listed under "downloads" in pipeline/sources.json into pipeline/raw/.

Each entry is {id, group, url, dest}; `dest` is relative to raw/. Downloads stream to
`<dest>.part` and resume from where they stopped (HTTP Range), so an interrupted 1.5 GB
tile does not start over. Finished files are skipped when their size matches the server.

    python steps/01_download.py --list               # show what would be fetched, with sizes
    python steps/01_download.py                      # fetch everything
    python steps/01_download.py wac_cshade           # one group (or one id, e.g. wac_cshade_p900s0000)
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import requests

PIPELINE = Path(__file__).resolve().parents[1]
SOURCES = PIPELINE / "sources.json"
RAW = PIPELINE / "raw"
CHUNK = 1 << 20  # 1 MiB
HEADERS = {"User-Agent": "lunar-planner-pipeline"}


def load_entries(selectors: list[str]) -> list[dict]:
    entries = json.loads(SOURCES.read_text())["downloads"]
    if not selectors:
        return entries
    chosen = [e for e in entries if e["id"] in selectors or e.get("group") in selectors]
    unknown = set(selectors) - {e["id"] for e in chosen} - {e.get("group") for e in chosen}
    if unknown:
        raise SystemExit(f"unknown id or group: {', '.join(sorted(unknown))}")
    return chosen


def remote_size(session: requests.Session, url: str) -> int | None:
    r = session.head(url, allow_redirects=True, timeout=60)
    r.raise_for_status()
    n = r.headers.get("Content-Length")
    return int(n) if n else None


def gb(n: int | None) -> str:
    return "?" if n is None else f"{n / 1e9:.2f} GB"


def download(session: requests.Session, entry: dict) -> None:
    dest = RAW / entry["dest"]
    part = dest.with_name(dest.name + ".part")
    dest.parent.mkdir(parents=True, exist_ok=True)
    total = remote_size(session, entry["url"])

    if dest.exists() and (total is None or dest.stat().st_size == total):
        print(f"  skip {entry['id']}: already have {gb(dest.stat().st_size)}")
        return

    have = part.stat().st_size if part.exists() else 0
    if total is not None and have > total:
        part.unlink()
        have = 0
    headers = dict(HEADERS, Range=f"bytes={have}-") if have else HEADERS

    with session.get(entry["url"], headers=headers, stream=True, timeout=60) as r:
        if have and r.status_code != 206:  # server ignored the Range: start over
            have = 0
        r.raise_for_status()
        mode = "ab" if have else "wb"
        done, start, last = have, time.monotonic(), 0.0
        with open(part, mode) as f:
            for chunk in r.iter_content(CHUNK):
                f.write(chunk)
                done += len(chunk)
                now = time.monotonic()
                if now - last > 2:
                    rate = (done - have) / max(now - start, 1e-6) / 1e6
                    pct = f"{100 * done / total:5.1f}%" if total else ""
                    print(f"\r  {entry['id']}: {gb(done)} / {gb(total)} {pct} {rate:6.1f} MB/s", end="", flush=True)
                    last = now
    print()

    if total is not None and part.stat().st_size != total:
        raise SystemExit(f"{entry['id']}: got {part.stat().st_size} bytes, expected {total}; run again to resume")
    part.replace(dest)
    print(f"  done {entry['id']} -> {dest}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("select", nargs="*", help="ids or groups from sources.json (default: all)")
    ap.add_argument("--list", action="store_true", help="show entries and sizes, download nothing")
    args = ap.parse_args()

    entries = load_entries(args.select)
    with requests.Session() as session:
        session.headers.update(HEADERS)
        if args.list:
            sizes = [remote_size(session, e["url"]) for e in entries]
            for e, n in zip(entries, sizes):
                have = "have" if (RAW / e["dest"]).exists() else "    "
                print(f"{have}  {gb(n):>9}  {e['id']:<24} {e.get('covers', '')}")
            print(f"total {gb(sum(n or 0 for n in sizes))} in {len(entries)} files")
            return
        for i, e in enumerate(entries, 1):
            print(f"[{i}/{len(entries)}] {e['id']}")
            download(session, e)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit("\ninterrupted; run again to resume")
    except requests.RequestException as e:
        sys.exit(f"\nnetwork error ({type(e).__name__}); run again to resume")
