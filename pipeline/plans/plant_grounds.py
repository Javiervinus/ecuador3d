#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["shapely>=2"]
# ///
"""Planta las zonas con suelo propio: config/grounds/plants/<zona>.json, o config/districts/<barrio>/plants.json.

    uv run pipeline/plans/plant_grounds.py malecon [plano.json]

Lee los niveles de config/grounds/zones/<zona>.json o config/districts/<barrio>/ground.json (o de un plano con
`levels`), lo que va en cada uno de pipeline/plans/planting/<zona>.json y el tamaño de cada especie de
pipeline/plans/planting/species.json. Los árboles que vio el satélite (public/world/trees) conservan su lugar, su alto y su copa, y aquí reciben especie; los demás
se reparten con una semilla fija. Nada cae en escaleras, agua, edificios, puentes ni bajo sus tableros.

Cada planta: x, z, giro (grados), ancho (dm) y alto (dm; 0 = el que le toca por su ancho).
"""
import json
import math
import random
import struct
import sys
from pathlib import Path

from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union
from shapely.prepared import prep

ROOT = Path(__file__).resolve().parents[2]
WALK = {"platform", "ramp", "pier", "road", "street"}
BLOCKED = {"steps", "water", "road", "street", "building", "floor"}
TREES = {"ceibo", "saman", "ficus", "almendro", "neem", "guayacan", "flamboyan", "monoon", "cipres", "palma_real", "washingtonia", "bismarckia", "coco", "manila", "viajera"}
WIDE = {"ceibo", "saman", "ficus", "almendro", "neem", "guayacan", "flamboyan"}

zone = sys.argv[1]
district = ROOT / "config/districts" / zone
own = district / "ground.json" if district.exists() else ROOT / f"config/grounds/zones/{zone}.json"
source = Path(sys.argv[2]) if len(sys.argv) > 2 else own
file = json.loads(source.read_text())
rules = json.loads((ROOT / f"pipeline/plans/planting/{zone}.json").read_text())
sizes = json.loads((ROOT / "pipeline/plans/planting/species.json").read_text())
seed = random.Random(f"plantas {zone}")


def polygon(level: dict) -> Polygon:
    shape = Polygon(level["polygon"], level.get("holes") or [])
    return shape if shape.is_valid else shape.buffer(0)


levels = {level["id"]: (level["kind"], polygon(level)) for level in file["levels"]}
for pool in file.get("water", []) if len(sys.argv) > 2 else []:
    levels.setdefault(pool["id"], ("water", polygon(pool)))
houses = unary_union([Polygon(r).buffer(0) for r in rules["buildings"]] or [Polygon()])
roofs = unary_union([Polygon(r).buffer(0) for r in rules["roofs"]] or [Polygon()])
decks = [(LineString([(p[0], p[2]) for p in b["axis"]]), b["width"]) for b in file.get("bridges", []) if len(b.get("axis", [])) > 1]
bridges = unary_union([line.buffer(width / 2) for line, width in decks] or [Polygon()])
blocked = unary_union([shape for kind, shape in levels.values() if kind in BLOCKED] + [houses, bridges])
walk = unary_union([shape for kind, shape in levels.values() if kind in WALK])

plants: dict[str, list[list[float]]] = {}
# Lo ya plantado, por cuadros: x, z y su lugar.
taken: dict[tuple[int, int], list[tuple[float, float, float, bool]]] = {}


def free(x: float, z: float, room: float, tree: bool) -> bool:
    """¿Hay lugar? Los árboles se separan entre ellos, y las matas entre ellas y de los troncos."""
    reach = 2 if not tree else 3
    i, j = math.floor(x / 6), math.floor(z / 6)
    for a in range(i - reach, i + reach + 1):
        for b in range(j - reach, j + reach + 1):
            for px, pz, other, big in taken.get((a, b), ()):
                gap = (room + other) / 2 if big == tree else 0.75
                if (px - x) ** 2 + (pz - z) ** 2 < gap * gap:
                    return False
    return True


def put(species: str, x: float, z: float, width: float, height: float, turn: float | None = None, room: float | None = None) -> None:
    tree = species in TREES
    turn = seed.randrange(360) if turn is None else round(turn) % 360
    plants.setdefault(species, []).append([round(x, 1), round(z, 1), turn, round(width * 10), round(height * 10)])
    taken.setdefault((math.floor(x / 6), math.floor(z / 6)), []).append((x, z, room or sizes[species]["room"], tree))


def size(species: str, look: dict | None = None) -> tuple[float, float]:
    look = look or sizes[species]
    return seed.uniform(*look["width"]), seed.uniform(*look["height"])


def pick(mix: dict[str, float], k: float | None = None) -> str:
    at = (seed.random() if k is None else k) * sum(mix.values())
    for species, weight in mix.items():
        at -= weight
        if at <= 0:
            # Una especie puede ir en varias franjas de la mezcla: hoja_ancha, hoja_ancha2.
            return species.rstrip("0123456789")
    return next(iter(mix))


def scatter(shape: Polygon, count: int):
    x0, z0, x1, z1 = shape.bounds
    inside = prep(shape)
    for _ in range(count):
        x, z = seed.uniform(x0, x1), seed.uniform(z0, z1)
        if inside.contains(Point(x, z)):
            yield x, z


def noise(x: float, z: float, patch: float, salt: int) -> float:
    """Azar suave de 0 a 1, con manchas de unos `patch` m."""
    x, z = x / patch, z / patch
    i, j = math.floor(x), math.floor(z)
    u, v = (f * f * (3 - 2 * f) for f in (x - i, z - j))
    at = lambda a, b: random.Random(f"{a},{b},{salt}").random()
    low = at(i, j) * (1 - u) + at(i + 1, j) * u
    return low * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v


def satellite() -> list[tuple[float, float, float, float]]:
    """Los árboles de los datos que caen en la zona: x, z, alto y radio de copa."""
    manifest = json.loads((ROOT / "public/world/manifest.json").read_text())
    grid, info = manifest["chunks"], manifest["trees"]
    whole = unary_union([shape for _, shape in levels.values()])
    x0, z0, x1, z1 = whole.bounds
    out, inside = [], prep(whole)
    for i in range(int((x0 - grid["xmin"]) // grid["size"]), int((x1 - grid["xmin"]) // grid["size"]) + 1):
        for j in range(int((z0 - grid["zmin"]) // grid["size"]), int((z1 - grid["zmin"]) // grid["size"]) + 1):
            path = ROOT / "public/world" / info["url"].format(i=i, j=j)
            if not path.exists():
                continue
            for x, _, z, h, r, *_ in struct.iter_unpack(f"<{info['stride']}f", path.read_bytes()):
                if inside.contains(Point(x, z)):
                    out.append((x, z, h, abs(r)))
    return out


areas = {rule["area"]: rule for rule in rules["areas"]}
missing = [name for name in areas if name not in levels]
if missing:
    print("Sin nivel:", ", ".join(missing))


def ground(name: str, margin: float) -> Polygon:
    """Dónde cabe algo en un nivel: sin su borde, sin puentes ni edificios."""
    kind, shape = levels[name]
    return shape.buffer(-margin - (0.4 if kind == "planter" else 0)).difference(unary_union([houses.buffer(margin + 0.6), bridges.buffer(margin + 0.3)]))


def sided(shape: Polygon, side: str | None) -> Polygon:
    """La mitad de un nivel hacia el río o hacia la ciudad."""
    if not side or shape.is_empty:
        return shape
    rx, rz = rules["river"] if side == "river" else [-v for v in rules["river"]]
    c = shape.centroid
    far = 400
    cut = LineString([(c.x - rz * far, c.y + rx * far), (c.x + rz * far, c.y - rx * far)])
    local = shape.intersection(cut.buffer(far, single_sided=True))
    probe = local.representative_point() if not local.is_empty else c
    return local if (probe.x - c.x) * rx + (probe.y - c.y) * rz > 0 else shape.difference(local)


def lines(shape) -> list[LineString]:
    parts = getattr(shape, "geoms", [shape])
    return [LineString(p.exterior.coords) for p in parts if isinstance(p, Polygon) and p.length > 1]


# 0. Las que van en jardineras de un monumento: a `lift` m sobre el suelo.
for species, x, z, width, lift in rules.get("raised", []):
    put(species, x, z, width, 0, turn=x * 37 + z * 91)
    plants[species][-1].append(round(lift * 100))

# 1. Puntos con nombre propio y hileras: mandan sobre lo demás.
for name, rule in areas.items():
    if name not in levels:
        continue
    kind, shape = levels[name]
    for species, x, z, width, height in rule.get("points", []):
        if x is None:
            spots = [p for p in scatter(ground(name, 0.8), 400) if free(*p, 3, True)]
            if not spots:
                continue
            x, z = spots[0]
        put(species, x, z, width, height)
    for key in ("line", "line2"):
        look = rule.get(key)
        if not look:
            continue
        # Por el medio, a lo largo del lado más largo.
        box = shape.minimum_rotated_rectangle
        c = list(box.exterior.coords)
        a, b = (c[0], c[1]) if math.dist(c[0], c[1]) > math.dist(c[1], c[2]) else (c[1], c[2])
        ux, uz = (b[0] - a[0]) / math.dist(a, b), (b[1] - a[1]) / math.dist(a, b)
        m = shape.centroid
        reach = math.dist(a, b) / 2
        open_ground = prep((shape.buffer(-0.15) if kind == "planter" else ground(name, 0.8)).difference(bridges))
        count = max(1, round(2 * reach / look["every"]))
        for k in range(count):
            along = -reach + (k + 0.5) * 2 * reach / count
            cross = LineString([(m.x + ux * along - uz * 60, m.y + uz * along + ux * 60), (m.x + ux * along + uz * 60, m.y + uz * along - ux * 60)]).intersection(shape)
            if cross.is_empty:
                continue
            at = (max(cross.geoms, key=lambda g: g.length) if hasattr(cross, "geoms") else cross).interpolate(0.5, normalized=True)
            if open_ground.contains(at):
                put(look["species"], at.x, at.y, *size(look["species"], look), room=look["every"])
    for row in rule.get("rows", []):
        done = 0
        for line in lines(shape.buffer(-row["inset"])):
            for k in range(int(line.length // row["every"])):
                at = line.interpolate((k + 0.5) * row["every"])
                species = row["species"][k % len(row["species"])]
                inward = sided(shape, row.get("side"))
                if done >= row.get("most", 999) or not inward.buffer(0.1).contains(at) or not ground(name, 0.5).contains(at) or roofs.contains(at) or not free(at.x, at.y, 3, False):
                    continue
                put(species, at.x, at.y, *size(species))
                done += 1
    ring = rule.get("ring")
    if ring:
        middle = levels[ring["around"]][1]
        for away, species, every in ring["rings"]:
            line = LineString(middle.buffer(away, quad_segs=24).exterior.coords)
            count = round(line.length / every)
            room = prep(ground(name, 0.3))
            for k in range(count):
                at, ahead = line.interpolate(k * every), line.interpolate(k * every + 0.2)
                if room.contains(at):
                    turn = -math.degrees(math.atan2(ahead.y - at.y, ahead.x - at.x))
                    put(species, at.x, at.y, *size(species), turn=turn)

# 2. Los árboles que vio el satélite.
kept = 0
for x, z, h, r in sorted(satellite(), key=lambda t: -t[2]):
    home = next((n for n, (_, shape) in levels.items() if shape.contains(Point(x, z))), None)
    if home not in areas or not (areas[home].get("trees") or areas[home].get("data")) or blocked.intersects(Point(x, z).buffer(0.9)):
        # Una copa sobre el agua, una escalera o un edificio: el tronco va al jardín de al lado.
        near = [(levels[n][1].exterior.distance(Point(x, z)), n) for n in areas if n in levels and areas[n].get("trees")]
        gap, home = min(near) if near else (99, None)
        if gap > 5:
            continue
        spot = ground(home, 1.2)
        if spot.is_empty:
            continue
        at = spot.boundary.interpolate(spot.boundary.project(Point(x, z)))
        x, z = at.x, at.y
        if spot.distance(Point(x, z)) > 0.01:
            continue
    seen = areas[home].get("data")
    if isinstance(seen, dict):
        # Solo los que se ven, con la copa y el alto medidos: un árbol joven no se agranda al tamaño de su especie.
        species = pick(seen["mix"])
        look = sizes[species]
        width = min(max(2 * r, look["width"][0] * 0.45), look["width"][1])
        if free(x, z, min(width, look["room"]) * 0.4, True):
            put(species, x, z, width, min(max(h, look["height"][0] * 0.5), look["height"][1]))
            kept += 1
        continue
    mix = (areas[home].get("trees") or {"mix": {"almendro": 2, "neem": 1, "manila": 1}})["mix"]
    # Ancha y alta, un árbol de copa grande; angosta, una palma.
    fits = {s: w for s, w in mix.items() if (s in WIDE) == (r > 3) and (s != "saman" or r > 6)} or mix
    species = pick(fits)
    look = sizes[species]
    width = min(max(2 * r * (1.55 if species == "saman" else 1.1), look["width"][0]), look["width"][1])
    height = min(max(h, look["height"][0]), look["height"][1] + 5)
    if free(x, z, look["room"] * 0.62, True):
        put(species, x, z, width, height)
        kept += 1

# 3. Los que faltan para cerrar las copas.
for name, rule in areas.items():
    look = rule.get("trees")
    if not look or name not in levels:
        continue
    kind, shape = levels[name]
    paved = kind in WALK
    # En un piso duro, alineados y lejos del paso; bajo un puente alto, solo copas que lo pasan por encima.
    spot = sided(ground(name, 1.5 if paved else 1.0).difference(roofs.buffer(2)), rule.get("side"))
    if spot.is_empty:
        continue
    for x, z in scatter(spot, int(shape.area * 1.2) + 60):
        species = pick(look["mix"])
        if species in ("almendro", "neem", "coco") and bridges.distance(Point(x, z)) < 4:
            continue
        room = sizes[species]["room"] * look["every"] / 8
        if free(x, z, room, True):
            put(species, x, z, *size(species), room=room)

# Los que salen de un piso duro llevan su alcorque, o una mata al pie.
for species in sorted(TREES & plants.keys()):
    for x, z, *_ in list(plants[species]):
        if any(kind in WALK and shape.contains(Point(x, z)) for kind, shape in levels.values() if kind != "ramp") and not any(kind not in WALK and shape.contains(Point(x, z)) for kind, shape in levels.values()):
            pit = seed.choice(rules["pits"])
            put(pit, x, z, *size(pit))

# 4. Setos en el borde de los jardines, donde dan a un piso.
for name, rule in areas.items():
    if not rule.get("hedge") or name not in levels:
        continue
    kind, shape = levels[name]
    for line in lines(shape.buffer(-(0.75 if kind == "planter" else 0.5), join_style="mitre")):
        step = 1.03
        for k in range(int(line.length // step)):
            at, ahead = line.interpolate((k + 0.5) * step), line.interpolate((k + 0.5) * step + 0.3)
            ux, uz = ahead.x - at.x, ahead.y - at.y
            long = math.hypot(ux, uz) or 1
            # Tramos de 14 a 30 m de una especie, con una entrada entre uno y otro.
            run = int((k * step) // 22)
            species = rule["hedge"][random.Random(f"{name} {run}").randrange(len(rule["hedge"]))]
            if kind != "planter" and (k * step) % 22 > 19.5:
                continue
            side = [Point(at.x - uz / long * s * 1.1, at.y + ux / long * s * 1.1) for s in (-1, 1)]
            if kind != "planter" and not any(walk.contains(p) for p in side):
                continue
            if bridges.distance(at) < 0.8 or houses.distance(at) < 0.8 or not free(at.x, at.y, 0.9, False):
                continue
            put(species, at.x, at.y, *size(species), turn=-math.degrees(math.atan2(uz, ux)))

# 5. Orillas y macizos de matas, por manchas de una misma especie.
for salt, (name, rule) in enumerate(areas.items()):
    if name not in levels:
        continue
    kind, shape = levels[name]
    shore = rule.get("shore")
    if shore:
        waters = unary_union([s for k, s in levels.values() if k == "water"])
        for line in lines(waters.buffer(0.35)):
            for k in range(int(line.length // 0.9)):
                at = line.interpolate(k * 0.9)
                if shape.contains(at) and noise(at.x, at.y, 6, 900 + salt) < shore["cover"] and not bridges.distance(at) <= 0.4 and not houses.distance(at) <= 1:
                    species = pick(shore["mix"], noise(at.x, at.y, 5, 700))
                    if free(at.x, at.y, sizes[species]["room"], False):
                        put(species, at.x, at.y, *size(species))
    for layer, bed in enumerate(rule.get("beds", [])):
        spot = ground(name, 0.45)
        if spot.is_empty:
            continue
        for x, z in scatter(spot, int(shape.bounds and (shape.bounds[2] - shape.bounds[0]) * (shape.bounds[3] - shape.bounds[1]) * 2.4) + 80):
            if bed["cover"] < 0.9 and noise(x, z, bed["patch"] * 0.8, salt * 10 + layer) > 0.25 + bed["cover"] * 0.5:
                continue
            species = pick(bed["mix"], min(max(noise(x, z, bed["patch"] * 0.6, 500 + salt * 10 + layer) * 1.5 - 0.25, 0), 0.999))
            if free(x, z, sizes[species]["room"], False):
                put(species, x, z, *size(species))

# 6. Las ramas quedan altas sobre los puentes: el árbol crece hasta dejar `HEADROOM` m libres sobre el tablero, y el que no llega sale.
HEADROOM = 3.4
crowns = {name: next((part for part in kind["parts"] if part["kind"] == "tree"), None) for name, kind in json.loads((ROOT / "config/plants.json").read_text())["species"].items()}


def floor_at(at: Point) -> float:
    """Altura media del nivel donde está un árbol."""
    level = next((v for v in file["levels"] if levels[v["id"]][1].contains(at)), None)
    h = level["height"] if level else 0
    return h if isinstance(h, (int, float)) else (h["h0"] + h["h1"]) / 2 if isinstance(h, dict) else sum(h[0]) / len(h[0])


raised_trees, felled = 0, 0
for species in sorted(WIDE & plants.keys()):
    crown = crowns[species]["crown"]
    keep = []
    for row in plants[species]:
        x, z, turn, width, height = row[:5]
        at, reach = Point(x, z), width / 20 + 1
        deck = max((p[1] for b in file.get("bridges", []) for p, q in zip(b["axis"], b["axis"][1:]) if LineString([(p[0], p[2]), (q[0], q[2])]).distance(at) < reach + b["width"] / 2 for p in (p, q)), default=None)
        if deck is not None:
            deep = (crown["height"] + 2 * crown["size"][1] * crown["flat"]) * width / 20 / crowns[species]["radius"]
            need = deck + HEADROOM - floor_at(at) + deep
            if need > sizes[species]["height"][1] + 5:
                felled += 1
                continue
            if need * 10 > height:
                row[4], raised_trees = round(need * 10), raised_trees + 1
        keep.append(row)
    plants[species] = keep
print(f"Sobre los puentes: {raised_trees} árboles más altos, {felled} fuera")

# 7. Las vistas que se conservan (`views`, p. ej. La Rotonda desde la 9 de Octubre): ahí no entra ninguna copa.
views = unary_union([Polygon(r).buffer(0) for r in rules.get("views", [])] or [Polygon()])
hidden = {(p[0], p[1]) for s in TREES & plants.keys() for p in plants[s] if views.intersects(Point(p[0], p[1]).buffer(p[3] / 20 * 0.8))}
for species in list(plants):
    if species in TREES or species in rules["pits"]:
        plants[species] = [p for p in plants[species] if (p[0], p[1]) not in hidden]

out = district / "plants.json" if district.exists() else ROOT / f"config/grounds/plants/{zone}.json"
out.parent.mkdir(exist_ok=True)
rows = ",\n".join(f"    {json.dumps(s)}: {json.dumps(sorted(list_), separators=(',', ':'))}" for s, list_ in sorted(plants.items()))
out.write_text('{\n  "plants": {\n' + rows + "\n  }\n}\n")
print(f"{zone}: {sum(map(len, plants.values()))} plantas, {kept} árboles del satélite, {out.stat().st_size // 1024} KB")
print(", ".join(f"{s} {len(list_)}" for s, list_ in sorted(plants.items())))
