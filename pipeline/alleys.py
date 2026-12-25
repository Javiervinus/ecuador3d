"""Calles tapadas por una planta (paso `alleys`): dónde pasa la calle y qué se le quita a cada edificio.

Los contornos de edificios juntan a veces las casas de los dos lados de un callejón en una sola planta, y la calle
queda debajo. Donde entre las casas no queda hueco para una calzada, la foto aérea dice si ahí hay calle: lo que se ve a
lo largo de una calle cambia poco; en una fila de techos, cambia de casa en casa. Donde la hay, la planta se recorta hasta
el bordillo. Ningún edificio medido se borra: el que no quedaría bien (una pared de menos de `minDepth` m de fondo, un pedazo
chico, demasiada casa perdida) se deja como está y se cuenta.

Las plantas que no son una huella medida, sino la mancha que `presence_fill` dibujó con la trama de Open Buildings (4 m por
píxel), no tienen esa defensa: su borde se equivoca por varios metros, y la calle no. Se les quita toda la calzada, y la que se
queda sin casa se va.
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass, field

import numpy as np
import shapely

# Muestras a lo ancho de la calle, cada CELL m hasta REACH m a cada lado.
CELL = 0.25
REACH = 9.0
ACROSS = np.arange(-REACH, REACH + CELL / 2, CELL)
# Las posiciones del callejón que se prueban en la foto (más lejos, el eje de la calle quedaría fuera de él), y lo que se mira
# a cada lado de cada una.
SHIFTS = np.arange(-2.5, 2.51, 0.5)
WINDOW = 6.0


@dataclass
class Row:
    """Un tramo de calle chica: sus puntos, y una clave para nombrarlo."""

    key: str
    xz: np.ndarray


@dataclass
class Report:
    metres: dict[str, float] = field(default_factory=lambda: defaultdict(float))
    left: dict[str, int] = field(default_factory=lambda: defaultdict(int))
    # Los tapados donde la foto no muestra calle: su punto medio y su largo.
    unseen: list = field(default_factory=list)


def arc(xz: np.ndarray) -> np.ndarray:
    return np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(xz, axis=0).T))])


def along(xz: np.ndarray, s: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """El punto y el rumbo a `s` m del inicio (el rumbo, promediado en 4 m: una esquina no lo quiebra)."""
    c = arc(xz)
    p = np.column_stack([np.interp(s, c, xz[:, 0]), np.interp(s, c, xz[:, 1])])
    a = np.column_stack([np.interp(s - 2, c, xz[:, 0]), np.interp(s - 2, c, xz[:, 1])])
    b = np.column_stack([np.interp(s + 2, c, xz[:, 0]), np.interp(s + 2, c, xz[:, 1])])
    d = b - a
    return p, d / np.maximum(np.hypot(d[:, 0], d[:, 1]), 1e-6)[:, None]


def chains(rows: list[Row]) -> list[Row]:
    """Las calles seguidas, en una sola: el pedazo corto entre un callejón y la esquina va con el callejón, que solo no se
    reconoce en la foto. Cada tramo sigue por el que sale más derecho de su misma punta (menos de unos 25°)."""

    def way_out(xz: np.ndarray) -> np.ndarray:
        """Hacia dónde entra la calle desde su primer punto."""
        p, _ = along(xz, np.array([min(6.0, arc(xz)[-1])]))
        d = p[0] - xz[0]
        return d / max(math.hypot(*d), 1e-6)

    ends = defaultdict(list)
    for k, row in enumerate(rows):
        for back in (False, True):
            ends[tuple(np.round(row.xz[-1 if back else 0], 1).tolist())].append((k, back))
    used: set[int] = set()
    out = []
    for k in sorted(range(len(rows)), key=lambda k: (-round(arc(rows[k].xz)[-1], 1), rows[k].key)):
        if k in used:
            continue
        used.add(k)
        line, keys = rows[k].xz, [rows[k].key]
        for flip in (False, True):
            line = line[::-1] if flip else line
            while True:
                heading = -way_out(line[::-1])
                best, top = None, 0.9
                for n, back in ends[tuple(np.round(line[-1], 1).tolist())]:
                    if n in used:
                        continue
                    piece = rows[n].xz[::-1] if back else rows[n].xz
                    straight = float(heading @ way_out(piece))
                    if straight > top:
                        best, top = (n, piece), straight
                if best is None:
                    break
                used.add(best[0])
                keys.append(rows[best[0]].key)
                line = np.concatenate([line, best[1][1:]])
        out.append(Row("+".join(keys), line))
    return out


def occupied(tree: shapely.STRtree, p: np.ndarray, d: np.ndarray) -> np.ndarray:
    """Por muestra y por posición a lo ancho: si ahí hay casa."""
    x = p[:, 0, None] - d[:, 1, None] * ACROSS
    z = p[:, 1, None] + d[:, 0, None] * ACROSS
    out = np.zeros(x.size, dtype=bool)
    out[tree.query(shapely.points(x.ravel(), z.ravel()), predicate="within")[0]] = True
    return out.reshape(x.shape)


def passage(taken: np.ndarray, alley: float, wide: float, most: float) -> tuple[float, float] | None:
    """El hueco libre donde cabe un callejón, con el centro de la calzada a `most` m del eje como mucho y el eje adentro (la
    misma cuenta que `passage` en pipeline/streets/fit_streets_build.ts): sus dos bordes."""
    edges = np.flatnonzero(np.diff(np.concatenate([[1], taken.astype(np.int8), [1]])))
    best, score = None, -math.inf
    for a, b in zip(edges[::2], edges[1::2], strict=True):
        lo, hi = ACROSS[a] - CELL / 2, ACROSS[b - 1] + CELL / 2
        free = min(wide, hi - lo)
        off = max(0.0, lo + free / 2, free / 2 - hi)
        if free >= alley and off <= min(most, free / 2) and free * REACH - off > score:
            best, score = (lo, hi), free * REACH - off
    return best


def street_score(light: np.ndarray, weights: dict) -> np.ndarray:
    """Qué tan calle se ve cada franja: `light` es la luz (logaritmo) por franja, a lo largo (cada 0,5 m) y a lo ancho (ídem,
    con la franja al centro). Una calle se ve pareja a lo largo, y con un escalón de luz seguido a cada lado: los aleros."""

    def soft(k: int) -> np.ndarray:
        pad = np.pad(light, ((0, 0), (0, 0), (k, k)), mode="edge")
        return np.stack([pad[..., i : i + 2 * k + 1].mean(axis=-1) for i in range(light.shape[-1])], axis=-1)

    wide, thin = soft(2), soft(1)
    middle = light.shape[-1] // 2
    usual = np.median(wide.mean(axis=1), axis=-1)
    strip = wide[..., middle]
    slope = thin[..., 2:] - thin[..., :-2]
    edge = np.abs(slope.mean(axis=1))
    steady = edge / (slope.std(axis=1) + 0.05)
    at = (np.arange(slope.shape[-1]) + 1 - middle) * 0.5
    sides = [(at <= -1.5) & (at >= -4), (at >= 1.5) & (at <= 4)]
    edges = np.stack([edge[:, side].max(axis=1) for side in sides])
    even = np.stack([steady[:, side].max(axis=1) for side in sides])
    return (
        weights["bias"]
        + weights["spread"] * strip.std(axis=1)
        + weights["dark"] * (np.percentile(strip, 10, axis=1) - usual)
        + weights["bright"] * (np.percentile(strip, 90, axis=1) - usual)
        + weights["edgeMin"] * edges.min(axis=0)
        + weights["edgeMax"] * edges.max(axis=0)
        + weights["steadyMin"] * even.min(axis=0)
    )


def find_paths(rows: list[Row], tree: shapely.STRtree, photo: Callable, ac: dict, report: Report) -> tuple[list, list[Row]]:
    """Las calzadas que hay que abrir (el polígono de cada callejón tapado que la foto confirma) y las calles con algo tapado."""
    step = float(ac["step"])
    alley, wide, most = float(ac["alley"]), float(ac["wide"]), float(ac["most"])
    out, shut_rows = [], []
    # La misma calle viene en cada cuadro que cruza, con otros cortes: las largas primero, y lo ya mirado no se repite.
    looked: set[tuple[int, int]] = set()
    for row in sorted(rows, key=lambda r: (-round(arc(r.xz)[-1], 1), r.key)):
        length = arc(row.xz)[-1]
        if length < 4:
            continue
        s = np.linspace(0, length, max(2, round(length / step) + 1))
        gap = s[1] - s[0]
        p, d = along(row.xz, s)
        # Con el eje a más de `alley / 2` de toda casa ya hay hueco: solo se miran las demás.
        near = np.zeros(len(s), dtype=bool)
        near[tree.query(shapely.points(p), predicate="dwithin", distance=alley / 2 + CELL)[0]] = True
        if not near.any():
            continue
        free: list[tuple[float, float] | None] = [(-REACH, REACH)] * len(s)
        which = np.flatnonzero(near)
        taken = occupied(tree, p[which], d[which])
        for k, line in zip(which, taken, strict=True):
            free[k] = passage(line, alley, wide, most)
        shut = np.array([f is None for f in free])
        if not shut.any():
            continue
        shut_rows.append(row)
        # Cada tramo tapado, con los huecos de menos de `join` m adentro.
        ks = np.flatnonzero(shut)
        for run in np.split(ks, np.flatnonzero(np.diff(ks) * gap > float(ac["join"])) + 1):
            a, b = int(run[0]), int(run[-1])
            cells = np.floor(p[a : b + 1] / step).astype(int)
            known = [any((i + di, j + dj) in looked for di in (-1, 0, 1) for dj in (-1, 0, 1)) for i, j in cells.tolist()]
            if np.mean(known) > 0.7:
                continue
            looked.update(map(tuple, cells.tolist()))
            path = trace(row, s, a, b, free, photo, ac)
            size = (b - a + 1) * gap
            report.metres["tapadas, sin hueco"] += size
            if path is None:
                report.metres["sin calle en la foto"] += size
                report.unseen.append((p[(a + b) // 2], size))
                continue
            report.metres["se abren"] += size
            out.append(path)
    return out, shut_rows


def trace(row: Row, s: np.ndarray, a: int, b: int, free: list, photo: Callable, ac: dict) -> object | None:
    """Por dónde va el callejón entre las muestras `a` y `b`: el camino más parecido a una calle en la foto, sin quiebres,
    que sigue los huecos de las dos puntas. Nada si no se ve calle."""
    wide = float(ac["wide"])
    end = arc(row.xz)[-1]
    lo, hi = max(0.0, s[a] - WINDOW / 2), min(end, s[b] + WINDOW / 2)
    spots = np.linspace(lo, hi, max(2, round((hi - lo) / WINDOW) + 1))
    p, d = along(row.xz, spots)
    t = np.arange(-WINDOW, WINDOW + 0.1, 0.5)
    side = np.arange(-WINDOW, WINDOW + 0.1, 0.5)
    o = np.arange(SHIFTS[0] - WINDOW, SHIFTS[-1] + WINDOW + 0.1, 0.5)
    x = p[:, 0, None, None] + d[:, 0, None, None] * t[None, :, None] - d[:, 1, None, None] * o[None, None, :]
    z = p[:, 1, None, None] + d[:, 1, None, None] * t[None, :, None] + d[:, 0, None, None] * o[None, None, :]
    light = np.log(photo(x, z) + 8.0)
    if not np.isfinite(light).all():
        return None
    score = np.stack([street_score(light[..., k : k + len(side)], ac["photo"]) for k in range(len(SHIFTS))], axis=1)
    # Lejos del eje de OSM cuesta; en una punta que da a un hueco, se sigue el hueco.
    value = score - float(ac["offAxis"]) * np.abs(SHIFTS)
    for spot, k in ((0, a - 1), (len(spots) - 1, b + 1)):
        if 0 <= k < len(s) and free[k] is not None and free[k][1] - free[k][0] < 2 * REACH - 1:
            f0, f1 = free[k]
            half = min(wide, f1 - f0) / 2
            aim = min(max(0.0, f0 + half), f1 - half)
            value[spot] -= float(ac["follow"]) * np.abs(SHIFTS - aim)
    turn = float(ac["bend"]) * np.abs(SHIFTS[:, None] - SHIFTS[None, :])
    total, back = value[0], []
    for k in range(1, len(spots)):
        step = total[None, :] - turn
        back.append(step.argmax(axis=1))
        total = step.max(axis=1) + value[k]
    best = [int(total.argmax())]
    for b_ in reversed(back):
        best.append(int(b_[best[-1]]))
    best = best[::-1]
    seen = score[np.arange(len(spots)), best]
    if seen.mean() < float(ac["photo"]["least"]) or (seen > 0).mean() < float(ac["photo"]["share"]):
        return None
    shift = SHIFTS[best]
    line = p + np.column_stack([-d[:, 1], d[:, 0]]) * shift[:, None]
    return shapely.buffer(shapely.simplify(shapely.linestrings(line), 0.2), wide / 2, cap_style="flat", join_style="mitre", mitre_limit=2.0)


def guessed(ring: np.ndarray, share: float) -> bool:
    """Si esta planta es una mancha de `presence_fill` y no una huella medida: sus esquinas caen en metros enteros del marco
    local (la trama), al menos tres y al menos `share` de todas (las demás son de los recortes de después)."""
    whole = int((np.abs(ring - np.round(ring)) < 1e-6).all(axis=1).sum())
    return whole >= 3 and whole >= share * len(ring)


def cut(poly: object, lane: object, ac: dict, simplify: float, grid: float, parts_of: Callable, guess: bool = False) -> list | str:
    """Lo que queda de la planta sin la calzada (la mayor primero; más de una si juntaba casas de los dos lados), o por qué se deja
    como está. Una mancha (`guess`) no se deja como está: queda lo que quede, o nada."""
    deep = 0.5 * float(ac["minDepth"])
    rest = shapely.difference(poly, lane)
    body = shapely.buffer(shapely.buffer(rest, -deep, join_style="mitre"), deep, join_style="mitre", mitre_limit=2.0)
    body = shapely.simplify(shapely.intersection(body, rest), simplify)
    parts = parts_of(np.asarray([shapely.make_valid(shapely.set_precision(body, grid))], dtype=object))
    kept = sorted((q for q in parts if q.area >= float(ac["minArea"])), key=lambda q: -q.area)
    if guess:
        return kept
    if not kept:
        return "no quedaría nada"
    lost = poly.area - sum(q.area for q in kept)
    street = shapely.area(shapely.intersection(poly, lane))
    if lost - street > float(ac["maxScrap"]) * poly.area:
        return "sobrarían pedazos"
    if lost > float(ac["maxLost"]) * poly.area:
        return "perdería demasiado"
    if len(kept) > 1 and poly.area < float(ac["minSplit"]):
        return "partiría una casa"
    return kept
