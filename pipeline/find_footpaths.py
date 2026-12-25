# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.1", "pillow==12.3.0", "pyproj==3.8.0", "shapely==2.1.2"]
# ///
"""Peatonales y escalinatas que el mapa pasa por dentro de las casas: por dónde van de verdad, medido en la foto aérea.

En OSM están corridas de 1 a 5 m, casi siempre parejo en todo un barrio. Por cada tramo recto se prueban franjas paralelas al eje:
gana la que más se parece a una calle en la foto (alleys.street_score, el mismo medidor de los callejones) y menos pisa una casa
medida. Las manchas que nadie midió no cuentan. Las esquinas quedan donde se cruzan los tramos ya corridos. Lo que sale es una
propuesta: se mira tramo por tramo (`--sheet`) y lo que no se ve claro no entra.

  uv run pipeline/find_footpaths.py <world> <cache> <salida.json> [x0 z0 x1 z1 [carpetas con más foto…]]

Con toda la ciudad (sin caja, o con una que la tape) escribe además config/footpaths.json, que leen los pasos `moves` y `alleys`.
"""

from __future__ import annotations

import gzip
import json
import math
import sys
from functools import lru_cache
from pathlib import Path

import numpy as np
import pyproj
import shapely
from PIL import Image

import alleys

WORLD, CACHE, OUT = (Path(p) for p in sys.argv[1:4])
BOX = tuple(float(v) for v in sys.argv[4:8]) if len(sys.argv) > 7 else None
KINDS = {"footway", "pedestrian", "steps", "path"}
SHIFTS = np.arange(-5.5, 5.51, 0.5)
WIDE = 2.6  # de pared a pared
SPOT = 6.0
# Mirados uno por uno en la foto (24 dic 2026) y descartados: malecones, orillas, campus, estadios, parqueos y laderas, donde
# lo que se parece a un pasaje entre casas es otra cosa.
NOT = [
    (-2935, -2793), (-1911, 2071), (-1063, 397), (-440, 1285), (-1719, 1475), (562, -5375), (-496, 1202), (-3617, 888), (-5376, -2651),
    (-10404, -3410), (-4131, -6655), (-4106, 5344), (-1036, 2877), (-3631, 858), (-2106, -2990), (-10407, -3139), (-5661, -3014),
    (-5995, -3256), (-4699, 5739), (-10420, -3328), (-481, 530), (328, 5908), (-2504, 336), (-3642, 740), (2784, -370), (-10575, -2906),
    (-412, 1164), (-3108, 1516), (-5911, -3336), (-6437, -5211), (-7351, -2314), (-7917, -2548), (-499, 663), (-3592, 741), (-790, 2087),
]
# Tramos que no se abren (su punto medio): mirados igual, cruzan un techo o quedan fuera de un barrio.
CLOSED = [
    (-5693, -3032), (-2489, -3644), (-4233, 5070), (-6029, -2979), (-10465, -3253), (-6216, -3256), (-4658, 3071), (-10476, -3125),
    (-5389, -2508), (-460, 1285), (-940, 2560), (-4728, 4884), (-903, 2466), (-6308, -4131), (-10508, -3114), (-3208, -3721),
    (556, -5353), (-10530, -3282), (-10517, -3086),
]
SHORT = 9.0  # un tramo más corto no se mide: sigue a sus vecinos
HOUSE = 5.0  # cuánto resta una franja toda sobre casas medidas
AXIS = 0.12  # y cada metro lejos del eje
ZOOM = 19

M = json.loads((WORLD / "manifest.json").read_text())
CRS = M["proj4"].replace("+type=crs", "").strip()
FROM = pyproj.Transformer.from_crs("EPSG:4326", CRS, always_xy=True)
TO = pyproj.Transformer.from_crs(CRS, "EPSG:4326", always_xy=True)
E0, N0 = M["origin"]["easting"], M["origin"]["northing"]
config = json.loads((Path(__file__).resolve().parents[1] / "config/region.json").read_text())["buildings"]["alleys"]
photo_weights = config["photo"]
# Donde ya hay sendas medidas a mano no se toca nada.
by_hand = shapely.union_all([shapely.LineString([(e - E0, N0 - n) for e, n in (FROM.transform(q[1], q[0]) for q in w["line"])]).buffer(60) for w in config["open"]["paths"]])
folders = [CACHE / "imagery/19", *(Path(p) for p in sys.argv[8:])]


@lru_cache(200)
def tile(a: int, b: int) -> np.ndarray | None:
    for folder in folders:
        path = folder / f"{a}/{b}.jpg"
        if path.exists():
            return np.asarray(Image.open(path).convert("RGB"))
    return None


def pixels(x: np.ndarray, z: np.ndarray) -> np.ndarray:
    """El color de la foto en puntos del mundo; NaN donde no hay foto guardada (no se baja nada)."""
    lon, lat = TO.transform(E0 + x.ravel(), N0 - z.ravel())
    n = 256 * 2**ZOOM
    u = np.floor((lon + 180) / 360 * n).astype(int)
    v = np.floor((1 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2 * n).astype(int)
    out = np.full((x.size, 3), np.nan, dtype=np.float32)
    keys = np.stack([u // 256, v // 256], 1)
    for a, b in np.unique(keys, axis=0).tolist():
        t = tile(a, b)
        if t is not None:
            here = (keys[:, 0] == a) & (keys[:, 1] == b)
            out[here] = t[v[here] % 256, u[here] % 256]
    return out.reshape(*x.shape, 3)


def light(x: np.ndarray, z: np.ndarray) -> np.ndarray:
    return pixels(x, z) @ np.array([0.3, 0.59, 0.11], np.float32)


ways = []
for w in json.loads(gzip.open(next(CACHE.glob("osm-roads-*.json.gz"))).read())["elements"]:
    tags = w.get("tags", {})
    if w["type"] != "way" or tags.get("highway") not in KINDS or tags.get("footway") in ("sidewalk", "crossing") or tags.get("tunnel") or tags.get("covered") or tags.get("bridge") or tags.get("layer", "0") != "0":
        continue
    e, n = FROM.transform([p["lon"] for p in w["geometry"]], [p["lat"] for p in w["geometry"]])
    xz = np.column_stack([np.asarray(e) - E0, N0 - np.asarray(n)])
    if BOX and not ((xz[:, 0] > BOX[0]) & (xz[:, 0] < BOX[2]) & (xz[:, 1] > BOX[1]) & (xz[:, 1] < BOX[3])).any():
        continue
    ways.append((w["id"], tags["highway"], xz, [(p["lat"], p["lon"]) for p in w["geometry"]]))
print(len(ways), "sendas")

# Las que el mapa dibuja: una galería dentro de un centro comercial está en OSM y no en las calles.
paved = []
for path in sorted((WORLD / "roads").glob("*.json")):
    paved += [np.reshape(row[8], (-1, 2)) for row in json.loads(path.read_text())["r"] if row[0] <= 2]
paved = shapely.STRtree(shapely.linestrings(np.concatenate([p for p in paved]), indices=np.repeat(np.arange(len(paved)), [len(p) for p in paved])))

solid, blob = [], []
beside = shapely.STRtree([shapely.LineString(xz) for *_, xz, _ in ways])
for path in sorted((WORLD / "buildings").glob("*.json")):
    i, j = map(int, path.stem.split("_"))
    x, z = -14250 + 500 * i, -12750 + 500 * j
    if BOX and (x + 560 < BOX[0] or x - 60 > BOX[2] or z + 560 < BOX[1] or z - 60 > BOX[3]):
        continue
    rings = [np.reshape(item[3], (-1, 2)).astype(float) for item in json.loads(path.read_text())["b"]]
    boxes = shapely.box(*np.array([[*r.min(axis=0), *r.max(axis=0)] for r in rings]).reshape(-1, 4).T)
    for k in np.unique(beside.query(boxes, predicate="dwithin", distance=20)[0]).tolist():
        ring = rings[k]
        (blob if alleys.guessed(ring, 0.6) else solid).append(shapely.make_valid(shapely.Polygon(ring)))
houses, blobs = shapely.STRtree(solid), shapely.STRtree(blob)
print(len(solid), "casas medidas y", len(blob), "manchas junto a una senda")


def inside(tree: shapely.STRtree, line: shapely.LineString) -> float:
    k = tree.query(line, predicate="intersects")
    return shapely.length(shapely.intersection(line, shapely.union_all(tree.geometries[k]))) if len(k) else 0.0


def measure(a: np.ndarray, b: np.ndarray) -> dict | None:
    """Cuánto se corre cada punta del tramo, qué tan calle se ve ahí y al medio del eje de hoy, y cuánta casa medida pisa (0…1)."""
    length = math.hypot(*(b - a))
    d = (b - a) / length
    n = np.array([-d[1], d[0]])
    edge = min(3, length / 4)
    spots = np.linspace(edge, length - edge, max(2, round(length / SPOT)))
    p = a + d * spots[:, None]
    t = np.arange(-4.5, 4.6, 0.5)
    side = np.arange(-6.0, 6.1, 0.5)
    o = np.arange(SHIFTS[0] - 6, SHIFTS[-1] + 6.1, 0.5)
    x = p[:, 0, None, None] + d[0] * t[None, :, None] + n[0] * o[None, None, :]
    z = p[:, 1, None, None] + d[1] * t[None, :, None] + n[1] * o[None, None, :]
    seen = np.log(light(x, z) + 8.0)
    ok = np.isfinite(seen).all(axis=(1, 2))
    if ok.mean() < 0.7:
        return None
    score = np.zeros((len(spots), len(SHIFTS)))
    score[ok] = np.stack([alleys.street_score(seen[ok][..., k : k + len(side)], photo_weights) for k in range(len(SHIFTS))], axis=1)
    near = houses.query(shapely.buffer(shapely.LineString([a, b]), 8), predicate="intersects")
    built = shapely.union_all(houses.geometries[near]) if len(near) else shapely.Polygon()
    half = 0.5 * length / len(spots)
    c = p[:, None] + n * SHIFTS[None, :, None]
    lanes = shapely.buffer(shapely.linestrings(np.stack([c - d * half, c + d * half], axis=2)), WIDE / 2 - 0.3, cap_style="flat")
    share = shapely.area(shapely.intersection(lanes, built)) / shapely.area(lanes)
    value = np.clip(score, -4, 4) - HOUSE * share - AXIS * np.abs(SHIFTS)
    # Cada punta con su corrimiento: el eje de OSM también llega torcido.
    q = spots / length
    ends = np.arange(len(SHIFTS))
    lean = np.array([[u, v] for u in ends for v in ends if abs(SHIFTS[u] - SHIFTS[v]) <= (3.0 if length > 30 else 1.0)])
    at = lean[:, :1] * (1 - q) + lean[:, 1:] * q
    row = np.arange(len(spots))[None]
    pick = np.rint(at).astype(int)
    total = value[row, pick].mean(axis=1) - 0.15 * np.abs(SHIFTS[lean[:, 0]] - SHIFTS[lean[:, 1]])
    k = int(total.argmax())
    zero = len(SHIFTS) // 2
    return {
        "sa": float(SHIFTS[lean[k, 0]]), "sb": float(SHIFTS[lean[k, 1]]),
        "score": round(float(score[row[0], pick[k]].mean()), 2), "was": round(float(score[:, zero].mean()), 2),
        "profile": score.mean(axis=0).round(2).tolist(),
        "share": round(float(share[row[0], pick[k]].mean()), 2), "shareWas": round(float(share[:, zero].mean()), 2),
    }


out = []
for wid, kind, xz, ll in ways:
    for k in range(len(xz) - 1):
        a, b = xz[k], xz[k + 1]
        length = math.hypot(*(b - a))
        if length < 0.5:
            continue
        line = shapely.LineString([a, b])
        row = {"way": wid, "kind": kind, "k": k, "a": a.round(2).tolist(), "b": b.round(2).tolist(), "lla": ll[k], "llb": ll[k + 1], "length": round(length, 1), "solid": round(inside(houses, line), 1), "blob": round(inside(blobs, line), 1)}
        row["hand"] = bool(by_hand.intersects(line))
        row["drawn"] = len(paved.query(line.interpolate(0.5, normalized=True), predicate="dwithin", distance=0.6)) > 0
        if length >= SHORT and row["solid"] + row["blob"] > 1 and not row["hand"]:
            row |= measure(a, b) or {"dark": True}
        out.append(row)
OUT.write_text(json.dumps(out, ensure_ascii=False))
hit = [r for r in out if r["solid"] + r["blob"] > 1]
print(len(out), "tramos;", len(hit), "tocan casa:", round(sum(r["solid"] for r in hit)), "m en medidas y", round(sum(r["blob"] for r in hit)), "m en manchas")

# --- Qué se corre: solo donde el eje de hoy pisa una casa medida y al lado hay paso. Las manchas no obligan: pierden ellas. ---
MIN = 0.4  # un vértice que se corre menos se queda
hits = {(r["way"], r["k"]): r for r in out}
spot: dict[tuple, int] = {}
for r in out:
    for key in ("lla", "llb"):
        spot.setdefault(tuple(r[key]), len(spot))
ends = [(spot[tuple(r["lla"])], spot[tuple(r["llb"])]) for r in out]


def wants(r: dict) -> bool:
    return "sa" in r and r["shareWas"] >= 0.1 and r["share"] <= r["shareWas"] - 0.1 and (r["score"] > 0 or r["share"] < 0.05) and abs(r["sa"] + r["sb"]) >= 1


rows_, values, weights = [], [], []
for r, (u, v) in zip(out, ends, strict=True):
    a, b = np.array(r["a"]), np.array(r["b"])
    n = np.array([-(b - a)[1], (b - a)[0]]) / math.hypot(*(b - a))
    w = math.sqrt(min(max(r["length"], 2.0), 80.0)) * (1.0 if wants(r) else 0.7 if r.get("shareWas", 1) < 0.1 else 0.3)
    for p, s in ((u, r["sa"]), (v, r["sb"])) if wants(r) else ((u, 0.0), (v, 0.0)):
        rows_.append((p, n))
        values.append(s)
        weights.append(w)
# Cada vértice sale de sus propios tramos: dos ecuaciones normales por vértice.
A = np.zeros((len(spot), 2, 2)) + np.eye(2) * 0.3
B = np.zeros((len(spot), 2))
for (p, n), s, w in zip(rows_, values, weights, strict=True):
    A[p] += w * w * np.outer(n, n)
    B[p] += w * w * s * n
go = np.linalg.solve(A, B[..., None])[..., 0]
far = np.hypot(*go.T)
go[(far < MIN) | (far > 7)] = 0
for r, (u, v) in zip(out, ends, strict=True):
    if r["hand"] or not r["drawn"]:
        go[[u, v]] = 0
place = {i: k for k, i in spot.items()}
at = np.zeros((len(spot), 2))
for r, (u, v) in zip(out, ends, strict=True):
    at[u], at[v] = r["a"], r["b"]


def pressed(p: np.ndarray, q: np.ndarray) -> float:
    lane = shapely.buffer(shapely.LineString([p, q]), WIDE / 2 - 0.3, cap_style="flat")
    k = houses.query(lane, predicate="intersects")
    return shapely.area(shapely.intersection(lane, shapely.union_all(houses.geometries[k]))) / (WIDE - 0.6) if len(k) else 0.0


# Un grupo de sendas unidas que no mejora se queda como estaba.
group = list(range(len(spot)))


def top(i: int) -> int:
    while group[i] != i:
        group[i] = group[group[i]]
        i = group[i]
    return i


for u, v in ends:
    if go[u].any() and go[v].any():
        group[top(u)] = top(v)
gain: dict[int, list[float]] = {}
for r, (u, v) in zip(out, ends, strict=True):
    if go[u].any() or go[v].any():
        g = gain.setdefault(top(u if go[u].any() else v), [0.0, 0.0])
        g[0] += pressed(at[u], at[v])
        g[1] += pressed(at[u] + go[u], at[v] + go[v])
no = shapely.union_all(shapely.buffer(shapely.points(NOT), 14))
out_of = {top(u if go[u].any() else v) for (u, v) in ends if (go[u].any() or go[v].any()) and no.intersects(shapely.LineString([at[u], at[v]]))}
good = {g for g, (was, now) in gain.items() if now < was - 3 and now < 0.75 * was} - out_of
for i in range(len(spot)):
    if go[i].any() and top(i) not in good:
        go[i] = 0
for r, (u, v) in zip(out, ends, strict=True):
    r["na"], r["nb"] = (at[u] + go[u]).round(2).tolist(), (at[v] + go[v]).round(2).tolist()
    r["pressed"] = round(pressed(np.array(r["na"]), np.array(r["nb"])), 1) if r["solid"] + r["blob"] > 1 or go[u].any() or go[v].any() else 0
    r["pressedWas"] = round(pressed(at[u], at[v]), 1) if r["solid"] + r["blob"] > 1 or go[u].any() or go[v].any() else 0
    r["group"] = top(u if go[u].any() else v) if go[u].any() or go[v].any() else -1
print(int((np.abs(go).sum(axis=1) > 0).sum()), "vértices en", len(good), "grupos de", len(gain), "· casa medida bajo el paso:", round(sum(r["pressedWas"] for r in out)), "→", round(sum(r["pressed"] for r in out)), "m")

# --- Qué se abre además entre casas medidas: donde la foto muestra el pasaje por donde quedó el eje. ---
LEAST = 0.5  # el mismo puntaje con el que se abre un callejón
closed = shapely.union_all(shapely.buffer(shapely.points(CLOSED), 3))
shut = {r["way"] for r in out if no.intersects(shapely.LineString([r["a"], r["b"]]))}
for r, (u, v) in zip(out, ends, strict=True):
    a, b = np.array(r["a"]), np.array(r["b"])
    n = np.array([-(b - a)[1], (b - a)[0]]) / math.hypot(*(b - a))
    r["seen"] = round(float(np.interp((go[u] + go[v]) @ n / 2, SHIFTS, r["profile"])), 2) if "profile" in r else None
    r["open"] = bool(r["seen"] is not None and r["seen"] > LEAST and r["pressed"] > 0.5 and not r["hand"] and r["drawn"] and r["way"] not in shut and not closed.contains(shapely.Point(np.add(r["na"], r["nb"]) / 2)))
    r.pop("profile", None)
OUT.write_text(json.dumps(out, ensure_ascii=False))
print(sum(r["open"] for r in out), "tramos se abren entre casas medidas:", round(sum(r["pressed"] for r in out if r["open"])), "m de casa bajo el paso")


def degrees(p: np.ndarray) -> list[float]:
    lon, lat = TO.transform(E0 + p[0], N0 - p[1])
    return [round(lat, 7), round(lon, 7)]


# De qué clases es cada grupo: `moves` corre solo esas, y la calle donde termina la senda se queda.
kinds: dict[int, set] = {}
for r, (u, v) in zip(out, ends, strict=True):
    for i in (u, v):
        if go[i].any():
            kinds.setdefault(top(i), set()).add(r["kind"])
moves: dict[int, list] = {}
for i in np.flatnonzero(go.any(axis=1)).tolist():
    moves.setdefault(top(i), []).append({"from": list(place[i]), "to": degrees(at[i] + go[i])})
lanes: list[list] = []
last = None
for r in out:
    if r["open"]:
        # Los tramos seguidos de una misma senda, en una sola línea.
        if last and last["way"] == r["way"] and last["k"] + 1 == r["k"] and last["nb"] == r["na"]:
            lanes[-1].append(degrees(np.array(r["nb"])))
        else:
            lanes.append([degrees(np.array(r["na"])), degrees(np.array(r["nb"]))])
        last = r
CONFIG = Path(__file__).resolve().parents[1] / "config/footpaths.json"
if not BOX or (BOX[2] - BOX[0]) * (BOX[3] - BOX[1]) > 4e8:
    head = {
        "why": "Peatonales y escalinatas de barrio que el mapa pasaba por dentro de las casas: las escribe pipeline/find_footpaths.py, no a mano. moves: "
        "como roads.moves, un grupo de sendas unidas por entrada. open: pasajes que además se abren entre casas medidas, porque la foto los muestra",
        "wide": WIDE,
    }
    text = json.dumps(head, ensure_ascii=False, indent=2)[:-2]
    text += ',\n  "moves": [\n' + ",\n".join("    " + json.dumps({"only": sorted(kinds[g]), "points": m}) for g, m in moves.items()) + '\n  ],\n  "open": [\n' + ",\n".join("    " + json.dumps(w) for w in lanes) + "\n  ]\n}\n"
    json.loads(text)
    CONFIG.write_text(text)
    print(CONFIG.name, len(text) // 1024, "KB,", len(moves), "grupos,", len(lanes), "pasajes")
