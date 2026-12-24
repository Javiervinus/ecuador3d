# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["numpy>=2", "shapely>=2.0"]
# ///
"""Las piletas de las dos rotondas de la entrada a La Puntilla: config/grounds/zones/entrada-puntilla.json.

Los datos las traen como agua, y el relieve de los datos baja toda agua al lecho del río: aquí quedaban dos hoyos de
9 m. Se empareja el relieve a su alrededor (`even`) y cada una va con su agua a ras del césped. Contornos de Overture
(de OpenStreetMap); color y bordes, de la imagen satelital de Esri. Se corre una vez: uv run pipeline/plan_puntilla.py
"""

import gzip
import json
from pathlib import Path

import numpy as np
import shapely

ROOT = Path(__file__).resolve().parents[1]
WORLD = ROOT / "public/world"
# Un punto de cada rotonda, de qué es el fondo de su pileta, y cuánto queda el agua bajo el césped (m).
POOLS = [
    {"id": "poniente", "points": [(700, -2560)], "within": 60, "surface": "poolTiles"},
    {"id": "naciente", "points": [(858, -2540), (905, -2530)], "within": 60, "surface": "poolPaint"},
]
DEPTH, DROP, RIM = 0.6, 0.12, {"width": 0.35, "height": 0.8, "surface": "paleCurb"}
BED = -2  # más abajo de esto un punto del relieve es lecho, no suelo


def terrain() -> tuple[np.ndarray, dict]:
    h = json.loads((WORLD / "manifest.json").read_text())["heightmap"]
    rows = np.frombuffer(gzip.decompress((WORLD / h["url"]).read_bytes()), dtype=np.uint16).reshape(h["height"], h["width"])
    return h["offset"] + (np.cumsum(rows.astype(np.uint32), axis=1) & 0xFFFF) * h["scale"], h


heights, grid = terrain()
step = grid["spacing"]
water = []
for rings in json.loads((WORLD / "water.json").read_text())["polygons"]:
    loops = [np.reshape(r, (-1, 2)) for r in rings]
    if len(loops[0]) >= 4 and np.ptp(loops[0], axis=0).max() < 200:
        water.append(shapely.Polygon(loops[0], loops[1:]))
ring = lambda line: [[round(x, 1), round(z, 1)] for x, z in shapely.get_coordinates(line)[:-1].tolist()]

levels, even = [], []
for pool in POOLS:
    shapes = [min(water, key=lambda s: s.distance(shapely.Point(p))) for p in pool["points"]]
    assert all(s.distance(shapely.Point(p)) < pool["within"] for s, p in zip(shapes, pool["points"])), pool["id"]
    hull = shapely.union_all(shapes).convex_hull
    x0, z0, x1, z1 = hull.buffer(2 * step).bounds
    near = []
    for r in range(int((z0 - grid["zmin"]) // step), int((z1 - grid["zmin"]) // step) + 2):
        for c in range(int((x0 - grid["xmin"]) // step), int((x1 - grid["xmin"]) // step) + 2):
            away = hull.distance(shapely.Point(grid["xmin"] + c * step, grid["zmin"] + r * step))
            if step < away <= 2 * step and heights[r, c] > BED:
                near.append(heights[r, c])
    level = round(float(np.median(near)), 2)
    print(pool["id"], "césped a", level, "m; alrededor va de", round(min(near), 2), "a", round(max(near), 2), "·", [round(s.area) for s in shapes], "m²")
    even.append({"ring": ring(hull.exterior), "height": level, "margin": 2})
    for k, s in enumerate(shapes):
        s = shapely.orient_polygons(s)
        bed = round(level - DROP - DEPTH, 2)
        levels.append(
            {"id": f"pileta-{pool['id']}-{k + 1}", "kind": "water", "polygon": ring(s.exterior)}
            | ({"holes": [ring(i) for i in s.interiors]} if s.interiors else {})
            | {"height": bed, "water": round(level - DROP, 2), "surface": pool["surface"], "rim": RIM, "wall": "paleCurb"}
        )

rows = lambda items: "[\n" + ",\n".join("    " + json.dumps(i) for i in items) + "\n  ]"
(ROOT / "config/grounds/zones/entrada-puntilla.json").write_text(f'{{\n  "heading": 0,\n  "levels": {rows(levels)},\n  "bridges": [],\n  "rails": [],\n  "even": {rows(even)}\n}}\n')
