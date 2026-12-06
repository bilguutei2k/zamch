"""graph.bin format v1 writer (docs/ARCHITECTURE.md, "graph.bin format v1").

Little-endian; 64-byte header; every section starts at a 4-byte-aligned offset
(zero padding). Nothing follows the name blob.
"""

from __future__ import annotations

import gzip
import io
import struct

import numpy as np

from .graph import COORD_SCALE, FinalGraph

MAGIC = b"ZMCH"
VERSION = 1
HEADER_SIZE = 64


def _pad4(buf: io.BytesIO) -> None:
    rem = buf.tell() % 4
    if rem:
        buf.write(b"\0" * (4 - rem))


def encode(g: FinalGraph, main_component_nodes: int | None = None) -> bytes:
    names_utf8 = [n.encode("utf-8") for n in g.names]
    name_offsets = np.zeros(len(names_utf8) + 1, dtype=np.uint32)
    if names_utf8:
        name_offsets[1:] = np.cumsum([len(b) for b in names_utf8])
    blob = b"".join(names_utf8)
    N, E, G, K = g.n_nodes, g.n_edges, g.n_shape, len(names_utf8)
    assert len(g.edge_geom) == E + 1 and int(g.edge_geom[-1]) == G and int(g.edge_geom[0]) == 0
    header = struct.pack(
        "<4sIIIIIIII",
        MAGIC,
        VERSION,
        N,
        E,
        G,
        K,
        len(blob),
        COORD_SCALE,
        N if main_component_nodes is None else main_component_nodes,
    )
    header += b"\0" * (HEADER_SIZE - len(header))

    buf = io.BytesIO()
    buf.write(header)
    sections = [
        g.node_lat_q.astype("<i4"),
        g.node_lon_q.astype("<i4"),
        g.edge_a.astype("<u4"),
        g.edge_b.astype("<u4"),
        g.edge_len.astype("<f4"),
        g.edge_name.astype("<u4"),
        g.edge_geom.astype("<u4"),
        g.shape_dlat.astype("<i2"),
        g.shape_dlon.astype("<i2"),
        g.edge_class.astype("u1"),
        g.edge_flags.astype("u1"),
        name_offsets.astype("<u4"),
    ]
    for arr in sections:
        _pad4(buf)
        buf.write(arr.tobytes())
    _pad4(buf)
    buf.write(blob)
    return buf.getvalue()


def gzip_bytes(data: bytes) -> bytes:
    """Deterministic gzip (mtime 0, no file name), maximum compression."""
    out = io.BytesIO()
    with gzip.GzipFile(filename="", mode="wb", fileobj=out, compresslevel=9, mtime=0) as f:
        f.write(data)
    return out.getvalue()
