"""Puentes y muelles: el paso `bridges`."""

from __future__ import annotations

import json
import math
from collections import defaultdict
from dataclasses import dataclass, replace
from typing import NamedTuple

import numpy as np
import shapely
from scipy.spatial import cKDTree

from world.base import Ctx, Frame, Heightmap, load_heightmap, local_polygons_from_rings, log, write_file
from world.ground import level_polygon
from world.lamps import LAMP_DEAD, LAMP_GROUND, LAMP_LED
from world.osm import fetch_osm_roads, parse_lanes, parse_width


def bridge_chains(ways: list[dict]) -> list[list[tuple[int, bool]]]:
    """Encadena los tramos de puente que comparten un extremo (misma capa y mismo tipo): un
    puente largo suele venir partido en varios tramos de OSM. Donde se juntan tres o más
    tramos (un ramal que sale del viaducto) la cadena se corta. Cada cadena es una lista de
    (índice del tramo, invertido)."""
    ends: dict[int, list[int]] = defaultdict(list)
    for k, w in enumerate(ways):
        ends[w["nodes"][0]].append(k)
        ends[w["nodes"][-1]].append(k)

    def key(w: dict) -> tuple:
        return (w["tags"].get("layer", "1"), w["_kind"])

    used = [False] * len(ways)
    chains = []
    for start in range(len(ways)):
        if used[start]:
            continue
        used[start] = True
        chain = [(start, False)]
        for forward in (True, False):
            while True:
                k, rev = chain[-1] if forward else chain[0]
                nodes = ways[k]["nodes"]
                # Extremo libre de la cadena en esta dirección.
                tip = (nodes[0] if rev else nodes[-1]) if forward else (nodes[-1] if rev else nodes[0])
                others = [o for o in ends[tip] if o != k]
                if len(others) != 1 or used[others[0]] or key(ways[others[0]]) != key(ways[start]):
                    break
                o = others[0]
                used[o] = True
                o_nodes = ways[o]["nodes"]
                if forward:
                    chain.append((o, o_nodes[-1] == tip))
                else:
                    chain.insert(0, (o, o_nodes[0] == tip))
        chains.append(chain)
    return chains


def deck_profile(
    s: np.ndarray, req: np.ndarray, lo: np.ndarray, anchor: np.ndarray, grade: np.ndarray, repair: float
) -> np.ndarray:
    """Altura del tablero a lo largo de la cadena (arco `s`).

    `req`: lo que cada punto pide librar; `lo`: el mínimo (apenas sobre el suelo); `anchor`:
    alturas fijas (estribos en el suelo, uniones con otros puentes, tramos pegados a otro
    tablero; NaN = libre); `grade`: pendiente máxima de cada tramo. El tablero sube hacia lo
    que pide librar con esa pendiente (dilatación: dos barridos) y baja hacia los puntos fijos
    con la misma pendiente (erosión desde ellos): donde no alcanza, queda lo más alto posible.
    Si dos puntos fijos piden más pendiente que esa (un ramal que llega alto a una rampa
    corta), el salto se reparte en los puntos libres vecinos con la pendiente `repair`.
    """
    n = len(s)
    step = np.diff(s) * grade
    up = np.where(np.isnan(anchor), req, np.maximum(req, anchor))
    for i in range(1, n):
        up[i] = max(up[i], up[i - 1] - step[i - 1])
    for i in range(n - 2, -1, -1):
        up[i] = max(up[i], up[i + 1] - step[i])
    cap = np.where(np.isnan(anchor), np.inf, anchor)
    for i in range(1, n):
        cap[i] = min(cap[i], cap[i - 1] + step[i - 1])
    for i in range(n - 2, -1, -1):
        cap[i] = min(cap[i], cap[i + 1] + step[i])
    y = np.maximum(np.minimum(up, cap), lo)
    y = np.where(np.isnan(anchor), y, anchor)
    free = np.isnan(anchor)
    most = np.diff(s) * repair
    for i in range(1, n):
        if free[i]:
            y[i] = min(max(y[i], y[i - 1] - most[i - 1]), y[i - 1] + most[i - 1])
    for i in range(n - 2, -1, -1):
        if free[i]:
            y[i] = min(max(y[i], y[i + 1] - most[i]), y[i + 1] + most[i])
    return y


def line_parts(geom) -> list:
    """Líneas sueltas de una geometría (desarmando multilíneas y colecciones)."""
    parts = shapely.get_parts(np.asarray([geom], dtype=object))
    while np.isin(shapely.get_type_id(parts), (4, 5, 6, 7)).any():
        parts = shapely.get_parts(parts)
    return [p for p in parts if shapely.get_type_id(p) in (1, 2)]  # 1 = LineString, 2 = LinearRing


def quay_probe(hq: dict) -> np.ndarray:
    """Distancias tierra adentro (m) donde un muelle mira el relieve."""
    return np.arange(hq["from"], hq["to"] + 1e-9, hq["step"])


def quay_tops(
    ctx: Ctx, p: np.ndarray, right: np.ndarray, hm: Heightmap, water_level: float
) -> tuple[np.ndarray, np.ndarray]:
    """Altura del paseo a lo largo del borde del agua `p` (tierra hacia `right`) y el relieve que
    mira en cada punto (`quay_probe`). Donde el muelle cae en una zona de `terrain.levels` con
    `quays`, esa es su cota."""
    qc = ctx.cfg["bridges"]["quays"]
    hq = qc["height"]
    dists = quay_probe(hq)
    # El relieve tierra adentro (un percentil alto), suavizado a lo largo.
    gx = p[:, 0, None] + right[:, 0, None] * dists[None, :]
    gz = p[:, 1, None] + right[:, 1, None] * dists[None, :]
    ground = hm.sample(gx.ravel(), gz.ravel()).reshape(gx.shape)
    top = np.percentile(ground, hq["percentile"], axis=1)
    win = int(round(hq["smooth"] / qc["sample"]))
    if win > 0:
        top = np.convolve(np.pad(top, win, mode="edge"), np.ones(2 * win + 1) / (2 * win + 1), mode="valid")
    # Un malecón es casi plano: entre un mínimo y un máximo sobre el agua (el relieve es de
    # superficie: árboles, edificios y el cerro lo levantan) y con poca pendiente a lo largo.
    top = np.clip(top, water_level + hq["minFreeboard"], water_level + hq["maxFreeboard"])
    for zone in ctx.cfg["terrain"].get("levels", {}).get("zones", []):
        if "quays" in zone:
            top[shapely.contains_xy(level_polygon(zone, ctx.frame), p[:, 0], p[:, 1])] = float(zone["quays"])
    rise = hq["maxGrade"] * np.hypot(*np.diff(p, axis=0).T)
    for i in range(1, len(p)):
        top[i] = np.clip(top[i], top[i - 1] - rise[i - 1], top[i - 1] + rise[i - 1])
    for i in range(len(p) - 2, -1, -1):
        top[i] = np.clip(top[i], top[i + 1] - rise[i], top[i + 1] + rise[i])
    return top, ground


def quay_records(
    ctx: Ctx,
    water: np.ndarray,
    promenades: list[tuple[str, np.ndarray]],
    hm: Heightmap,
    water_level: float,
    rng: np.random.Generator,
) -> tuple[list[dict], list[list], list[list]]:
    """Muelles: el borde del agua junto a los malecones (vías de OSM cuyo nombre contiene alguno
    de `bridges.quays.promenades`). El relieve de 30 m convierte el muro del malecón en una
    ladera de barro; aquí vuelve a ser un paseo a la altura de la vereda con un muro macizo hasta
    el fondo y baranda solo del lado del agua. Mismo formato que los puentes (tipo "quay", todo
    rampa maciza) más `edges` (baranda a la izquierda, donde queda el agua; nada del lado de
    tierra). Postes de luz a lo largo del borde, con el brazo hacia el paseo, y una hilera de
    palmeras: x, z, y (tablero), alto y semilla."""
    qc = ctx.cfg["bridges"]["quays"]
    lc = ctx.cfg["roads"]["lamps"]
    pc = qc["palms"]
    if not promenades:
        return [], [], []
    lines = [shapely.LineString(p) for _, p in promenades]
    corridor = shapely.union_all(shapely.buffer(np.asarray(lines, dtype=object), qc["reach"]))
    hq, wq, lq = qc["height"], qc["width"], qc["lamps"]
    dists = quay_probe(hq)
    records: list[dict] = []
    lamps: list[list] = []
    palms: list[list] = []
    for poly in water:
        if poly.area < qc["minWaterArea"] or not poly.intersects(corridor):
            continue
        edge = line_parts(shapely.intersection(poly.boundary, corridor))
        if not edge:
            continue
        for line in line_parts(shapely.line_merge(shapely.MultiLineString(edge))):
            line = shapely.simplify(line, qc["simplify"])
            if line.length < qc["minLength"]:
                continue
            n = max(2, math.ceil(line.length / qc["sample"]) + 1)
            p = shapely.get_coordinates(shapely.line_interpolate_point(line, np.linspace(0, line.length, n)))
            t = np.gradient(p, axis=0)
            t /= np.maximum(np.hypot(t[:, 0], t[:, 1]), 1e-9)[:, None]
            right = np.column_stack([-t[:, 1], t[:, 0]])
            # El agua va a la izquierda (lado -1 del juego): si cae a la derecha, se invierte el eje.
            probe = p + right * qc["probe"]
            if shapely.contains_xy(poly, probe[:, 0], probe[:, 1]).mean() > 0.5:
                p, t = p[::-1].copy(), -t[::-1]
                right = np.column_stack([-t[:, 1], t[:, 0]])
            top, ground = quay_tops(ctx, p, right, hm, water_level)
            # Ancho: hasta donde el relieve llega a la altura del paseo (ahí el tablero queda a ras).
            reached = ground >= (top - wq["tolerance"])[:, None]
            need = np.where(reached.any(axis=1), dists[np.argmax(reached, axis=1)], wq["max"])
            width = float(np.clip(np.percentile(need, wq["percentile"]), wq["min"], wq["max"]))
            center = p + right * (width / 2)
            name = min(promenades, key=lambda pr: shapely.distance(shapely.LineString(pr[1]), line))[0]
            records.append(
                {
                    "kind": "quay",
                    "name": name,
                    "width": round(width - 2 * qc["margin"], 2),
                    "margin": qc["margin"],
                    "deck": qc["deck"],
                    "lanes": 0,
                    "oneway": False,
                    "surface": qc["surface"],
                    "covered": False,
                    "attached": False,
                    "pts": [round(float(v), 2) for trio in zip(center[:, 0], center[:, 1], top, strict=True) for v in trio],
                    "part": [1] * n,
                    "edges": ["railing", "none"],
                }
            )
            # Postes junto a la baranda, con el brazo hacia el paseo; alumbran también el suelo.
            arc = np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(p, axis=0).T))])
            for at in np.arange(rng.random() * lq["spacing"], arc[-1], lq["spacing"]):
                i = min(max(int(np.searchsorted(arc, at)), 1), n - 1)
                px, pz, py = (float(np.interp(at, arc, v)) for v in (p[:, 0], p[:, 1], top))
                rx, rz = right[i]
                flags = LAMP_GROUND | (LAMP_LED if rng.random() < lq["led"] else 0)
                flags |= LAMP_DEAD if rng.random() < lc["deadShare"] else 0
                lamps.append(
                    [round(px + rx * lq["inset"], 2), round(pz + rz * lq["inset"], 2), round(py, 2), lq["height"], round(math.atan2(rz, rx), 4), flags]
                )
            # Palmeras en hilera, más adentro que los postes (y a medio camino entre ellos).
            inset = min(pc["inset"], width - pc["margin"])
            for at in np.arange(pc["spacing"] / 2 + rng.random() * pc["jitter"], arc[-1] - pc["spacing"] / 2, pc["spacing"]):
                at += (rng.random() - 0.5) * pc["jitter"]
                i = min(max(int(np.searchsorted(arc, at)), 1), n - 1)
                px, pz, py = (float(np.interp(at, arc, v)) for v in (p[:, 0], p[:, 1], top))
                rx, rz = right[i]
                height = float(rng.uniform(*pc["height"]))
                palms.append([round(px + rx * inset, 2), round(pz + rz * inset, 2), round(py, 2), round(height, 2), int(rng.integers(0, 65536))])
    return records, lamps, palms


# Los puentes como los dejó el paso `bridges`, antes de `overpasses`.
BRIDGES_BASE = "bridges-base.json"


@dataclass
class Chain:
    """Un puente de OSM: sus vías seguidas, como una sola."""

    tags: dict
    kind: str
    layer: int
    prio: int
    width: float
    lanes: int
    oneway: bool
    pts: np.ndarray
    nodes: list[int]
    arc: np.ndarray


@dataclass
class Span:
    """Un puente remuestreado a lo largo (`s`), con lo que le pide y lo que le deja lo que cruza."""

    s: np.ndarray
    xs: np.ndarray
    zs: np.ndarray
    ground: np.ndarray
    surface: np.ndarray  # el suelo, o el agua
    wet: np.ndarray
    req: np.ndarray  # la altura que necesita
    lo: np.ndarray  # la mínima que acepta
    anchor: np.ndarray  # la que ya está decidida, o NaN
    grade: np.ndarray
    on_ramp: np.ndarray
    attached: np.ndarray


class End(NamedTuple):
    """Un extremo de un puente: su altura si se une a otro ya resuelto, y si es un estribo en tierra."""

    fix: float | None
    free: bool


def way_points(fr: Frame, way: dict) -> np.ndarray:
    """El eje de una vía de OSM, en metros del marco local."""
    lon = np.array([p["lon"] for p in way["geometry"]])
    lat = np.array([p["lat"] for p in way["geometry"]])
    x, z = fr.lonlat_to_local(lon, lat)
    return np.column_stack([x, z])


def split_ways(ctx: Ctx, elements: list[dict]) -> tuple[list[dict], list[dict]]:
    """Las vías de OSM que son puente y las que van a nivel."""
    bc, rc = ctx.cfg["bridges"], ctx.cfg["roads"]
    classes, kinds_of = rc["classes"], bc["kinds"]

    def excluded(tags: dict) -> bool:
        return any(tags.get(k) in v for k, v in bc["exclude"].items()) or any(
            tags.get(k) in v for k, v in rc["excludeValues"].items()
        )

    ways, ground_ways = [], []
    for el in elements:
        tags = el.get("tags", {})
        geom = el.get("geometry") or []
        if el["type"] != "way" or len(geom) < 2 or any(p is None for p in geom):
            continue
        if tags.get("highway") not in classes or excluded(tags):
            continue
        el["_kind"] = kinds_of.get(tags["highway"], "road")
        if tags.get("bridge", "no") != "no":
            ways.append(el)
        elif tags.get("tunnel", "no") == "no" and tags.get("area") != "yes":
            ground_ways.append(el)
    return ways, ground_ways


def way_width(tags: dict, kind: str, rc: dict) -> tuple[float, int, bool]:
    """Ancho, carriles pintados y sentido de una vía de OSM: sus etiquetas, o lo normal en su tipo."""
    c = rc["classes"][tags["highway"]]
    oneway = tags.get("oneway") in rc["onewayValues"] or tags.get("junction") in rc["onewayJunctions"]
    wd = parse_width(tags.get("width"))
    if wd is not None and not rc["minWidth"] <= wd <= rc["maxWidth"]:
        wd = None
    if kind == "road" and c["marked"]:
        lanes = max(1, min(parse_lanes(tags.get("lanes")) or (c["lanesOneway"] if oneway else c["lanes"]), rc["maxLanes"]))
        width = wd or lanes * rc["laneWidth"]
        if not rc["minLaneWidth"] <= width / lanes <= rc["maxLaneWidth"]:
            lanes = max(1, min(rc["maxLanes"], round(width / rc["laneWidth"])))
        return width, lanes, oneway
    return (wd or c["width"]), 0, oneway


def sorted_chains(ctx: Ctx, ways: list[dict]) -> list[Chain]:
    """Los puentes, de abajo hacia arriba (capas) y de las vías más importantes a las menores: los
    ramales, veredas y escaleras se apoyan en lo que ya está resuelto."""
    bc = ctx.cfg["bridges"]
    chains = []
    for chain in bridge_chains(ways):
        head = ways[chain[0][0]]
        parts, node_ids = [], []
        for k, rev in chain:
            p = way_points(ctx.frame, ways[k])
            nodes = ways[k]["nodes"]
            parts.append(p[::-1] if rev else p)
            node_ids.append(nodes[::-1] if rev else nodes)
        pts = np.concatenate([parts[0], *[q[1:] for q in parts[1:]]])
        nodes = [*node_ids[0], *[n for q in node_ids[1:] for n in q[1:]]]
        seg = np.hypot(*np.diff(pts, axis=0).T)
        keep = np.concatenate([[True], seg > 1e-3])
        pts = pts[keep]
        nodes = [n for n, kp in zip(nodes, keep, strict=True) if kp]
        arc = np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(pts, axis=0).T))])
        if arc[-1] < bc["minLength"]:
            continue
        try:
            layer = int(float(head["tags"].get("layer", "1")))
        except ValueError:
            layer = 1
        width, lanes, oneway = way_width(head["tags"], head["_kind"], ctx.cfg["roads"])
        prio = ctx.cfg["roads"]["classes"][head["tags"]["highway"]]["priority"]
        chains.append(Chain(head["tags"], head["_kind"], layer, prio, width, lanes, oneway, pts, nodes, arc))
    order = bc["kindOrder"]
    return sorted(chains, key=lambda c: (c.layer, order.index(c.kind), -c.prio, -c.width, -c.arc[-1]))


class GroundStreets:
    """Calles a nivel: lo que un puente puede cruzar por encima y por donde sigue una rampa."""

    def __init__(self, ctx: Ctx, ways: list[dict]) -> None:
        self.ways = ways
        self.max_turn = ctx.cfg["bridges"]["ramp"]["maxTurnDeg"]
        self.pts = [way_points(ctx.frame, w) for w in ways]
        self.lines = [shapely.LineString(p) for p in self.pts]
        self.under = [k for k, w in enumerate(ways) if w["_kind"] == "road"]
        self.under_index = shapely.STRtree([self.lines[k] for k in self.under])
        self.at_node: dict[int, list[int]] = defaultdict(list)
        for k, w in enumerate(ways):
            for node in w["nodes"]:
                self.at_node[node].append(k)

    def continuation(self, node: int, came_from: int | None, direction: np.ndarray, kind: str) -> tuple[int, np.ndarray] | None:
        """La vía a nivel del mismo tipo que sigue de frente desde `node` (para la rampa): (tramo, puntos desde el nodo)."""
        best, best_dot = None, math.cos(math.radians(self.max_turn))
        for k in self.at_node.get(node, []):
            if k == came_from or self.ways[k]["_kind"] != kind:
                continue
            nodes = self.ways[k]["nodes"]
            p = self.pts[k]
            for at in [i for i, nd in enumerate(nodes) if nd == node]:
                for path in (p[at:], p[at::-1]):
                    if len(path) < 2:
                        continue
                    d = path[1] - path[0]
                    norm = float(np.hypot(*d))
                    if norm < 1e-6:
                        continue
                    dot = float(d @ direction) / norm
                    if dot > best_dot:
                        best, best_dot = (k, path), dot
        return best

    def ramp_path(self, node: int, direction: np.ndarray, length: float, kind: str) -> np.ndarray:
        """Puntos de la vía a nivel desde `node` hacia afuera, hasta `length` m."""
        out, total, came = [], 0.0, None
        for _ in range(64):
            nxt = self.continuation(node, came, direction, kind)
            if nxt is None:
                break
            k, path = nxt
            seg = np.hypot(*np.diff(path, axis=0).T)
            acc = np.concatenate([[0.0], np.cumsum(seg)])
            if total + acc[-1] >= length:
                cut = length - total
                i = int(np.searchsorted(acc, cut))
                t = (cut - acc[i - 1]) / max(seg[i - 1], 1e-9)
                out.extend(path[1:i])
                out.append(path[i - 1] + (path[i] - path[i - 1]) * t)
                return np.array(out)
            out.extend(path[1:])
            total += float(acc[-1])
            nodes = self.ways[k]["nodes"]
            node = nodes[-1] if np.allclose(path[-1], self.pts[k][-1]) else nodes[0]
            direction = (path[-1] - path[-2]) / max(float(np.hypot(*(path[-1] - path[-2]))), 1e-9)
            came = k
        return np.array(out).reshape(-1, 2)


class Decks:
    """Lo ya resuelto, que queda para ramales, veredas y puentes de capas de arriba."""

    def __init__(self) -> None:
        self.nodes: dict[int, float] = {}
        self.lines: list[tuple[shapely.LineString, np.ndarray, np.ndarray, int]] = []
        self.host_pts: list[np.ndarray] = []
        self.host_vals: list[np.ndarray] = []  # altura y medio ancho del tablero
        self.found: tuple[cKDTree, np.ndarray] | None = None
        self.built = 0

    def hosts(self) -> tuple[cKDTree, np.ndarray] | None:
        """Los puntos de los tableros a los que se pega una vereda, para buscarlos, con su altura y su medio ancho."""
        if self.built != len(self.host_pts):
            self.found = cKDTree(np.concatenate(self.host_pts)), np.concatenate(self.host_vals)
            self.built = len(self.host_pts)
        return self.found

    def add(self, c: Chain, xs: np.ndarray, zs: np.ndarray, y: np.ndarray, deck: np.ndarray, half: float) -> np.ndarray:
        """Suma un puente resuelto. `deck`: qué puntos son tablero; `half`: su medio ancho. Devuelve el largo hasta cada punto."""
        arc = np.concatenate([[0.0], np.cumsum(np.hypot(np.diff(xs), np.diff(zs)))])
        line = shapely.LineString(np.column_stack([xs, zs]))
        for a, node in zip(c.arc, c.nodes, strict=True):
            if node not in self.nodes:
                p = shapely.Point(np.interp(a, c.arc, c.pts[:, 0]), np.interp(a, c.arc, c.pts[:, 1]))
                self.nodes[node] = float(np.interp(line.project(p), arc, y))
        self.lines.append((line, arc, y, c.layer))
        if c.kind == "road":
            self.host_pts.append(np.column_stack([xs, zs])[deck])
            self.host_vals.append(np.column_stack([y, np.full(len(y), half)])[deck])
        return arc


class DeckSolver:
    """A qué altura va el tablero de cada puente."""

    def __init__(self, ctx: Ctx, hm: Heightmap, water: list, ground: GroundStreets, decks: Decks) -> None:
        self.bc, self.rc = ctx.cfg["bridges"], ctx.cfg["roads"]
        self.hm = hm
        self.water_index = shapely.STRtree(water)
        self.water_level = ctx.terrain_part()["waterLevel"]
        self.ground = ground
        self.decks = decks
        self.crossings = self.ramps = 0

    def span(self, c: Chain, pts: np.ndarray, nodes_at: dict[float, int], ramps: tuple[float, float], ramp_grade: float, ramp_need: list[float]) -> Span:
        """Remuestrea el eje `pts` y mira qué cruza. `ramps`: cuántos metros de cada punta son rampa; `ramp_need`: cuánto sube
        cada una."""
        low = bool(c.tags.get("bridge") in set(self.bc["lowValues"]))
        deck = float(self.bc["deck"][c.kind])
        ramp_before, ramp_after = ramps
        arc = np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(pts, axis=0).T))])
        length = float(arc[-1])
        steps = max(2, math.ceil(length / self.bc["sample"]) + 1)
        s = np.linspace(0.0, length, steps)
        # Los extremos del puente (sin la rampa) caen en una muestra.
        s = np.unique(np.concatenate([s, [ramp_before, length - ramp_after]]))
        xs = np.interp(s, arc, pts[:, 0])
        zs = np.interp(s, arc, pts[:, 1])
        ground = self.hm.sample(xs, zs)
        on_ramp = (s < ramp_before - 1e-6) | (s > length - ramp_after + 1e-6)
        wet = np.zeros(len(s), dtype=bool)
        hit, _ = self.water_index.query(shapely.points(xs, zs), predicate="within")
        wet[np.unique(hit)] = True
        wet &= ~on_ramp
        surface = np.where(wet, np.maximum(ground, self.water_level), ground)
        # Gálibo sobre el agua según el largo del cruce (tramos mojados seguidos).
        clear = np.zeros(len(s))
        runs = np.flatnonzero(np.diff(np.concatenate([[0], wet.astype(np.int8), [0]])))
        for a, b in zip(runs[::2], runs[1::2], strict=True):
            span = float(s[b - 1] - s[a]) + self.bc["sample"]
            clear[a:b] = np.clip(span * self.bc["water"]["perMeterSpan"], self.bc["water"]["min"], self.bc["water"]["max"][c.kind])
        if low:
            clear = np.where(wet, self.bc["low"]["water"], self.bc["low"]["land"])
        # La rampa va sobre la calle: no pide nada propio (sube solo lo que el puente necesita).
        req = np.where(on_ramp, ground, surface + np.where(wet | low, clear + deck, self.bc["minAbove"]))
        if not low:
            line = shapely.LineString(np.column_stack([xs, zs]))
            self.over_streets(c, line, s, ground, req, ramps)
            self.over_decks(c, line, s, req)
        lo = np.where(on_ramp, ground, surface + self.bc["minAbove"])
        anchor = np.full(len(s), np.nan)
        # Tramos pegados a otro tablero (veredas, ciclovías): su altura.
        attached = np.zeros(len(s), dtype=bool)
        hosts = self.decks.hosts() if c.kind in self.bc["attach"]["kinds"] else None
        if hosts is not None:
            dist, idx = hosts[0].query(np.column_stack([xs, zs]))
            reach = hosts[1][idx, 1] + self.bc["attach"]["slack"] + self.bc["sample"] / 2
            attached = (dist <= reach) & ~on_ramp
            anchor[attached] = hosts[1][idx[attached], 0]
            req[attached] = lo[attached] = anchor[attached]
        for at, node in nodes_at.items():
            if node in self.decks.nodes:
                i = int(np.argmin(np.abs(s - at)))
                anchor[i] = self.decks.nodes[node]
        g = np.where(on_ramp[1:] | on_ramp[:-1], ramp_grade, float(self.bc["grade"][c.kind]))
        # Una rampa más corta de lo necesario (la calle de acceso se acaba) sube más empinada.
        if ramp_before > 0:
            g[s[1:] <= ramp_before + 1e-6] = max(ramp_grade, ramp_need[0] / ramp_before)
        if ramp_after > 0:
            g[s[:-1] >= length - ramp_after - 1e-6] = max(ramp_grade, ramp_need[1] / ramp_after)
        return Span(s, xs, zs, ground, surface, wet, req, lo, anchor, g, on_ramp, attached)

    def over_streets(self, c: Chain, line: shapely.LineString, s: np.ndarray, ground: np.ndarray, req: np.ndarray, ramps: tuple[float, float]) -> None:
        """Sube `req` sobre las calles a nivel que pasan por debajo (sin compartir nodos con el puente)."""
        cr, deck, length = self.bc["crossing"], float(self.bc["deck"][c.kind]), float(s[-1])
        own = set(c.nodes)
        for q in self.ground.under_index.query(line, predicate="intersects"):
            k = self.ground.under[q]
            if own.intersection(self.ground.ways[k]["nodes"]):
                continue
            other = self.ground.lines[k]
            hits = shapely.get_parts(shapely.intersection(line, other))
            for h in hits:
                if shapely.get_type_id(h) != 0:
                    continue
                at = float(line.project(h))
                if at < ramps[0] + cr["endSkip"] or at > length - ramps[1] - cr["endSkip"]:
                    continue
                # Ángulo del cruce: el ancho de la calle de abajo medido a lo largo del puente.
                t1 = np.array(line.interpolate(min(at + 1, length)).coords[0]) - np.array(line.interpolate(max(at - 1, 0)).coords[0])
                a2 = float(other.project(h))
                t2 = np.array(other.interpolate(a2 + 1).coords[0]) - np.array(other.interpolate(max(a2 - 1, 0)).coords[0])
                sine = abs(t1[0] * t2[1] - t1[1] * t2[0]) / max(float(np.hypot(*t1) * np.hypot(*t2)), 1e-9)
                under_w, _, _ = way_width(self.ground.ways[k]["tags"], "road", self.rc)
                half = (under_w / 2 + cr["pad"]) / max(sine, cr["minSine"])
                near = np.abs(s - at) <= half
                req[near] = np.maximum(req[near], ground[near] + self.bc["landClearance"][c.kind] + deck)
                self.crossings += 1

    def over_decks(self, c: Chain, line: shapely.LineString, s: np.ndarray, req: np.ndarray) -> None:
        """Sube `req` sobre otros puentes ya resueltos por debajo (capas)."""
        cr, deck = self.bc["crossing"], float(self.bc["deck"][c.kind])
        for other, o_s, o_y, o_layer in self.decks.lines:
            if o_layer >= c.layer or not line.intersects(other):
                continue
            for h in shapely.get_parts(shapely.intersection(line, other)):
                if shapely.get_type_id(h) != 0:
                    continue
                at = float(line.project(h))
                below = float(np.interp(other.project(h), o_s, o_y))
                near = np.abs(s - at) <= cr["pad"] * 2
                req[near] = np.maximum(req[near], below + self.bc["landClearance"][c.kind] + deck)

    def solve(self, c: Chain, ends: tuple[End, End]) -> tuple[Span, np.ndarray, bool]:
        """El tablero de un puente con sus rampas, su altura en cada muestra, y si sus extremos quedan en el aire (los pasos
        planos y las escaleras siguen bajando por una escalera)."""
        bc = self.bc
        grade = float(bc["grade"][c.kind])
        nodes_at = {float(a): n for a, n in zip(c.arc, c.nodes, strict=True)}
        span = self.span(c, c.pts, nodes_at, (0.0, 0.0), grade, [0.0, 0.0])
        # Paso peatonal sobre una calle: plano a su gálibo (baja por escaleras).
        crosses = bool(np.any(span.req - span.surface > bc["minAbove"] + bc["ramp"]["tolerance"]))
        flat = (
            c.kind == "foot"
            and crosses
            and not span.wet.any()
            and c.tags.get("bridge") not in bc["lowValues"]
            and float(c.arc[-1]) <= bc["footFlatMaxLength"]
            and not span.attached.any()
        )
        open_ends = flat or c.kind in bc["stairs"]["openKinds"]
        self.abutments(span, ends, open_ends)
        y = np.full(len(span.s), float(span.req.max())) if flat else self.profile(c, span)
        if flat:
            y = np.where(np.isnan(span.anchor), y, span.anchor)

        ramp_grade = float(bc["grade"]["road"]) if span.attached.any() else grade
        extra, need = self.ramp_ways(c, span, y, ends, open_ends, ramp_grade)
        before = float(np.hypot(*np.diff(np.vstack([extra[0][::-1], c.pts[:1]]), axis=0).T).sum()) if len(extra[0]) else 0.0
        after = float(np.hypot(*np.diff(np.vstack([c.pts[-1:], extra[1]]), axis=0).T).sum()) if len(extra[1]) else 0.0
        if before > 0 or after > 0:
            ext = np.vstack([extra[0][::-1], c.pts, extra[1]])
            span = self.span(c, ext, {a + before: n for a, n in nodes_at.items()}, (before, after), ramp_grade, need)
            self.abutments(span, ends, open_ends, (before > 0, after > 0))
            y = self.profile(c, span)
            self.ramps += 1
            # La rampa empieza donde el tablero se despega del suelo.
            lifted = np.flatnonzero(~span.on_ramp | (y - span.ground > bc["minAbove"] * 0.5))
            sl = slice(max(int(lifted[0]) - 1, 0), min(int(lifted[-1]) + 1, len(span.s) - 1) + 1)
            y = y[sl]
            span = replace(span, xs=span.xs[sl], zs=span.zs[sl], ground=span.ground[sl], on_ramp=span.on_ramp[sl])
        return span, y, open_ends

    def profile(self, c: Chain, span: Span) -> np.ndarray:
        return deck_profile(span.s, span.req, span.lo, span.anchor, span.grade, self.bc["repairGrade"][c.kind])

    def abutments(self, span: Span, ends: tuple[End, End], open_ends: bool, ramps: tuple[bool, bool] = (False, False)) -> None:
        """Estribos: el tablero llega al suelo (o a su altura sobre el agua); los pasos planos
        quedan libres (bajan por escaleras) y los extremos unidos a otro puente, fijos."""
        anchor, surface = span.anchor, span.surface
        for i, end, ramp in zip((0, -1), ends, ramps, strict=True):
            if ramp:
                anchor[i] = surface[i]
            elif end.fix is not None:
                anchor[i] = end.fix
            elif end.free and not open_ends and np.isnan(anchor[i]):
                anchor[i] = surface[i] + (span.req[i] - surface[i] if span.wet[i] else 0.0)

    def ramp_ways(
        self, c: Chain, span: Span, y: np.ndarray, ends: tuple[End, End], open_ends: bool, ramp_grade: float
    ) -> tuple[list[np.ndarray], list[float]]:
        """Rampa maciza sobre la vía de acceso: cuando el puente no alcanza su gálibo (en OSM la
        rampa suele ser la calle de antes) o cuando termina pegado en alto a otro tablero (la
        ciclovía de un puente baja junto a la rampa de la calzada, con su misma pendiente).
        Devuelve la vía que ocupa cada una (vacía si no lleva) y cuánto sube."""
        rc = self.bc["ramp"]
        short = float(np.max(span.req - y)) > rc["tolerance"] and c.kind in rc["kinds"]
        extra, rise = [], [0.0, 0.0]
        for i, end in zip((0, -1), ends, strict=True):
            high = span.attached[i] and y[i] - span.surface[i] > rc["tolerance"]
            if not end.free or end.fix is not None or open_ends or not (short or high):
                extra.append(np.zeros((0, 2)))
                continue
            out = c.pts[i] - c.pts[1 if i == 0 else -2]
            out /= max(float(np.hypot(*out)), 1e-9)
            top = float(y[i]) if high else float(np.max(span.req))
            rise[i] = top - span.surface[i]
            need = min(rise[i] / ramp_grade, rc["maxLength"])
            extra.append(self.ground.ramp_path(c.nodes[i], out, need, c.kind))
        return extra, rise


def add_stairs(
    bc: dict, hm: Heightmap, ends: tuple[End, End], xs: np.ndarray, zs: np.ndarray, y: np.ndarray, ground: np.ndarray, part: np.ndarray
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, int]:
    """Escaleras en los extremos que quedan en el aire. Devuelve el puente con ellas (x, z, altura y parte) y cuántas puso."""
    st, sample = bc["stairs"], bc["sample"]
    count = 0
    for end, (fix, free) in zip((0, -1), ends, strict=True):
        rise = float(y[end] - ground[end])
        if not free or fix is not None or rise < st["minRise"]:
            continue
        out = np.array([xs[end] - xs[1 if end == 0 else -2], zs[end] - zs[1 if end == 0 else -2]])
        out /= max(float(np.hypot(*out)), 1e-9)
        run = min(rise / st["grade"], st["maxLength"])
        steps = max(2, math.ceil(run / (sample / 2)))
        t = np.linspace(run / steps, run, steps)
        sx, sz = xs[end] + out[0] * t, zs[end] + out[1] * t
        sg = hm.sample(sx, sz)
        sy = np.maximum(y[end] - (y[end] - sg) * t / run, sg)
        if end == 0:
            xs, zs, y = np.concatenate([sx[::-1], xs]), np.concatenate([sz[::-1], zs]), np.concatenate([sy[::-1], y])
            part = np.concatenate([np.full(steps, 2, np.int8), part])
        else:
            xs, zs, y = np.concatenate([xs, sx]), np.concatenate([zs, sz]), np.concatenate([y, sy])
            part = np.concatenate([part, np.full(steps, 2, np.int8)])
        count += 1
    return xs, zs, y, part, count


def deck_lamps(ctx: Ctx, c: Chain, xs: np.ndarray, zs: np.ndarray, y: np.ndarray, arc_out: np.ndarray, span: np.ndarray, rng: np.random.Generator) -> list[list[float]]:
    """Postes sobre el tablero (vías con alumbrado), en el borde, con el brazo hacia adentro. `span`: qué puntos son tablero."""
    bc, lc = ctx.cfg["bridges"], ctx.cfg["roads"]["lamps"]
    lamps: list[list[float]] = []
    spec = lc["classes"].get(c.tags["highway"])
    if spec is not None and c.tags.get("lit") not in lc["unlitValues"] and span.sum() >= 2:
        name = (c.tags.get("name") or c.tags.get("bridge:name") or "").lower()
        led = 1.0 if any(n.lower() in name for n in lc["ledNames"]) else spec["led"]
        sides = bc["lampSides"][spec["sides"]]
        bs = arc_out[span]
        for n_at, at in enumerate(np.arange(bs[0] + rng.random() * spec["spacing"], bs[-1], spec["spacing"])):
            i = min(max(int(np.searchsorted(arc_out, at)), 1), len(arc_out) - 1)
            tx, tz = xs[i] - xs[i - 1], zs[i] - zs[i - 1]
            norm = math.hypot(tx, tz) or 1.0
            left = (tz / norm, -tx / norm)
            cx, cz, cy = (float(np.interp(at, arc_out, v)) for v in (xs, zs, y))
            for side in [sides[n_at % len(sides)]] if spec["sides"] == "staggered" else sides:
                offset = c.width / 2 + bc["margin"][c.kind] * 0.5
                arm = math.atan2(-left[1] * side, -left[0] * side)
                flags = (LAMP_LED if rng.random() < led else 0) | (LAMP_DEAD if rng.random() < lc["deadShare"] else 0)
                lamps.append(
                    [round(cx + left[0] * side * offset, 2), round(cz + left[1] * side * offset, 2), round(cy, 2), spec["height"], round(arm, 4), flags]
                )
    return lamps


def bridge_record(ctx: Ctx, c: Chain, xs: np.ndarray, zs: np.ndarray, y: np.ndarray, part: np.ndarray, attached: np.ndarray) -> dict:
    """Un puente como va en bridges.json."""
    bc, rc = ctx.cfg["bridges"], ctx.cfg["roads"]
    surface_tag = c.tags.get("surface")
    material = next((m for m, values in rc["surfaces"].items() if surface_tag in values), bc["surface"][c.kind])
    return {
        "kind": c.kind,
        "name": c.tags.get("name") or c.tags.get("bridge:name") or "",
        "width": round(c.width, 2),
        "margin": bc["margin"][c.kind],
        "deck": float(bc["deck"][c.kind]),
        "lanes": c.lanes,
        "oneway": c.oneway,
        "surface": material,
        "covered": c.tags.get("covered") == "yes",
        # Colgado de otro tablero (ciclovía o vereda de un puente): sin pilas propias.
        "attached": bool(attached.mean() >= bc["attach"]["hangShare"]) if len(attached) else False,
        "pts": [round(float(v), 2) for trio in zip(xs, zs, y, strict=True) for v in trio],
        "part": part.tolist(),
    }


def step_bridges(ctx: Ctx) -> None:
    """Puentes de OSM en 3D: el eje del tablero con su altura, rampas, escaleras y postes de luz.

    OSM casi nunca trae la altura del tablero: se deduce de lo que cruza. Sobre el agua, un
    gálibo que crece con el ancho del cruce; sobre una calle (paso elevado), el gálibo de los
    vehículos; sobre otro puente, lo mismo sobre su tablero; en el resto, apenas sobre el suelo.
    El perfil sube hacia esas alturas con la pendiente máxima de su tipo y baja a los estribos
    (ver `deck_profile`). Si un paso elevado es más corto que sus rampas (en OSM la rampa suele
    ser la calle de antes), el tablero sigue por esa calle como rampa maciza. Las veredas y
    ciclovías pegadas a un puente toman la altura de su tablero; los ramales, la del punto
    donde salen; los pasos peatonales sobre una avenida quedan planos y bajan por escaleras.

    Por cadena: tipo, ancho, carriles, material y el eje remuestreado (x, z, y) con la parte
    de cada punto (0 puente, 1 rampa maciza, 2 escalera). Las pilas y la geometría las arma el
    juego (world/bridges.ts). Postes sobre el tablero: x, z, y (tablero), alto, brazo, banderas.
    Al final, los muelles de los malecones (ver `quay_records`), en el mismo archivo.
    """
    bc = ctx.cfg["bridges"]
    ways, ground_ways = split_ways(ctx, fetch_osm_roads(ctx)["elements"])
    hm = load_heightmap(ctx, "solid")
    water_level = ctx.terrain_part()["waterLevel"]
    water = local_polygons_from_rings(json.loads((ctx.out / "water.json").read_text())["polygons"])
    bridge_nodes: dict[int, int] = defaultdict(int)
    for w in ways:
        for node in set(w["nodes"]):
            bridge_nodes[node] += 1

    decks = Decks()
    solver = DeckSolver(ctx, hm, water, GroundStreets(ctx, ground_ways), decks)
    bridges, lamps = [], []
    rng = np.random.default_rng(ctx.cfg["roads"]["lamps"]["seed"])
    stats = defaultdict(int)
    for c in sorted_chains(ctx, ways):
        # Un extremo unido a un puente ya resuelto lleva su altura; si no, es un estribo cuando no sigue otro puente.
        start, end = (End(decks.nodes.get(node), node not in decks.nodes and bridge_nodes[node] <= 1) for node in (c.nodes[0], c.nodes[-1]))
        span, y, open_ends = solver.solve(c, (start, end))
        xs, zs, part = span.xs, span.zs, np.where(span.on_ramp, 1, 0).astype(np.int8)
        if open_ends and c.kind in bc["stairs"]["kinds"]:
            xs, zs, y, part, added = add_stairs(bc, hm, (start, end), xs, zs, y, span.ground, part)
            stats["stairs"] += added
        arc = decks.add(c, xs, zs, y, part == 0, c.width / 2 + bc["margin"][c.kind])
        stats[c.kind] += 1
        stats["attached"] += int(span.attached.any())
        lamps += deck_lamps(ctx, c, xs, zs, y, arc, part == 0, rng)
        bridges.append(bridge_record(ctx, c, xs, zs, y, part, span.attached))
    total = sum(float(np.hypot(*np.diff(np.array(b["pts"]).reshape(-1, 3)[:, :2], axis=0).T).sum()) for b in bridges)
    log(
        f"Puentes: {len(bridges)} ({total / 1000:.1f} km de eje; {stats['road']} vehiculares, {stats['foot']} peatonales,"
        f" {stats['steps']} escaleras) · {solver.crossings} cruces sobre calles, {solver.ramps} rampas,"
        f" {stats['stairs']} escaleras agregadas, {stats['attached']} pegados a otro tablero · {len(lamps)} postes"
    )

    # Muelles de los malecones: mismo formato (tipo "quay"), con sus postes a ras del suelo.
    names = [n.lower() for n in bc["quays"]["promenades"]]
    promenades = [
        (w["tags"]["name"], way_points(ctx.frame, w)) for w in ground_ways if any(n in (w["tags"].get("name") or "").lower() for n in names)
    ]
    quays, quay_lamps, palms = quay_records(ctx, water, promenades, hm, water_level, rng)
    quay_km = sum(float(np.hypot(*np.diff(np.array(q["pts"]).reshape(-1, 3)[:, :2], axis=0).T).sum()) for q in quays) / 1000
    log(
        f"Muelles: {len(quays)} tramos ({quay_km:.1f} km) junto a {len(promenades)} vías de malecón"
        f" · {len(quay_lamps)} postes · {len(palms)} palmeras"
    )
    bridges += quays
    lamps += quay_lamps

    # El paso `overpasses` parte de la base y vuelve a escribir `bridges.json`.
    text = json.dumps({"bridges": bridges, "lamps": lamps, "palms": palms}, separators=(",", ":"), ensure_ascii=False)
    write_file(ctx.out / BRIDGES_BASE, text)
    write_file(ctx.out / "bridges.json", text)
    ctx.save_part(
        "bridges",
        {
            "bridges": {
                "url": "bridges.json",
                "count": len(bridges),
                "lamps": len(lamps),
                "palms": len(palms),
                "groundFlag": LAMP_GROUND,
            }
        },
    )
