"""Geometry helpers: distances, simplification, spatial ordering and lookup."""

from __future__ import annotations

import math
from typing import Optional

import numpy as np

# Same radius as src/lib/geo.ts so lengths agree with the app.
EARTH_RADIUS_M = 6371008.8
RAD = math.pi / 180.0
M_PER_DEG = EARTH_RADIUS_M * RAD


def haversine_m(lat1, lon1, lat2, lon2):
    """Great-circle distance in metres; scalars or numpy arrays."""
    lat1 = np.asarray(lat1, dtype=np.float64) * RAD
    lat2 = np.asarray(lat2, dtype=np.float64) * RAD
    dlat = lat2 - lat1
    dlon = (np.asarray(lon2, dtype=np.float64) - np.asarray(lon1, dtype=np.float64)) * RAD
    s = np.sin(dlat / 2) ** 2 + np.cos(lat1) * np.cos(lat2) * np.sin(dlon / 2) ** 2
    return 2 * EARTH_RADIUS_M * np.arcsin(np.minimum(1.0, np.sqrt(s)))


def polyline_length_m(lon: np.ndarray, lat: np.ndarray) -> float:
    if len(lon) < 2:
        return 0.0
    return float(haversine_m(lat[:-1], lon[:-1], lat[1:], lon[1:]).sum())


def local_xy(lon: np.ndarray, lat: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Equirectangular metres around the mean latitude (good for one road edge)."""
    lat0 = float(np.mean(lat))
    kx = M_PER_DEG * math.cos(lat0 * RAD)
    return (lon - lon[0]) * kx, (lat - lat[0]) * M_PER_DEG


def point_segment_dist(px, py, ax, ay, bx, by):
    """Distance from points (px, py) to the segment a-b, vectorised over points."""
    dx = bx - ax
    dy = by - ay
    len2 = dx * dx + dy * dy
    if len2 <= 0.0:
        return np.hypot(px - ax, py - ay)
    t = ((px - ax) * dx + (py - ay) * dy) / len2
    t = np.clip(t, 0.0, 1.0)
    return np.hypot(px - (ax + t * dx), py - (ay + t * dy))


def simplify_dp(x: np.ndarray, y: np.ndarray, tol: np.ndarray) -> np.ndarray:
    """Douglas-Peucker with a per-vertex tolerance (metres).

    Splits on the vertex with the largest distance/tolerance ratio, so every
    dropped vertex ends up within its own tolerance of the simplified line.
    Returns the sorted indices of kept vertices (always includes both ends).
    """
    n = len(x)
    if n <= 2:
        return np.arange(n)
    keep = np.zeros(n, dtype=bool)
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        a, b = stack.pop()
        if b - a < 2:
            continue
        d = point_segment_dist(x[a + 1 : b], y[a + 1 : b], x[a], y[a], x[b], y[b])
        ratio = d / tol[a + 1 : b]
        i = int(np.argmax(ratio))
        if ratio[i] > 1.0:
            m = a + 1 + i
            keep[m] = True
            stack.append((a, m))
            stack.append((m, b))
    return np.flatnonzero(keep)


def hilbert_index(x: np.ndarray, y: np.ndarray, order: int = 16) -> np.ndarray:
    """Hilbert curve index of integer coordinates in [0, 2**order)."""
    x = x.astype(np.int64).copy()
    y = y.astype(np.int64).copy()
    d = np.zeros_like(x)
    n = 1 << order
    s = n >> 1
    while s > 0:
        rx = ((x & s) > 0).astype(np.int64)
        ry = ((y & s) > 0).astype(np.int64)
        d += s * s * ((3 * rx) ^ ry)
        # rotate the quadrant
        flip = ry == 0
        swap_mask = flip & (rx == 1)
        x = np.where(swap_mask, n - 1 - x, x)
        y = np.where(swap_mask, n - 1 - y, y)
        x_new = np.where(flip, y, x)
        y_new = np.where(flip, x, y)
        x, y = x_new, y_new
        s >>= 1
    return d


class GridIndex:
    """Nearest-point lookup over a fixed point set using a uniform lat/lon grid."""

    def __init__(self, lat: np.ndarray, lon: np.ndarray, cell_deg: float = 0.05):
        self.lat = np.asarray(lat, dtype=np.float64)
        self.lon = np.asarray(lon, dtype=np.float64)
        self.cell = cell_deg
        self.lat0 = float(self.lat.min()) if len(self.lat) else 0.0
        self.lon0 = float(self.lon.min()) if len(self.lon) else 0.0
        cy = np.floor((self.lat - self.lat0) / cell_deg).astype(np.int64)
        cx = np.floor((self.lon - self.lon0) / cell_deg).astype(np.int64)
        self.ny = int(cy.max()) + 1 if len(cy) else 1
        self.nx = int(cx.max()) + 1 if len(cx) else 1
        key = cy * self.nx + cx
        order = np.argsort(key, kind="stable")
        self.order = order
        sorted_keys = key[order]
        self.starts = np.searchsorted(sorted_keys, np.arange(self.ny * self.nx), side="left")
        self.ends = np.searchsorted(sorted_keys, np.arange(self.ny * self.nx), side="right")

    def _cell_points(self, cy: int, cx: int) -> np.ndarray:
        if cy < 0 or cx < 0 or cy >= self.ny or cx >= self.nx:
            return np.empty(0, dtype=np.int64)
        k = cy * self.nx + cx
        return self.order[self.starts[k] : self.ends[k]]

    def nearest(self, lat: float, lon: float, max_m: Optional[float] = None) -> tuple[int, float]:
        """(index, metres) of the nearest point, or (-1, inf) when none within max_m."""
        if len(self.lat) == 0:
            return -1, math.inf
        cy = math.floor((lat - self.lat0) / self.cell)
        cx = math.floor((lon - self.lon0) / self.cell)
        # Smallest cell side in metres at this latitude (longitude side shrinks with cos(lat)).
        cell_m = 0.95 * self.cell * M_PER_DEG * max(0.2, math.cos(min(89.0, abs(lat) + 1.0) * RAD))
        max_ring = max(self.ny, self.nx) + abs(cy) + abs(cx)
        if max_m is not None:
            max_ring = min(max_ring, int(max_m / cell_m) + 2)
        best_i, best_d = -1, math.inf
        for r in range(0, max_ring + 1):
            # Points in ring r are at least (r - 1) cells away.
            if best_i >= 0 and (r - 1) * cell_m > best_d:
                break
            if r == 0:
                cells = [(cy, cx)]
            else:
                cells = [(cy - r, x) for x in range(cx - r, cx + r + 1)]
                cells += [(cy + r, x) for x in range(cx - r, cx + r + 1)]
                cells += [(y, cx - r) for y in range(cy - r + 1, cy + r)]
                cells += [(y, cx + r) for y in range(cy - r + 1, cy + r)]
            idx = [self._cell_points(y, x) for y, x in cells]
            idx = [i for i in idx if len(i)]
            if not idx:
                continue
            cand = np.concatenate(idx)
            d = haversine_m(lat, lon, self.lat[cand], self.lon[cand])
            j = int(np.argmin(d))
            if d[j] < best_d:
                best_d = float(d[j])
                best_i = int(cand[j])
        if max_m is not None and best_d > max_m:
            return -1, math.inf
        return best_i, best_d

    def within(self, lat: float, lon: float, radius_m: float) -> np.ndarray:
        """Indices of all points within radius_m."""
        if len(self.lat) == 0:
            return np.empty(0, dtype=np.int64)
        dlat = radius_m / M_PER_DEG
        dlon = radius_m / (M_PER_DEG * max(0.05, math.cos(lat * RAD)))
        y0 = math.floor((lat - dlat - self.lat0) / self.cell)
        y1 = math.floor((lat + dlat - self.lat0) / self.cell)
        x0 = math.floor((lon - dlon - self.lon0) / self.cell)
        x1 = math.floor((lon + dlon - self.lon0) / self.cell)
        idx = [self._cell_points(y, x) for y in range(y0, y1 + 1) for x in range(x0, x1 + 1)]
        idx = [i for i in idx if len(i)]
        if not idx:
            return np.empty(0, dtype=np.int64)
        cand = np.concatenate(idx)
        d = haversine_m(lat, lon, self.lat[cand], self.lon[cand])
        return cand[d <= radius_m]


class RasterMask:
    """Boolean raster over a lat/lon box, for cheap per-vertex 'is this in a settlement' lookups."""

    def __init__(self, bbox: tuple[float, float, float, float], cell_deg: float):
        self.w, self.s, self.e, self.n = bbox
        self.cell = cell_deg
        self.nx = int(math.ceil((self.e - self.w) / cell_deg)) + 1
        self.ny = int(math.ceil((self.n - self.s) / cell_deg)) + 1
        self.grid = np.zeros((self.ny, self.nx), dtype=bool)

    def add_disc(self, lat: float, lon: float, radius_m: float) -> None:
        dlat = radius_m / M_PER_DEG
        dlon = radius_m / (M_PER_DEG * max(0.05, math.cos(lat * RAD)))
        y0 = max(0, int((lat - dlat - self.s) / self.cell))
        y1 = min(self.ny - 1, int((lat + dlat - self.s) / self.cell) + 1)
        x0 = max(0, int((lon - dlon - self.w) / self.cell))
        x1 = min(self.nx - 1, int((lon + dlon - self.w) / self.cell) + 1)
        if y0 > y1 or x0 > x1:
            return
        ys = self.s + (np.arange(y0, y1 + 1) + 0.5) * self.cell
        xs = self.w + (np.arange(x0, x1 + 1) + 0.5) * self.cell
        gy, gx = np.meshgrid(ys, xs, indexing="ij")
        inside = haversine_m(lat, lon, gy, gx) <= radius_m
        self.grid[y0 : y1 + 1, x0 : x1 + 1] |= inside

    def add_cells(self, cell_mask_fn) -> None:
        """Set cells whose centre satisfies cell_mask_fn(lons, lats) -> bool array (restricted by caller)."""
        ys = self.s + (np.arange(self.ny) + 0.5) * self.cell
        xs = self.w + (np.arange(self.nx) + 0.5) * self.cell
        gy, gx = np.meshgrid(ys, xs, indexing="ij")
        self.grid |= cell_mask_fn(gx, gy)

    def lookup(self, lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
        ix = ((lon - self.w) / self.cell).astype(np.int64)
        iy = ((lat - self.s) / self.cell).astype(np.int64)
        ok = (ix >= 0) & (iy >= 0) & (ix < self.nx) & (iy < self.ny)
        out = np.zeros(len(lon), dtype=bool)
        out[ok] = self.grid[iy[ok], ix[ok]]
        return out
