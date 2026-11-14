"""Where the API's own files live, and the monorepo root when the API runs inside it.

The API must also work when services/api is deployed on its own (a container with
WORKDIR /app, a Vercel project rooted at services/api). There the monorepo does not
exist, so `repo_root()` returns None instead of guessing a parent directory.
"""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path

API_ROOT = Path(__file__).resolve().parents[2]


@lru_cache(maxsize=1)
def repo_root() -> Path | None:
    """The monorepo root (two levels above services/api), or None when deployed standalone."""
    if API_ROOT.parent.name != "services":
        return None
    root = API_ROOT.parent.parent
    return root if (root / "packages").is_dir() else None
