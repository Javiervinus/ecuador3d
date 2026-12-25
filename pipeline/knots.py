"""Cruces que en OSM quedaron juntados con otro que está a cientos de metros (paso `moves`, config roads.moves → `apart`).

Cuando un nodo se une por error con otro lejano, cada calle que pasaba por él va hasta allá y vuelve: dos tramos rectos que
cruzan manzanas enteras de casas. Aquí ese nodo se separa: las calles que de verdad pasaban por él (las que llegan desde
`ends`) se unen en `to`, y las demás se quedan en el nodo. Vale para las calles dibujadas (`split_rows`) y para las redes
de tráfico y de veredas (`split_net`). Lo que ya se separó no tiene ningún tramo entre `at` y `ends`: otra pasada no hace nada."""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass

import numpy as np

# Dos puntos a menos de esto (m) son el mismo: las calles se guardan cada 0,1 m, y las redes, cada 0,5 m.
SAME_ROW = 0.3
SAME_NET = 0.45
# A cuánto de `to` puede pasar la calle que cruza por ahí sin tener un vértice.
ON_AXIS = 0.8

Key = tuple[int, int]


@dataclass
class Knot:
    """Un nodo por separar: dónde está, dónde va de verdad, desde qué vértices llegan sus calles, y si otra calle cruza por ahí."""

    at: np.ndarray
    to: np.ndarray
    ends: np.ndarray
    cross: bool = False


@dataclass
class Grid:
    """Los cuadros de calles y las medidas con que se cortan (config roads y roads.junctions)."""

    load: Callable[[Key], dict | None]
    origin: Callable[[int, int], tuple[float, float]]
    key_of: Callable[[float, float], Key]
    size: float
    margin: float
    event: float
    decimals: int
    junctions: dict


def split_rows(grid: Grid, knots: list[Knot]) -> tuple[int, set[Key], list[int]]:
    """Separa los nodos en las calles dibujadas. Devuelve cuántos cambió, qué cuadros tocó y cuáles de la lista ya no están:
    ni juntados en `at` ni separados en `to`."""
    touched: set[Key] = set()
    count, lost = 0, []
    for n, knot in enumerate(knots):
        keys = _split_knot(grid, knot)
        count += bool(keys)
        touched |= keys
        if not keys and not _has_vertex(grid, knot.to):
            lost.append(n)
    return count, touched, lost


def _has_vertex(grid: Grid, p: np.ndarray) -> bool:
    """Si alguna calle dibujada tiene un vértice en `p`."""
    data = grid.load(grid.key_of(*p.tolist()))
    return data is not None and any(_near(_points(row), p, SAME_ROW).any() for row in data["r"])


def _points(row: list) -> np.ndarray:
    return np.reshape(row[8], (-1, 2)).astype(float)


def _head(row: list) -> tuple:
    """Lo que tienen igual todos los pedazos de una calle."""
    return (*row[:8], *row[12:14])


def _near(points: np.ndarray, p: np.ndarray, snap: float) -> np.ndarray:
    return np.hypot(*(points - p).T) < snap


def _gap(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.hypot(*(np.asarray(a) - np.asarray(b))))


def _split_knot(grid: Grid, knot: Knot) -> set[Key]:
    dec = grid.decimals
    to = np.round(knot.to, dec)
    keys = {
        (i + di, j + dj)
        for x, z in [knot.at, to, *knot.ends]
        for i, j in [grid.key_of(float(x), float(z))]
        for di in (-1, 0, 1)
        for dj in (-1, 0, 1)
    }
    tiles = {key: data for key in sorted(keys) if (data := grid.load(key)) is not None}

    def listed(p: np.ndarray) -> bool:
        return bool(_near(knot.ends, p, SAME_ROW).any())

    # El vértice de cada lado del nodo, por calle: en un cuadro puede verse solo uno de los dos.
    sides: dict[tuple, dict[int, tuple[np.ndarray, float]]] = defaultdict(dict)
    for data in tiles.values():
        for row in data["r"]:
            pts = _points(row)
            for k in np.flatnonzero(_near(pts, knot.at, SAME_ROW)):
                for side in (-1, 1):
                    if 0 <= k + side < len(pts) and listed(pts[k + side]):
                        sides[(_head(row), row[9][k])][side] = (pts[k + side], row[9][k + side])
    if not sides:
        return set()

    touched: set[Key] = set()
    shifts: dict[tuple, float] = {}  # cuánto se corre la distancia de cada vértice que va después del nodo
    links: list[tuple[list, np.ndarray, np.ndarray, float, float]] = []
    done: set[int] = set()
    for key, data in tiles.items():
        rows = []
        for row in data["r"]:
            pieces = _cut(row, knot.at, to, sides, listed, shifts, links, dec, grid.event)
            if pieces is None:
                rows.append(row)
                continue
            touched.add(key)
            for piece in pieces:
                rows += _inside(grid, key, piece)
        data["r"] = rows
        done |= {id(r) for r in rows if key in touched}
    _carry_arcs(grid, tiles, shifts, done, touched, dec)
    for row, a, b, sa, sb in links:
        for key in _spanned(grid, row, a, b):
            data = grid.load(key)
            if data is not None and _hold(data["r"], row, a, b, sa, sb, dec):
                touched.add(key)
    for key in sorted({k for k in keys if grid.load(k) is not None}):
        rows = grid.load(key)["r"]
        if knot.cross and any(_insert(row, to, dec) for row in rows if row[0] >= 2):
            touched.add(key)
        _boxes(rows, to, grid)
    return touched


def _cut(row, at, to, sides, listed, shifts, links, dec, event) -> list[list] | None:
    """Los pedazos en que queda una calle al llevar su nodo a `to` (o `None` si no le toca)."""
    pts = _points(row)
    for k in np.flatnonzero(_near(pts, at, SAME_ROW)):
        left, right = k > 0 and listed(pts[k - 1]), k < len(pts) - 1 and listed(pts[k + 1])
        if left or right:
            break
    else:
        return None
    s = row[9]
    side = sides[(_head(row), s[k])]
    if -1 in side:
        here = side[-1][1] + _gap(side[-1][0], to)
    else:
        here = side[1][1] - _gap(side[1][0], to)
    here = round(here, dec)
    by = round(here + _gap(side[1][0], to) - side[1][1], dec) if 1 in side else 0.0
    head = _head(row)
    if right:
        for q in range(k + 1, len(pts)):
            shifts[(head, *row[8][2 * q : 2 * q + 2], s[q])] = by
        links.append((row, to, pts[k + 1], here, round(s[k + 1] + by, dec)))
    if left:
        links.append((row, pts[k - 1], to, s[k - 1], here))
    before = [row[8][: 2 * k], s[:k]]
    after = [row[8][2 * k + 2 :], [round(v + by, dec) for v in s[k + 1 :]]]
    moved, stays = (to.tolist(), here), (row[8][2 * k : 2 * k + 2], s[k])
    parts = []
    if left and right:
        parts.append(([*before[0], *moved[0], *after[0]], [*before[1], moved[1], *after[1]]))
    else:
        for part, there in ((before, left), (after, right)):
            if part[1]:
                xz, v = moved if there else stays
                parts.append(([*part[0], *xz], [*part[1], v]) if part is before else ([*xz, *part[0]], [v, *part[1]]))
    out = []
    for xz, arc in parts:
        piece = list(row)
        piece[8], piece[9] = xz, arc
        lo, hi = arc[0] - event, arc[-1] + event
        boxes = [(v, h) for v, h in zip(row[10][::2], row[10][1::2], strict=True) if abs(v - s[k]) > h + 0.5]
        spots = [v for v in row[11] if abs(v - s[k]) > 0.5]
        moves = [(v + by if v > s[k] else v, h) for v, h in boxes]
        piece[10] = [round(v, dec) for pair in moves if lo <= pair[0] <= hi for v in pair]
        piece[11] = [round(w, dec) for v in spots if lo <= (w := v + by if v > s[k] else v) <= hi]
        out.append(piece)
    return out


def _reach(grid: Grid, row: list) -> float:
    return row[1] + max(row[12:14], default=0) + max(row[2], row[3]) + grid.margin


def _touches(grid: Grid, key: Key, row: list, a: np.ndarray, b: np.ndarray) -> bool:
    lo, hi, reach = np.minimum(a, b), np.maximum(a, b), _reach(grid, row)
    corner = np.array(grid.origin(*key))
    return bool((hi + reach >= corner).all() and (lo - reach <= corner + grid.size).all())


def _spanned(grid: Grid, row: list, a: np.ndarray, b: np.ndarray) -> list[Key]:
    lo, hi, reach = np.minimum(a, b), np.maximum(a, b), _reach(grid, row)
    (i0, j0), (i1, j1) = grid.key_of(*(lo - reach)), grid.key_of(*(hi + reach))
    return [(i, j) for i in range(i0, i1 + 1) for j in range(j0, j1 + 1)]


def _inside(grid: Grid, key: Key, row: list) -> list[list]:
    """Los pedazos de una calle que pasan por el cuadro."""
    pts = _points(row)
    keep = [_touches(grid, key, row, pts[k], pts[k + 1]) for k in range(len(pts) - 1)]
    if all(keep):
        return [row]
    out, k = [], 0
    while k < len(keep):
        if not keep[k]:
            k += 1
            continue
        a = k
        while k < len(keep) and keep[k]:
            k += 1
        piece = list(row)
        piece[8], piece[9] = row[8][2 * a : 2 * k + 2], row[9][a : k + 1]
        lo, hi = piece[9][0] - grid.event, piece[9][-1] + grid.event
        piece[10] = [v for q in range(0, len(row[10]), 2) if lo <= row[10][q] <= hi for v in row[10][q : q + 2]]
        piece[11] = [v for v in row[11] if lo <= v <= hi]
        out.append(piece)
    return out


def _carry_arcs(grid: Grid, tiles: dict, shifts: dict, done: set[int], touched: set[Key], dec: int) -> None:
    """La distancia a lo largo de la calle sigue igual de un cuadro a otro: las rayas no saltan en el borde."""
    queue = list(tiles)
    if not any(shifts.values()):
        return
    while queue:
        key = queue.pop()
        data = grid.load(key)
        changed = False
        for row in data["r"] if data else []:
            if id(row) in done:
                continue
            names = [(_head(row), *row[8][2 * q : 2 * q + 2], s) for q, s in enumerate(row[9])]
            by = next((shifts[n] for n in names if n in shifts), 0.0)
            if not by:
                continue
            shifts.update(dict.fromkeys(names, by))
            row[9] = [round(s + by, dec) for s in row[9]]
            row[10] = [round(v + by, dec) if q % 2 == 0 else v for q, v in enumerate(row[10])]
            row[11] = [round(v + by, dec) for v in row[11]]
            done.add(id(row))
            changed = True
        if changed:
            touched.add(key)
            queue += [(key[0] + di, key[1] + dj) for di in (-1, 0, 1) for dj in (-1, 0, 1) if di or dj]


def _hold(rows: list[list], like: list, a: np.ndarray, b: np.ndarray, sa: float, sb: float, dec: int) -> bool:
    """Que el cuadro tenga el tramo a–b de esa calle. Devuelve si hubo que ponerlo."""
    head = _head(like)
    mine = [r for r in rows if _head(r) == head]
    for row in mine:
        pts = _points(row)
        if (_near(pts[:-1], a, 0.06) & _near(pts[1:], b, 0.06)).any():
            return False
    for row in mine:
        if _gap(_points(row)[-1], a) < 0.06 and abs(row[9][-1] - sa) < 0.2:
            row[8], row[9] = [*row[8], *b.tolist()], [*row[9], sb]
            return True
        if _gap(_points(row)[0], b) < 0.06 and abs(row[9][0] - sb) < 0.2:
            row[8], row[9] = [*a.tolist(), *row[8]], [sa, *row[9]]
            return True
    rows.append([*like[:8], [*np.round(a, dec).tolist(), *np.round(b, dec).tolist()], [sa, sb], [], [], *like[12:]])
    return True


def _insert(row: list, to: np.ndarray, dec: int) -> bool:
    """Le pone a la calle que cruza por `to` el vértice que le falta."""
    pts = _points(row)
    if _near(pts, to, SAME_ROW).any():
        return False
    k, t = _where(pts, to, ON_AXIS)
    if k < 0:
        return False
    arc = round(row[9][k] + t * (row[9][k + 1] - row[9][k]), dec)
    row[8] = [*row[8][: 2 * k + 2], *to.tolist(), *row[8][2 * k + 2 :]]
    row[9] = [*row[9][: k + 1], arc, *row[9][k + 1 :]]
    return True


def _where(pts: np.ndarray, p: np.ndarray, snap: float) -> tuple[int, float]:
    """El segmento que pasa por `p` y a qué parte de él, o (-1, 0)."""
    a, d = pts[:-1], np.diff(pts, axis=0)
    t = np.clip(((p - a) * d).sum(axis=1) / np.maximum((d * d).sum(axis=1), 1e-9), 0, 1)
    gap = np.hypot(*(a + d * t[:, None] - p).T)
    k = int(gap.argmin())
    return (k, float(t[k])) if gap[k] < snap else (-1, 0.0)


def _axis(pts: np.ndarray, k: int) -> np.ndarray:
    v = pts[min(k + 1, len(pts) - 1)] - pts[max(k - 1, 0)]
    return v / max(float(np.hypot(*v)), 1e-9)


def _boxes(rows: list[list], to: np.ndarray, grid: Grid) -> None:
    """Las rayas de carril se cortan en el cruce nuevo, como en los demás (step_roads)."""
    jc = grid.junctions
    there = []
    for row in rows:
        pts = _points(row)
        for k in np.flatnonzero(_near(pts, to, 0.06)):
            there.append((row, int(k), _axis(pts, int(k))))
    for row, k, axis in there:
        if not row[5]:
            continue
        box = 0.0
        for other, _, way in there:
            sin = abs(float(axis[0] * way[1] - axis[1] * way[0]))
            if other is not row and other[0] >= jc["minPriority"] and sin >= math.sin(math.radians(jc["minAngleDeg"])):
                box = max(box, min((other[1] + max(other[12:14], default=0)) / sin, jc["maxBoxLength"]))
        spans = [[v - h, v + h] for v, h in zip(row[10][::2], row[10][1::2], strict=True)]
        if not box or any(lo <= row[9][k] <= hi for lo, hi in spans):
            continue
        merged: list[list[float]] = []
        for lo, hi in sorted([*spans, [row[9][k] - box, row[9][k] + box]]):
            if merged and lo - merged[-1][1] <= jc["mergeGap"]:
                merged[-1][1] = max(merged[-1][1], hi)
            else:
                merged.append([lo, hi])
        row[10] = [round(v, grid.decimals) for lo, hi in merged for v in ((lo + hi) / 2, (hi - lo) / 2)]


def split_net(raw: bytes, part: dict, knots: list[Knot], walk: dict | None = None) -> bytes:
    """Lo mismo en una red (`traffic.bin`, `walks.bin`); deja en `part` cuántos tramos, nodos y puntos quedan. `walk`:
    medidas de la peatonal (config walks y `widthUnit`), para parar cada vereda antes de la calzada que cruza."""
    for knot in knots:
        raw = _split_net_knot(raw, part, knot, walk)
    return raw


def _split_net_knot(raw: bytes, part: dict, knot: Knot, walk: dict | None) -> bytes:
    n, count, unit = int(part["edges"]), int(part["points"]), float(part["unit"])
    ends = np.frombuffer(raw, "<u4", 2 * n).reshape(2, n).copy()
    start = np.frombuffer(raw, "<u4", n + 1, 8 * n).astype(int)
    pts = np.frombuffer(raw, "<i2", 2 * count, 4 * (3 * n + 1)).reshape(-1, 2)
    cols = np.frombuffer(raw, np.uint8, offset=4 * (3 * n + 1) + 4 * count).reshape(-1, n)
    to = np.round(knot.to / unit)
    snap = SAME_NET / unit
    at, wanted = knot.at / unit, knot.ends / unit

    def listed(p: np.ndarray) -> bool:
        return bool(_near(wanted, p, snap).any())

    gone: set[int] = set()
    fresh: list[tuple[np.ndarray, int, int, np.ndarray]] = []  # puntos, nodo de cada punta (-1 = el cruce nuevo) y columnas
    spare = int(part["nodes"])
    for v in np.flatnonzero(_near(pts, at, snap)):
        e = int(np.searchsorted(start, v, side="right")) - 1
        line, k = pts[start[e] : start[e + 1]].astype(float), v - start[e]
        left, right = k > 0 and listed(line[k - 1]), k < len(line) - 1 and listed(line[k + 1])
        if e in gone or not (left or right):
            continue
        gone.add(e)
        col = cols[:, e]
        a, b = (int(x) for x in ends[:, e])
        if left and right:
            fresh.append((np.vstack([line[:k], to, line[k + 1 :]]), a, b, col))
            continue
        joint = spare
        if 0 < k < len(line) - 1:
            spare += 1
        if k > 0:
            fresh.append((np.vstack([line[:k], to if left else line[k]]), a, -1 if left else joint, col))
        if k < len(line) - 1:
            fresh.append((np.vstack([to if right else line[k], line[k + 1 :]]), -1 if right else joint, b, col))
    if not gone:
        return raw
    keep = np.ones(n, dtype=bool)
    keep[list(gone)] = False
    here = np.flatnonzero(_near(pts, to, snap))
    owner = np.searchsorted(start, here, side="right") - 1
    node = next((int(ends[side, e]) for v, e in zip(here, owner, strict=True) if keep[e] for side, tip in ((0, start[e]), (1, start[e + 1] - 1)) if v == tip), None)
    joined = any(-1 in (a, b) for _, a, b, _ in fresh)
    if node is None and joined:
        node, spare = spare, spare + 1
        if knot.cross:
            # La calle que cruza por ahí se parte en dos: el cruce es de verdad.
            lo = np.minimum.reduceat(pts, start[:-1], axis=0) - 1
            hi = np.maximum.reduceat(pts, start[:-1], axis=0) + 1
            for e in np.flatnonzero(keep & (lo <= to).all(axis=1) & (hi >= to).all(axis=1)):
                line = pts[start[e] : start[e + 1]].astype(float)
                k, _ = _where(line, to, (ON_AXIS + unit / 2) / unit)
                if k < 0:
                    continue
                keep[e] = False
                inner = [p for p in (line[: k + 1], line[k + 1 :])]
                inner = [p[np.hypot(*(p - to).T) > 0.5] for p in inner]
                a, b = (int(x) for x in ends[:, e])
                fresh += [(np.vstack([inner[0], to]), a, node, cols[:, e])] if len(inner[0]) else []
                fresh += [(np.vstack([to, inner[1]]), node, b, cols[:, e])] if len(inner[1]) else []
    fresh = [(line, node if a < 0 else a, node if b < 0 else b, col) for line, a, b, col in fresh]
    size = np.diff(start)
    lines = [pts[np.repeat(keep, size)], *(line.astype("<i2") for line, *_ in fresh)]
    after = np.concatenate([[0], np.cumsum([*size[keep], *(len(line) for line, *_ in fresh)])]).astype("<u4")
    ends = np.column_stack([ends[:, keep], *([[a], [b]] for _, a, b, _ in fresh)]).astype("<u4")
    cols = np.column_stack([cols[:, keep], *(col for *_, col in fresh)]).astype(np.uint8)
    points = np.vstack(lines).astype("<i2")
    if walk is not None and node is not None:
        _trim(cols, ends, after.astype(int), points, node, walk, float(part["widthUnit"]))
    part["edges"], part["points"], part["nodes"] = ends.shape[1], len(points), spare
    return ends.tobytes() + after.tobytes() + points.tobytes() + cols.tobytes()


def _trim(cols: np.ndarray, ends: np.ndarray, start: np.ndarray, pts: np.ndarray, node: int, walk: dict, unit: float) -> None:
    """Cuánto antes del cruce nuevo para cada vereda, como en step_walks (half, left, right, parkLeft, parkRight, start…, end…)."""
    arms = []
    for side in (0, 1):
        for e in np.flatnonzero(ends[side] == node):
            tip, inner = (start[e], start[e] + 1) if side == 0 else (start[e + 1] - 1, start[e + 1] - 2)
            v = (pts[inner] - pts[tip]).astype(float)
            arms.append((int(e), side, v / max(float(np.hypot(*v)), 1e-9)))
    small = math.sin(math.radians(walk["minCornerDeg"]))
    for e, side, way in arms:
        left = right = 0.0
        for other, _, d in arms:
            cross = float(way[0] * d[1] - way[1] * d[0])
            if other == e or abs(cross) < small:
                continue
            half, a, b, pa, pb = (float(v) * unit for v in cols[:5, other])
            reach = min((half + max(pa, pb) + max(a, b) / 2) / abs(cross), walk["maxTrim"])
            left, right = (max(left, reach), right) if cross < 0 else (left, max(right, reach))
        # Al final del tramo, su izquierda es la derecha de quien se aleja del cruce.
        first = 5 if side == 0 else 7
        pair = (left, right) if side == 0 else (right, left)
        cols[first : first + 2, e] = [min(round(v / unit), 255) for v in pair]
