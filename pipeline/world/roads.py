"""Las calles con su ancho, veredas y parqueo: el paso `roads`."""

from __future__ import annotations

import itertools
import json
import math
import shutil
from collections import defaultdict
from collections.abc import Iterator, Sequence
from dataclasses import dataclass

import numpy as np
import shapely

from world.base import ROOT, Ctx, Frame, log, polygon_parts, polygon_rings, write_file
from world.imagery import download_tiles
from world.lamps import street_lamps
from world.osm import fetch_osm_roads, parse_lanes, parse_width
from world.parks import PITCH_SPORTS, color_features, cross_validate, ground_features, sample_tiles, surface_votes
from world.roofs import stable_random


@dataclass
class Ways:
    """Las calles que se dibujan, una por lugar de cada lista. Los pares van (izquierda, derecha)."""

    lines: list[dict]  # la vía de OSM
    pts: list[np.ndarray]  # su eje, en metros
    arc: list[np.ndarray]  # a cuántos metros de su inicio queda cada vértice
    prio: np.ndarray
    width: np.ndarray
    lanes: np.ndarray
    oneway: np.ndarray
    mat: np.ndarray
    tone: np.ndarray
    sidewalk: np.ndarray
    park: np.ndarray


# Lo que va en cada roads/{i}_{j}.json: calles, áreas, parques y canchas.
Chunks = dict[tuple[int, int], dict[str, list]]


def building_footprints(ctx: Ctx, min_area: float) -> tuple[np.ndarray, np.ndarray]:
    """Huellas (polígonos locales, con sus patios) y alturas de los edificios del paso `buildings`,
    sin los de menos de `min_area` m² (casetas, tanques). Con los patios: la cancha de un estadio
    queda dentro del anillo de sus gradas, no dentro de un edificio."""
    folder = ctx.out / "buildings"
    if not folder.exists():
        raise SystemExit(f"Falta {folder}: corre antes el paso buildings")
    polys, heights = [], []
    for f in sorted(folder.glob("*.json")):
        for b in json.loads(f.read_text())["b"]:
            shell, *holes = (np.asarray(r, dtype=np.float64).reshape(-1, 2) for r in b[3:])
            if len(shell) >= 3:
                polys.append(shapely.Polygon(shell, [h for h in holes if len(h) >= 3]))
                heights.append(b[1] - b[0])
    polys_arr = np.asarray(polys, dtype=object)
    keep = shapely.area(polys_arr) >= min_area
    return polys_arr[keep], np.asarray(heights, dtype=np.float64)[keep]


def building_frontage(
    ctx: Ctx, pts: list[np.ndarray], arc: list[np.ndarray], which: np.ndarray
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Fachadas a cada lado de las vías `which`: cada `probeSpacing` m del eje sale una recta de
    `probe` m hacia la izquierda y otra hacia la derecha. Por vía y lado (0 = izquierda, 1 =
    derecha, según el sentido del dibujo): qué parte de las rectas toca un edificio, la distancia
    mediana del eje al edificio más cercano que tocan y su altura mediana (NaN sin toques)."""
    pc = ctx.cfg["roads"]["parking"]
    n = len(pts)
    share = np.zeros((n, 2))
    setback = np.full((n, 2), np.nan)
    height = np.full((n, 2), np.nan)
    polys, tops = building_footprints(ctx, float(pc["minFootprint"]))
    if not len(polys) or not len(which):
        return share, setback, height
    tree = shapely.STRtree(polys)
    spacing, probe = float(pc["probeSpacing"]), float(pc["probe"])
    xs, zs, lx, lz, owner = [], [], [], [], []
    for r in which:
        p, s = pts[r], arc[r]
        if s[-1] <= 0:
            continue
        at = np.arange(spacing / 2, s[-1], spacing) if s[-1] > spacing else np.array([s[-1] / 2])
        seg = np.clip(np.searchsorted(s, at, side="right") - 1, 0, len(p) - 2)
        d = p[seg + 1] - p[seg]
        length = np.maximum(np.hypot(d[:, 0], d[:, 1]), 1e-9)
        u = (at - s[seg]) / np.maximum(s[seg + 1] - s[seg], 1e-9)
        xs.append(p[seg, 0] + d[:, 0] * u)
        zs.append(p[seg, 1] + d[:, 1] * u)
        # x = este, z = sur: (t_z, -t_x) queda a la izquierda del sentido de la vía.
        lx.append(d[:, 1] / length)
        lz.append(-d[:, 0] / length)
        owner.append(np.full(len(at), r, dtype=np.int64))
    if not owner:
        return share, setback, height
    x, z, nx, nz, own = (np.concatenate(v) for v in (xs, zs, lx, lz, owner))
    starts = shapely.points(x, z)
    groups, first_of = np.unique(own, return_index=True)
    bounds = np.append(first_of, len(own))
    for k, sign in enumerate((1.0, -1.0)):
        rays = shapely.linestrings(
            np.stack([np.column_stack([x, z]), np.column_stack([x + sign * nx * probe, z + sign * nz * probe])], axis=1)
        )
        ray, hit = tree.query(rays, predicate="intersects")
        dist = np.full(len(x), np.inf)
        top = np.zeros(len(x))
        if len(ray):
            dd = shapely.distance(starts[ray], polys[hit])
            order = np.lexsort((dd, ray))
            ray, hit, dd = ray[order], hit[order], dd[order]
            nearest = np.r_[True, ray[1:] != ray[:-1]]
            dist[ray[nearest]] = dd[nearest]
            top[ray[nearest]] = tops[hit[nearest]]
        for g, r in enumerate(groups):
            d_way = dist[bounds[g] : bounds[g + 1]]
            found = np.isfinite(d_way)
            share[r, k] = float(found.mean())
            if found.any():
                setback[r, k] = float(np.median(d_way[found]))
                height[r, k] = float(np.median(top[bounds[g] : bounds[g + 1]][found]))
    return share, setback, height


def median_sides(
    ctx: Ctx, lines: list[dict], pts: list[np.ndarray], arc: list[np.ndarray], oneway: np.ndarray
) -> np.ndarray:
    """Lado del parterre de cada calzada de una avenida de doble calzada (dos vías de un sentido,
    una junto a la otra y en sentidos contrarios): el de la izquierda de la marcha, si en la
    mayoría de los puntos del eje una recta de `median.probe` m hacia ese lado cruza otra vía de
    un sentido que va al revés. Ahí no se estaciona ni hay vereda. Por vía, (izquierda, derecha)
    según el sentido del dibujo."""
    rc = ctx.cfg["roads"]
    mc = rc["parking"]["median"]
    reverse_values = set(ctx.cfg["traffic"]["reverseValues"])
    n = len(lines)
    out = np.zeros((n, 2), dtype=bool)
    ring = set(rc["onewayJunctions"])
    candidates = [
        r
        for r, el in enumerate(lines)
        if oneway[r]
        and el["tags"].get("junction") not in ring
        and el["tags"]["highway"] in ctx.cfg["traffic"]["classes"]
    ]
    if len(candidates) < 2:
        return out
    geoms = np.asarray([shapely.LineString(pts[r]) for r in candidates], dtype=object)
    tree = shapely.STRtree(geoms)
    # Sentido de marcha: el del dibujo, o al revés con oneway=-1.
    travel = np.array([-1.0 if lines[r]["tags"].get("oneway") in reverse_values else 1.0 for r in candidates])
    spacing, probe = float(mc["spacing"]), float(mc["probe"])
    for c, r in enumerate(candidates):
        p, s = pts[r], arc[r]
        if s[-1] <= 0:
            continue
        at = np.arange(spacing / 2, s[-1], spacing) if s[-1] > spacing else np.array([s[-1] / 2])
        seg = np.clip(np.searchsorted(s, at, side="right") - 1, 0, len(p) - 2)
        d = p[seg + 1] - p[seg]
        length = np.maximum(np.hypot(d[:, 0], d[:, 1]), 1e-9)
        tx, tz = d[:, 0] / length * travel[c], d[:, 1] / length * travel[c]
        u = (at - s[seg]) / np.maximum(s[seg + 1] - s[seg], 1e-9)
        x = p[seg, 0] + d[:, 0] * u
        z = p[seg, 1] + d[:, 1] * u
        # Izquierda de la marcha (x = este, z = sur): (t_z, -t_x).
        rays = shapely.linestrings(
            np.stack([np.column_stack([x, z]), np.column_stack([x + tz * probe, z - tx * probe])], axis=1)
        )
        ray, hit = tree.query(rays, predicate="intersects")
        keep = hit != c
        ray, hit = ray[keep], hit[keep]
        twin = np.zeros(len(at), dtype=bool)
        if len(ray):
            # Sentido de la otra vía donde la cruza la recta: tramo cercano al cruce.
            where = shapely.intersection(rays[ray], geoms[hit])
            cx, cz = shapely.get_x(shapely.centroid(where)), shapely.get_y(shapely.centroid(where))
            along = shapely.line_locate_point(geoms[hit], shapely.points(cx, cz))
            ahead = shapely.line_interpolate_point(geoms[hit], along + 1.0)
            behind = shapely.line_interpolate_point(geoms[hit], along - 1.0)
            ox = (shapely.get_x(ahead) - shapely.get_x(behind)) * travel[hit]
            oz = (shapely.get_y(ahead) - shapely.get_y(behind)) * travel[hit]
            norm = np.maximum(np.hypot(ox, oz), 1e-9)
            opposite = (ox * tx[ray] + oz * tz[ray]) / norm < -mc["minOpposite"]
            twin[ray[opposite]] = True
        if twin.mean() >= mc["share"]:
            out[r, 0 if travel[c] > 0 else 1] = True
    return out


def parking_tags(tags: dict, tc: dict) -> list[bool | None]:
    """Estacionamiento por lado (izquierda, derecha) según las etiquetas parking:* de OSM: True si
    se estaciona, False si no, None si no dicen nada."""
    out: list[bool | None] = [None, None]
    for template in tc["keys"]:
        both = tags.get(template.format(side=tc["both"]))
        if both is not None:
            out = [both not in tc["no"]] * 2
        for k, side in enumerate(tc["sides"]):
            value = tags.get(template.format(side=side))
            if value is not None:
                out[k] = value not in tc["no"]
    return out


def curb_layout(
    ctx: Ctx,
    lines: list[dict],
    pts: list[np.ndarray],
    arc: list[np.ndarray],
    width: np.ndarray,
    sidewalk: np.ndarray,
    oneway: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Estacionamiento junto al bordillo y veredas hasta la fachada.

    OSM casi nunca trae el ancho de la calzada (se dibuja con sus carriles) ni si se estaciona,
    así que se mide cuánto hay del eje a los edificios de cada lado (building_frontage). Donde
    cabe un carril de estacionamiento más una vereda mínima y la clase de vía lo admite (con su
    probabilidad, estable por vía y lado), se agrega ese carril por fuera de los de circulación;
    las etiquetas parking:* de OSM mandan, y las vías con `width` en OSM se dejan como están. En
    las cuadras con fachada continua y alta (el centro) la vereda llega a la fachada (hasta
    `front.maxSidewalk`); en el resto, a lo sumo la típica de su clase. Del lado del parterre de
    una avenida de doble calzada (median_sides) no hay estacionamiento ni vereda (salvo que OSM
    la etiquete). Devuelve el estacionamiento por lado, las veredas y el ancho de circulación
    (las clases con `travel` se angostan a él cuando tienen estacionamiento)."""
    rc = ctx.cfg["roads"]
    pc = rc["parking"]
    n = len(lines)
    park = np.zeros((n, 2))
    width = width.copy()
    sidewalk = sidewalk.copy()
    classes = pc["classes"]
    median = median_sides(ctx, lines, pts, arc, oneway)
    for r in np.flatnonzero(median.any(axis=1)):
        # Con etiquetas sidewalk* de OSM, las veredas ya salen de ellas.
        if not any(key == "sidewalk" or key.startswith("sidewalk:") for key in lines[r]["tags"]):
            sidewalk[r, median[r]] = 0.0
    which = np.array(
        [r for r, el in enumerate(lines) if el["tags"]["highway"] in classes or sidewalk[r].max() > 0], dtype=np.int64
    )
    share, setback, height = building_frontage(ctx, pts, arc, which)
    ids = np.array([el["id"] % 1_000_003 for el in lines], dtype=np.float64)
    lottery = np.column_stack([stable_random(ids, 1), stable_random(ids, 2)])
    lane_w = float(pc["width"])
    min_walk = float(pc["minSidewalk"])
    fc = pc["front"]
    for r in which:
        t = lines[r]["tags"]
        spec = classes.get(t["highway"])
        excluded = any(t.get(k) in v for k, v in pc["excludeTags"].items())
        tagged_width = parse_width(t.get("width")) is not None
        tagged = parking_tags(t, pc["tags"])
        travel = min(width[r], spec["travel"]) if spec is not None and "travel" in spec else width[r]
        for k in (0, 1):
            seen = share[r, k] >= pc["minHitShare"]
            room = setback[r, k] - travel / 2 if seen else math.inf
            if median[r, k] and tagged[k] is None:
                continue
            if tagged[k] is not None:
                park[r, k] = lane_w if tagged[k] and not excluded else 0.0
            elif spec is not None and not excluded and not tagged_width:
                wanted = lottery[r, k] < spec["probability"]
                park[r, k] = lane_w if wanted and room >= lane_w + min_walk else 0.0
        if park[r].max() > 0:
            width[r] = travel
        for k in (0, 1):
            if sidewalk[r, k] <= 0 or share[r, k] < pc["minHitShare"]:
                continue
            gap = setback[r, k] - width[r] / 2 - park[r, k]
            dense = share[r, k] >= fc["share"] and height[r, k] >= fc["minHeight"]
            sidewalk[r, k] = float(
                np.clip(gap, min_walk, fc["maxSidewalk"] if dense else max(sidewalk[r, k], min_walk))
            )
    sided = (park > 0).sum(axis=1)
    log(
        f"  Estacionamiento: {int((sided > 0).sum())} de {len(which)} vías medidas "
        f"({int((sided == 2).sum())} a ambos lados) · veredas medidas contra la fachada: "
        f"{int((share >= pc['minHitShare']).sum())} lados · {int(median.sum())} lados de parterre"
    )
    return park, sidewalk, width


# Contrato con src/world/parkedCars.ts: por puesto x y z dentro de su chunk (uint16, el chunk
# entero en 65535 pasos), rumbo (uint8, vuelta completa) y semilla (uint8, tipo y color).
PARKING_DTYPE = np.dtype([("x", "<u2"), ("z", "<u2"), ("heading", "u1"), ("seed", "u1")])


def parked_footprint() -> tuple[float, float]:
    """Largo y ancho (m) del más grande de los tipos que se estacionan: config/game.json →
    parking.kinds, con las medidas de su modelo en config/vehicles.json (el tipo de cada puesto se elige
    en el juego, así que se prueba con el que más ocupa)."""
    game = json.loads((ROOT / "config" / "game.json").read_text())
    types = json.loads((ROOT / "config" / "vehicles.json").read_text())["types"]
    parked = [types[name] for name in game["parking"]["kinds"]]
    return max(float(k["length"]) for k in parked), max(float(k["width"]) for k in parked)


def off_carriageways(
    ctx: Ctx, lines: list[dict], pts: list[np.ndarray], width: np.ndarray, spots: np.ndarray, owner: np.ndarray
) -> np.ndarray:
    """Qué puestos (x, z, rumbo; de la vía `owner`) dejan al auto fuera de las calzadas de las vías
    de `spots.blockClasses`. Cuando OSM trae dos vías casi encimadas o paralelas muy juntas, el
    carril de estacionamiento de una cae en medio de la otra (autos quietos en plena calle); en
    los cruces sin nodo común el auto quedaría atravesado, y en una curva cerrada, metido en su
    propia calzada del otro lado de la esquina. Con la suya se tolera que asome hasta
    `spots.ownRoadTolerance` m (el azar del rumbo y del costado). Los puentes y túneles no están
    en `lines` (van por el paso `bridges`), así que un auto debajo de un puente se queda."""
    sc = ctx.cfg["roads"]["parking"]["spots"]
    blockers = set(sc["blockClasses"])
    keep = np.ones(len(spots), dtype=bool)
    ways = np.array([r for r, el in enumerate(lines) if el["tags"]["highway"] in blockers and width[r] > 0])
    if not len(ways) or not len(spots):
        return keep
    decks = shapely.buffer(
        np.asarray([shapely.LineString(pts[r]) for r in ways], dtype=object), width[ways] / 2, cap_style="flat"
    )
    length, breadth = parked_footprint()
    x, z, heading = spots[:, 0], spots[:, 1], spots[:, 2]
    fx, fz = np.cos(heading) * length / 2, np.sin(heading) * length / 2
    # A lo ancho: la izquierda del rumbo, (-sin, cos).
    sx, sz = -np.sin(heading) * breadth / 2, np.cos(heading) * breadth / 2
    corners = [(1, 1), (1, -1), (-1, -1), (-1, 1), (1, 1)]
    ring = np.stack([np.column_stack([x + a * fx + b * sx, z + a * fz + b * sz]) for a, b in corners], axis=1)
    cars = shapely.polygons(ring)
    car, deck = shapely.STRtree(decks).query(cars, predicate="intersects")
    own = ways[deck] == owner[car]
    inner = shapely.buffer(cars[car[own]], -float(sc["ownRoadTolerance"]), join_style="mitre")
    blocked = ~own
    blocked[own] = shapely.intersects(inner, decks[deck[own]])
    keep[car[blocked]] = False
    return keep


def parking_spots(
    ctx: Ctx,
    lines: list[dict],
    pts: list[np.ndarray],
    arc: list[np.ndarray],
    width: np.ndarray,
    park: np.ndarray,
    oneway: np.ndarray,
    node_ways: dict[int, list[tuple[int, int]]],
    crossing_nodes: set[int],
) -> dict:
    """Autos estacionados en los carriles de estacionamiento (curb_layout): un puesto cada
    `spots.spacing` m, ocupado según la ocupación de su cuadra (al azar entre los valores de
    `spots.occupancy`, estable por vía), sin tapar cruces de calles (`nodeClear` más el ancho de
    la otra), pasos peatonales y senderos (`crossingClear`), entradas de garaje (`drivewayClear`,
    donde llega una vía de servicio) ni las puntas de la vía (`endClear`), y sin que el auto toque
    la calzada de otra vía (off_carriageways). Miran hacia donde se circula por su lado: en doble
    sentido, los de la derecha hacia adelante y los de la izquierda hacia atrás; en un solo
    sentido, todos con el tráfico. Se guardan agrupados por chunk en parking.bin (ver
    PARKING_DTYPE)."""
    rc = ctx.cfg["roads"]
    sc = rc["parking"]["spots"]
    fr = ctx.frame
    rng = np.random.default_rng(sc["seed"])
    driveways = set(sc["drivewayClasses"])
    paths = set(sc["pathClasses"])
    spacing = float(sc["spacing"])
    rows: list[tuple[float, float, float]] = []
    owners: list[int] = []
    for r in np.flatnonzero(park.max(axis=1) > 0):
        el = lines[r]
        p, s = pts[r], arc[r]
        total = float(s[-1])
        # Tramos prohibidos a lo largo de la vía (inicio, fin).
        blocked: list[tuple[float, float]] = [(-math.inf, sc["endClear"]), (total - sc["endClear"], math.inf)]
        for k, nid in enumerate(el["nodes"]):
            at = float(s[k])
            if nid in crossing_nodes:
                blocked.append((at - sc["crossingClear"], at + sc["crossingClear"]))
            for o, _ in node_ways.get(nid, []):
                if o == r:
                    continue
                kind = lines[o]["tags"]["highway"]
                if kind in driveways:
                    clear = sc["drivewayClear"]
                elif kind in paths:
                    clear = sc["crossingClear"]
                else:
                    clear = sc["nodeClear"] + width[o] / 2 + park[o].max()
                blocked.append((at - clear, at + clear))
        occupancy = rng.uniform(*sc["occupancy"])
        reverse = el["tags"].get("oneway") in ctx.cfg["traffic"]["reverseValues"]
        for side in (0, 1):
            if park[r, side] <= 0:
                continue
            offset = width[r] / 2 + park[r, side] / 2
            at = np.arange(spacing / 2 + rng.uniform(0, spacing), total, spacing)
            at = at + rng.uniform(-sc["jitter"], sc["jitter"], len(at))
            free = np.ones(len(at), dtype=bool)
            for lo, hi in blocked:
                free &= (at < lo - spacing / 2) | (at > hi + spacing / 2)
            at = at[free & (rng.random(len(at)) < occupancy)]
            if not len(at):
                continue
            seg = np.clip(np.searchsorted(s, at, side="right") - 1, 0, len(p) - 2)
            d = p[seg + 1] - p[seg]
            length = np.maximum(np.hypot(d[:, 0], d[:, 1]), 1e-9)
            u = (at - s[seg]) / np.maximum(s[seg + 1] - s[seg], 1e-9)
            tx, tz = d[:, 0] / length, d[:, 1] / length
            # Izquierda (t_z, -t_x); la derecha, al revés.
            sign = 1.0 if side == 0 else -1.0
            lateral = offset + rng.uniform(-sc["lateralJitter"], sc["lateralJitter"], len(at))
            x = p[seg, 0] + d[:, 0] * u + sign * tz * lateral
            z = p[seg, 1] + d[:, 1] * u - sign * tx * lateral
            forward = (side == 1) if not oneway[r] else True
            if reverse:
                forward = not forward
            heading = np.arctan2(tz, tx) + (0.0 if forward else math.pi)
            heading += np.radians(rng.uniform(-sc["headingJitterDeg"], sc["headingJitterDeg"], len(at)))
            rows.extend(zip(x.tolist(), z.tolist(), heading.tolist(), strict=True))
            owners.extend([int(r)] * len(at))

    spots = np.array(rows, dtype=np.float64).reshape(-1, 3)
    clear = off_carriageways(ctx, lines, pts, width, spots, np.array(owners, dtype=np.int64))
    log(f"  {int((~clear).sum())} puestos descartados por caer sobre una calzada (otra vía o la suya en una curva)")
    spots = spots[clear]
    inside = (spots[:, 0] >= fr.xmin) & (spots[:, 0] < fr.xmax) & (spots[:, 1] >= fr.zmin) & (spots[:, 1] < fr.zmax)
    spots = spots[inside]
    ci = np.floor((spots[:, 0] - fr.xmin) / fr.chunk).astype(np.int64)
    cj = np.floor((spots[:, 1] - fr.zmin) / fr.chunk).astype(np.int64)
    order = np.lexsort((cj, ci))
    spots, ci, cj = spots[order], ci[order], cj[order]
    out = np.zeros(len(spots), dtype=PARKING_DTYPE)
    step = np.iinfo(np.uint16).max
    out["x"] = np.clip(np.round((spots[:, 0] - (fr.xmin + ci * fr.chunk)) / fr.chunk * step), 0, step)
    out["z"] = np.clip(np.round((spots[:, 1] - (fr.zmin + cj * fr.chunk)) / fr.chunk * step), 0, step)
    out["heading"] = np.round((spots[:, 2] % (2 * math.pi)) / (2 * math.pi) * 256).astype(np.int64) % 256
    out["seed"] = rng.integers(0, 256, len(spots), dtype=np.uint8)
    write_file(ctx.out / "parking.bin", out.tobytes())
    keys, first, counts = np.unique(np.column_stack([ci, cj]), axis=0, return_index=True, return_counts=True)
    chunks = [[int(i), int(j), int(a), int(c)] for (i, j), a, c in zip(keys, first, counts, strict=True)]
    log(f"  {len(out)} autos estacionados en {len(chunks)} chunks · {out.nbytes / 1e6:.1f} MB")
    return {"url": "parking.bin", "count": len(out), "stride": PARKING_DTYPE.itemsize, "chunks": chunks}


# Ancho y veredas de cada vía dibujada (lo escribe `roads`, lo lee `walks`).
ROAD_WAYS = "roads-ways.npz"


def painted_crossings(elements: list[dict], rc: dict) -> set[int]:
    """Los nodos de OSM donde hay un paso peatonal pintado."""
    cross_values = set(rc["crossings"]["values"])
    nodes: set[int] = set()
    for el in elements:
        tags = el.get("tags", {})
        painted = tags.get("crossing") in cross_values or (rc["crossings"]["untagged"] and "crossing" not in tags)
        if el["type"] == "node" and painted:
            nodes.add(el["id"])
        elif el["type"] == "way" and tags.get("footway") == "crossing" and painted:
            nodes.update(el.get("nodes", []))
    return nodes


def wanted_ways(elements: list[dict], rc: dict) -> tuple[list[dict], list[tuple[dict, dict]]]:
    """Las calles que se dibujan, y las plazas y estacionamientos con la regla que les toca."""
    classes = rc["classes"]

    def matches(tags: dict, spec: dict) -> bool:
        return all(tags.get(k) in v for k, v in spec["match"].items()) and not any(
            tags.get(k) in v for k, v in spec.get("excludeValues", {}).items()
        )

    def excluded(tags: dict) -> bool:
        return any(tags.get(k, "no") != "no" for k in rc["excludeUnlessNo"]) or any(
            tags.get(k) in v for k, v in rc["excludeValues"].items()
        )

    lines, areas = [], []
    for el in elements:
        geom = el.get("geometry") or []
        if el["type"] != "way" or len(geom) < 2 or any(p is None for p in geom):
            continue
        tags = el.get("tags", {})
        area = next((spec for spec in rc["areas"].values() if matches(tags, spec)), None)
        if area is not None:
            if el["nodes"][0] == el["nodes"][-1] and len(geom) >= 4:
                areas.append((el, area))
        elif tags.get("highway") in classes and not excluded(tags):
            lines.append(el)
    return lines, areas


def way_axes(fr: Frame, items: list[dict]) -> list[np.ndarray]:
    """El eje de cada vía de OSM, en metros del marco local."""
    counts = np.array([len(el["geometry"]) for el in items], dtype=np.int64)
    starts = np.concatenate([[0], np.cumsum(counts)])
    lon = np.fromiter((p["lon"] for el in items for p in el["geometry"]), np.float64, int(starts[-1]))
    lat = np.fromiter((p["lat"] for el in items for p in el["geometry"]), np.float64, int(starts[-1]))
    x, z = fr.lonlat_to_local(lon, lat)
    return [np.column_stack([x[a:b], z[a:b]]) for a, b in itertools.pairwise(starts)]


def tagged_ways(lines: list[dict], rc: dict, mat_of_surface: dict[str, int]) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, list[list[str]]]:
    """Prioridad, ancho, carriles, sentido y material de cada calle por su tipo de vía, o por las etiquetas de OSM cuando existen.
    Sin etiqueta el material queda en -1; al final, cuáles puede decir la foto."""
    n, classes, ph = len(lines), rc["classes"], rc["photo"]
    prio = np.zeros(n, dtype=np.int64)
    width = np.zeros(n)
    lanes = np.zeros(n, dtype=np.int64)
    oneway = np.zeros(n, dtype=bool)
    mat = np.full(n, -1, dtype=np.int64)
    allowed_names: list[list[str]] = []
    for r, el in enumerate(lines):
        t = el["tags"]
        c = classes[t["highway"]]
        prio[r] = c["priority"]
        oneway[r] = (
            t.get("oneway") in rc["onewayValues"]
            or t.get("junction") in rc["onewayJunctions"]
            or (t["highway"] in rc["onewayClasses"] and t.get("oneway") != "no")
        )
        wd = parse_width(t.get("width"))
        if wd is not None and not rc["minWidth"] <= wd <= rc["maxWidth"]:
            wd = None
        if c["marked"]:
            default_lanes = c["lanesOneway"] if oneway[r] else c["lanes"]
            lanes[r] = max(1, min(parse_lanes(t.get("lanes")) or default_lanes, rc["maxLanes"]))
            width[r] = wd or lanes[r] * rc["laneWidth"]
            # Ancho y carriles de OSM que no cuadran (p. ej. width=20 con lanes=1): manda el ancho.
            if not rc["minLaneWidth"] <= width[r] / lanes[r] <= rc["maxLaneWidth"]:
                lanes[r] = max(1, min(rc["maxLanes"], round(width[r] / rc["laneWidth"])))
        else:
            width[r] = wd or rc["serviceWidths"].get(t.get("service", ""), c["width"])
        surface = t.get("surface")
        if surface in mat_of_surface:
            mat[r] = mat_of_surface[surface]
        allowed_names.append(rc["photoResolvedSurfaces"].get(surface, ph["classes"]))
    return prio, width, lanes, oneway, mat, allowed_names


def axis_colors(ctx: Ctx, pts: list[np.ndarray], arc: list[np.ndarray], width: np.ndarray) -> np.ndarray:
    """Color de la foto a lo largo del eje de cada calle, sin vegetación ni sombras: la mediana, o NaN si no alcanza."""
    ph = ctx.cfg["roads"]["photo"]
    failed = download_tiles(ctx, ph["zoom"])
    if failed:
        log(
            f"  Aviso: {failed} tiles z{ph['zoom']} no se pudieron descargar (esas calles usan el material por defecto)"
        )
    samples_x, samples_z, samples_owner = [], [], []
    for r in np.flatnonzero(width >= ph["minWidth"]):
        total = arc[r][-1]
        at = np.arange(ph["spacing"] / 2, total, ph["spacing"]) if total > ph["spacing"] else np.array([total / 2])
        samples_x.append(np.interp(at, arc[r], pts[r][:, 0]))
        samples_z.append(np.interp(at, arc[r], pts[r][:, 1]))
        samples_owner.append(np.full(len(at), r, dtype=np.int64))
    road_rgb = np.full((len(pts), 3), np.nan)
    if samples_owner:
        owner = np.concatenate(samples_owner)
        rgb = sample_tiles(ctx, np.concatenate(samples_x), np.concatenate(samples_z), ph["zoom"]).astype(np.int32)
        lum = rgb.sum(axis=1) / 3
        valid = (
            (rgb[:, 0] >= 0)
            & (2 * rgb[:, 1] - rgb[:, 0] - rgb[:, 2] <= ph["excessGreenMax"])
            & (lum > ph["shadowLumMax"])
        )
        owner, rgb = owner[valid], rgb[valid].astype(np.float64)
        cuts = np.flatnonzero(np.diff(owner)) + 1
        for group_owner, group_rgb in zip(np.split(owner, cuts), np.split(rgb, cuts), strict=True):
            if len(group_owner) >= ph["minSamples"]:
                road_rgb[group_owner[0]] = np.median(group_rgb, axis=0)
    return road_rgb


def photo_materials(
    lines: list[dict], pts: list[np.ndarray], arc: list[np.ndarray], road_rgb: np.ndarray, mat: np.ndarray, allowed_names: list[list[str]], rc: dict
) -> np.ndarray:
    """Completa en `mat` el material de las calles sin etiqueta: el de la foto y las calles de alrededor, o el de su tipo de
    vía. Devuelve de dónde salió cada uno."""
    ph, materials = rc["photo"], rc["materials"]
    has_color = ~np.isnan(road_rgb[:, 0])
    feats = color_features(np.nan_to_num(road_rgb))

    # 0 = etiqueta de OSM, 1 = foto + vecindario, 2 = valor por defecto del tipo de vía.
    source = np.where(mat >= 0, 0, 2)
    photo_idx = [materials.index(m) for m in ph["classes"]]
    train = has_color & np.isin(mat, photo_idx)
    middle = np.array(
        [[np.interp(a[-1] / 2, a, p[:, 0]), np.interp(a[-1] / 2, a, p[:, 1])] for p, a in zip(pts, arc, strict=True)]
    )
    if all(int(np.sum(train & (mat == c))) >= ph["minTrainingPerClass"] for c in photo_idx):
        rng = np.random.default_rng(ph["seed"])
        accuracy, confusion, sure_share, sure_accuracy = cross_validate(
            feats[train], mat[train], middle[train], photo_idx, ph, rng
        )
        log(
            f"Material por foto + vecindario: {accuracy:.0%} de acierto en validación cruzada "
            f"({int(train.sum())} calles con etiqueta); {sure_accuracy:.0%} en el {sure_share:.0%} más seguro"
        )
        for name, row in zip(ph["classes"], confusion, strict=True):
            log(f"  {name:>9} -> " + " · ".join(f"{m} {v}" for m, v in zip(ph["classes"], row, strict=True)))
        todo = np.flatnonzero((mat < 0) & has_color)
        if len(todo):
            votes = surface_votes(feats[train], mat[train], middle[train], feats[todo], middle[todo], photo_idx, ph)
            allowed = np.array([[m in allowed_names[r] for m in ph["classes"]] for r in todo], dtype=bool)
            votes = votes.reshape(len(todo), len(photo_idx)) * allowed.reshape(len(todo), len(photo_idx))
            total = votes.sum(axis=1)
            share = np.divide(votes.max(axis=1), total, out=np.zeros(len(todo)), where=total > 0)
            sure = share >= ph["minVote"]
            mat[todo[sure]] = np.asarray(photo_idx)[votes.argmax(axis=1)[sure]]
            source[todo[sure]] = 1
    else:
        log("Aviso: pocas calles con `surface` en OSM para entrenar; se usa el material por defecto")
    for r in np.flatnonzero(mat < 0):
        default = rc["classes"][lines[r]["tags"]["highway"]]["material"]
        mat[r] = materials.index(default if default in allowed_names[r] else allowed_names[r][0])
    return source


def way_tones(road_rgb: np.ndarray, mat: np.ndarray, rc: dict) -> np.ndarray:
    """Qué tan clara u oscura se ve cada calle frente a la típica de su material."""
    has_color = ~np.isnan(road_rgb[:, 0])
    tone = np.ones(len(mat))
    lum_road = road_rgb.mean(axis=1)
    for m in range(len(rc["materials"])):
        sel = has_color & (mat == m)
        if sel.any():
            tone[sel] = np.clip(lum_road[sel] / np.median(lum_road[sel]), rc["tone"]["min"], rc["tone"]["max"])
    return tone


def tagged_sidewalks(lines: list[dict], mat: np.ndarray, rc: dict) -> np.ndarray:
    """Vereda por lado (izquierda/derecha según el sentido de la vía): etiquetas de OSM si existen; si no, el ancho típico del
    tipo de vía. Solo en calles pavimentadas."""
    sidewalk_ok = np.isin(mat, [rc["materials"].index(m) for m in rc["sidewalkMaterials"]])
    sw_cfg = rc["sidewalkTags"]
    sidewalk = np.zeros((len(lines), 2))
    for r, el in enumerate(lines):
        t = el["tags"]
        default = rc["classes"][t["highway"]]["sidewalk"]
        present = default or sw_cfg["taggedWidth"]
        sides: list[bool | None] = [None, None]
        value = t.get("sidewalk")
        if value in sw_cfg["yes"] or value in sw_cfg["no"]:
            sides = [value in sw_cfg["yes"]] * 2
        elif value in sw_cfg["sides"]:
            sides = [value == side for side in sw_cfg["sides"]]
        if t.get("sidewalk:both") is not None:
            sides = [t["sidewalk:both"] in sw_cfg["yes"]] * 2
        for k, side in enumerate(sw_cfg["sides"]):
            if t.get(f"sidewalk:{side}") is not None:
                sides[k] = t[f"sidewalk:{side}"] in sw_cfg["yes"]
        if sidewalk_ok[r]:
            sidewalk[r] = [default if s is None else (present if s else 0.0) for s in sides]
    return sidewalk


def way_junctions(
    ways: Ways, node_ways: dict[int, list[tuple[int, int]]], crossing_nodes: set[int], rc: dict
) -> tuple[list[list[tuple[float, float]]], list[list[float]]]:
    """Intersecciones entre vías pintadas (ahí se cortan las líneas) y cruces peatonales de cada calle, a lo largo de su eje."""

    def axis(r: int, k: int) -> np.ndarray:
        p = ways.pts[r]
        v = p[min(k + 1, len(p) - 1)] - p[max(k - 1, 0)]
        norm = float(np.hypot(v[0], v[1]))
        return v / norm if norm > 0 else v

    jc = rc["junctions"]
    min_sin = math.sin(math.radians(jc["minAngleDeg"]))
    junctions: list[list[tuple[float, float]]] = [[] for _ in range(len(ways.lines))]
    crossings: list[list[float]] = [[] for _ in range(len(ways.lines))]
    for r, el in enumerate(ways.lines):
        for k, nid in enumerate(el["nodes"]):
            if nid in crossing_nodes:
                crossings[r].append(float(ways.arc[r][k]))
            if not ways.lanes[r]:
                continue
            box = 0.0
            for o, ko in node_ways[nid]:
                if o == r or ways.prio[o] < jc["minPriority"]:
                    continue
                a, b = axis(r, k), axis(o, ko)
                sin_a = abs(float(a[0] * b[1] - a[1] * b[0]))
                if sin_a >= min_sin:
                    box = max(box, min((ways.width[o] / 2 + ways.park[o].max()) / sin_a, jc["maxBoxLength"]))
            if box > 0:
                junctions[r].append((float(ways.arc[r][k]), box))

    # Cajas muy juntas (cruzar las dos calzadas de una avenida con parterre) se unen en una sola.
    for r in range(len(ways.lines)):
        merged: list[list[float]] = []
        for s_mid, box in sorted(junctions[r]):
            lo, hi = s_mid - box, s_mid + box
            if merged and lo - merged[-1][1] <= jc["mergeGap"]:
                merged[-1][1] = max(merged[-1][1], hi)
            else:
                merged.append([lo, hi])
        junctions[r] = [((lo + hi) / 2, (hi - lo) / 2) for lo, hi in merged]
    return junctions, crossings


def chunks_of(fr: Frame, box: Sequence[float]) -> Iterator[tuple[int, int]]:
    """Los chunks que toca una caja (minx, minz, maxx, maxz)."""
    minx, minz, maxx, maxz = box

    def span(lo: float, hi: float, origin: float, count: int) -> range:
        return range(max(0, math.floor((lo - origin) / fr.chunk)), min(count - 1, math.floor((hi - origin) / fr.chunk)) + 1)

    return itertools.product(span(minx, maxx, fr.xmin, fr.nx), span(minz, maxz, fr.zmin, fr.nz))


def cut_ways(ctx: Ctx, ways: Ways, junctions: list[list[tuple[float, float]]], crossings: list[list[float]], chunks: Chunks) -> None:
    """Corta cada calle en tramos por chunk, con margen para el ancho y la vereda."""
    fr, rc = ctx.frame, ctx.cfg["roads"]
    dec, em = rc["decimals"], rc["eventMargin"]
    for r in range(len(ways.lines)):
        p, s = ways.pts[r], ways.arc[r]
        reach = ways.width[r] / 2 + ways.park[r].max() + ways.sidewalk[r].max() + rc["chunkMargin"]
        lo = np.minimum(p[:-1], p[1:]) - reach
        hi = np.maximum(p[:-1], p[1:]) + reach
        per_chunk: dict[tuple[int, int], list[int]] = defaultdict(list)
        for k in range(len(p) - 1):
            for key in chunks_of(fr, (*lo[k], *hi[k])):
                per_chunk[key].append(k)
        header = [
            int(ways.prio[r]),
            round(float(ways.width[r]) / 2, 2),
            float(ways.sidewalk[r, 0]),
            float(ways.sidewalk[r, 1]),
            int(ways.mat[r]),
            int(ways.lanes[r]),
            int(ways.oneway[r]),
            round(float(ways.tone[r]), 3),
        ]
        for key, segs in per_chunk.items():
            for run in np.split(np.asarray(segs), np.flatnonzero(np.diff(segs) > 1) + 1):
                a, b = int(run[0]), int(run[-1]) + 1
                s0, s1 = s[a] - em, s[b] + em
                chunks[key]["r"].append(
                    [
                        *header,
                        np.round(p[a : b + 1], dec).ravel().tolist(),
                        np.round(s[a : b + 1], dec).tolist(),
                        [round(v, dec) for sj, box in junctions[r] if s0 <= sj <= s1 for v in (sj, box)],
                        [round(sc, dec) for sc in crossings[r] if s0 <= sc <= s1],
                        round(float(ways.park[r, 0]), 2),
                        round(float(ways.park[r, 1]), 2),
                    ]
                )


def cut_areas(ctx: Ctx, areas: list[tuple[dict, dict]], mat_of_surface: dict[str, int], chunks: Chunks) -> int:
    """Plazas peatonales y estacionamientos: polígonos rellenos con su material. Devuelve cuántos."""
    fr, rc = ctx.frame, ctx.cfg["roads"]
    materials, dec, margin = rc["materials"], rc["decimals"], rc["chunkMargin"]
    count = 0
    for (el, spec), ring in zip(areas, way_axes(fr, [el for el, _ in areas]) if areas else [], strict=True):
        poly = shapely.make_valid(shapely.Polygon(ring).simplify(rc["areaSimplify"]))
        m = mat_of_surface.get(el.get("tags", {}).get("surface"), materials.index(spec["material"]))
        for part in polygon_parts(np.asarray([poly], dtype=object)):
            if part.is_empty or part.area <= 0:
                continue
            minx, minz, maxx, maxz = part.bounds
            rings = polygon_rings(part, dec)
            for i, j in chunks_of(fr, (minx - margin, minz - margin, maxx + margin, maxz + margin)):
                chunks[(i, j)]["a"].append([m, *rings])
            count += 1
    return count


def cut_grounds(ctx: Ctx, parks: list, pitches: list, chunks: Chunks) -> None:
    """Parques, recortados a cada chunk con margen, y canchas con el marco de sus líneas."""
    fr, dec, margin = ctx.frame, ctx.cfg["roads"]["decimals"], ctx.cfg["roads"]["chunkMargin"]
    for poly in parks:
        minx, minz, maxx, maxz = poly.bounds
        for i, j in chunks_of(fr, (minx - margin, minz - margin, maxx + margin, maxz + margin)):
            x0, z0 = fr.chunk_origin(i, j)
            box = shapely.box(x0 - margin, z0 - margin, x0 + fr.chunk + margin, z0 + fr.chunk + margin)
            for part in polygon_parts(np.asarray([shapely.intersection(poly, box)], dtype=object)):
                chunks[(i, j)]["p"].append(polygon_rings(part, dec))
    for sport, surface, frame, poly in pitches:
        minx, minz, maxx, maxz = poly.bounds
        head = [sport, surface, *(round(float(v), 3) for v in frame)]
        for i, j in chunks_of(fr, (minx - margin, minz - margin, maxx + margin, maxz + margin)):
            chunks[(i, j)]["f"].append([*head, *polygon_rings(poly, dec)])


def step_roads(ctx: Ctx) -> None:
    """Calles de OSM listas para pintarse sobre el terreno: eje, ancho, material, carriles y cruces.

    El material sale de la etiqueta `surface` de OSM; donde falta, del color de la foto a lo
    largo del eje y del material de las calles etiquetadas de alrededor (vecinos más cercanos).
    """
    rc = ctx.cfg["roads"]
    fr = ctx.frame
    elements = fetch_osm_roads(ctx)["elements"]
    materials: list[str] = rc["materials"]
    mat_of_surface = {v: materials.index(m) for m, values in rc["surfaces"].items() for v in values}

    crossing_nodes = painted_crossings(elements, rc)
    lines, areas = wanted_ways(elements, rc)
    n = len(lines)
    pts = way_axes(fr, lines)
    arc = [np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(p, axis=0).T))]) for p in pts]

    prio, width, lanes, oneway, mat, allowed_names = tagged_ways(lines, rc, mat_of_surface)
    road_rgb = axis_colors(ctx, pts, arc, width)
    source = photo_materials(lines, pts, arc, road_rgb, mat, allowed_names, rc)

    tone = way_tones(road_rgb, mat, rc)
    lanes[~np.isin(mat, [materials.index(m) for m in rc["markedMaterials"]])] = 0
    sidewalk = tagged_sidewalks(lines, mat, rc)
    park, sidewalk, width = curb_layout(ctx, lines, pts, arc, width, sidewalk, oneway)

    # Para la red peatonal (paso `walks`): medio ancho de circulación, veredas y estacionamiento
    # de cada vía (izquierda, derecha), tal como se dibujan.
    np.savez_compressed(
        ctx.cache / ROAD_WAYS,
        ids=np.array([el["id"] for el in lines], dtype=np.int64),
        half=(width / 2).astype(np.float32),
        sidewalk=sidewalk.astype(np.float32),
        park=park.astype(np.float32),
    )

    ways = Ways(lines, pts, arc, prio, width, lanes, oneway, mat, tone, sidewalk, park)
    node_ways: dict[int, list[tuple[int, int]]] = defaultdict(list)
    for r, el in enumerate(lines):
        for k, nid in enumerate(el["nodes"]):
            node_ways[nid].append((r, k))

    junctions, crossings = way_junctions(ways, node_ways, crossing_nodes, rc)

    out_dir = ctx.out / "roads"
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True)
    chunks: Chunks = defaultdict(lambda: {"r": [], "a": [], "p": [], "f": []})

    cut_ways(ctx, ways, junctions, crossings, chunks)
    area_count = cut_areas(ctx, areas, mat_of_surface, chunks)
    parks, pitches = ground_features(ctx)
    cut_grounds(ctx, parks, pitches, chunks)

    index, total_bytes = [], 0
    for (i, j), content in sorted(chunks.items()):
        text = json.dumps(content, separators=(",", ":"))
        write_file(out_dir / f"{i}_{j}.json", text)
        total_bytes += len(text)
        index.append([i, j, sum(len(v) for v in content.values())])

    sources = ["etiqueta OSM", "foto + vecindario", "por defecto"]
    log(
        f"Calles: {n} · "
        + " · ".join(f"{m} {int((mat == k).sum())}" for k, m in enumerate(materials))
        + " | material por "
        + " · ".join(f"{name} {int((source == k).sum())}" for k, name in enumerate(sources))
    )
    log(
        f"  {int((lanes > 0).sum())} con carriles pintados · {sum(map(len, junctions))} intersecciones · "
        f"{sum(map(len, crossings))} cruces · {area_count} áreas · {len(index)} chunks · {total_bytes / 1e6:.1f} MB"
    )
    by_sport = {name: sum(1 for p in pitches if p[0] == k) for k, name in enumerate(PITCH_SPORTS)}
    log(f"  {len(parks)} parques y jardines · {len(pitches)} canchas {by_sport}")
    lamps = street_lamps(ctx, lines, pts, arc, width, park, sidewalk, prio, mat == materials.index("unpaved"))
    parking = parking_spots(ctx, lines, pts, arc, width, park, oneway, node_ways, crossing_nodes)
    ctx.save_part(
        "roads",
        {
            "lamps": lamps,
            "parking": parking,
            "roads": {
                "url": "roads/{i}_{j}.json",
                "count": n,
                "areas": area_count,
                "parks": len(parks),
                "pitches": len(pitches),
                "materials": materials,
                "chunks": index,
            },
            "map": map_layers(ctx, parks),
        },
    )


def map_layers(ctx: Ctx, parks: list) -> dict:
    """Lo que el mapa del juego (src/ui/mapLayers.ts) necesita de toda la ciudad y no está en
    otro archivo entero: los parques, simplificados a `map.simplify` m y sin los que miden menos
    de `map.minParkArea` m² (a la escala del mapa no se ven). map.json: anillos [x, z, …] en m
    enteros del marco local; las calles salen de traffic.bin y el agua de water.json."""
    mc = ctx.cfg["roads"]["map"]
    simple = shapely.simplify(np.asarray(parks, dtype=object), mc["simplify"]) if parks else np.array([])
    out = [
        [np.round(np.asarray(ring.coords)[:-1]).astype(int).ravel().tolist() for ring in [p.exterior, *p.interiors]]
        for p in polygon_parts(simple)
        if p.area >= mc["minParkArea"]
    ]
    text = json.dumps({"parks": out}, separators=(",", ":"))
    write_file(ctx.out / "map.json", text)
    log(f"  Mapa: {len(out)} parques · {len(text) / 1e3:.0f} KB")
    return {"url": "map.json", "parks": len(out)}
