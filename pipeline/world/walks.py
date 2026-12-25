"""La red peatonal: el paso `walks`."""

from __future__ import annotations

import itertools
import json
import math
from collections import defaultdict

import numpy as np
import shapely
from scipy.spatial import cKDTree
from shapely.ops import substring

from world.base import Ctx, Frame, log, write_file
from world.osm import fetch_osm_roads, parse_width
from world.roads import ROAD_WAYS

# Contrato con src/world/pedestrians.ts (banderas de cada tramo de la red peatonal).
WALK_BRIDGE = 1
WALK_STEPS = 2
# Metros por unidad de los anchos y recortes de walks.bin (uint8).
WALK_WIDTH_UNIT = 0.1


def way_shapes(ctx: Ctx, elements: list[dict], table: dict) -> dict[int, tuple[float, float, float, float, float]]:
    """Medio ancho, veredas y estacionamiento (izquierda, derecha) de cada vía: los que dibuja `roads` (`table`), tal
    cual; los puentes (los arma `bridges`, sin veredas), con su ancho de OSM o el de su clase."""
    rc = ctx.cfg["roads"]
    parks = table["park"] if "park" in table.files else np.zeros_like(table["sidewalk"])
    shape: dict[int, tuple[float, float, float, float, float]] = {
        int(way_id): (float(h), float(sw[0]), float(sw[1]), float(pk[0]), float(pk[1]))
        for way_id, h, sw, pk in zip(table["ids"], table["half"], table["sidewalk"], parks, strict=True)
    }
    for el in elements:
        t = el.get("tags", {})
        if (
            el["type"] == "way"
            and el["id"] not in shape
            and t.get("bridge", "no") != "no"
            and t.get("highway") in rc["classes"]
            and not any(t.get(k) in v for k, v in rc["excludeValues"].items())
            and len(el.get("geometry") or []) >= 2
            and not any(pt is None for pt in el["geometry"])
        ):
            wd = parse_width(t.get("width"))
            if wd is None or not rc["minWidth"] <= wd <= rc["maxWidth"]:
                wd = rc["classes"][t["highway"]]["width"]
            shape[el["id"]] = (wd / 2, 0.0, 0.0, 0.0, 0.0)
    return shape


class Corners:
    """Los cruces de las vías: el eje de cada una y qué vías llegan a cada nodo."""

    def __init__(self, ctx: Ctx, drawn: list[dict], uses: dict[int, int], shape: dict[int, tuple[float, float, float, float, float]]) -> None:
        self.shape = shape
        self.min_sin = math.sin(math.radians(ctx.cfg["walks"]["minCornerDeg"]))
        self.max_trim = ctx.cfg["walks"]["maxTrim"]
        self.axes = {el["id"]: axis(ctx.frame, el) for el in drawn}
        # Por nodo: cada vía que llega o sale de él, con su dirección alejándose del nodo.
        self.arms: dict[int, list[tuple[int, np.ndarray]]] = defaultdict(list)
        for el in drawn:
            pts = self.axes[el["id"]]
            for k, nid in enumerate(el["nodes"]):
                if uses[nid] < 2:
                    continue
                for other in (k - 1, k + 1):
                    if 0 <= other < len(pts):
                        d = pts[other] - pts[k]
                        norm = float(np.hypot(d[0], d[1]))
                        if norm > 0:
                            self.arms[nid].append((el["id"], d / norm))

    def trims(self, way_id: int, nid: int, direction: np.ndarray) -> tuple[float, float]:
        """Cuánto antes del nodo parar, a la izquierda y a la derecha de `direction` (que se
        aleja del nodo por el tramo): lo que ocupan la calzada y la mitad de la vereda de cada
        otra vía de ese lado, medido a lo largo del tramo."""
        left = right = 0.0
        for other_id, d in self.arms.get(nid, []):
            if other_id == way_id:
                continue
            cross = float(direction[0] * d[1] - direction[1] * d[0])
            if abs(cross) < self.min_sin:
                continue
            h, sw_left, sw_right, park_left, park_right = self.shape[other_id]
            reach = min((h + max(park_left, park_right) + max(sw_left, sw_right) / 2) / abs(cross), self.max_trim)
            # x = este, z = sur: con el tramo hacia el este, la izquierda (norte) da cruz negativa.
            if cross < 0:
                left = max(left, reach)
            else:
                right = max(right, reach)
        return left, right


WALK_COLUMNS = (
    "half",
    "left",
    "right",
    "parkLeft",
    "parkRight",
    "startLeft",
    "startRight",
    "endLeft",
    "endRight",
    "kind",
    "flags",
)


class Net:
    """La red que se va armando: nodos, tramos con su eje, y por tramo sus anchos, sus recortes, su clase y sus banderas."""

    def __init__(self, kinds: list[str], unit: float) -> None:
        self.kinds, self.unit = kinds, unit
        self.limit = np.iinfo(np.int16).max * unit
        # Los nodos de OSM van por su id; los de los muelles, por (muelle, posición).
        self.nodes: dict[object, int] = {}
        self.spots: dict[object, tuple[float, float]] = {}
        self.start: list[int] = []
        self.end: list[int] = []
        self.cuts: list[int] = [0]
        self.points: list[tuple[int, int]] = []
        self.columns: dict[str, list[int]] = {k: [] for k in WALK_COLUMNS}

    def add(
        self,
        keys: tuple[object, object],
        seg: np.ndarray,
        half_width: float,
        sidewalks: tuple[float, float],
        parking: tuple[float, float],
        cut: tuple[float, float, float, float],
        kind: str,
        flags: int,
    ) -> bool:
        """Un tramo (eje `seg`) entre los nodos `keys`, con sus veredas y estacionamiento
        (izquierda, derecha) y sus recortes (inicio izquierda y derecha, final izquierda y derecha)."""
        if np.abs(seg).max() >= self.limit:
            return False
        ends = [self.nodes.setdefault(k, len(self.nodes)) for k in keys]
        self.spots.setdefault(keys[0], (float(seg[0, 0]), float(seg[0, 1])))
        self.spots.setdefault(keys[1], (float(seg[-1, 0]), float(seg[-1, 1])))
        self.start.append(ends[0])
        self.end.append(ends[1])
        self.points.extend(zip(np.round(seg[:, 0] / self.unit).astype(int), np.round(seg[:, 1] / self.unit).astype(int), strict=True))
        self.cuts.append(len(self.points))
        self.columns["half"].append(width_code(half_width))
        self.columns["left"].append(width_code(sidewalks[0]))
        self.columns["right"].append(width_code(sidewalks[1]))
        self.columns["parkLeft"].append(width_code(parking[0]))
        self.columns["parkRight"].append(width_code(parking[1]))
        for name, value in zip(("startLeft", "startRight", "endLeft", "endRight"), cut, strict=True):
            self.columns[name].append(width_code(value))
        self.columns["kind"].append(self.kinds.index(kind))
        self.columns["flags"].append(flags)
        return True

    def pack(self) -> bytes:
        """walks.bin (ver step_walks)."""
        parts = [
            np.asarray(self.start, dtype="<u4"),
            np.asarray(self.end, dtype="<u4"),
            np.asarray(self.cuts, dtype="<u4"),
            np.asarray(self.points, dtype="<i2").reshape(-1),
            *(np.asarray(self.columns[k], dtype="u1") for k in WALK_COLUMNS),
        ]
        return b"".join(part.tobytes() for part in parts)


def width_code(meters: float) -> int:
    return min(round(meters / WALK_WIDTH_UNIT), np.iinfo(np.uint8).max)


def unit_vector(v: np.ndarray) -> np.ndarray:
    return v / max(float(np.hypot(v[0], v[1])), 1e-9)


def axis(fr: Frame, el: dict) -> np.ndarray:
    lon = np.array([pt["lon"] for pt in el["geometry"]])
    lat = np.array([pt["lat"] for pt in el["geometry"]])
    x, z = fr.lonlat_to_local(lon, lat)
    return np.column_stack([x, z])


def quay_key(quay: int, at: float) -> tuple:
    """Nodo de un muelle: el muelle y la posición a lo largo de su eje (m)."""
    return ("quay", quay, round(at, 1))


def add_quays(ctx: Ctx, net: Net, corners: Corners) -> None:
    """Los muelles de los malecones (los arma `bridges`, sin vía propia en OSM): paseos junto al agua por su tablero,
    unidos con tramos rectos a los nodos cercanos de la red (los más cercanos, cada `quays.spacing` m como mucho), para
    que la gente entre y salga del paseo."""
    qc = ctx.cfg["walks"]["quays"]
    bridges_path = ctx.out / "bridges.json"
    quays = (
        [b for b in json.loads(bridges_path.read_text())["bridges"] if b["kind"] == "quay"]
        if bridges_path.exists()
        else []
    )
    osm_nodes = [k for k in net.spots if not isinstance(k, tuple)]
    tree = cKDTree(np.array([net.spots[k] for k in osm_nodes])) if osm_nodes else None
    quay_links = 0
    quay_km = 0.0
    for qi, quay in enumerate(quays):
        xz = np.array(quay["pts"], dtype=np.float64).reshape(-1, 3)[:, :2]
        line = shapely.LineString(xz)
        if tree is None or line.length < qc["minLength"]:
            continue
        near: set[int] = set()
        for x, z in xz:
            near.update(tree.query_ball_point((x, z), qc["link"]))
        links: list[tuple[float, float, object]] = []
        for i in near:
            key = osm_nodes[i]
            point = shapely.Point(net.spots[key])
            links.append((float(line.distance(point)), float(line.project(point)), key))
        chosen: list[tuple[float, object]] = []
        for d, at, key in sorted(links, key=lambda item: item[0]):
            if d <= qc["link"] and all(abs(at - other) >= qc["spacing"] for other, _ in chosen):
                chosen.append((at, key))
        chosen.sort(key=lambda item: item[0])
        stops = sorted({0.0, line.length, *(at for at, _ in chosen)})
        for a, b in itertools.pairwise(stops):
            if b - a < qc["minPiece"]:
                continue
            piece = np.asarray(shapely.get_coordinates(substring(line, a, b)))
            if len(piece) >= 2 and net.add(
                (quay_key(qi, a), quay_key(qi, b)),
                piece,
                quay["width"] / 2,
                (0.0, 0.0),
                (0.0, 0.0),
                (0.0, 0.0, 0.0, 0.0),
                qc["kind"],
                WALK_BRIDGE,
            ):
                quay_km += (b - a) / 1000
        for at, key in chosen:
            # El punto del muelle más cercano que quedó como nodo (los trozos muy cortos se saltan).
            at = min(stops, key=lambda stop: abs(stop - at))
            point = line.interpolate(at)
            seg = np.array([net.spots[key], (point.x, point.y)])
            if float(np.hypot(*(seg[1] - seg[0]))) < qc["minPiece"]:
                continue
            start_left, start_right = corners.trims(-1, key, unit_vector(seg[1] - seg[0]))
            if net.add(
                (key, quay_key(qi, at)),
                seg,
                qc["linkWidth"] / 2,
                (0.0, 0.0),
                (0.0, 0.0),
                (start_left, start_right, 0.0, 0.0),
                qc["linkKind"],
                0,
            ):
                quay_links += 1
    if quays:
        log(f"  Muelles en la red peatonal: {quay_km:.1f} km, unidos por {quay_links} tramos")


def step_walks(ctx: Ctx) -> None:
    """Red peatonal: las veredas de las calles (a cada lado, con el ancho con que se dibujan en
    `roads`) y los senderos (clases `walks.paths`: footway, pedestrian…, por el medio), partidos
    en tramos entre cruces con cualquier otra vía dibujada. Así quien sigue de largo por una
    vereda cruza también las calles sin vereda (avenidas, rampas), y en cada punta se sabe
    cuánto antes parar para no pisar la calzada de las otras vías del cruce: un recorte por
    lado (izquierda y derecha, según el sentido del dibujo), que en una esquina recta deja a
    la persona justo donde empieza la vereda de la otra calle. Suma los puentes peatonales y
    los paseos de los muelles de los malecones (de `bridges.json`), con bandera de puente: ahí
    se camina sobre el tablero.

    walks.bin, little endian, en este orden: from y to (uint32 por tramo), inicio de los puntos
    de cada tramo (uint32, tramos + 1), puntos (int16 x, z en `unit` m) y por tramo (uint8, en
    `widthUnit` m salvo clase y banderas): medio ancho de la calzada de circulación, vereda
    izquierda y derecha, estacionamiento izquierdo y derecho (entre la calzada y la vereda),
    recorte al inicio (izquierda, derecha) y al final (izquierda, derecha), clase y banderas
    (puente, escalera)."""
    wc = ctx.cfg["walks"]
    rc = ctx.cfg["roads"]
    table_path = ctx.cache / ROAD_WAYS
    if not table_path.exists():
        raise SystemExit(f"Falta {table_path}: corre antes el paso roads")
    table = np.load(table_path)
    elements = fetch_osm_roads(ctx)["elements"]
    paths = set(wc["paths"])

    def excluded(tags: dict) -> bool:
        return any(tags.get(k) in values for k, values in wc["exclude"].items())

    shape = way_shapes(ctx, elements, table)

    # Todas esas vías cortan la red; se camina por las que tienen vereda y por los senderos
    # (también los puentes peatonales, por el medio del tablero).
    drawn = [el for el in elements if el["type"] == "way" and el["id"] in shape]
    walkable = [
        el
        for el in drawn
        if not excluded(el["tags"]) and (el["tags"]["highway"] in paths or max(shape[el["id"]][1:3]) > 0)
    ]
    uses: dict[int, int] = defaultdict(int)
    for el in drawn:
        for nid in el["nodes"]:
            uses[nid] += 1

    corners = Corners(ctx, drawn, uses, shape)
    net = Net(list(rc["classes"]), float(wc["unit"]))
    dropped = 0
    for el in walkable:
        t = el["tags"]
        h, sw_left, sw_right, park_left, park_right = shape[el["id"]]
        path = t["highway"] in paths
        flags = (WALK_BRIDGE if t.get("bridge", "no") != "no" else 0) | (
            WALK_STEPS if t["highway"] in wc["steps"] else 0
        )
        pts = corners.axes[el["id"]]
        nodes = el["nodes"]
        cuts = [k for k, nid in enumerate(nodes) if k == 0 or k == len(nodes) - 1 or uses[nid] > 1]
        for a, b in itertools.pairwise(cuts):
            seg = pts[a : b + 1]
            start_left, start_right = corners.trims(el["id"], nodes[a], unit_vector(seg[1] - seg[0]))
            # Al final, la dirección que se aleja del nodo es la contraria a la del dibujo:
            # su izquierda es la derecha del tramo.
            end_right, end_left = corners.trims(el["id"], nodes[b], unit_vector(seg[-2] - seg[-1]))
            sidewalks = (0.0, 0.0) if path else (sw_left, sw_right)
            parking = (0.0, 0.0) if path else (park_left, park_right)
            if not net.add(
                (nodes[a], nodes[b]),
                seg,
                h,
                sidewalks,
                parking,
                (start_left, start_right, end_left, end_right),
                t["highway"],
                flags,
            ):
                dropped += 1

    add_quays(ctx, net, corners)

    blob = net.pack()
    write_file(ctx.out / "walks.bin", blob)
    edges = len(net.start)
    kinds = np.asarray(net.columns["kind"])
    km_sidewalk = 0.0
    km_path = 0.0
    for e in range(edges):
        seg = np.asarray(net.points[net.cuts[e] : net.cuts[e + 1]], dtype=np.float64) * net.unit
        length = float(np.hypot(*np.diff(seg, axis=0).T).sum()) / 1000
        if net.kinds[kinds[e]] in paths:
            km_path += length
        else:
            km_sidewalk += length * ((net.columns["left"][e] > 0) + (net.columns["right"][e] > 0))
    log(
        f"Peatones: {len(walkable)} vías → {edges} tramos entre {len(net.nodes)} nodos · "
        f"{km_sidewalk:.0f} km de vereda · {km_path:.0f} km de senderos · "
        f"{sum(1 for f in net.columns['flags'] if f & WALK_BRIDGE)} en puentes · {dropped} fuera del mundo · "
        f"{len(blob) / 1e6:.1f} MB"
    )
    ctx.save_part(
        "walks",
        {
            "walks": {
                "url": "walks.bin",
                "edges": edges,
                "nodes": len(net.nodes),
                "points": len(net.points),
                "unit": net.unit,
                "widthUnit": WALK_WIDTH_UNIT,
                "classes": net.kinds,
                "flags": {"bridge": WALK_BRIDGE, "steps": WALK_STEPS},
            }
        },
    )
