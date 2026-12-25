"""Las redes de tráfico y peatones ya guardadas: leerlas, correrlas y volver a guardarlas."""

from __future__ import annotations

import numpy as np
import shapely

import overpasses
from world.base import Ctx, write_file


def read_network(ctx: Ctx, part: dict) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, bytes]:
    """`traffic.bin` o `walks.bin`: nodos de inicio y fin, inicio de los puntos de cada tramo, puntos (m) y lo demás, tal cual."""
    raw = (ctx.out / part["url"]).read_bytes()
    n, count = part["edges"], part["points"]
    first = np.frombuffer(raw, "<u4", n)
    last = np.frombuffer(raw, "<u4", n, 4 * n)
    starts = np.frombuffer(raw, "<u4", n + 1, 8 * n)
    head = 8 * n + 4 * (n + 1)
    points = np.frombuffer(raw, "<i2", 2 * count, head).reshape(-1, 2) * float(part["unit"])
    return first, last, starts, points, raw[head + 4 * count :]


def save_network(ctx: Ctx, part: dict, lines: list[np.ndarray], ends: np.ndarray | None = None, rest: bytes = b"") -> dict:
    """Guarda una red con otros ejes (`lines`, uno por tramo); lo demás queda igual, salvo que se den los
    nodos de cada punta (`ends`) y los datos por tramo (`rest`). Devuelve su parte del manifest."""
    if ends is None:
        first, last, _, _, rest = read_network(ctx, part)
    else:
        first, last = ends
    counts = np.concatenate([[0], np.cumsum([len(p) for p in lines])])
    flat = np.round(np.concatenate(lines) / float(part["unit"])).astype("<i2")
    write_file(ctx.out / part["url"], b"".join([first.tobytes(), last.tobytes(), counts.astype("<u4").tobytes(), flat.tobytes(), rest]))
    return {**part, "points": len(flat)}


def shift_network(ctx: Ctx, part: dict, moves: list[overpasses.Move], step: float, bridge: np.ndarray) -> dict:
    """Corre los ejes de una red que van por los de `moves` y la vuelve a guardar. Devuelve su parte
    del manifest. Los tramos sobre un tablero (`bridge`) solo se corren con su paso peatonal."""
    _, _, starts, points, _ = read_network(ctx, part)
    lines = shapely.linestrings(points, indices=np.repeat(np.arange(len(starts) - 1), np.diff(starts)))
    out = np.split(points, starts[1:-1])
    for some, mask in ((moves, ~bridge), ([m for m in moves if m.walk], bridge)):
        index = shapely.STRtree([shapely.LineString(m.axis) for m in some])
        for e in np.unique(index.query(lines, predicate="dwithin", distance=1.5)[0]).tolist():
            moved = overpasses.apply_moves(out[e], some, index, step) if mask[e] else None
            if moved is not None:
                out[e] = moved[0]
    return save_network(ctx, part, out)


# Banderas de cada tramo en traffic.bin (mismo valor en src/world/traffic.ts).
TRAFFIC_BRIDGE = 1
TRAFFIC_ROUNDABOUT = 2
