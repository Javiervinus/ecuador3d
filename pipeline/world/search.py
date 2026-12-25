"""El índice del buscador: el paso `search`."""

from __future__ import annotations

import gzip
import itertools
import json
import math
from collections import defaultdict

import numpy as np
import shapely
from scipy.spatial import cKDTree

from world.base import Ctx, load_heightmap, local_bounds_box, log, polygon_parts, write_file
from world.osm import fetch_osm_roads, osm_area_geometries, overpass_fetch
from world.places import network_points
from world.roads import building_footprints
from world.search_places import (
    search_category_index,
    search_merge_places,
    search_name_category,
    search_osm_places,
    search_places,
)
from world.search_text import SearchText


def search_groups(count: int, pairs: np.ndarray) -> np.ndarray:
    """Componentes conexas de `count` elementos unidos de a pares (2, M): la etiqueta de cada uno."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components

    graph = coo_matrix((np.ones(pairs.shape[1], dtype=np.int8), (pairs[0], pairs[1])), shape=(count, count))
    return connected_components(graph, directed=False)[1]


def search_streets(ctx: Ctx, text: SearchText) -> tuple[list[dict], list[dict]]:
    """Calles con nombre de OSM y sus cruces.

    Los tramos con la misma clave (`SearchText.street_key`) a menos de `mergeMeters` son una sola
    calle (una avenida de doble calzada, una calle cortada por un parque). De cada calle quedan el
    nombre más largo de sus tramos, los alternativos (`altTags`, p. ej. la nomenclatura "Calle 22
    NO"), su clase (la de mayor peso), el largo y puntos cada `sampleMeters` (el juego lleva al
    más cercano al jugador). Un cruce es un nodo compartido por dos calles; los nodos del mismo
    par a menos de `crossings.mergeMeters` (las dos calzadas de una avenida) son un solo cruce."""
    sc = ctx.cfg["search"]["streets"]
    fr = ctx.frame
    exclude = set(sc["excludeHighways"])
    generic = {text.plain(g) for g in sc["genericNames"]}
    ways, names, keys = [], [], []
    for el in fetch_osm_roads(ctx)["elements"]:
        tags = el.get("tags", {})
        geom = el.get("geometry") or []
        name = " ".join(tags.get("name", "").split())
        if el["type"] != "way" or not name or tags.get("highway", "") in exclude or "highway" not in tags:
            continue
        if len(geom) < 2 or any(p is None for p in geom) or text.plain(name) in generic:
            continue
        ways.append(el)
        names.append(name)
        keys.append(text.street_key(name))
    counts = np.array([len(el["geometry"]) for el in ways], dtype=np.int64)
    total = int(counts.sum())
    lon = np.fromiter((p["lon"] for el in ways for p in el["geometry"]), np.float64, total)
    lat = np.fromiter((p["lat"] for el in ways for p in el["geometry"]), np.float64, total)
    x, z = fr.lonlat_to_local(lon, lat)
    xy = np.column_stack([x, z])
    owner = np.repeat(np.arange(len(ways)), counts)
    lines = shapely.linestrings(xy, indices=owner)
    key_of = np.asarray(keys, dtype=object)
    pairs = shapely.STRtree(lines).query(lines, predicate="dwithin", distance=float(sc["mergeMeters"]))
    street_of = search_groups(len(ways), pairs[:, key_of[pairs[0]] == key_of[pairs[1]]])
    n = int(street_of.max()) + 1 if len(ways) else 0

    # Nombre (el de más metros), clase (la de más peso) y largo de cada calle.
    lengths = shapely.length(lines)
    classes = sc["classes"]
    weight = np.array([classes.get(el["tags"]["highway"], sc["defaultClass"])["weight"] for el in ways])
    by_name: dict[tuple[int, str], float] = defaultdict(float)
    for w, name in enumerate(names):
        by_name[(int(street_of[w]), name)] += lengths[w]
    display: dict[int, tuple[str, float]] = {}
    for (s, name), length in by_name.items():
        if s not in display or length > display[s][1]:
            display[s] = (name, length)
    best = np.full(n, -1.0)
    label = [sc["defaultClass"]["label"]] * n
    for w, el in enumerate(ways):
        s = int(street_of[w])
        if weight[w] > best[s]:
            best[s] = weight[w]
            label[s] = classes.get(el["tags"]["highway"], sc["defaultClass"])["label"]
    street_len = np.bincount(street_of, weights=lengths, minlength=n)

    # Nombres alternativos: los de otros tramos, las etiquetas `altTags` (varios valores con ";") y
    # los que la gente usa y OSM no tiene (`aliases`: el Malecón es "Simón Bolívar Palacios").
    aliases = {text.plain(k): v for k, v in sc["aliases"].items()}
    alts: list[dict[str, str]] = [{} for _ in range(n)]
    for w, el in enumerate(ways):
        s = int(street_of[w])
        values = [names[w]] + [v for tag in sc["altTags"] for v in el["tags"].get(tag, "").split(";")]
        values += aliases.get(text.plain(names[w]), [])
        for value in values:
            value = " ".join(value.split())
            plain = text.plain(value)
            if value and plain and plain not in generic and plain != text.plain(display[s][0]):
                alts[s].setdefault(plain, value)

    # Puntos a lo largo de cada tramo, raleados a uno por celda de `sampleMeters` por calle.
    spacing = float(sc["sampleMeters"])
    per_way = np.maximum(np.floor(lengths / spacing).astype(np.int64), 1)
    way_of = np.repeat(np.arange(len(ways)), per_way)
    k = np.arange(int(per_way.sum())) - np.repeat(np.cumsum(per_way) - per_way, per_way)
    along = np.minimum((k + 0.5) * spacing, lengths[way_of] / 2 + k * spacing)
    pts = shapely.get_coordinates(shapely.line_interpolate_point(lines[way_of], along))
    sample_street = street_of[way_of]
    inside = (pts[:, 0] > fr.xmin) & (pts[:, 0] < fr.xmax) & (pts[:, 1] > fr.zmin) & (pts[:, 1] < fr.zmax)
    cell = np.floor(pts / spacing).astype(np.int64)
    _, first = np.unique(np.column_stack([sample_street, cell])[inside], axis=0, return_index=True)
    keep = np.flatnonzero(inside)[np.sort(first)]
    samples: list[list[tuple[float, float]]] = [[] for _ in range(n)]
    for i in keep:
        samples[int(sample_street[i])].append((float(pts[i, 0]), float(pts[i, 1])))

    streets = []
    index_of = np.full(n, -1, dtype=np.int64)
    for s in range(n):
        if not samples[s]:
            continue
        index_of[s] = len(streets)
        importance = best[s] + sc["lengthWeight"] * math.log10(max(street_len[s], 1.0) / sc["lengthReference"])
        streets.append(
            {
                "name": display[s][0],
                "alt": list(alts[s].values()),
                "kind": label[s],
                "rank": min(max(importance, 0.0), 1.0),
                "samples": samples[s],
            }
        )

    # Cruces: nodos con más de una calle.
    node_ids = np.fromiter((nd for el in ways for nd in el["nodes"]), np.int64, total)
    node_street = index_of[street_of[owner]]
    order = np.lexsort([node_street, node_ids])
    streets_at: dict[int, list[int]] = defaultdict(list)
    where: dict[int, int] = {}
    for i in order:
        nd, s = int(node_ids[i]), int(node_street[i])
        if s < 0:
            continue
        if not streets_at[nd] or streets_at[nd][-1] != s:
            streets_at[nd].append(s)
        where[nd] = int(i)
    by_pair: dict[tuple[int, int], list[int]] = defaultdict(list)
    for nd, ss in streets_at.items():
        for a, b in itertools.combinations(ss, 2):
            by_pair[(a, b)].append(where[nd])
    merge = float(ctx.cfg["search"]["crossings"]["mergeMeters"])
    crossings = []
    for (a, b), idx in by_pair.items():
        p = xy[idx]
        group = search_groups(len(p), np.asarray(cKDTree(p).query_pairs(merge, output_type="ndarray")).T.reshape(2, -1))
        for g in range(int(group.max()) + 1):
            cx, cz = p[group == g].mean(axis=0)
            if fr.xmin < cx < fr.xmax and fr.zmin < cz < fr.zmax:
                crossings.append({"a": a, "b": b, "x": float(cx), "z": float(cz)})
    log(f"  Calles: {len(streets)} (de {len(ways)} tramos con nombre) · cruces: {len(crossings)}")
    return streets, crossings


def search_areas(ctx: Ctx, text: SearchText) -> tuple[list[dict], list[dict], list[dict]]:
    """Barrios, parroquias y cantones.

    Salen de los límites de zones.json (paso places) y de los nodos y áreas `place` de OSM
    (`areas.select`). Los que se llaman igual y son el mismo lugar (a menos de `mergeMeters`, o el
    nodo dentro del límite) quedan en uno, con el tipo de más prioridad y, de posición, la del nodo
    (la eligió un mapeador) o el centro del límite dentro del mundo. Los nodos que en realidad son
    lugares ("Centro Comercial …", "Hospital …": `poiPrefixes` al comienzo, `poiWords` en
    cualquier parte) pasan a los lugares, con la categoría que diga su nombre.

    Devuelve las áreas, las fuentes (zonas con su polígono y nodos, cada una con el índice de su
    área en `merged`, para asignar el barrio a un punto) y los nodos que pasaron a lugares."""
    from shapely.ops import polylabel

    ac = ctx.cfg["search"]["areas"]
    pc = ctx.cfg["search"]["places"]
    fr = ctx.frame
    world = local_bounds_box(fr)
    sources: list[dict] = []
    zones_path = ctx.out / "zones.json"
    if zones_path.exists():
        for zone in json.loads(zones_path.read_text())["zones"]:
            rings = [shapely.Polygon(np.asarray(r, dtype=np.float64).reshape(-1, 2)) for r in zone["rings"]]
            poly = shapely.make_valid(shapely.union_all(rings))
            if not poly.is_empty and poly.area > 0:
                sources.append({"name": zone["name"], "kind": zone["kind"], "poly": poly, "size": poly.area})
    else:
        log("  Aviso: falta zones.json (paso places); los barrios salen solo de los nodos de OSM")
    _, phrases = search_category_index(text, pc["categories"])
    fallback = len(pc["categories"])
    poi = [text.tokens(p) for p in ac["poiPrefixes"]]
    poi_words = [text.tokens(p) for p in ac["poiWords"]]
    moved = []
    elements = overpass_fetch(ctx, ac["select"], "search-areas", "barrios")["elements"]
    shapes = {id(el): geom for el, geom in osm_area_geometries(fr, [e for e in elements if e["type"] != "node"])}
    for el in elements:
        name = " ".join(el.get("tags", {}).get("name", "").split())
        if el["type"] == "node":
            x, z = (float(v) for v in fr.lonlat_to_local(el["lon"], el["lat"]))
        elif id(el) in shapes:
            x, z = (float(v) for v in shapely.get_coordinates(shapely.point_on_surface(shapes[id(el)]))[0])
        else:
            continue
        if not name or not (fr.xmin < x < fr.xmax and fr.zmin < z < fr.zmax):
            continue
        toks = text.tokens(name)
        anywhere = any(toks[i : i + len(w)] == w for w in poi_words for i in range(len(toks)))
        if anywhere or any(toks[: len(p)] == p for p in poi):
            # "UBE-Universidad Bolivariana": en estos nodos la categoría puede venir en medio del nombre.
            found = (search_name_category(toks[i:], phrases) for i in range(len(toks)))
            cat = next((k for k in found if k is not None), fallback)
            weight = pc["categories"][cat]["weight"] if cat < fallback else pc["fallback"]["weight"]
            moved.append({"name": name, "alt": [], "cat": cat, "rank": weight, "x": x, "z": z, "key": " ".join(toks)})
        else:
            sources.append({"name": name, "kind": el["tags"].get("place", ""), "x": x, "z": z})

    def kind_of(src: dict) -> dict:
        return ac["kinds"].get(src["kind"], ac["defaultKind"])

    def geometry(src: dict):
        return src["poly"] if "poly" in src else shapely.Point(src["x"], src["z"])

    groups: dict[str, list[int]] = defaultdict(list)
    for k, src in enumerate(sources):
        groups[text.plain(src["name"])].append(k)
    merge = float(ac["mergeMeters"])
    areas: list[dict] = []
    for members in groups.values():
        links = [
            (i, j)
            for i, j in itertools.combinations(range(len(members)), 2)
            if shapely.distance(geometry(sources[members[i]]), geometry(sources[members[j]])) <= merge
        ]
        label = search_groups(len(members), np.asarray(links, dtype=np.int64).reshape(-1, 2).T)
        for g in range(int(label.max()) + 1):
            group = [sources[members[m]] for m in np.flatnonzero(label == g)]
            group.sort(key=lambda s: kind_of(s)["priority"])
            node = next((s for s in group if "poly" not in s), None)
            if node is not None:
                x, z = node["x"], node["z"]
            else:
                inside = shapely.intersection(min(group, key=lambda s: s["size"])["poly"], world)
                parts = [p for p in polygon_parts(np.asarray([inside], dtype=object)) if p.area > 0]
                if not parts:
                    continue
                x, z = shapely.get_coordinates(polylabel(max(parts, key=lambda p: p.area), 1.0))[0]
            # Nombre: el del tipo de más prioridad que no esté todo en mayúsculas.
            name = next((s["name"] for s in group if not s["name"].isupper()), group[0]["name"])
            for s in group:
                s["merged"] = len(areas)
            areas.append({"name": name, "kind": kind_of(group[0]), "x": float(x), "z": float(z)})
    log(f"  Barrios y zonas: {len(areas)} (de {len(sources)} fuentes) · {len(moved)} nodos de OSM pasan a lugares")
    return areas, [s for s in sources if "merged" in s], moved


def search_assign(ctx: Ctx, sources: list[dict], xy: np.ndarray) -> np.ndarray:
    """Área de cada punto (-1 si ninguna): la zona más chica que lo contiene y, si esa no es de un
    tipo de barrio (`assign`), el nodo de barrio más cercano a menos de `assignMeters`."""
    ac = ctx.cfg["search"]["areas"]
    kinds = ac["kinds"]
    zones = [s for s in sources if "poly" in s]
    nodes = [s for s in sources if "poly" not in s and kinds.get(s["kind"], ac["defaultKind"])["assign"]]
    area = np.full(len(xy), -1, dtype=np.int64)
    fine = np.zeros(len(xy), dtype=bool)
    if zones and len(xy):
        hit = shapely.STRtree([s["poly"] for s in zones]).query(shapely.points(xy), predicate="within")
        size = np.array([s["size"] for s in zones])
        order = np.lexsort([size[hit[1]], hit[0]])
        point, zone = hit[0][order], hit[1][order]
        first = np.unique(point, return_index=True)[1]
        for p, zi in zip(point[first], zone[first], strict=True):
            area[p] = zones[zi]["merged"]
            fine[p] = kinds.get(zones[zi]["kind"], ac["defaultKind"])["assign"]
    todo = np.flatnonzero(~fine)
    if nodes and len(todo):
        dist, k = cKDTree([(s["x"], s["z"]) for s in nodes]).query(
            xy[todo], distance_upper_bound=float(ac["assignMeters"])
        )
        ok = np.isfinite(dist)
        area[todo[ok]] = [nodes[i]["merged"] for i in k[ok]]
    return area


def search_spatial_order(xy: np.ndarray, cell: float) -> np.ndarray:
    """Orden en curva Z (Morton) por celdas de `cell` m: lo cercano queda seguido en la lista, así
    las diferencias entre coordenadas son chicas y los nombres de un mismo barrio se repiten cerca
    (los dos comprimen mejor)."""
    if not len(xy):
        return np.zeros(0, dtype=np.int64)
    q = np.floor((xy - xy.min(axis=0)) / cell).astype(np.uint64)
    code = np.zeros(len(xy), dtype=np.uint64)
    for bit in range(32):
        code |= ((q[:, 0] >> np.uint64(bit)) & np.uint64(1)) << np.uint64(2 * bit)
        code |= ((q[:, 1] >> np.uint64(bit)) & np.uint64(1)) << np.uint64(2 * bit + 1)
    return np.argsort(code, kind="stable")


# Columnas por tramo de walks.bin, en el orden en que las escribe step_walks.
SEARCH_WALK_COLUMNS = (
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


def search_sidewalks(ctx: Ctx, step: float) -> np.ndarray:
    """Por dónde se camina de verdad en la red peatonal (walks.bin, formato en step_walks): el medio
    de cada vereda, a su lado del eje (medio ancho de la calzada, el estacionamiento y media
    vereda; la izquierda según el sentido del dibujo), sin los recortes de las esquinas, y el eje
    de los senderos (`walks.paths`). Cada `step` m, más las puntas: las esquinas de las veredas."""
    part = ctx.manifest()["walks"]
    raw = (ctx.out / part["url"]).read_bytes()
    edges, count = part["edges"], part["points"]
    starts = np.frombuffer(raw, dtype="<u4", count=edges + 1, offset=4 * 2 * edges).astype(np.int64)
    at = 4 * (3 * edges + 1)
    pts = np.frombuffer(raw, dtype="<i2", count=count * 2, offset=at).reshape(-1, 2) * float(part["unit"])
    at += 2 * 2 * count
    col = {
        name: np.frombuffer(raw, dtype="u1", count=edges, offset=at + k * edges).astype(np.float64)
        for k, name in enumerate(SEARCH_WALK_COLUMNS)
    }
    meters = {name: col[name] * float(part["widthUnit"]) for name in SEARCH_WALK_COLUMNS[:9]}
    paths = np.isin(np.asarray(part["classes"])[col["kind"].astype(np.int64)], ctx.cfg["walks"]["paths"])

    # Largo acumulado de cada punto dentro de su tramo.
    seg = np.hypot(*np.diff(pts, axis=0).T)
    cum = np.concatenate([[0.0], np.cumsum(seg)])
    sizes = np.diff(starts)
    arc = cum - np.repeat(cum[starts[:-1]], sizes)
    length = arc[np.maximum(starts[1:] - 1, 0)]
    edge_of = np.repeat(np.arange(edges), sizes)
    # Clave creciente (tramo, largo) para ubicar cada muestra en su segmento con una búsqueda binaria.
    span = float(length.max()) + 1.0 if edges else 1.0
    keys = edge_of * span + arc

    def along(sel: np.ndarray, a: np.ndarray, b: np.ndarray, lateral: np.ndarray, sign: float) -> np.ndarray:
        n = np.floor((b - a) / step).astype(np.int64) + 1
        e = np.concatenate([np.repeat(sel, n), sel])
        k = np.arange(int(n.sum())) - np.repeat(np.cumsum(n) - n, n)
        s = np.concatenate([np.minimum(np.repeat(a, n) + k * step, np.repeat(b, n)), b])
        off = np.concatenate([np.repeat(lateral, n), lateral])
        i = np.clip(np.searchsorted(keys, e * span + s, side="right") - 1, starts[e], starts[e + 1] - 2)
        d = pts[i + 1] - pts[i]
        norm = np.maximum(np.hypot(d[:, 0], d[:, 1]), 1e-9)
        t = np.clip((s - arc[i]) / norm, 0.0, 1.0)
        # Normal a la izquierda del sentido del dibujo (x este, z sur): (dz, -dx).
        left = np.column_stack([d[:, 1], -d[:, 0]]) / norm[:, None]
        return pts[i] + d * t[:, None] + sign * left * off[:, None]

    usable = (sizes >= 2) & (length > 0)
    out = []
    for side, sign in (("Left", 1.0), ("Right", -1.0)):
        width = meters[side.lower()]
        a = meters[f"start{side}"]
        b = length - meters[f"end{side}"]
        sel = np.flatnonzero(usable & (width > 0) & (b > a))
        lateral = meters["half"][sel] + meters[f"park{side}"][sel] + width[sel] / 2
        out.append(along(sel, a[sel], b[sel], lateral, sign))
    sel = np.flatnonzero(usable & paths)
    out.append(along(sel, np.zeros(len(sel)), length[sel], np.zeros(len(sel)), 1.0))
    return np.concatenate(out)


def search_arrivals(ctx: Ctx, xy: np.ndarray, sidewalk: np.ndarray) -> np.ndarray:
    """Puntos de llegada caminables, con la regla de step_landmarks para todos a la vez: el que cae
    en el agua o dentro de un edificio va al punto más cercano de la primera red de
    `geocoder.arrival.networks` que tenga uno a menos de `snap` m. En la peatonal
    (`search.arrival.sidewalkNetwork`) se llega a la vereda, no al eje de la calle
    (`search_sidewalks`). Los de `sidewalk` (calles y cruces: están en el eje de la calzada) van
    además a la vereda si hay una a menos de `search.arrival.sidewalkMeters` m. Solo cuentan los
    puntos de las redes que no caen dentro de un edificio: en el centro los portales cubren la
    vereda y se llegaría al techo."""
    gc = ctx.cfg["geocoder"]["arrival"]
    ar = ctx.cfg["search"]["arrival"]
    hm = load_heightmap(ctx)
    wet = hm.sample(xy[:, 0], xy[:, 1]) < ctx.terrain_part()["waterLevel"]
    footprints = shapely.STRtree(building_footprints(ctx, 0.0)[0])

    def covered(pts: np.ndarray, margin: float) -> np.ndarray:
        """Los que caen dentro de un edificio o a menos de `margin` m de uno."""
        points = shapely.points(pts)
        hit = footprints.query(points, predicate="dwithin", distance=margin) if margin > 0 else None
        mask = np.zeros(len(pts), dtype=bool)
        mask[(hit if hit is not None else footprints.query(points, predicate="within"))[0]] = True
        return mask

    # Pegado a una pared cuenta como adentro: la cuantización del índice podría meterlo.
    inside = covered(xy, float(ar["clearance"]))
    step = float(gc["step"])
    nets = {
        name: search_sidewalks(ctx, step) if name == ar["sidewalkNetwork"] else network_points(ctx, name, step)
        for name in dict.fromkeys([*gc["networks"], ar["sidewalkNetwork"]])
    }
    # Con `clearance` m de aire hasta la pared: ni se llega pegado a ella ni la cuantización del
    # índice (`search.unit`) mete el punto adentro.
    nets = {name: pts[~covered(pts, float(ar["clearance"]))] for name, pts in nets.items()}
    trees = {name: cKDTree(pts) for name, pts in nets.items()}
    out = xy.copy()
    todo = wet | inside
    for name in gc["networks"]:
        idx = np.flatnonzero(todo)
        dist, k = trees[name].query(xy[idx], distance_upper_bound=float(gc["snap"]))
        ok = np.isfinite(dist)
        out[idx[ok]] = nets[name][k[ok]]
        todo[idx[ok]] = False
    side = np.flatnonzero(sidewalk & ~(wet | inside))
    dist, k = trees[ar["sidewalkNetwork"]].query(xy[side], distance_upper_bound=float(ar["sidewalkMeters"]))
    ok = np.isfinite(dist)
    out[side[ok]] = nets[ar["sidewalkNetwork"]][k[ok]]
    log(
        f"  Llegadas: {int((wet | inside).sum() - todo.sum())} corridas a la red (agua {int(wet.sum())}, "
        f"edificio {int(inside.sum())}, sin red cerca {int(todo.sum())}) · {int(ok.sum())} a la vereda"
    )
    return out


def step_search(ctx: Ctx) -> None:
    """Índice del buscador del juego (`search.file`): calles con sus cruces, negocios y lugares de
    Overture validados y completados con los de OSM (ver search_merge_places), y barrios,
    parroquias y cantones; cada uno con su punto de llegada caminable y el
    barrio donde queda. Va por columnas (texto con un nombre por línea, números enteros en `unit`
    m) para que pese poco con gzip; lo lee src/ui/searchWorker.ts. Las columnas x, z (y a, b de los
    cruces) van como diferencia con el valor anterior; las calles y los lugares, en orden espacial."""
    sc = ctx.cfg["search"]
    text = SearchText(sc["text"])
    streets, crossings = search_streets(ctx, text)
    places = search_places(ctx, text)
    areas, sources, moved = search_areas(ctx, text)
    # Los nodos de barrio que en realidad son lugares también son de OSM: se validan con los demás.
    osm = search_osm_places(ctx, text)
    osm += [{**m, "geom": shapely.Point(m["x"], m["z"]), "osm": "place", "notable": False} for m in moved]
    places, _ = search_merge_places(ctx, text, places, osm)

    # Orden espacial de calles y lugares; los cruces, por par de calles (a < b).
    cell = float(sc["orderCell"])
    order = search_spatial_order(np.asarray([s["samples"][0] for s in streets], dtype=np.float64).reshape(-1, 2), cell)
    streets = [streets[k] for k in order]
    renumber = np.empty(len(order), dtype=np.int64)
    renumber[order] = np.arange(len(order))
    for c in crossings:
        c["a"], c["b"] = sorted((int(renumber[c["a"]]), int(renumber[c["b"]])))
    crossings.sort(key=lambda c: (c["a"], c["b"]))
    places_xy = np.asarray([(p["x"], p["z"]) for p in places], dtype=np.float64).reshape(-1, 2)
    places = [places[k] for k in search_spatial_order(places_xy, cell)]

    # Todos los puntos juntos: muestras de calles, cruces, lugares y áreas.
    groups = [
        [p for s in streets for p in s["samples"]],
        [(c["x"], c["z"]) for c in crossings],
        [(p["x"], p["z"]) for p in places],
        [(a["x"], a["z"]) for a in areas],
    ]
    sizes = [len(g) for g in groups]
    xy = np.asarray([p for g in groups for p in g], dtype=np.float64).reshape(-1, 2)
    sidewalk = np.repeat([True, True, False, False], sizes)
    arrival = search_arrivals(ctx, xy, sidewalk)
    area = search_assign(ctx, sources, xy)
    cuts = np.cumsum([0, *sizes])
    s_xy, c_xy, p_xy, a_xy = (arrival[a:b] for a, b in itertools.pairwise(cuts))
    s_area, c_area, p_area, a_area = (area[a:b] for a, b in itertools.pairwise(cuts))

    # Área "madre" de cada área (la zona más chica, de otro nombre, que la contiene) y cantón de cada una,
    # para el detalle ("Barrio · Tarqui") y para buscar por zona ("farmacia durán").
    region = sc["areas"]["regionKind"]
    zones = [s for s in sources if "poly" in s]
    tree = shapely.STRtree([s["poly"] for s in zones]) if zones else None
    parent = np.full(len(areas), -1, dtype=np.int64)
    canton = np.full(len(areas), -1, dtype=np.int64)
    if tree is not None and areas:
        pts = shapely.points([(a["x"], a["z"]) for a in areas])
        hit = tree.query(pts, predicate="within")
        order = np.lexsort([[zones[zi]["size"] for zi in hit[1]], hit[0]])
        for a, zi in zip(hit[0][order], hit[1][order], strict=True):
            zone = zones[zi]
            m = zone["merged"]
            if m != a and parent[a] < 0 and areas[m]["kind"]["priority"] < areas[a]["kind"]["priority"]:
                parent[a] = m
            if zone["kind"] == region and canton[a] < 0:
                canton[a] = m
    # El cantón con más cosas es "el de siempre": el detalle solo nombra los otros ("El Recreo, Durán").
    located = area[: cuts[3]]
    regions = canton[located[located >= 0]]
    main_region = int(np.argmax(np.bincount(regions[regions >= 0], minlength=len(areas)))) if len(areas) else -1
    labels = []
    for a, item in enumerate(areas):
        c = int(canton[a])
        other = c >= 0 and c != main_region and c != a and areas[c]["name"] not in item["name"]
        labels.append(f"{item['name']}, {areas[c]['name']}" if other else item["name"])

    unit = float(sc["unit"])

    def q(values) -> list[int]:
        """Coordenadas en `unit` m, cada una como diferencia con la anterior."""
        ints = np.round(np.asarray(values, dtype=np.float64) / unit).astype(np.int64)
        return np.diff(ints, prepend=0).tolist()

    def column(items) -> str:
        return "\n".join(" ".join(str(v).split()).replace("|", "/") for v in items)

    def pct(values) -> list[int]:
        return [round(100 * float(v)) for v in values]

    street_kinds = list(dict.fromkeys(s["kind"] for s in streets))
    area_kinds = list(dict.fromkeys(a["kind"]["label"] for a in areas))
    cats = [*sc["places"]["categories"], sc["places"]["fallback"]]
    index = {
        "version": 1,
        "unit": unit,
        "text": sc["text"],
        "categories": [
            [c["label"], c["group"], round(100 * c["weight"]), "|".join(c.get("aliases", []))] for c in cats
        ],
        "streetKinds": street_kinds,
        "areaKinds": area_kinds,
        "areas": {
            "name": column(a["name"] for a in areas),
            "label": column(labels),
            "kind": [area_kinds.index(a["kind"]["label"]) for a in areas],
            "rank": pct(a["kind"]["weight"] for a in areas),
            "parent": parent.tolist(),
            "x": q(a_xy[:, 0]),
            "z": q(a_xy[:, 1]),
        },
        "streets": {
            "name": column(s["name"] for s in streets),
            "alt": "\n".join("|".join(" ".join(v.split()).replace("|", "/") for v in s["alt"]) for s in streets),
            "kind": [street_kinds.index(s["kind"]) for s in streets],
            "rank": pct(s["rank"] for s in streets),
            "count": [len(s["samples"]) for s in streets],
            "x": q(s_xy[:, 0]),
            "z": q(s_xy[:, 1]),
            "area": s_area.tolist(),
        },
        "crossings": {
            "a": np.diff([c["a"] for c in crossings], prepend=0).astype(np.int64).tolist(),
            "b": np.diff([c["b"] for c in crossings], prepend=0).astype(np.int64).tolist(),
            "x": q(c_xy[:, 0]),
            "z": q(c_xy[:, 1]),
            "area": c_area.tolist(),
        },
        "places": {
            "name": column(p["name"] for p in places),
            "alt": "\n".join("|".join(" ".join(v.split()).replace("|", "/") for v in p["alt"]) for p in places),
            "cat": [p["cat"] for p in places],
            "rank": pct(p["rank"] for p in places),
            "area": p_area.tolist(),
            "x": q(p_xy[:, 0]),
            "z": q(p_xy[:, 1]),
        },
    }
    raw = json.dumps(index, ensure_ascii=False, separators=(",", ":")).encode()
    write_file(ctx.out / sc["file"], raw)
    log(
        f"Buscador: {len(streets)} calles, {len(crossings)} cruces, {len(places)} lugares, {len(areas)} zonas · "
        f"{len(raw) / 1e6:.2f} MB ({len(gzip.compress(raw, 9)) / 1e6:.2f} MB con gzip)"
    )
    ctx.save_part(
        "search",
        {
            "search": {
                "url": sc["file"],
                "streets": len(streets),
                "crossings": len(crossings),
                "places": len(places),
                "areas": len(areas),
            }
        },
    )
