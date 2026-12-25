# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.1", "shapely==2.1.2"]
# ///
"""Las calles peatonales de la Bahía: config/grounds/zones/la-bahia.json y config/grounds/structures/la-bahia.json.

En cada una, un pasillo entre dos filas de puestos de techo rojo, con toldos de lona a dos aguas encima. El ancho de
pared a pared sale de `buildings.alleys.open` (config/region.json), medido en la foto aérea, igual que el largo, el
ancho y el número de toldos y lo rojo de los techos. Las formas y los altos, de fotos de Mapillary (kaart_2, 12 y 13 abr
2023, CC BY-SA 4.0: 1168144630629212, 1526661507864024, 1331286954087441 y 1437605700310736; kaartcam, jun 2016:
583292229740721 y 199831895291303). Cuántos puestos hay, qué vende cada uno y dónde cuelgan los tubos de luz,
supuesto: ni letreros ni marcas.

  uv run pipeline/plans/plan_bahia.py [public/world]
"""

from __future__ import annotations

import gzip
import json
import math
import sys
from pathlib import Path

import numpy as np
import shapely

ROOT = Path(__file__).resolve().parents[2]
WORLD = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "public/world"
NAME = "La Bahía: "
# Por dónde camina la gente (el eje de OSM, en el marco del mundo): ahí va el pasillo. Y si lleva toldos y las dos filas.
AISLES = {
    "Manabí, hasta Chile": [(-1390.0, 2826.9), (-1317.5, 2856.1)],
    "Manabí, de Chile a Eloy Alfaro": [(-1305.1, 2860.8), (-1232.7, 2885.0)],
    "Huancavilca, hasta Chile": [(-1410.2, 2898.6), (-1336.3, 2922.1)],
    "Huancavilca, de Chile a Eloy Alfaro": [(-1323.2, 2926.2), (-1256.1, 2948.0), (-1245.0, 2951.6)],
    "Huayna Cápac": [(-1226.3, 2796.9), (-1260.5, 2863.9)],
}
# Hasta dónde llegan los toldos y los puestos (m desde el comienzo), donde la foto aérea no los muestra en toda la calle.
UNTIL = {"Manabí, de Chile a Eloy Alfaro": 48.0}
# La plaza de ladrillo al norte y al oeste del Palacio de Cristal: su contorno en la foto aérea, y los «edificios»
# de los datos que no lo son (un punto dentro de cada uno): tres son ese mismo piso y el cuarto, una sombra.
PLAZA = [
    [(-1197.5, 2895.0), (-1188.0, 2894.5), (-1176.0, 2902.0), (-1160.0, 2909.0), (-1141.0, 2914.5), (-1139.0, 2921.0), (-1150.0, 2925.0), (-1163.0, 2922.0), (-1200.0, 2908.0)],
    [(-1131.0, 2875.0), (-1121.5, 2878.5), (-1131.0, 2899.0), (-1138.0, 2913.5), (-1146.0, 2911.5), (-1146.0, 2901.5), (-1139.0, 2900.0)],
]
BRICK = {"26_31": [(-1134, 2894), (-1178, 2906), (-1159, 2930), (-1200, 2890)]}
AISLE = 3.2  # entre los techos de las dos filas
STALL = {"depth": 3.2, "row": 12.0, "height": 2.9}
CANOPY = {"length": 12.0, "width": 7.0, "gap": 0.3, "height": 4.1}
TUBES = 2  # tubos de luz colgados bajo cada toldo: uno cada dos puestos
SLICE = 10.0  # cada cuánto sigue el piso al relieve
RAISE = json.loads((ROOT / "config/pavement.json").read_text())["raise"]["height"]

manifest = json.loads((WORLD / "manifest.json").read_text())
region = json.loads((ROOT / "config/region.json").read_text())
info = manifest["heightmap"]
delta = np.frombuffer(gzip.decompress((WORLD / "heightmap.bin").read_bytes()), dtype="<u2").reshape(info["height"], info["width"])
grid = np.cumsum(delta, axis=1, dtype=np.uint32).astype(np.uint16) * info["scale"] + info["offset"]


def local(lat: float, lon: float) -> tuple[float, float]:
    """UTM 17 sur (WGS84) y al marco del mundo, con la serie de Krüger (como plan_santa_ana.py)."""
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
    return 500000 + 0.9996 * big * east - origin["easting"], origin["northing"] - (10000000 + 0.9996 * big * north)


def ground(x: float, z: float) -> float:
    """El relieve como se dibuja: dos triángulos por celda (world/heightmap.ts → relief)."""
    c, r = (x - info["xmin"]) / info["spacing"], (z - info["zmin"]) / info["spacing"]
    i, j = math.floor(c), math.floor(r)
    u, v = c - i, r - j
    h = lambda dc, dr: float(grid[j + dr, i + dc])
    if u + v <= 1:
        return h(0, 0) + (h(1, 0) - h(0, 0)) * u + (h(0, 1) - h(0, 0)) * v
    return h(1, 1) + (h(0, 1) - h(1, 1)) * (1 - u) + (h(1, 0) - h(1, 1)) * (1 - v)


opened: dict[str, list] = {}
for path in region["buildings"]["alleys"]["open"]["paths"]:
    if path["name"].startswith(NAME):
        name = path["name"][len(NAME) :].replace("primera mitad", "hasta Chile")
        line = shapely.LineString([local(*p) for p in path["line"]])
        opened.setdefault(name, []).append(line.buffer(path["wide"] / 2, cap_style="flat", join_style="mitre"))

# Las calzadas con su vereda, que no son de la zona, y las casas que quedan.
box = shapely.box(-1450, 2750, -1150, 3000)
roads, houses = [], []
tiles = [(i, j) for i in (25, 26) for j in (30, 31)]
for i, j in tiles:
    for r in json.loads((WORLD / f"roads/{i}_{j}.json").read_text())["r"]:
        if r[0] >= 3:
            line = shapely.LineString(np.reshape(r[8], (-1, 2)))
            if line.intersects(box):
                roads.append(line.buffer(r[1] + max(r[12:14]) + 0.1))
    for b in json.loads((WORLD / f"buildings/{i}_{j}.json").read_text())["b"]:
        houses.append(shapely.Polygon(np.reshape(b[3], (-1, 2))).buffer(0))
roads = shapely.union_all(roads)

levels, roofs, tubes = [], [], []
taken: list = []
round2 = lambda p: [round(float(p[0]), 2), round(float(p[1]), 2)]
largest = lambda g: max(getattr(g, "geoms", [g]), key=lambda q: q.area)
slug = {"Manabí, hasta Chile": "manabi-oeste", "Manabí, de Chile a Eloy Alfaro": "manabi-este", "Huancavilca, hasta Chile": "huancavilca-oeste", "Huancavilca, de Chile a Eloy Alfaro": "huancavilca-este", "Huayna Cápac": "huayna-capac"}
for name, aisle in AISLES.items():
    street = shapely.union_all(opened[name]).difference(roads)
    for other in taken:
        street = street.difference(other)
    street = largest(street.buffer(-0.12, join_style="mitre")).simplify(0.05)
    taken.append(street.buffer(0.02, join_style="mitre"))
    lane = shapely.LineString(aisle)
    lane = max(getattr(lane.intersection(street), "geoms", [lane.intersection(street)]), key=lambda g: g.length)
    a, b = np.array(lane.coords[0]), np.array(lane.coords[-1])
    u = (b - a) / np.hypot(*(b - a))
    n = np.array([-u[1], u[0]])
    at = lambda s, t: a + u * s + n * t
    # El piso: franjas de `SLICE` m a lo ancho, con la altura del relieve en cada vértice.
    ss = [float((np.array(p) - a) @ u) for p in street.exterior.coords]
    cuts = np.linspace(min(ss) - 0.1, max(ss) + 0.1, max(2, round((max(ss) - min(ss)) / SLICE) + 1))
    for k, (s0, s1) in enumerate(zip(cuts[:-1], cuts[1:], strict=True)):
        band = shapely.Polygon([at(s0, -40), at(s1, -40), at(s1, 40), at(s0, 40)])
        for q, piece in enumerate(getattr(street.intersection(band), "geoms", [street.intersection(band)])):
            if piece.geom_type != "Polygon" or piece.area < 0.5:
                continue
            ring = [round2(p) for p in shapely.remove_repeated_points(piece, 0.05).exterior.coords[:-1]]
            levels.append({"id": f"{slug[name]}-{k + 1}{'b' * q}", "kind": "platform", "polygon": ring, "height": [[round(ground(*p) + RAISE, 3) for p in ring]], "surface": "slatePavers", "wall": "concreteWall"})
    narrow = street.area / lane.length < 9
    solid = shapely.STRtree(houses)
    clear = lambda p: street.buffer(0.1).contains(p) and not any(houses[i].intersection(p).area > 0.3 for i in solid.query(p))
    length = min(lane.length, UNTIL.get(name, math.inf))
    count = 0

    def put(kind: str, style: str, s0: float, s1: float, t0: float, t1: float, height: float) -> bool:
        """Un techo entre `s0` y `s1` del pasillo; el lado `t1` queda hacia el pasillo (el alto, en un techo a un agua)."""
        # El juego orienta el techo por su lado más largo: el de afuera va 4 cm más largo.
        e = 0.02
        ring = [at(s0 - e, t0), at(s1 + e, t0), at(s1, t1), at(s0, t1)] if t1 > t0 else [at(s1 + e, t0), at(s0 - e, t0), at(s0, t1), at(s1, t1)]
        if kind == "puestos" and not clear(shapely.Polygon(ring)):
            return False
        x, z = at((s0 + s1) / 2, (t0 + t1) / 2)
        roofs.append({"id": f"{slug[name]}-{kind}-{len(roofs)}", "style": style, "polygon": [round2(p) for p in ring], "base": round(ground(x, z) + RAISE, 2), "height": height, "candidate": kind == "puestos"})
        return True

    # Los puestos: filas de hasta `row` m; donde no cabe entera, la que quepa (de a un puesto).
    for side in (-1, 1):
        if narrow and side > 0:
            continue
        near, far = side * (0.9 if narrow else AISLE / 2), side * ((0.9 if narrow else AISLE / 2) + (2.6 if narrow else STALL["depth"]))
        s = 1.0
        while s < length - 3:
            for run in (STALL["row"], 9.0, 6.0, 3.3):
                if s + run <= length - 0.5 and put("puestos", "marketStalls", s, s + run, far, near, STALL["height"]):
                    count += round(run / 3)
                    s += run + 0.15
                    break
            else:
                s += 1.0
    # Los toldos, sobre el pasillo.
    wide = 4.6 if narrow else CANOPY["width"]
    n_canopies = int((length + CANOPY["gap"]) // (CANOPY["length"] + CANOPY["gap"]))
    start = (length - n_canopies * (CANOPY["length"] + CANOPY["gap"]) + CANOPY["gap"]) / 2
    for k in range(n_canopies):
        s = start + k * (CANOPY["length"] + CANOPY["gap"])
        put("toldo", "marketCanopy", s, s + CANOPY["length"], -wide / 2, wide / 2, CANOPY["height"])
    # La luz de noche: una fila de tubos por el centro del pasillo, a lo largo.
    tubes.append({"what": "marketTube", "line": [round2(at(start, 0)), round2(at(length - start, 0))], "every": round((length - 2 * start) / (n_canopies * TUBES), 3), "turn": 90})
    print(f"{name}: {length:.0f} m, {street.area:.0f} m² de piso, {n_canopies} toldos, {count} puestos")

# La plaza: a la altura de la del Malecón donde se tocan, y del relieve en el resto.
malecon = [level for level in json.loads((ROOT / "config/grounds/zones/malecon.json").read_text())["levels"] if level["id"] in ("olmedo-plaza", "palacio-plaza")]
beside = shapely.union_all([shapely.Polygon(level["polygon"]).buffer(0) for level in malecon])
clear_rings = []
for tile, points in BRICK.items():
    for b in json.loads((WORLD / f"buildings/{tile}.json").read_text())["b"]:
        p = shapely.Polygon(np.reshape(b[3], (-1, 2))).buffer(0)
        if any(p.contains(shapely.Point(q)) for q in points):
            x0, z0, x1, z1 = p.bounds
            cx, cz = (x0 + x1) / 2, (z0 + z1) / 2
            clear_rings.append([round2(q) for q in ((cx - 1, cz - 1), (cx + 1, cz - 1), (cx + 1, cz + 1), (cx - 1, cz + 1))])
            houses = [h for h in houses if not h.equals(p)]
near_houses = shapely.union_all([h for h in houses if h.distance(shapely.Point(-1160, 2905)) < 70])
for k, outline in enumerate(PLAZA):
    ground_left = shapely.Polygon(outline).difference(roads).difference(beside).difference(near_houses.buffer(0.1))
    for q, piece in enumerate(getattr(ground_left, "geoms", [ground_left])):
        piece = piece.buffer(-0.05, join_style="mitre").buffer(0.05, join_style="mitre")
        if piece.geom_type != "Polygon" or piece.area < 6:
            continue
        ring = [round2(p) for p in shapely.remove_repeated_points(piece.simplify(0.05), 0.1).exterior.coords[:-1]]
        height = [malecon[0]["height"] if beside.distance(shapely.Point(p)) < 0.6 else round(ground(*p) + RAISE, 3) for p in ring]
        levels.append({"id": f"ladrillo-{k + 1}{'b' * q}", "kind": "platform", "polygon": ring, "height": [height], "surface": "terracottaStripes", "wall": "concreteWall"})
        print(f"plaza {k + 1}: {piece.area:.0f} m², alturas {min(height)} a {max(height)}")

write = lambda kind, body: (ROOT / f"config/grounds/{kind}/la-bahia.json").write_text(body)
rows = lambda items: ",\n".join("    " + json.dumps(item, ensure_ascii=False) for item in items)
heading = math.atan2(23.5, 73.9)
write("zones", f'{{\n  "heading": {heading:.4f},\n  "inland": true,\n  "flush": true,\n  "levels": [\n{rows(levels)}\n  ],\n  "clear": {json.dumps(clear_rings)},\n  "bridges": [],\n  "rails": []\n}}\n')
note = "La Bahía, calles peatonales: lo escribe pipeline/plans/plan_bahia.py. Toldos, puestos y altos: fotos de Mapillary (kaart_2, 2023-04, y kaartcam, 2016-06, CC BY-SA 4.0) y foto aérea. Cuántos puestos hay, qué venden y dónde van los tubos de luz, supuesto."
write("structures", f'{{\n  "note": {json.dumps(note, ensure_ascii=False)},\n  "bridges": {{}},\n  "rails": [],\n  "openings": [],\n  "roofs": [\n{rows(roofs)}\n  ],\n  "runs": [\n{rows(tubes)}\n  ],\n  "spots": []\n}}\n')
print(len(levels), "pisos,", len(roofs), "techos,", TUBES * sum(r["style"] == "marketCanopy" for r in roofs), "tubos de luz")
