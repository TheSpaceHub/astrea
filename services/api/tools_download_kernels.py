"""Download DE440s + lunar orientation kernels needed by /ephemeris.

Run from services/api:
    python tools_download_kernels.py
"""
from __future__ import annotations

from app.core.kernels import KERNELS, ensure_kernels


def main() -> None:
    print(f"kernels -> {KERNELS}")
    ensure_kernels()
    print("done")


if __name__ == "__main__":
    main()
