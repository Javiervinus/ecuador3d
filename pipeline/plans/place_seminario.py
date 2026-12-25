#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["shapely>=2"]
# ///
"""Lo chico que se repite por el Parque Seminario: config/sites/parque-seminario-detalle.json (tipo `scatter`).

    uv run pipeline/plans/place_seminario.py

Va después de plantar (pipeline/plans/plant_grounds.py seminario). Las iguanas van en el césped lejos de las matas, en
los bordillos, en los caminos, en la orilla de la pileta, en las raíces y troncos de los ceibos, en las ramas bajas
(pipeline/plans/planting/seminario-ramas.json) y en las gradas de Bolívar: unas 60 a la vista de las más de 200 que cuenta
el Municipio (Primicias, 2026-07-25), con una semilla fija. Los arquitos rodean cada jardín por dentro del bordillo,
y el herraje de la reja sigue sus tramos.
"""
import json
import math
import random
from pathlib import Path

from shapely.geometry import Point, Polygon

ROOT = Path(__file__).resolve().parents[2]
read = lambda path: json.loads((ROOT / path).read_text())
zone = read("config/grounds/zones/seminario.json")
plants = read("config/grounds/plants/seminario.json")["plants"]
spots = read("config/grounds/structures/seminario.json")["spots"]
site = read("config/sites/parque-seminario.json")
fins = read("pipeline/plans/planting/ceibo.json")["fins"]
boughs = read("pipeline/plans/planting/seminario-ramas.json")["at"]
seed = random.Random("iguanas seminario")
SMALL = {"mani"}
taken = [(p[0], p[1], 0.95) for name, rows in plants.items() if name not in SMALL for p in rows] + [(*s["at"], 1.2) for s in spots] + [(*b["at"], 5.4) for b in site["buildings"] if b["id"] != "medardo"]
levels = {level["id"]: level for level in zone["levels"]}
shape = lambda level: Polygon(level["polygon"], level.get("holes") or [])
# `out` va sobre el relieve (ramas y raíces, como sus árboles); `flat`, con su altura del mundo sobre pisos de altura conocida.
out: list[list] = []
flat: list[list] = []


def floor_at(level: dict, x: float) -> float:
    """Altura del piso de un nivel, que baja parejo hacia el río."""
    h = level["height"]
    return h["h0"] + (h["h1"] - h["h0"]) * (x - h["from"][0]) / (h["to"][0] - h["from"][0])


def lay(x: float, z: float, lift: float, turn: float, pitch: float = 0, young: bool | None = None, to: list | None = None) -> None:
    young = seed.random() < 0.18 if young is None else young
    size = seed.uniform(0.45, 0.65) if young else seed.uniform(0.85, 1.3)
    color = "verde" if young else seed.choice(["gris", "gris", "cafe", "ocre", "ocre", "oliva"])
    (out if to is None else to).append([round(x, 2), round(z, 2), round(lift, 2), round(turn) % 360, round(size, 2), color, *([round(pitch)] if pitch else [])])


def put(x: float, z: float, y: float, turn: float, free: bool = True) -> bool:
    if free and any(math.hypot(x - a, z - b) < r for a, b, r in taken):
        return False
    lay(x, z, y, turn, to=flat)
    taken.append((x, z, 1.1))
    return True


# Raíces de los ceibos: una figura por árbol, al ancho de su tronco.
roots = []
for x, z, turn, _, _ in plants["ceibo"]:
    scale = 0.92
    roots.append([x, z, 0.12, turn, scale, "corteza"])
    taken.append((x, z, 2.6))
    for k in seed.sample(range(len(fins)), 2):
        # Sobre el filo de una tabla, subiendo hacia el tronco.
        away, reach, height, sway = fins[k]
        s = reach * seed.uniform(0.3, 0.62)
        top = lambda d: 0.1 + height * max(0, 1 - d / reach) ** 1.9
        side = sway * math.sin(s / reach * 3.4) * s / reach
        a = away + math.radians(turn)
        px, pz = (s * math.cos(a) - side * math.sin(a)) * scale, (s * math.sin(a) + side * math.cos(a)) * scale
        slope = math.degrees(math.atan2(top(s - 0.3) - top(s + 0.3), 0.6))
        lay(x + px, z + pz, 0.14 + (top(s) + 0.02) * scale, math.degrees(a) + 180, slope, False)
for x, z, lift, turn, pitch in boughs:
    lay(x, z, lift, turn, pitch)

gardens = [level for level in zone["levels"] if level["kind"] == "garden" and level["id"] != "isla-bolivar"]
RIM = gardens[0]["rim"]["height"]
for count, inset, lift in ((14, 0.9, 0.015), (6, 0.11, RIM + 0.005)):
    # En el césped, a la vista desde el camino; y tendidas a lo largo de los bordillos.
    done = 0
    for _ in range(6000):
        level = seed.choice(gardens)
        ring = shape(level).buffer(-(inset if inset < 0.5 else seed.uniform(0.9, 4.5)))
        if ring.is_empty or ring.geom_type != "Polygon":
            continue
        line = ring.exterior
        d = seed.uniform(0, line.length)
        a, b = line.interpolate(d), line.interpolate((d + 0.4) % line.length)
        along = math.degrees(math.atan2(b.y - a.y, b.x - a.x))
        done += put(a.x, a.y, floor_at(level, a.x) + lift, along + (seed.choice((0, 180)) if inset < 0.5 else seed.uniform(0, 360)), inset >= 0.5)
        if done == count:
            break
path = shape(levels["camino-1"]).buffer(-0.7)
x0, z0, x1, z1 = path.bounds
done = 0
while done < 6:
    p = Point(seed.uniform(x0, x1), seed.uniform(z0, z1))
    if path.contains(p):
        done += put(p.x, p.y, floor_at(levels["camino-1"], p.x) + 0.005, seed.uniform(0, 360))
# El murito de la pileta asoma 0,36 m sobre el camino; ahí la altura es fija, porque el relieve baja al fondo.
WALL = round(levels["pileta"]["height"] + levels["pileta"]["rim"]["height"], 2)
pond = shape(levels["pileta"]).buffer(-0.2, join_style="mitre").exterior
for k in range(5):
    d = (k + seed.uniform(0.2, 0.8)) / 5 * pond.length
    a, b = pond.interpolate(d), pond.interpolate((d + 0.3) % pond.length)
    put(a.x, a.y, WALL, math.degrees(math.atan2(b.y - a.y, b.x - a.x)), False)
# Gradas de Bolívar: [x, z en el marco del pedestal, alto, giro].
statue = next(b for b in site["buildings"] if b["id"] == "bolivar")
c, s = math.cos(math.radians(statue["turn"])), math.sin(math.radians(statue["turn"]))
for x, z, y, turn in ((-1.4, 1.8, 0.55, 4), (1.3, 1.8, 0.55, -8), (2.7, -0.6, 0.55, 95), (-2.2, -2.2, 0.25, 176), (0.6, 2.22, 0.25, 2), (-3.0, 0.7, 0.25, 85), (2.2, -1.82, 0.55, 190)):
    flat.append([round(statue["at"][0] + x * c - z * s, 2), round(statue["at"][1] + x * s + z * c, 2), round(statue["base"] + y + 0.005, 2), round(turn + statue["turn"]) % 360, round(seed.uniform(0.9, 1.2), 2), seed.choice(["ocre", "oliva", "gris"])])

# Tortugas en la pileta: asoman medio caparazón.
calm = random.Random("tortugas seminario")
basin = shape(levels["pileta"]).buffer(-0.75)
turtles: list[list] = []
while len(turtles) < 11:
    x, z = (calm.uniform(a, b) for a, b in ((basin.bounds[0], basin.bounds[2]), (basin.bounds[1], basin.bounds[3])))
    near_rim = basin.contains(Point(x, z)) and (len(turtles) > 7 or basin.exterior.distance(Point(x, z)) < 0.5)
    if near_rim and all(math.hypot(x - t[0], z - t[1]) > 0.6 for t in turtles):
        turtles.append([round(x, 2), round(z, 2), -0.05, calm.randrange(360), round(calm.uniform(0.75, 1.25), 2), calm.choice(["caparazon", "caparazonVerde"]), calm.randrange(4, 12)])

fences = []
for level in zone["levels"]:
    if level["kind"] == "garden":
        ring = shape(level).buffer(-0.34, join_style="mitre").simplify(0.04)
        fences += [[[round(x, 2), round(z, 2)] for x, z in p.exterior.coords] for p in getattr(ring, "geoms", [ring])]
# El herraje de la reja va sobre su travesaño del medio, en cada barrote corto (config/grounds/structures/kit.json → park-railing).
railing = read("config/grounds/structures/kit.json")["rails"]["park-railing"]
MIDDLE = railing["lines"][1]["y"]
gates = [[[x, z, y] for x, y, z in r["line"]] for r in zone["rails"]]
SCROLLS = [
    [[0.012, 0.016], [0.06, 0.026], [0.106, 0.066], [0.116, 0.118], [0.088, 0.152], [0.058, 0.136], [0.074, 0.108]],
    [[0.008, 0.17], [0.036, 0.168], [0.044, 0.136], [0.02, 0.122]],
    [[0.008, -0.135], [0.042, -0.136], [0.064, -0.104], [0.046, -0.074], [0.03, -0.094]],
]
long = sum(math.dist(a, b) for line in fences for a, b in zip(line, line[1:]))

rows = lambda items: "[\n" + ",\n".join("        " + json.dumps(i) for i in items) + "\n      ]"
colors = {"gris": "#7f7c6c", "cafe": "#6f6654", "caparazon": "#453d2b", "caparazonVerde": "#3f452b", "ocre": "#857a62", "oliva": "#71763f", "verde": "#68992f", "corteza": "#5f564a", "hierro": "#1d2927", "verdeReja": "#1d2f28"}
(ROOT / "config/sites/parque-seminario-detalle.json").write_text(f"""{{
  "name": "Parque Seminario: iguanas, tortugas, raíces de los ceibos y arquitos de los jardines",
  "sources": [
    "Iguanas, tortugas, raíces y arquitos: fotos de Bärbel Miemietz (Commons, CC BY-SA 4.0, 2022-05-16) y de Arabsalam (Commons, CC BY-SA 4.0, 2015).",
    "Herraje de la reja (puntas de lanza y volutas): foto de SantosJD (Commons, CC BY-SA 4.0, 2024-02-25).",
    "Tamaño y cantidad de iguanas: Primicias, 2026-07-25 (más de 200 en el parque; adultas de 1,2 a 2 m). Aquí van unas 60, las que se verían a la vez."
  ],
  "origin": {json.dumps(site["origin"])},
  "cell": 26,
  "colors": {json.dumps(colors)},
  "groups": [
    {{
      "shape": {{ "figure": "iguana", "pattern": "skin", "bands": {{ "from": -0.24, "width": 0.11 }} }},
      "near": 45,
      "shadow": true,
      "at": {rows(out)}
    }},
    {{
      "shape": {{ "figure": "raices-ceibo", "pattern": "stucco" }},
      "near": 130,
      "shadow": true,
      "solid": [1.5, 2.4],
      "at": {rows(roots)}
    }},
    {{
      "shape": {{ "figure": "iguana", "pattern": "skin", "bands": {{ "from": -0.24, "width": 0.11 }} }},
      "near": 45,
      "shadow": true,
      "level": 0,
      "at": {rows(flat)}
    }},
    {{
      "shape": {{ "figure": "tortuga" }},
      "near": 32,
      "level": {levels["pileta"]["water"]},
      "at": {rows(turtles)}
    }},
    {{
      "shape": {{ "hoop": [0.4, 0.42, 0.011] }},
      "near": 42,
      "along": {{ "every": 0.21, "lift": 0.18, "color": "hierro", "lines": {rows(fences)} }}
    }},
    {{
      "shape": {{ "iron": {{ "r": 0.0075, "mirror": true, "rods": {rows(SCROLLS)}, "spears": [[0, 0.21, 0.265, 0.45, 0.032]] }} }},
      "near": 30,
      "level": 0,
      "along": {{ "every": {railing["pickets"]["every"] * 2}, "bay": {railing["post"]["every"]}, "lift": {MIDDLE}, "color": "verdeReja", "lines": {rows(gates)} }}
    }}
  ]
}}
""")
print(len(out) + len(flat), "iguanas |", len(turtles), "tortugas |", len(roots), "ceibos |", round(long), "m de arquitos")
