#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["numpy>=2", "pyproj>=3.6", "shapely>=2.0"]
# ///
"""Postes de luz del parterre y línea de 69 kV de la avenida Samborondón: config/avenues/samborondon-poles.json.

    uv run pipeline/build_avenue_poles.py [--check]

Las reglas y los postes de OpenStreetMap están en pipeline/planting/avenida-postes.json; el medio de la avenida, sus
muros y sus árboles, en config/avenues/samborondon.json. Un poste que cae en la calzada, la vereda, un muro o una casa
se corre a lo más cerca que queda libre. Cómo se ven está en config/game.json → avenuePoles.
"""
import json
import math
import sys
from pathlib import Path

import numpy as np
import shapely
from pyproj import Transformer
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

ROOT = Path(__file__).resolve().parent.parent
region = json.loads((ROOT / "config/region.json").read_text())
rules = json.loads((ROOT / "pipeline/planting/avenida-postes.json").read_text())
avenue = json.loads((ROOT / "config/avenues/samborondon.json").read_text())
world = ROOT / region["outputDir"]
manifest = json.loads((world / "manifest.json").read_text())
target = ROOT / "config/avenues/samborondon-poles.json"

to_utm = Transformer.from_crs("EPSG:4326", manifest["proj4"], always_xy=True)
axis = np.array(avenue["axis"], dtype=float)
middle = lambda z: float(np.interp(-z, -axis[:, 1], axis[:, 0]))


def local(lat: float, lon: float) -> tuple[float, float]:
    e, n = to_utm.transform(lon, lat)
    return e - manifest["origin"]["easting"], manifest["origin"]["northing"] - n


nodes = [(ident, *local(lat, lon), kind) for ident, lat, lon, kind in rules["nodes"]]
xs, zs = [p[1] for p in nodes] + list(axis[:, 0]), [p[2] for p in nodes] + list(axis[:, 1])
size = manifest["chunks"]["size"]
span = lambda values, low: range(math.floor((min(values) - 60 - low) / size), math.floor((max(values) + 60 - low) / size) + 1)

# Las calzadas del medio (clase 9), las demás vías, y todo lo pavimentado con su vereda.
trunks, links, paved, houses = [], [], [], []
for i in span(xs, manifest["chunks"]["xmin"]):
    for j in span(zs, manifest["chunks"]["zmin"]):
        file = world / f"roads/{i}_{j}.json"
        if file.exists():
            data = json.loads(file.read_text())
            for row in data["r"]:
                line = LineString(np.array(row[8], dtype=float).reshape(-1, 2))
                (trunks if row[0] == 9 else links).append((line, row[1]))
                bays = [*row[12:14], 0, 0][:2]
                paved.append(line.buffer(row[1]))
                for side, walk, bay in ((-1, row[2], bays[0]), (1, row[3], bays[1])):
                    # z crece al sur: la izquierda de la vía es la derecha de shapely.
                    paved.append(line.buffer(side * (row[1] + walk + bay), single_sided=True))
            paved += [Polygon(np.array(a[1]).reshape(-1, 2)) for a in data["a"]]
        file = world / f"buildings/{i}_{j}.json"
        if file.exists():
            houses += [Polygon(np.array(b[3]).reshape(-1, 2)).buffer(0) for b in json.loads(file.read_text())["b"]]
walls = [LineString(np.array(w[1:]).reshape(-1, 2)) for t in avenue["tiles"] for w in t["walls"]]
trees = np.array([t["trees"][k : k + 2] for t in avenue["tiles"] for k in range(0, len(t["trees"]), 4)])
bridges = [json.loads(f.read_text())["replaces"] for f in sorted((ROOT / "config/sites").glob("pasarela-*.json"))]

L = rules["lamps"]
crossed = unary_union([line.buffer(half + L["cross"]) for line, half in links])
shapely.prepare(crossed)


def median(z: float) -> tuple[float, float] | None:
    """El parterre a esa altura: del borde de una calzada al de la otra, sin la franja pintada."""
    cut = LineString([(middle(z) - 40, z), (middle(z) + 40, z)])
    hits = []
    for line, half in trunks:
        p = line.intersection(cut)
        if p.geom_type == "Point":
            hits.append((p.x, half))
    west, east = [h for h in hits if h[0] < middle(z)], [h for h in hits if h[0] >= middle(z)]
    if not west or not east:
        return None
    (a, ha), (b, hb) = max(west), min(east)
    return a + ha + L["strip"], b - hb - L["strip"]


def lamp(z: float) -> tuple[float, float] | None:
    """El sitio de un poste a esa altura, o nada: en el medio del parterre, lejos de cruces, árboles y pasarelas."""
    edges = median(z)
    if not edges or edges[1] - edges[0] < L["narrowest"]:
        return None
    x = (edges[0] + edges[1]) / 2
    if crossed.contains(Point(x, z)) or np.hypot(trees[:, 0] - x, trees[:, 1] - z).min() < L["tree"]:
        return None
    if any(math.hypot(x - bx, z - bz) < 40 and abs(z - bz) < L["bridge"] for bx, bz in bridges):
        return None
    return x, z


lamps = []
for z in np.arange(axis[0][1], axis[-1][1], -L["every"]):
    for shift in sorted(np.arange(-L["shift"], L["shift"] + 0.1, 0.5), key=abs):
        spot = lamp(float(z + shift))
        if spot:
            x, at = spot
            # Los brazos, de lado a lado de la avenida.
            along = math.atan2(-20, middle(at - 10) - middle(at + 10))
            lamps.append([round(x, 2), round(at, 2), round(along + math.pi / 2, 3)])
            break

N = rules["line"]
solid = unary_union([p.buffer(N["road"]) for p in paved] + [w.buffer(N["wall"]) for w in walls] + [h.buffer(N["house"]) for h in houses])
shapely.prepare(solid)
inside = lambda z: axis[-1][1] <= z <= axis[0][1]
raw = []
for (ident, x0, z0, kind), (_, x1, z1, _) in zip(nodes, nodes[1:] + nodes[-1:]):
    raw.append((x0, z0, kind, int(ident in N["lit"]), 0))
    gap = math.hypot(x1 - x0, z1 - z0)
    if gap <= N["widest"]:
        continue
    parts = math.ceil(gap / N["span"])
    for k in range(1, parts):
        t = k / parts
        x, z = x0 + (x1 - x0) * t, z0 + (z1 - z0) * t
        if inside(z0) and inside(z1):
            # Sigue la curva de la avenida: lo que se interpola es la distancia al medio.
            x = middle(z) + (x0 - middle(z0)) * (1 - t) + (x1 - middle(z1)) * t
        raw.append((x, z, "pole", 0, 1))
line, moved, stuck = [], [], []
for k, (x, z, kind, lit, guessed) in enumerate(raw):
    (px, pz), (qx, qz) = raw[max(0, k - 1)][:2], raw[min(len(raw) - 1, k + 1)][:2]
    turn = math.atan2(qz - pz, qx - px) + math.pi / 2
    best = None
    for off in sorted(np.arange(-N["reach"], N["reach"] + 0.01, N["step"]), key=abs):
        spot = Point(x + math.cos(turn) * off, z + math.sin(turn) * off)
        if not solid.contains(spot):
            best = (spot, abs(off))
            break
    if not best:
        stuck.append((round(x, 1), round(z, 1)))
        continue
    if best[1] > 1:
        moved.append((round(x, 1), round(z, 1), round(best[1], 2)))
    line.append([round(best[0].x, 2), round(best[0].y, 2), kind, lit, guessed])

rows = lambda items: "[\n    " + ",\n    ".join(json.dumps(r) for r in items) + "\n  ]"
text = "{\n  " + json.dumps({"source": rules["source"], "estimated": rules["estimated"]}, ensure_ascii=False)[1:-1] + f',\n  "lamps": {rows(lamps)},\n  "line": {rows(line)}\n}}\n'
json.loads(text)
gaps = [math.dist(a[:2], b[:2]) for a, b in zip(line, line[1:])]
print(f"{len(lamps)} postes de luz; línea: {len(line)} postes ({sum(r[4] for r in line)} inferidos), vanos de {min(gaps):.0f} a {max(gaps):.0f} m; corridos más de 1 m: {moved}; sin lugar: {stuck}")
if "--check" in sys.argv:
    if text != target.read_text():
        sys.exit("config/avenues/samborondon-poles.json no es lo que arma este script")
else:
    target.write_text(text)
