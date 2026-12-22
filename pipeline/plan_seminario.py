#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["shapely>=2"]
# ///
"""Plano del Parque Seminario: config/grounds/zones/seminario.json y config/grounds/structures/seminario.json.

    uv run pipeline/plan_seminario.py && uv run pipeline/plant_grounds.py seminario

El borde, la pileta, el monumento a Bolívar, el de los jabalíes y los dos caminos que hay en OpenStreetMap
(vías 30575184, 672462962, 672463963 y 672463964; nodos 6290005285 y 6418451285) van donde están. Los demás
caminos salen de lo que deja ver la imagen de satélite entre las copas; ver centro/SIN-CONFIRMAR.md.
Se dibuja en el marco de la Catedral (x hacia adentro de su nave, z a la derecha de quien entra), que es el
de las calles, y sale en metros del mundo.
"""
import json
import math
from pathlib import Path

from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union

ROOT = Path(__file__).resolve().parent.parent
ORIGIN = (-1244.75, 2169.4)
X = (-0.9752246, -0.2212171)
Z = (0.2212171, -0.9752246)
EDGE = [(-14.2, 42.4), (-14.8, 5.1), (-15.3, -33.2), (-57.2, -32.4), (-96.4, -31.6), (-95.8, 7.5), (-95.2, 43.8), (-54.0, 43.2)]
CENTER = (-53.4, 7.4)
BAND = (-75.5, 6.5)
BOARS = (-82.5, -16.8)
POND = [(-29.2, -11.7), (-30.8, -17.4), (-34.8, -18.8), (-36.6, -14.4), (-36.7, -10.2), (-34.8, -6.2), (-32.0, -6.4)]
WALKWAY = 4.6
RIM = {"width": 0.22, "height": 0.2, "surface": "curbStone"}

world = lambda p: [round(ORIGIN[0] + p[0] * X[0] + p[1] * Z[0], 2), round(ORIGIN[1] + p[0] * X[1] + p[1] * Z[1], 2)]


def height(lift: float) -> dict:
    """El relieve ahí es un plano que baja hacia el río: 2,91 m en Chimborazo y 2,72 m en Chile."""
    return {"from": [-1240, 2170], "to": [-1140, 2170], "h0": round(2.91 + lift, 3), "h1": round(2.72 + lift, 3)}


edge = Polygon(EDGE)
lawn = edge.buffer(-WALKWAY, join_style="mitre")
x0, z0, x1, z1 = lawn.bounds
road = lambda line, width: LineString(line).buffer(width / 2, cap_style="flat", quad_segs=6)
circle = lambda c, r: Point(c).buffer(r, quad_segs=8)
pond = Polygon(POND)
island = circle(CENTER, 6.2)
paths = unary_union([
    # Los dos ejes: de la Catedral a la calle Chile y de Clemente Ballén a 10 de Agosto.
    road([(x1 + 1, 4.6), (CENTER[0], CENTER[1])], 6.0),
    road([CENTER, BAND, (x0 - 1, 7.4)], 5.0),
    road([(-55.0, z1 + 1), CENTER], 4.2),
    road([CENTER, (-56.6, z0 - 1)], 4.2),
    # Las esquinas.
    road([(x1 + 1, z1 + 1), (-38, 24), CENTER], 3.0),
    road([(x1 + 1, z0 - 1), (-25, -21), (-42, -3), CENTER], 3.0),
    road([(x0 - 1, z0 - 1), BOARS, (-68, -4), CENTER], 3.0),
    road([(x0 - 1, z1 + 1), (-76, 25), (-62, 14)], 3.0),
    circle(CENTER, 11.5),
    circle(BAND, 9.2),
    circle(BOARS, 5.2),
    pond.buffer(2.0, join_style="round", quad_segs=4),
])
beds = [p.simplify(0.05) for p in lawn.difference(paths.buffer(0.6, quad_segs=4).buffer(-0.6, quad_segs=4)).geoms if p.area > 12]
beds.sort(key=lambda p: (round(p.centroid.y), p.centroid.x))

ring = lambda poly: [world(p) for p in list(poly.exterior.coords)[:-1]]
levels = []
for k, bed in enumerate(beds):
    levels.append({"id": f"jardin-{k + 1}", "kind": "garden", "polygon": ring(bed), "height": height(0.2), "surface": "grass", "rim": RIM, "wall": "curbStone"})
levels.append({"id": "isla-bolivar", "kind": "garden", "polygon": ring(island), "height": height(0.24), "surface": "grass", "rim": RIM, "wall": "curbStone"})
levels.append({"id": "pileta", "kind": "water", "polygon": ring(pond), "height": 2.45, "water": 3.02, "surface": "pondBed", "rim": {"width": 0.45, "height": 0.42, "surface": "curbStone"}, "wall": "curbStone"})
floor = edge.difference(unary_union([*beds, island, pond]))
walk = floor.difference(lawn)
inner = floor.intersection(lawn)
for name, shape, surface in (("vereda", walk, "greyLined"), ("camino", inner, "laja")):
    parts = [p for p in getattr(shape, "geoms", [shape]) if p.area > 0.5]
    for k, p in enumerate(parts):
        level = {"id": f"{name}-{k + 1}", "kind": "platform", "polygon": ring(p), "height": height(0.15), "surface": surface, "wall": "curbStone"}
        if p.interiors:
            level["holes"] = [[world(q) for q in list(h.coords)[:-1]] for h in p.interiors]
        levels.append(level)

# Reja del perímetro, abierta en las ocho entradas.
fence = LineString(lawn.buffer(-0.15, join_style="mitre").exterior.coords).difference(paths.buffer(0.15))
rails = [{"id": f"reja-{k + 1}", "type": "black-fence", "height": 1.1, "line": [[p[0], round(2.91 + 0.2 - (p[0] + 1240) * 0.0019, 2), p[1]] for p in map(world, line.coords)]} for k, line in enumerate(g for g in fence.geoms if g.length > 1.2)]
rows = lambda items: "[\n" + ",\n".join("    " + json.dumps(i) for i in items) + "\n  ]"
(ROOT / "config/grounds/zones/seminario.json").write_text(f'{{\n  "heading": {round(math.atan2(X[1], X[0]), 4)},\n  "levels": {rows(levels)},\n  "bridges": [],\n  "rails": {rows(rails)}\n}}\n')

# Faroles y bancas: a los lados de los ejes y alrededor de las plazas, siempre en el camino.
solid = unary_union([*beds, island, pond]).buffer(0.3)
taken: list[tuple[float, float]] = []
spots = []


def spot(what: str, p: tuple[float, float], look: tuple[float, float], gap: float) -> None:
    if solid.intersects(Point(p)) or not lawn.buffer(-1).contains(Point(p)) or any(math.dist(p, q) < gap for q in taken):
        return
    taken.append(p)
    a, b = world(p), world((p[0] + look[0], p[1] + look[1]))
    spots.append({"what": what, "at": a, "turn": round(math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])))})


for c, r, lamps, benches in ((CENTER, 10.9, 8, 8), (BAND, 8.6, 6, 6)):
    for k in range(lamps):
        a = (k + 0.5) / lamps * math.tau
        spot("seminario", (c[0] + math.cos(a) * r, c[1] + math.sin(a) * r), (-math.cos(a), -math.sin(a)), 1.5)
    for k in range(benches * 3):
        a = (k + 0.25) / (benches * 3) * math.tau
        spot("greenBench", (c[0] + math.cos(a) * (r + 0.1), c[1] + math.sin(a) * (r + 0.1)), (-math.cos(a), -math.sin(a)), 2.2)
for line, half in (([(-20, 4.6), (-42, 6.2)], 2.6), ([(-55, 38), (-54.2, 19)], 1.8), ([(-54.6, -4.5), (-56.4, -26)], 1.8), ([(-85.5, 7.2), (-91, 7.4)], 2.1)):
    (ax, az), (bx, bz) = line
    long = math.dist(*line)
    ux, uz = (bx - ax) / long, (bz - az) / long
    for k in range(int(long // 3.2) + 1):
        for side in (-1, 1):
            p = (ax + ux * k * 3.2 - uz * side * half, az + uz * k * 3.2 + ux * side * half)
            spot("seminario" if (k + (side > 0) * 2) % 4 == 0 else "greenBench", p, (uz * side, -ux * side), 2.6)
for p in ((-45, 14.5), (-66, 1), (-40, 1.8), (-58, 34)):
    spot("bin", p, (1, 0), 1.2)
(ROOT / "config/grounds/structures/seminario.json").write_text(f'{{\n  "bridges": {{}},\n  "rails": [],\n  "openings": [],\n  "roofs": [],\n  "runs": [],\n  "spots": {rows(spots)}\n}}\n')
print(len(beds), "jardines", round(sum(b.area for b in beds)), "m² de", round(edge.area), "|", len(rails), "tramos de reja |", len(spots), "piezas")
