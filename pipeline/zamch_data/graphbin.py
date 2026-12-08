"""graph.bin format v2 writer (docs/ARCHITECTURE.md, "graph.bin format v2").

Little-endian; 64-byte header; every section starts at a 4-byte-aligned offset (zero padding).
Nothing follows the name blob. Compared with v1 the same arrays are stored so that gzip finds
more to squeeze: node coordinates and edge endpoints as differences, edge lengths in whole metres,
shape counts instead of prefix offsets, and every multi-byte array except edgeName byte-shuffled
(all first bytes, then all second bytes, ...). Nodes come in Hilbert order and edges sorted by A
(zamch_data.graph.build_final_graph), which keeps the differences small.
"""

from __future__ import annotations

import gzip
import io
import struct

import numpy as np

from .graph import COORD_SCALE, FinalGraph

MAGIC = b"ZMCH"
VERSION = 2
HEADER_SIZE = 64
LEN_ESCAPE = 0xFFFF  # edgeLen value meaning "see the overflow table"
MAX_NAMES = 0xFFFF  # edgeName is u16


def _pad4(buf: io.BytesIO) -> None:
    rem = buf.tell() % 4
    if rem:
        buf.write(b"\0" * (4 - rem))


def shuffle(arr: np.ndarray) -> bytes:
    """Byte planes of a little-endian array: byte 0 of every value, then byte 1, ..."""
    a = np.ascontiguousarray(arr)
    width = a.dtype.itemsize
    if width == 1:
        return a.tobytes()
    a = a.astype(a.dtype.newbyteorder("<"), copy=False)
    return a.view(np.uint8).reshape(-1, width).T.tobytes()


def zigzag32(d: np.ndarray) -> np.ndarray:
    d = d.astype(np.int64)
    assert np.all(np.abs(d) < 2**31)
    return ((d << 1) ^ (d >> 63)).astype(np.uint32)


def zigzag16(d: np.ndarray) -> np.ndarray:
    d = d.astype(np.int32)
    assert np.all(np.abs(d) < 2**15)
    return ((d << 1) ^ (d >> 31)).astype(np.uint16)


def delta(x: np.ndarray) -> np.ndarray:
    """x[i] - x[i-1] with x[-1] = 0, as int64."""
    x = x.astype(np.int64)
    return np.diff(x, prepend=0)


def encode(g: FinalGraph, main_component_nodes: int | None = None) -> bytes:
    names_utf8 = [n.encode("utf-8") for n in g.names]
    blob = b"".join(names_utf8)
    N, E, G, K = g.n_nodes, g.n_edges, g.n_shape, len(names_utf8)
    assert K <= MAX_NAMES, f"{K} road names do not fit edgeName (u16)"
    assert len(g.edge_geom) == E + 1 and int(g.edge_geom[-1]) == G and int(g.edge_geom[0]) == 0

    length_m = np.round(g.edge_len.astype(np.float64)).astype(np.int64)
    assert np.all(length_m >= 0) and np.all(length_m < 2**32)
    over = length_m >= LEN_ESCAPE
    len16 = np.where(over, LEN_ESCAPE, length_m).astype(np.uint16)
    overflow = length_m[over].astype(np.uint32)

    header = struct.pack(
        "<4sIIIIIIIII",
        MAGIC,
        VERSION,
        N,
        E,
        G,
        K,
        len(blob),
        COORD_SCALE,
        N if main_component_nodes is None else main_component_nodes,
        len(overflow),
    )
    header += b"\0" * (HEADER_SIZE - len(header))

    a = g.edge_a.astype(np.int64)
    b = g.edge_b.astype(np.int64)
    sections = [
        shuffle(zigzag32(delta(g.node_lat_q))),  # nodeLat
        shuffle(zigzag32(delta(g.node_lon_q))),  # nodeLon
        shuffle((delta(a) & 0xFFFFFFFF).astype(np.uint32)),  # edgeA: A[i] - A[i-1] mod 2^32
        shuffle(((b - a) & 0xFFFFFFFF).astype(np.uint32)),  # edgeB: B[i] - A[i] mod 2^32
        shuffle(len16),  # edgeLen, metres
        shuffle(overflow),  # edgeLenOverflow
        g.edge_name.astype("<u2").tobytes(),  # edgeName, plain: shuffled it gzips 35% larger
        shuffle(np.diff(g.edge_geom.astype(np.int64)).astype(np.uint32)),  # edgeShapeCount
        shuffle(zigzag16(g.shape_dlat)),  # shapeDLat
        shuffle(zigzag16(g.shape_dlon)),  # shapeDLon
        g.edge_class.astype("u1").tobytes(),
        g.edge_flags.astype("u1").tobytes(),
        shuffle(np.array([len(x) for x in names_utf8], dtype=np.uint32)),  # nameLength
    ]
    buf = io.BytesIO()
    buf.write(header)
    for data in sections:
        _pad4(buf)
        buf.write(data)
    _pad4(buf)
    buf.write(blob)
    return buf.getvalue()


def gzip_bytes(data: bytes) -> bytes:
    """Deterministic gzip (mtime 0, no file name), maximum compression."""
    out = io.BytesIO()
    with gzip.GzipFile(filename="", mode="wb", fileobj=out, compresslevel=9, mtime=0) as f:
        f.write(data)
    return out.getvalue()
