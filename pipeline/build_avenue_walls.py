#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["numpy>=2", "scipy>=1.13", "rasterio>=1.4", "pyproj>=3.6", "shapely>=2.0", "pillow>=10", "pyarrow>=16", "overturemaps>=0.14"]
# ///
"""Muros, árboles y parterre de la avenida Samborondón: config/avenues/samborondon.json.

    uv run pipeline/build_avenue_walls.py [osm.json.gz]

De OpenStreetMap salen las líneas de muro (sin nombres: aquí solo queda su trazo); las reglas están en
pipeline/plans/planting/avenida-samborondon.json. Un muro que pisa la calzada o la vereda se corre hacia adentro; donde lo
cruza una calle, un sendero o una puerta queda abierto, y donde hay un edificio no se arma. La fila de árboles va por
dentro. Cómo se ven está en config/game.json → avenueWalls.
"""
import gzip
import json
import math
import random
import sys
from pathlib import Path

import numpy as np
import shapely
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import linemerge, unary_union

from world.base import build_frame

ROOT = Path(__file__).resolve().parent.parent
cfg = json.loads((ROOT / "config/region.json").read_text())
rules = json.loads((ROOT / "pipeline/plans/planting/avenida-samborondon.json").read_text())
frame = build_frame(cfg)
out = ROOT / cfg["outputDir"]
manifest = json.loads((out / "manifest.json").read_text())
cache = Path(sys.argv[1]) if len(sys.argv) > 1 else sorted((ROOT / cfg["cacheDir"]).glob("osm-avenue-samborondon-*.json.gz"))[-1]
osm = json.loads(gzip.decompress(cache.read_bytes()))["elements"]


def line(way: dict) -> np.ndarray:
    points = way["geometry"]
    return np.column_stack(frame.lonlat_to_local([p["lon"] for p in points], [p["lat"] for p in points]))


tag = lambda e, k: e.get("tags", {}).get(k)
_, zs = frame.lonlat_to_local([-79.864, -79.864], [rules["from"], rules["to"]])
south, north = float(zs[0]), float(zs[1])
avenue = unary_union([LineString(line(w)) for w in osm if tag(w, "highway") == "trunk" and "Samborond" in (tag(w, "name") or "")])
minx, _, maxx, _ = avenue.buffer(rules["avenue"]).intersection(box(-1e5, north, 1e5, south)).bounds
stretch = avenue.buffer(rules["avenue"]).intersection(box(minx, north, maxx, south))
zone = stretch.buffer(60)

# Lo que no se pisa: calzadas y veredas como se dibujan, estacionamientos, senderos y edificios.
roads, houses, lanes, links = [], [], [], []
i0, j0 = frame.chunk_of(zone.bounds[0], zone.bounds[1])
i1, j1 = frame.chunk_of(zone.bounds[2], zone.bounds[3])
for i in range(i0, i1 + 1):
    for j in range(j0, j1 + 1):
        file = out / f"roads/{i}_{j}.json"
        if file.exists():
            data = json.loads(file.read_text())
            for row in data["r"]:
                axis = LineString(np.array(row[8], dtype=float).reshape(-1, 2))
                if row[0] == 9:
                    lanes.append((axis, row[1], row[3]))
                else:
                    links.append(axis.buffer(row[1] + 1.2))
                park = [*row[12:14], 0, 0][:2]
                for side, walk, bay in ((-1, row[2], park[0]), (1, row[3], park[1])):
                    # z crece al sur: la izquierda de la vía es la derecha de shapely.
                    roads.append(axis.buffer(side * (row[1] + walk + bay + rules["road"]), single_sided=True))
                roads.append(axis.buffer(row[1] + rules["road"]))
            roads += [Polygon(np.array(a[1]).reshape(-1, 2)).buffer(rules["road"]) for a in data["a"]]
        file = out / f"buildings/{i}_{j}.json"
        if file.exists():
            houses += [Polygon(np.array(b[3]).reshape(-1, 2)).buffer(0) for b in json.loads(file.read_text())["b"]]
walks = manifest["walks"]
raw = (out / walks["url"]).read_bytes()
edges, count = walks["edges"], walks["points"]
starts = np.frombuffer(raw, "<u4", edges + 1, 8 * edges)
points = np.frombuffer(raw, "<i2", count * 2, 4 * (3 * edges + 1)).reshape(-1, 2) * walks["unit"]
column = lambda k: np.frombuffer(raw, "u1", edges, 4 * (3 * edges + 1) + 4 * count + k * edges)
paths = set(cfg["walks"]["paths"])
kinds, halves = column(9), column(0) * walks["widthUnit"]
footpaths = [
    LineString(points[starts[e] : starts[e + 1]]).buffer(max(rules["path"], float(halves[e]) + 0.4))
    for e in range(edges)
    if walks["classes"][kinds[e]] in paths and starts[e + 1] - starts[e] > 1
]
road = unary_union([r for r in roads if r.intersects(zone)])
footpath = unary_union([p for p in footpaths if p.intersects(zone)] or [Point(0, 0).buffer(0.01)])
house = unary_union([h for h in houses if h.intersects(zone)])
gates = [Point(*np.array(frame.lonlat_to_local(e["lon"], e["lat"]), dtype=float)) for e in osm if e["type"] == "node"]
gates = unary_union([g.buffer(rules["gate"]) for g in gates if g.intersects(zone)])


def heading(a, b) -> float:
    return math.atan2(b[1] - a[1], b[0] - a[0])


def straight(piece: LineString) -> list[LineString]:
    """Partida donde vuelve sobre sus pasos: el resto de la esquina de una calle."""
    c = list(piece.coords)
    cuts = [0, *(k for k in range(1, len(c) - 1) if math.cos(heading(c[k - 1], c[k]) - heading(c[k], c[k + 1])) < -0.8), len(c) - 1]
    return [LineString(c[a : b + 1]) for a, b in zip(cuts, cuts[1:])]


def follows(piece: LineString, ring: LineString) -> bool:
    """¿Va por el muro de OSM (corrido), y no por el borde de una calle que lo atraviesa?"""
    a, b = piece.coords[0], piece.coords[-1]
    m = piece.interpolate(0.5, normalized=True)
    if m.distance(ring) > rules["push"]:
        return False
    s = ring.project(m)
    c, d = ring.interpolate(max(0, s - 1)), ring.interpolate(min(ring.length, s + 1))
    turn = abs((heading(a, b) - heading((c.x, c.y), (d.x, d.y)) + math.pi / 2) % math.pi - math.pi / 2)
    return math.degrees(turn) < rules["turn"]


runs, stats, plot_number = [], {"osm": 0.0, "pushed": 0.0}, -1
solid = unary_union([road, footpath])
for way in osm:
    if way["type"] != "way" or tag(way, "barrier") != "wall":
        continue
    pts = line(way)
    plot = Polygon(pts).buffer(0)
    ring = LineString(pts)
    if not ring.intersects(stretch):
        continue
    plot_number += 1
    stats["osm"] += ring.intersection(stretch).length
    inside = plot.difference(solid)
    for part in getattr(inside, "geoms", [inside]):
        if part.is_empty or part.area < 200:
            continue
        edge = part.exterior.segmentize(2.0).coords
        kept = [LineString([a, b]) for a, b in zip(edge, edge[1:]) if a != b]
        kept = [s for s in kept if follows(s, ring)]
        if not kept:
            continue
        shape = unary_union(kept).difference(unary_union([house.buffer(rules["building"]), gates])).intersection(stretch)
        merged = linemerge(shape) if shape.geom_type == "MultiLineString" else shape
        for piece in getattr(merged, "geoms", [merged]):
            if piece.geom_type != "LineString" or piece.length < rules["shortest"]:
                continue
            for piece in straight(piece.simplify(rules["corner"])):
                stats["pushed"] += sum(1 for k in np.arange(0, piece.length, 1) if piece.interpolate(k).distance(ring) > 0.3)
                runs.append((piece, part, plot_number))

# Dos conjuntos vecinos comparten muro: del que va pegado a otro ya puesto queda solo lo que falta.
runs.sort(key=lambda r: -r[0].length)
walls: list[tuple[LineString, Polygon, int]] = []
for piece, plot, number in runs:
    near = unary_union([w.buffer(rules["join"]) for w, *_ in walls] or [Polygon()])
    rest = piece.difference(near)
    walls += [(p, plot, number) for p in getattr(rest, "geoms", [rest]) if p.geom_type == "LineString" and p.length >= rules["shortest"]]
# Un muro corrido queda justo en el borde del margen: solo pasarse de él es un error.
within = solid.buffer(-0.2)
over = [(round(w.intersection(within).length, 1), w.centroid.coords[0]) for w, *_ in walls if w.intersection(within).length > 0]
if over:
    print("Muros sobre una calle:", over)

seed = random.Random("avenida samborondon")
T = rules["trees"]
built = unary_union([w for w, *_ in walls])
trees: list[tuple[float, float, float, float]] = []
grown: dict[tuple[int, int], list[tuple[float, float]]] = {}
info = manifest["trees"]
known = []
for i in range(i0, i1 + 1):
    for j in range(j0, j1 + 1):
        file = out / info["url"].format(i=i, j=j)
        if file.exists():
            known.append(np.frombuffer(file.read_bytes(), "<f4").reshape(-1, info["stride"])[:, [0, 2]])
known = np.concatenate(known)
free = unary_union([solid.buffer(0.6), house.buffer(T["house"]), gates, built.buffer(1.2)])
shapely.prepare(free)
for wall, plot, _ in walls:
    s = T["every"] * seed.uniform(0.3, 0.7)
    while s < wall.length:
        a, b = wall.interpolate(max(0, s - 0.5)), wall.interpolate(min(wall.length, s + 0.5))
        t = heading((a.x, a.y), (b.x, b.y))
        d = T["inside"] + seed.uniform(0, 1.2)
        for side in (1, -1):
            x, z = (a.x + b.x) / 2 - math.sin(t) * d * side, (a.y + b.y) / 2 + math.cos(t) * d * side
            if not plot.contains(Point(x, z)):
                continue
            far = np.hypot(known[:, 0] - x, known[:, 1] - z).min() > T["clear"] and all(math.hypot(x - u[0], z - u[1]) > T["clear"] for u in trees)
            if far and not free.contains(Point(x, z)):
                height = seed.uniform(*T["height"])
                trees.append((round(x, 1), round(z, 1), round(height, 1), round(min(max(height * seed.uniform(0.3, 0.38), T["radius"][0]), T["radius"][1]), 1)))
            break
        s += T["every"] + seed.uniform(-T["sway"], T["sway"])

# El medio de la avenida cada 25 m, con lo que ocupa a cada lado, y las hileras del parterre.
M = rules["median"]
middle: list[tuple[float, float, float]] = []
for z in np.arange(south - 270, north - 1, -25):
    cut = LineString([(minx - 60, z), (maxx + 60, z)])
    hits = []
    for axis, half, walk in lanes:
        p = axis.intersection(cut)
        if p.geom_type == "Point" and axis.intersects(stretch):
            hits.append((p.x, half, walk, axis.coords[-1][1] < axis.coords[0][1]))
    up, down = [h for h in hits if h[3]], [h for h in hits if not h[3]]
    if not up or not down:
        continue
    east, west = max(up), min(down)
    inner = (west[0] + west[1] + east[0] - east[1]) / 2
    middle.append((round(inner, 2), float(z), round(max(east[0] + east[1] + east[2] - inner, inner - west[0] + west[1] + west[2]) + rules["verge"], 1)))
# Los retornos y las calles que lo cruzan, y los pasos elevados.
turns = unary_union([*(k for k in links if k.intersects(stretch)), footpath.buffer(1.5)])
shapely.prepare(turns)
planted = 0
for start, end, off, every in M["rows"]:
    z = south - start * 1000 - every * seed.random()
    while z > south - end * 1000:
        x, y = float(np.interp(-z, [-m[1] for m in middle], [m[0] for m in middle])) + off + seed.uniform(-0.25, 0.25), z
        far = np.hypot(known[:, 0] - x, known[:, 1] - y).min() > M["clear"] and all(math.hypot(x - u[0], y - u[1]) > M["clear"] for u in trees)
        if far and not turns.contains(Point(x, y)):
            height = seed.uniform(*M["height"])
            trees.append((round(x, 1), round(y, 1), round(height, 1), round(min(max(height * seed.uniform(0.3, 0.38), M["radius"][0]), M["radius"][1]), 1)))
            planted += 1
        z -= every + seed.uniform(-M["sway"], M["sway"])

# Por tramos del mundo: cada uno es una sola malla.
tiles: dict[tuple[int, int], dict] = {}
tile = lambda i, j: tiles.setdefault((i, j), {"i": i, "j": j, "walls": [], "trees": []})
total = 0.0
for wall, _, number in walls:
    a, _, b, _ = wall.bounds
    for i in range(frame.nx):
        for j in range(j0, j1 + 1):
            x, z = frame.chunk_origin(i, j)
            if x > b or x + frame.chunk < a:
                continue
            part = wall.intersection(box(x, z, x + frame.chunk, z + frame.chunk))
            for p in getattr(part, "geoms", [part]):
                if p.geom_type == "LineString" and p.length > 0.05:
                    tile(i, j)["walls"].append([number, *(round(v, 2) for c in p.coords for v in c)])
                    total += p.length
for x, z, h, r in trees:
    tile(*frame.chunk_of(x, z))["trees"] += [x, z, h, r]
rows = [json.dumps(tiles[k], separators=(",", ":")) for k in sorted(tiles)]
head = json.dumps({"source": rules["source"]}, ensure_ascii=False)[1:-1]
(ROOT / "config/avenues/samborondon.json").write_text("{\n  " + head  + ',\n  "axis": ' + json.dumps([list(m) for m in middle], separators=(",", ":")) + ',\n  "tiles": [\n    ' + ",\n    ".join(rows) + "\n  ]\n}\n")
print(f"{len(walls)} muros, {total:.0f} m (OSM {stats['osm']:.0f} m, corridos {stats['pushed']:.0f} m), {len(trees)} árboles ({planted} en el parterre), {len(tiles)} tramos")
