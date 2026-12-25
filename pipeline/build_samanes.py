#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["numpy>=2", "scipy>=1.13", "rasterio>=1.4", "pyproj>=3.6", "shapely>=2.0", "pillow>=10", "pyarrow>=16", "overturemaps>=0.14"]
# ///
"""Suelo propio del Parque Samanes: config/grounds/zones/samanes.json.

    uv run pipeline/build_samanes.py osm.json

Los datos hunden cada laguna hasta el lecho del río (el relieve tiene un punto cada 10 m). Aquí cada una lleva
su agua, su bordillo y un césped que baja a la orilla, sobre el suelo del parque. También los pisos de los paseos de la entrada. `osm.json` es la respuesta de
Overpass (`out geom`) con el agua y los senderos del parque; las medidas están en pipeline/plans/planting/samanes.json.
"""
import json
import sys
from pathlib import Path

import numpy as np
import shapely
from scipy.interpolate import RBFInterpolator

from world.base import Ctx, build_frame, load_heightmap

ROOT = Path(__file__).resolve().parent.parent
cfg = json.loads((ROOT / "config/region.json").read_text())
look = json.loads((ROOT / "pipeline/plans/planting/samanes.json").read_text())["ground"]
ctx = Ctx(cfg=cfg, assets={}, frame=build_frame(cfg), out=ROOT / cfg["outputDir"], cache=ROOT / cfg["cacheDir"])
relief = load_heightmap(ctx, "solid")
osm = {e["id"]: e for e in json.loads(Path(sys.argv[1]).read_text())["elements"] if e["type"] == "way"}


def line(way: int) -> np.ndarray:
    geometry = osm[way]["geometry"]
    return np.column_stack(ctx.frame.lonlat_to_local([p["lon"] for p in geometry], [p["lat"] for p in geometry]))


def ring(points) -> list[list[float]]:
    return [[round(float(x), 2), round(float(z), 2)] for x, z in points]


levels = []
for pond in look["ponds"]:
    # Redondeada: OSM la dibuja con pocos puntos.
    water = shapely.Polygon(line(pond["way"])).buffer(-2, quad_segs=5).buffer(4, quad_segs=5).buffer(-2, quad_segs=5).simplify(0.12)
    curb = water.buffer(look["curb"], quad_segs=3).simplify(0.05)
    lawn = curb.buffer(look["bank"], quad_segs=5).simplify(0.2)
    outside = shapely.segmentize(lawn.buffer(look["around"] - look["bank"], quad_segs=5).simplify(0.3), 6)
    # El suelo sin el hoyo: el del relieve de afuera, seguido hacia adentro.
    far = np.concatenate([shapely.get_coordinates(shapely.segmentize(outside.buffer(d).exterior, 9)) for d in (0, 6, 12)])
    far = np.unique(far, axis=0)
    ground = RBFInterpolator(far, relief.sample(far[:, 0], far[:, 1]), kernel="linear", smoothing=1)
    rim = shapely.get_coordinates(curb.exterior)
    level = round(float(ground(rim).min()) - pond["below"], 2)
    top = round(level + look["lip"], 2)
    edge = lambda shape: shapely.get_coordinates(shape.exterior)[:-1]
    own = lambda points: [round(float(h), 3) for h in ground(points)]
    outer = edge(outside)
    # Justo en el borde vale el relieve, para que no quede escalón.
    meet = [round(float(h), 3) for h in relief.sample(outer[:, 0], outer[:, 1])]
    name = pond["id"]
    levels += [
        {"id": name, "kind": "water", "polygon": ring(edge(water)), "height": round(level - pond["depth"], 2), "water": level, "surface": "pondBed", "wall": look["curbSurface"]},
        {"id": f"{name}-bordillo", "kind": "platform", "polygon": ring(edge(curb)), "holes": [ring(edge(water))], "height": top, "surface": look["curbSurface"], "wall": look["curbSurface"]},
        {"id": f"{name}-orilla", "kind": "bank", "polygon": ring(edge(lawn)), "holes": [ring(edge(curb))], "height": [own(edge(lawn)), [top - 0.02] * len(edge(curb))], "surface": look["lawn"]},
        {"id": f"{name}-cesped", "kind": "garden", "polygon": ring(outer), "holes": [ring(edge(lawn))], "height": [meet, own(edge(lawn))], "surface": look["lawn"]},
    ]
    print(f"{name}: agua a {level} m, suelo de {min(meet)} a {max(meet)} m, {round(water.area)} m2")

for walk in look["bands"]:
    rows = [np.array(row, dtype=float) for row in walk["rows"]]
    for k, (a, b) in enumerate(zip(rows, rows[1:])):
        for m, (part, surface) in enumerate(walk["floors"]):
            # Los lados que comparte con el de al lado llevan los mismos puntos, y todo va sobre el relieve.
            sides = [np.linspace(a[m], a[m + 1], 4), np.linspace(a[m + 1], b[m + 1], 5), np.linspace(b[m + 1], b[m], 4), np.linspace(b[m], a[m], 5)]
            points = np.concatenate([side[:-1] for side in sides]).round(2)
            kind = "garden" if surface == look["lawn"] else "platform"
            heights = [round(float(h), 3) for h in relief.sample(points[:, 0], points[:, 1])]
            levels.append({"id": f"{walk['id']}-{part}-{k}", "kind": kind, "polygon": ring(points), "height": [heights], "surface": surface})

for plaza in look["plazas"]:
    # Anillos alrededor de un jardín, sobre el relieve; se cortan donde empieza el estadio.
    keep = shapely.Polygon(plaza["beside"]).buffer(plaza["gap"])
    disks = [shapely.Point(plaza["at"]).buffer(r, quad_segs=10).difference(keep) for r, *_ in plaza["rings"]]
    for k, (disk, (_, part, surface, *rim)) in enumerate(zip(disks, plaza["rings"])):
        sides = [ring(shapely.get_coordinates(shapely.segmentize(d.exterior, 7))[:-1]) for d in (disk, *disks[max(0, k - 1) : k])]
        heights = [[round(float(h), 3) for h in relief.sample(*np.array(side).T)] for side in sides]
        kind = "garden" if surface == look["lawn"] else "platform"
        levels.append({"id": f"{plaza['id']}-{part}", "kind": kind, "polygon": sides[0], "holes": sides[1:], "height": heights, "surface": surface, **({"rim": rim[0]} if rim else {})})

for track in look["tracks"]:
    # Anillos seguidos, carril y raya, sobre el relieve: comparten los puntos del borde.
    axis = np.array(track["axis"]) * track["straight"]
    spine = shapely.LineString([np.array(track["at"]) - axis, np.array(track["at"]) + axis])
    lane = track["width"] / track["lanes"]
    cuts = [(track["inner"], "trackRed")]
    for k in range(1, track["lanes"]):
        cuts += [(track["inner"] + lane * k - track["line"] / 2, "trackLine"), (track["inner"] + lane * k + track["line"] / 2, "trackRed")]
    radii = [r for r, _ in cuts] + [track["inner"] + track["width"]]
    edges = [shapely.get_coordinates(shapely.segmentize(spine.buffer(r, quad_segs=10).exterior, 9))[:-1] for r in radii]
    heights = [[round(float(h), 3) for h in relief.sample(e[:, 0], e[:, 1])] for e in edges]
    for k, (_, surface) in enumerate(cuts):
        levels.append({"id": f"{track['id']}-{k}", "kind": "platform", "polygon": ring(edges[k + 1]), "holes": [ring(edges[k])], "height": [heights[k + 1], heights[k]], "surface": surface})

    if "field" in track:
        # El césped de las dos medias lunas, alrededor de la cancha.
        shapely_field = shapely.Polygon(track["field"])
        hole = shapely.get_coordinates(shapely.segmentize(shapely_field.exterior, 9))[:-1]
        sides = [edges[0], hole]
        levels.append({"id": f"{track['id']}-cesped", "kind": "garden", "polygon": ring(sides[0]), "holes": [ring(sides[1])], "height": [[round(float(h), 3) for h in relief.sample(e[:, 0], e[:, 1])] for e in sides], "surface": "grass"})

for canal in look["canals"]:
    # Zanja con orillas de hierba: el agua, a una sola altura de punta a punta; las orillas suben hasta el relieve.
    axis = shapely.LineString(line(canal["way"])[canal["from"]:canal["to"]]).offset_curve(canal["shift"])
    axis = shapely.segmentize(axis.simplify(0.5).buffer(0.01).exterior, 1e9) if axis.geom_type != "LineString" else axis
    away = canal["width"] / 2, canal["width"] / 2 + canal["bank"]
    path = np.array([axis.interpolate(d).coords[0] for d in np.arange(0, axis.length + 1, 8)])
    run = np.gradient(path, axis=0)
    side = np.column_stack([-run[:, 1], run[:, 0]]) / np.hypot(*run.T)[:, None]
    ground = lambda points: relief.sample(points[:, 0], points[:, 1])
    outer = {s: path + side * s * away[1] for s in (-1, 1)}
    level = round(float(min(np.median(ground(outer[s])) for s in (-1, 1))) - canal["below"], 2)
    print(f"{canal['id']}: agua a {level} m, suelo de {min(ground(outer[1]).min(), ground(outer[-1]).min()):.2f} a {max(ground(outer[1]).max(), ground(outer[-1]).max()):.2f} m, {axis.length:.0f} m")
    for k, a in enumerate(range(0, len(path) - 1, 20)):
        part = slice(a, a + 21)
        water = np.concatenate([path[part] + side[part] * away[0], (path[part] - side[part] * away[0])[::-1]])
        levels.append({"id": f"{canal['id']}-agua-{k}", "kind": "water", "polygon": ring(water), "height": round(level - canal["depth"], 2), "water": level, "surface": "canalBed", "wall": "soil"})
        for name, s in (("norte", -1), ("sur", 1)):
            near, far = path[part] + side[part] * s * away[0], outer[s][part]
            y = [[level - 0.15] * len(near), [round(float(h), 3) for h in ground(far)][::-1]]
            levels.append({"id": f"{canal['id']}-{name}-{k}", "kind": "bank", "polygon": ring(np.concatenate([near, far[::-1]])), "height": [y[0] + y[1]], "surface": look["lawn"]})

for bowl in look["bowls"]:
    # Auditorio al aire libre: el piso baja de la última fila hasta el pie del escenario.
    centre, arc = np.array(bowl["at"]), np.radians(np.linspace(*bowl["angles"], 21))
    ray = np.column_stack([np.cos(arc), np.sin(arc)])
    radii = np.linspace(bowl["low"], bowl["rim"], 6)
    rows = [centre + ray * r for r in radii]
    fall = [-bowl["depth"] * (1 - k / 5) for k in range(6)]
    y = [[round(float(h) + d * (1 if d else 0), 3) for h in relief.sample(row[:, 0], row[:, 1])] for row, d in zip(rows, fall)]
    flat = np.concatenate([np.array(bowl["stage"]), rows[0]])
    levels.append({"id": f"{bowl['id']}-pie", "kind": "platform", "polygon": ring(flat), "height": [[y[0][0]] * len(flat)], "surface": bowl["surface"], "wall": "concrete"})
    y[0] = [y[0][0]] * len(y[0])
    for k in range(5):
        points = np.concatenate([rows[k], rows[k + 1][::-1]])
        levels.append({"id": f"{bowl['id']}-{k}", "kind": "platform", "polygon": ring(points), "height": [y[k] + y[k + 1][::-1]], "surface": bowl["surface"], "wall": "concrete"})

out = ROOT / "config/grounds/zones/samanes.json"
rows = ",\n".join("    " + json.dumps(level, ensure_ascii=False, separators=(",", ":")) for level in levels)
out.write_text(f'{{\n  "heading": {look["heading"]},\n  "levels": [\n{rows}\n  ],\n  "bridges": [],\n  "rails": [],\n  "wireless": {json.dumps(look["wireless"], separators=(",", ":"))},\n  "clear": {json.dumps(look["clear"] + look["clearHouses"] + look["clearPitches"], separators=(",", ":"))}\n}}\n')
print(f"{len(levels)} niveles, {out.stat().st_size // 1024} KB")
