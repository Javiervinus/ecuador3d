# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.1"]
# ///
"""Las escalinatas del cerro Santa Ana, una zona de config/grounds/zones por cada una de `STAIRS`.

El eje sale de `buildings.alleys.open` (config/region.json), medido en la foto aérea por el hueco entre los techos.
Tramos de escalera de hasta `FLIGHT` m con un descanso en cada quiebre, a la altura del relieve. La Diego Noboa lleva en
total los 444 escalones de verdad; donde no se sabe cuántos son, los que dan un escalón de alto común. Lo que no se ha
visto en una foto de cerca va con `candidate`: el largo de cada tramo, los descansos y el material.

  uv run pipeline/plans/plan_santa_ana.py [public/world]
"""

from __future__ import annotations

import gzip
import json
import math
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
WORLD = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "public/world"
FLIGHT = 6.5
REST = 1.3
TREAD, WIDE = 0.27, 0.6
# Lo que queda libre a cada lado, hasta la pared.
BESIDE = 0.15
# Por zona: el nombre de su senda, lo que se recorta en cada punta, los escalones (sin ellos, el alto que da) y, si hace
# falta, `skip`, un vértice de la senda que no es de la escalinata, y `top`, por dónde sigue donde ya no hay casas.
STAIRS = {
    "cerro-santa-ana": {
        "path": "Escalinata Diego Noboa",
        # De la calle de abajo a la plaza del Faro.
        "start": 5.0,
        "end": 1.0,
        "steps": 444,
        # Solo sirve para llegar al callejón de las Carabelas: la escalinata pasa derecho.
        "skip": (-344.6, 852.4),
        "top": [(-296.5, 662.2), (-322.1, 646.4)],
    },
    # De la calle de abajo al callejón del Bucanero.
    "escalinata-santo-domingo": {"path": "Escalinata Santo Domingo", "start": 2.0, "end": 1.0, "riser": (0.15, 0.18)},
}

manifest = json.loads((WORLD / "manifest.json").read_text())
region = json.loads((ROOT / "config/region.json").read_text())


def local(lat: float, lon: float) -> np.ndarray:
    """UTM 17 sur (WGS84) y al marco del mundo, sin pyproj: la serie de Krüger, exacta al milímetro."""
    a, f = 6378137.0, 1 / 298.257223563
    n = f / (2 - f)
    big = a / (1 + n) * (1 + n**2 / 4 + n**4 / 64)
    alpha = (n / 2 - 2 * n**2 / 3 + 5 * n**3 / 16, 13 * n**2 / 48 - 3 * n**3 / 5, 61 * n**3 / 240)
    phi, lam = math.radians(lat), math.radians(lon + 81)
    e = 2 * math.sqrt(n) / (1 + n)
    t = math.sinh(math.atanh(math.sin(phi)) - e * math.atanh(e * math.sin(phi)))
    xi, eta = math.atan2(t, math.cos(lam)), math.atanh(math.sin(lam) / math.sqrt(1 + t * t))
    east = eta + sum(al * math.cos(2 * j * xi) * math.sinh(2 * j * eta) for j, al in enumerate(alpha, 1))
    north = xi + sum(al * math.sin(2 * j * xi) * math.cosh(2 * j * eta) for j, al in enumerate(alpha, 1))
    origin = manifest["origin"]
    return np.array([500000 + 0.9996 * big * east - origin["easting"], origin["northing"] - (10000000 + 0.9996 * big * north)])


info = manifest["heightmap"]
delta = np.frombuffer(gzip.decompress((WORLD / "heightmap.bin").read_bytes()), dtype="<u2").reshape(info["height"], info["width"])
grid = np.cumsum(delta, axis=1, dtype=np.uint32).astype(np.uint16) * info["scale"] + info["offset"]


def ground(x: float, z: float) -> float:
    """El relieve como se dibuja: dos triángulos por celda (world/heightmap.ts → relief)."""
    c, r = (x - info["xmin"]) / info["spacing"], (z - info["zmin"]) / info["spacing"]
    i, j = math.floor(c), math.floor(r)
    u, v = c - i, r - j
    h = lambda dc, dr: float(grid[j + dr, i + dc])
    if u + v <= 1:
        return h(0, 0) + (h(1, 0) - h(0, 0)) * u + (h(0, 1) - h(0, 0)) * v
    return h(1, 1) + (h(0, 1) - h(1, 1)) * (1 - u) + (h(1, 0) - h(1, 1)) * (1 - v)


def unit(v: np.ndarray) -> np.ndarray:
    return v / np.hypot(*v)


def side(d: np.ndarray) -> np.ndarray:
    return np.array([-d[1], d[0]])


def dot(p: np.ndarray) -> list[float]:
    return [round(float(p[0]), 2), round(float(p[1]), 2)]


def meet(p: np.ndarray, u: np.ndarray, q: np.ndarray, v: np.ndarray) -> np.ndarray | None:
    """Donde se cruzan dos bordes (nada si van casi derechos)."""
    det = u[0] * v[1] - u[1] * v[0]
    if abs(det) < 0.05:
        return None
    w = q - p
    return p + u * (w[0] * v[1] - w[1] * v[0]) / det


def plan(name: str, spec: dict) -> None:
    axis: list[tuple[np.ndarray, float]] = []  # vértice y medio ancho del tramo que sale de él
    for path in region["buildings"]["alleys"]["open"]["paths"]:
        if not path["name"].startswith(spec["path"]):
            continue
        half = path["wide"] / 2 - BESIDE
        for lat, lon in path["line"]:
            p = local(lat, lon)
            if "skip" in spec and np.hypot(*(p - spec["skip"])) < 0.5:
                continue
            if axis and np.hypot(*(p - axis[-1][0])) < 0.3:
                axis[-1] = (axis[-1][0], half)
            else:
                axis.append((p, half))
    axis += [(np.array(p), axis[-1][1]) for p in spec.get("top", [])]

    # Recorta las dos puntas y parte los trechos largos.
    P, H = [a for a, _ in axis], [h for _, h in axis][:-1]
    P[0] = P[0] + unit(P[1] - P[0]) * spec["start"]
    P[-1] = P[-1] - unit(P[-1] - P[-2]) * spec["end"]
    nodes, halves = [P[0]], []
    for a, b, h in zip(P[:-1], P[1:], H, strict=True):
        parts = max(1, math.ceil(np.hypot(*(b - a)) / FLIGHT))
        nodes += [a + (b - a) * k / parts for k in range(1, parts + 1)]
        halves += [h] * parts

    way = [unit(b - a) for a, b in zip(nodes[:-1], nodes[1:], strict=True)]
    levels: list[dict] = []
    # La altura de cada descanso: la del relieve a lo ancho, en el medio.
    rest = []
    for k, p in enumerate(nodes):
        d, h = way[min(k, len(way) - 1)], halves[min(k, len(halves) - 1)]
        rest.append(float(np.mean([ground(*(p + side(d) * o)) for o in (-h, 0, h)])) + 0.03)
    rest[0], rest[-1] = ground(*nodes[0]) + 0.02, ground(*nodes[-1]) + 0.02

    # Cuánto descanso hace falta a cada lado del quiebre para que el borde de adentro no se cruce.
    room = [0.0]
    for k in range(1, len(nodes) - 1):
        turn = math.acos(max(-1.0, min(1.0, float(way[k - 1] @ way[k]))))
        room.append(max(REST / 2, max(halves[k - 1], halves[k]) * math.tan(turn / 2) + 0.2))
    room.append(0.0)
    lengths = [float(np.hypot(*(b - a))) - room[k] - room[k + 1] for k, (a, b) in enumerate(zip(nodes[:-1], nodes[1:], strict=True))]
    if min(lengths) < 0.4:
        raise SystemExit(f"tramo {int(np.argmin(lengths))}: no queda lugar entre dos descansos ({min(lengths):.2f} m)")

    def climb(rise: float) -> list[int]:
        """Cuántos escalones de `rise` m lleva cada tramo (negativos si baja) para seguir al relieve, sin huellas de menos de TREAD m."""
        out: list[int] = []
        for length, aim in zip(lengths, rest[1:], strict=True):
            n = round((aim - rest[0] - rise * sum(out)) / rise)
            most = math.floor(length / TREAD)
            out.append(max(-most, min(most, n)))
        return out

    # Todos los escalones iguales: el alto con el que salen los que son, o el que llega justo arriba.
    rise = min(np.arange(*spec.get("riser", (0.11, 0.18)), 0.0001), key=lambda r: (abs(sum(map(abs, climb(r))) - spec["steps"]) if "steps" in spec else 0, abs(rest[0] + r * sum(climb(r)) - rest[-1])))
    rises = climb(rise)
    flights, now = [], rest[0]
    for k, (d, n) in enumerate(zip(way, rises, strict=True)):
        b = nodes[k + 1] - d * room[k + 1]
        # Donde el cerro es más suave, la huella no pasa de WIDE m: lo que sobra es del descanso.
        a = b - d * min(lengths[k], max(abs(n), 1) * WIDE)
        flights.append((a, b, now, now + rise * n))
        now += rise * n
    for k, (d, (a, b, h0, h1)) in enumerate(zip(way, flights, strict=True)):
        s = side(d) * halves[k]
        if k:
            # El descanso: del final del tramo de antes al principio de este, con sus dos esquinas.
            e, pa = way[k - 1], flights[k - 1][1]
            t = side(e) * halves[k - 1]
            ring = []
            for sign in (1, -1):
                start, end = pa + t * sign, a + s * sign
                corner = meet(start, e, end, d)
                # Entre un tramo angosto y uno ancho el cruce puede caer fuera del descanso: ahí va derecho.
                inside = corner is not None and (corner - start) @ e > 0 and (end - corner) @ d > 0
                ring.append([start, corner, end] if inside else [start, end])
            levels.append({"id": f"descanso-{k:02d}", "kind": "platform", "polygon": [dot(p) for p in ring[0] + ring[1][::-1]], "height": round(h0, 3), "candidate": True, "surface": "greyLined", "wall": "greyStone"})
        level = {"id": f"escalera-{k + 1:02d}", "kind": "steps", "polygon": [dot(p) for p in (a + s, b + s, b - s, a - s)]}
        level["height"] = {"from": dot(a), "to": dot(b), "h0": round(h0, 3), "h1": round(h1, 3)}
        if rises[k]:
            level["steps"] = abs(rises[k])
        else:
            level |= {"kind": "platform", "height": round(h0, 3)}
        levels.append({**level, "candidate": True, "surface": "stairStone", "wall": "greyStone"})

    rows = ",\n".join("    " + json.dumps(level, ensure_ascii=False) for level in levels)
    (ROOT / f"config/grounds/zones/{name}.json").write_text(f'{{\n  "heading": 0,\n  "inland": true,\n  "levels": [\n{rows}\n  ],\n  "bridges": [],\n  "rails": []\n}}\n')
    tread = [float(np.hypot(*(b - a))) / abs(n) for (a, b, _, _), n in zip(flights, rises, strict=True) if n]
    off = [h - ground(*p) for (a, b, h0, h1) in flights for p, h in ((a, h0), (b, h1))]
    print(f"{name}: {len(flights)} tramos, {sum(map(abs, rises))} escalones de {rise:.3f} m, de {rest[0]:.1f} a {now:.1f} m (el relieve, {rest[-1]:.1f}); huella {min(tread):.2f} a {max(tread):.2f}; del relieve se aparta {min(off):.2f} a {max(off):.2f}")


for name, spec in STAIRS.items():
    plan(name, spec)
