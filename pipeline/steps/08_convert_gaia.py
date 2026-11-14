"""Convert a Gaia Sky DR3 tiny catalog into a compact W4 3D star point cloud.

    python steps/08_convert_gaia.py
    python steps/08_convert_gaia.py --limit 100000  # quick preview output

Input is Gaia Sky's version-3 big-endian octree particle format. Output is a
little-endian, fixed-width Lunar Planner format described in GAIA_DATA.md.
"""
from __future__ import annotations

import argparse
import json
import math
import struct
from pathlib import Path

PIPELINE = Path(__file__).resolve().parents[1]
DEFAULT_SOURCE = PIPELINE / "raw/gaia/catalog-gaia-dr3-tiny/catalog/gaia-dr3-tiny/particles"
DEFAULT_OUT = PIPELINE / "out/gaia"
HEADER = struct.Struct("<4sII")  # magic, format version, record count
RECORD = struct.Struct("<4f4sQ")  # XYZ light-years, apparent magnitude, RGBA8, Gaia source ID
IU_TO_LY = 1e9 / 9.4607304725808e15


def read_exact(f, size: int) -> bytes:
    data = f.read(size)
    if len(data) != size:
        raise ValueError(f"truncated input: expected {size} bytes, got {len(data)}")
    return data


def rgba_from_packed_bits(packed: int) -> bytes:
    # Gaia Sky uses libGDX Color's ABGR integer packed into the float bits.
    return bytes((packed & 0xFF, (packed >> 8) & 0xFF, (packed >> 16) & 0xFF, (packed >> 24) & 0xFF))


def parse_particle_file(path: Path, out, limit: int | None, written: int) -> int:
    with path.open("rb") as f:
        token, version, count = struct.unpack(">iii", read_exact(f, 12))
        if token != -1 or version != 3:
            raise ValueError(f"{path.name}: expected Gaia Sky particle format v3, got token={token}, version={version}")
        for _ in range(count):
            # Version 3: XYZ doubles; velocity and proper-motion triples; five floats
            # (apparent/absolute magnitude, packed color, size, effective temperature);
            # Gaia source ID; UTF-16 name length and contents.
            x, y, z = struct.unpack(">ddd", read_exact(f, 24))
            read_exact(f, 24)  # VXYZ + proper motion/radial velocity; not needed for a static map
            appmag, _absmag = struct.unpack(">ff", read_exact(f, 8))
            packed_color = struct.unpack(">I", read_exact(f, 4))[0]
            _size, _teff = struct.unpack(">ff", read_exact(f, 8))
            source_id = struct.unpack(">q", read_exact(f, 8))[0]
            name_len = struct.unpack(">i", read_exact(f, 4))[0]
            if name_len < 0 or name_len > 4096:
                raise ValueError(f"{path.name}: invalid UTF-16 name length {name_len}")
            if name_len:
                read_exact(f, name_len * 2)
            if limit is not None and written >= limit:
                continue
            if not all(math.isfinite(v) for v in (x, y, z, appmag)):
                raise ValueError(f"{path.name}: non-finite star record")
            # Gaia Sky uses right-handed axes (X,Y,Z)=(up, alpha=0, alpha=90).
            # Convert to common equatorial (X,Y,Z)=(alpha=0, alpha=90, north).
            out.write(RECORD.pack(y * IU_TO_LY, z * IU_TO_LY, x * IU_TO_LY,
                                  appmag, rgba_from_packed_bits(packed_color), source_id & 0xFFFFFFFFFFFFFFFF))
            written += 1
        if f.read(1):
            raise ValueError(f"{path.name}: unexpected trailing data after {count} records")
    return written


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE, help="folder containing particles_*.bin")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help="output folder (default: pipeline/out/gaia)")
    parser.add_argument("--limit", type=int, help="write at most this many stars, for a quick preview")
    parser.add_argument("--output-prefix", default="gaia-dr3-tiny-v1", help="output basename without extension")
    parser.add_argument("--source-label", default="Gaia Sky gaia-dr3-tiny v3 / Gaia DR3 plus Hipparcos", help="dataset name for metadata")
    args = parser.parse_args()
    files = sorted(args.source.glob("particles_*.bin"))
    if not files:
        parser.error(f"no particles_*.bin files found in {args.source}")
    if args.limit is not None and args.limit < 1:
        parser.error("--limit must be positive")

    args.out.mkdir(parents=True, exist_ok=True)
    binary_path = args.out / f"{args.output_prefix}.bin"
    temp_path = binary_path.with_suffix(".bin.part")
    written = 0
    try:
        with temp_path.open("wb") as out:
            out.write(HEADER.pack(b"LPST", 1, 0))
            for path in files:
                written = parse_particle_file(path, out, args.limit, written)
            out.seek(0)
            out.write(HEADER.pack(b"LPST", 1, written))
        temp_path.replace(binary_path)
    except Exception:
        temp_path.unlink(missing_ok=True)
        raise

    metadata = {
        "format": "LPST", "version": 1, "recordBytes": RECORD.size,
        "recordLayout": ["xLy:f32", "yLy:f32", "zLy:f32", "apparentMagnitude:f32", "rgba:u8[4]", "sourceId:u64"],
        "count": written, "epoch": 2016,
        "coordinateFrame": "right-handed equatorial; +X RA=0 Dec=0, +Y RA=90 Dec=0, +Z north celestial pole",
        "distanceUnit": "light-year", "source": args.source_label,
        "sourceUrl": "https://gaiasky.space/resources/datasets/",
        "inputFiles": [p.name for p in files], "binaryFile": binary_path.name,
        "licenseNote": "Retain Gaia Sky/ESA/Gaia/DPAC attribution and confirm dataset redistribution terms before public hosting.",
    }
    (args.out / f"{args.output_prefix}.json").write_text(json.dumps(metadata, indent=2) + "\n")
    print(f"Wrote {written:,} stars ({binary_path.stat().st_size:,} bytes) to {binary_path}")


if __name__ == "__main__":
    main()
