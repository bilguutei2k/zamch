"""Fetch the Geofabrik Mongolia extract when it is not cached."""

from __future__ import annotations

import hashlib
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Optional

GEOFABRIK_URL = "https://download.geofabrik.de/asia/mongolia-latest.osm.pbf"
USER_AGENT = "zamch-data-pipeline/1"


def _open(url: str, timeout: float = 60.0):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    # urllib follows HTTP redirects for GET by default.
    return urllib.request.urlopen(req, timeout=timeout)


def _fetch_md5(url: str) -> Optional[str]:
    try:
        with _open(url + ".md5", timeout=30) as resp:
            text = resp.read().decode("ascii", "replace").strip()
    except (urllib.error.URLError, TimeoutError, OSError):
        return None
    token = text.split()[0] if text else ""
    return token.lower() if len(token) == 32 else None


def ensure_pbf(path: Path, url: str = GEOFABRIK_URL, refresh: bool = False, log=print) -> Path:
    """Return the local PBF path, downloading it (with md5 check when available) if missing."""
    if path.exists() and path.stat().st_size > 0 and not refresh:
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".part")
    expected = _fetch_md5(url)
    log(f"downloading {url}")
    last_err: Optional[Exception] = None
    for attempt in range(1, 4):
        try:
            md5 = hashlib.md5()
            got = 0
            t0 = time.time()
            with _open(url, timeout=120) as resp, open(tmp, "wb") as out:
                total = int(resp.headers.get("Content-Length") or 0)
                next_report = 0.0
                while True:
                    chunk = resp.read(1 << 20)
                    if not chunk:
                        break
                    out.write(chunk)
                    md5.update(chunk)
                    got += len(chunk)
                    if time.time() >= next_report:
                        pct = f" {100 * got / total:.0f}%" if total else ""
                        print(f"  {got / 1e6:.1f} MB{pct}", file=sys.stderr)
                        next_report = time.time() + 5
            if total and got != total:
                raise IOError(f"truncated download: {got} of {total} bytes")
            if expected and md5.hexdigest() != expected:
                raise IOError(f"md5 mismatch: got {md5.hexdigest()}, expected {expected}")
            os.replace(tmp, path)
            log(f"downloaded {got / 1e6:.1f} MB in {time.time() - t0:.0f} s" + (" (md5 ok)" if expected else " (no md5 published)"))
            return path
        except (urllib.error.URLError, TimeoutError, OSError) as err:
            last_err = err
            log(f"download attempt {attempt} failed: {err}")
            time.sleep(5 * attempt)
    if tmp.exists():
        tmp.unlink()
    raise RuntimeError(f"could not download {url}: {last_err}")
