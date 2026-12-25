"""La red del tráfico y sus esquinas con semáforo: los pasos `traffic` y `corners`."""

from __future__ import annotations

import itertools
import json
import math
from collections import defaultdict

import numpy as np
import shapely
from scipy import ndimage

import knots
from world.base import ROOT, Ctx, log, write_file
from world.buildings import open_buildings_rasters
from world.networks import TRAFFIC_BRIDGE, TRAFFIC_ROUNDABOUT, read_network
from world.osm import fetch_osm_roads, parse_lanes, parse_speed
from world.roads import ROAD_WAYS


def traffic_flow(
    ctx: Ctx,
    edge_from: np.ndarray,
    edge_to: np.ndarray,
    starts: np.ndarray,
    points: np.ndarray,
    lanes: tuple[np.ndarray, np.ndarray],
    speed: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """Cuánto tráfico lleva cada tramo en cada sentido (0-255, escala logarítmica).

    No hay datos abiertos de aforos para toda la ciudad, así que se estima como lo hacen los
    modelos de transporte: viajes simulados por el camino más rápido (largo / velocidad) entre
    orígenes y destinos elegidos en proporción a lo construido alrededor de cada cruce (Open
    Buildings, a `demandRadius` m: dónde vive y trabaja la gente). Por las avenidas que conectan
    los barrios pasan muchos más viajes que por las calles de adentro. `origins` orígenes con
    `destinations` destinos cada uno, viajes de hasta `maxTripSeconds` s.
    """
    from scipy.sparse import csr_matrix
    from scipy.sparse.csgraph import dijkstra

    fc = ctx.cfg["traffic"]["flow"]
    fr = ctx.frame
    nodes = int(max(edge_from.max(), edge_to.max())) + 1
    first = points[starts[:-1]]
    last = points[starts[1:] - 1]
    node_xz = np.zeros((nodes, 2))
    node_xz[edge_from] = first
    node_xz[edge_to] = last
    seg = np.hypot(*np.diff(points, axis=0).T)
    within = np.ones(len(points) - 1, dtype=bool)
    within[starts[1:-1] - 1] = False
    length = np.add.reduceat(np.where(within, seg, 0.0), starts[:-1]) if len(seg) else np.zeros(len(edge_from))
    length = np.maximum(length, 1.0)
    seconds = length / np.maximum(speed, 1.0) * 3.6

    # Arcos dirigidos (tramo·2 + sentido); entre dos cruces vale el más rápido.
    fwd, bwd = lanes
    e = np.arange(len(edge_from))
    u = np.concatenate([edge_from[fwd > 0], edge_to[bwd > 0]])
    v = np.concatenate([edge_to[fwd > 0], edge_from[bwd > 0]])
    code = np.concatenate([e[fwd > 0] * 2, e[bwd > 0] * 2 + 1])
    cost = np.concatenate([seconds[fwd > 0], seconds[bwd > 0]])
    order = np.lexsort((cost, v, u))
    u, v, code, cost = u[order], v[order], code[order], cost[order]
    keep = np.ones(len(u), dtype=bool)
    keep[1:] = (u[1:] != u[:-1]) | (v[1:] != v[:-1])
    u, v, code, cost = u[keep], v[keep], code[keep], cost[keep]
    graph = csr_matrix((cost, (u, v)), shape=(nodes, nodes))
    arc = dict(zip(zip(u.tolist(), v.tolist(), strict=True), code.tolist(), strict=True))

    # Demanda: lo construido alrededor de cada cruce.
    rasters, res = open_buildings_rasters(ctx)
    presence = ndimage.uniform_filter(
        np.nan_to_num(rasters["presence"]).astype(np.float32), size=max(int(fc["demandRadius"] * 2 / res), 1)
    )
    col = np.clip(((node_xz[:, 0] - fr.xmin) / res).astype(int), 0, presence.shape[1] - 1)
    row = np.clip(((node_xz[:, 1] - fr.zmin) / res).astype(int), 0, presence.shape[0] - 1)
    demand = presence[row, col].astype(np.float64) + 1e-6
    del rasters, presence

    rng = np.random.default_rng(int(fc["seed"]))
    counts = np.zeros(len(edge_from) * 2)
    origins = rng.choice(nodes, size=int(fc["origins"]), p=demand / demand.sum())
    for origin in origins:
        dist, pred = dijkstra(
            graph, directed=True, indices=int(origin), return_predecessors=True, limit=fc["maxTripSeconds"]
        )
        reach = np.flatnonzero(np.isfinite(dist))
        reach = reach[reach != origin]
        if not len(reach):
            continue
        weights = demand[reach] / demand[reach].sum()
        for node in rng.choice(reach, size=min(int(fc["destinations"]), len(reach)), p=weights):
            node = int(node)
            while node != origin:
                prev = int(pred[node])
                counts[arc[(prev, node)]] += 1
                node = prev
    top = counts.max()
    flow = np.round(np.log1p(counts) / math.log1p(top) * 255).astype(np.uint8) if top > 0 else counts.astype(np.uint8)
    return flow[0::2], flow[1::2]


def step_traffic(ctx: Ctx) -> None:
    """Red de calles para el tráfico: las vías de OSM por las que circulan carros, partidas en
    tramos entre cruces (nodos que comparten dos o más vías, y los extremos). Por tramo: nodos de
    inicio y fin, eje, carriles en cada sentido (0 = no se circula en ese sentido; con
    `oneway=-1` va al revés del dibujo), velocidad (maxspeed o la de la clase), clase (índice en
    la lista `classes` del manifest) y banderas: puente (el carro va sobre el tablero) y redondel.
    Se descartan los túneles y las vías cerradas al tránsito, y los tramos que salen del mundo.

    traffic.bin, little endian, en este orden: from y to (uint32 por tramo), inicio de los
    puntos de cada tramo (uint32, tramos + 1), puntos (int16 x, z en `unit` m) y por tramo
    (uint8) carriles hacia adelante, hacia atrás, km/h, clase, banderas y el tráfico estimado
    hacia adelante y hacia atrás (ver traffic_flow)."""
    tc = ctx.cfg["traffic"]
    rc = ctx.cfg["roads"]
    fr = ctx.frame
    elements = fetch_osm_roads(ctx)["elements"]
    classes = tc["classes"]
    class_names = list(classes)

    def excluded(tags: dict) -> bool:
        return any(tags.get(k) in values for k, values in tc["exclude"].items())

    ways = [
        el
        for el in elements
        if el["type"] == "way"
        and el.get("tags", {}).get("highway") in classes
        and len(el.get("geometry") or []) >= 2
        and not any(pt is None for pt in el["geometry"])
        and not excluded(el["tags"])
    ]
    uses: dict[int, int] = defaultdict(int)
    for el in ways:
        for nid in el["nodes"]:
            uses[nid] += 1

    # Ancho de circulación con que el paso `roads` dibuja cada vía: OSM a veces trae `lanes` de
    # más (lanes=4 en una residencial de 6 m) y el tráfico iría por la vereda y a través de los
    # autos estacionados. Las vías que `roads` no dibuja (puentes) quedan como dice OSM.
    drawn: dict[int, float] = {}
    if (ctx.cache / ROAD_WAYS).exists():
        saved = np.load(ctx.cache / ROAD_WAYS)
        drawn = dict(zip(saved["ids"].tolist(), (2 * saved["half"].astype(np.float64)).tolist(), strict=True))
    else:
        log("  Aviso: falta el paso roads; los carriles quedan como dice OSM")
    lane_width = float(rc["laneWidth"])
    narrowed = 0

    unit = float(tc["unit"])
    limit = np.iinfo(np.int16).max * unit
    node_index: dict[int, int] = {}
    starts: list[int] = [0]
    points: list[tuple[int, int]] = []
    edge_from: list[int] = []
    edge_to: list[int] = []
    columns: dict[str, list[int]] = {"forward": [], "backward": [], "speed": [], "kind": [], "flags": []}
    dropped = 0
    for el in ways:
        t = el["tags"]
        c = rc["classes"][t["highway"]]
        oneway = (
            t.get("oneway") in rc["onewayValues"]
            or t.get("junction") in rc["onewayJunctions"]
            or (t["highway"] in rc["onewayClasses"] and t.get("oneway") != "no")
        )
        reverse = t.get("oneway") in tc["reverseValues"]
        total = parse_lanes(t.get("lanes"))
        if c["marked"]:
            total = max(1, min(total or (c["lanesOneway"] if oneway else c["lanes"]), rc["maxLanes"]))
        else:
            total = max(1, min(total or (1 if oneway else 2), rc["maxLanes"]))
        if oneway:
            forward, backward = total, 0
            if reverse:
                forward, backward = backward, forward
        else:
            forward = parse_lanes(t.get("lanes:forward")) or max(1, (total + 1) // 2)
            backward = parse_lanes(t.get("lanes:backward")) or max(1, total - forward)
        width = drawn.get(el["id"])
        if width is not None:
            # Los que caben (con `laneFitTolerance` de holgura), al menos uno por sentido.
            fit = max(1 if oneway else 2, int((width + tc["laneFitTolerance"]) // lane_width))
            if forward + backward > fit:
                narrowed += 1
                if oneway:
                    forward, backward = min(forward, fit), min(backward, fit)
                else:
                    forward = max(1, min(forward, fit - 1))
                    backward = max(1, min(backward, fit - forward))
        speed = parse_speed(t.get("maxspeed")) or classes[t["highway"]]["speed"]
        flags = (TRAFFIC_BRIDGE if t.get("bridge", "no") != "no" else 0) | (
            TRAFFIC_ROUNDABOUT if t.get("junction") in rc["onewayJunctions"] else 0
        )
        lon = np.array([pt["lon"] for pt in el["geometry"]])
        lat = np.array([pt["lat"] for pt in el["geometry"]])
        x, z = fr.lonlat_to_local(lon, lat)
        nodes = el["nodes"]
        cuts = [k for k, nid in enumerate(nodes) if k == 0 or k == len(nodes) - 1 or uses[nid] > 1]
        for a, b in itertools.pairwise(cuts):
            xs, zs = x[a : b + 1], z[a : b + 1]
            if np.abs(xs).max() >= limit or np.abs(zs).max() >= limit:
                dropped += 1
                continue
            ends = [node_index.setdefault(nodes[k], len(node_index)) for k in (a, b)]
            edge_from.append(ends[0])
            edge_to.append(ends[1])
            points.extend(zip(np.round(xs / unit).astype(int), np.round(zs / unit).astype(int), strict=True))
            starts.append(len(points))
            columns["forward"].append(min(forward, np.iinfo(np.uint8).max))
            columns["backward"].append(min(backward, np.iinfo(np.uint8).max))
            columns["speed"].append(min(round(speed), np.iinfo(np.uint8).max))
            columns["kind"].append(class_names.index(t["highway"]))
            columns["flags"].append(flags)

    flow_forward, flow_backward = traffic_flow(
        ctx,
        np.asarray(edge_from, dtype=np.int64),
        np.asarray(edge_to, dtype=np.int64),
        np.asarray(starts, dtype=np.int64),
        np.asarray(points, dtype=np.float64) * unit,
        (np.asarray(columns["forward"]), np.asarray(columns["backward"])),
        np.asarray(columns["speed"], dtype=np.float64),
    )
    parts = [
        np.asarray(edge_from, dtype="<u4"),
        np.asarray(edge_to, dtype="<u4"),
        np.asarray(starts, dtype="<u4"),
        np.asarray(points, dtype="<i2").reshape(-1),
        *(np.asarray(columns[k], dtype="u1") for k in ("forward", "backward", "speed", "kind", "flags")),
        flow_forward,
        flow_backward,
    ]
    blob = b"".join(part.tobytes() for part in parts)
    write_file(ctx.out / "traffic.bin", blob)
    edges = len(edge_from)
    log(
        f"Tráfico: {len(ways)} vías → {edges} tramos entre {len(node_index)} nodos · {len(points)} puntos · "
        f"{sum(1 for f in columns['flags'] if f & TRAFFIC_BRIDGE)} en puentes · {dropped} fuera del mundo · "
        f"{len(blob) / 1e6:.1f} MB"
    )
    log(f"  {narrowed} vías con menos carriles que los de OSM (no cabían en la calzada dibujada)")
    ctx.save_part(
        "traffic",
        {
            "traffic": {
                "url": "traffic.bin",
                "edges": edges,
                "nodes": len(node_index),
                "points": len(points),
                "unit": unit,
                "laneWidth": float(rc["laneWidth"]),
                "classes": class_names,
                "flags": {"bridge": TRAFFIC_BRIDGE, "roundabout": TRAFFIC_ROUNDABOUT},
            }
        },
    )


def edges_with(raw: bytes, part: dict, segments: list[tuple[np.ndarray, np.ndarray]]) -> list[tuple[int, int, bool]]:
    """Qué tramos de una red (traffic.bin, walks.bin) tienen alguno de los segmentos: (cuál de la lista, qué tramo, si es el tramo entero)."""
    n, count = int(part["edges"]), int(part["points"])
    start = np.frombuffer(raw, "<u4", n + 1, 8 * n).astype(int)
    pts = np.frombuffer(raw, "<i2", 2 * count, 4 * (3 * n + 1)).reshape(-1, 2)
    out = []
    for g, (a, b) in enumerate(segments):
        at = [np.hypot(*(pts * float(part["unit"]) - q).T) < 0.45 for q in (a, b)]
        for k in np.flatnonzero((at[0][:-1] & at[1][1:]) | (at[1][:-1] & at[0][1:])):
            e = int(np.searchsorted(start, k, side="right")) - 1
            if k + 1 < start[e + 1]:
                out.append((g, e, bool(start[e + 1] - start[e] == 2)))
    return out


def drop_edges(raw: bytes, part: dict, gone: list[tuple[np.ndarray, np.ndarray]]) -> bytes:
    """Una red sin los tramos que son uno de los segmentos `gone`. Deja en `part` cuántos quedan."""
    n, count = int(part["edges"]), int(part["points"])
    head = 4 * (3 * n + 1)
    ends = np.frombuffer(raw, "<u4", 2 * n).reshape(2, n)
    start = np.frombuffer(raw, "<u4", n + 1, 8 * n).astype(int)
    pts = np.frombuffer(raw, "<i2", 2 * count, head).reshape(-1, 2)
    columns = np.frombuffer(raw, np.uint8, offset=head + 4 * count).reshape(-1, n)
    keep = np.ones(n, dtype=bool)
    keep[[e for _, e, whole in edges_with(raw, part, gone) if whole]] = False
    if keep.all():
        return raw
    size = np.diff(start)
    after = np.concatenate([[0], np.cumsum(size[keep])]).astype("<u4")
    part["edges"], part["points"] = int(keep.sum()), int(after[-1])
    return ends[:, keep].tobytes() + after.tobytes() + pts[np.repeat(keep, size)].tobytes() + columns[:, keep].tobytes()


def drop_segments(rows: list[list], gone: list[tuple[np.ndarray, np.ndarray]]) -> list[list]:
    """Las calles dibujadas de un cuadro sin los segmentos `gone`: la que los tenía queda en dos pedazos (o en uno)."""
    out = []
    for row in rows:
        pts = np.reshape(row[8], (-1, 2))
        cuts = [k + 1 for k in range(len(pts) - 1) if any(max(np.hypot(*(pts[k] - p)), np.hypot(*(pts[k + 1] - q))) < 0.3 for a, b in gone for p, q in ((a, b), (b, a)))]
        if not cuts:
            out.append(row)
            continue
        for a, b in itertools.pairwise([0, *cuts, len(pts)]):
            if b - a > 1:
                piece, s0, s1 = list(row), row[9][a], row[9][b - 1]
                piece[8], piece[9] = row[8][2 * a : 2 * b], row[9][a:b]
                piece[10] = [v for k in range(0, len(row[10]), 2) if s0 - 1 <= row[10][k] <= s1 + 1 for v in row[10][k : k + 2]]
                piece[11] = [v for v in row[11] if s0 <= v <= s1]
                out.append(piece)
    return out


def split_knots(ctx: Ctx) -> None:
    """Separa los cruces de roads.moves → `apart` en las calles dibujadas, el tráfico y las veredas."""
    fr, rc = ctx.frame, ctx.cfg["roads"]

    def local(p: list[float]) -> np.ndarray:
        return np.array(fr.lonlat_to_local(p[1], p[0]), float)

    items = [(move, q) for move in rc["moves"] for q in move.get("apart", [])]
    listed = [
        knots.Knot(local(q["at"]), local(q["to"]), np.array([local(p) for p in q["with"]]), bool(q.get("cross")))
        for _, q in items
    ]
    tiles: dict[tuple[int, int], dict | None] = {}

    def load(key: tuple[int, int]) -> dict | None:
        if key not in tiles:
            path = ctx.out / "roads" / f"{key[0]}_{key[1]}.json"
            tiles[key] = json.loads(path.read_text()) if path.exists() else None
        return tiles[key]

    grid = knots.Grid(
        load, fr.chunk_origin, fr.chunk_of, float(fr.chunk), float(rc["chunkMargin"]), float(rc["eventMargin"]), int(rc["decimals"]), rc["junctions"]
    )
    count, touched, lost = knots.split_rows(grid, listed)
    for n in lost:
        move, q = items[n]
        ctx.skip("roads.moves → apart", q["at"], "ninguna calle llega ahí desde `with`, ni hay cruce en `to`", move)
    for i, j in touched:
        write_file(ctx.out / "roads" / f"{i}_{j}.json", json.dumps(tiles[(i, j)], separators=(",", ":")))
    for name in ("traffic", "walks"):
        part = ctx.manifest()[name]
        raw = (ctx.out / part["url"]).read_bytes()
        out = knots.split_net(raw, part, listed, ctx.cfg["walks"] if name == "walks" else None)
        if out != raw:
            write_file(ctx.out / part["url"], out)
            ctx.save_part(name, {name: part})
    log(f"Cruces mal juntados: {count} de {len(listed)} separados")


def step_corners(ctx: Ctx) -> None:
    """Las esquinas con semáforo de cada cuadro de calles (`c`: x, z de cada una), que siempre llevan sus pasos cebra; las
    demás los sortean (`paintCorners` en src/world/streetWear.ts). La regla es la del juego (`lightsAt` en
    src/world/traffic.ts): un nodo del que salen, sin ir en la misma dirección, dos calles de las clases de
    config/game.json → traffic.junction.lights, que no sean de una glorieta.

    Trabaja sobre un mundo ya hecho y se puede correr otra vez sin que cambie nada. Después va `npm run streets`."""
    part = ctx.manifest()["traffic"]
    first, last, starts, points, rest = read_network(ctx, part)
    n = part["edges"]
    forward, backward, kind, flags = (np.frombuffer(rest, "u1", n, k * n) for k in (0, 1, 3, 4))
    lit = json.loads((ROOT / "config" / "game.json").read_text())["traffic"]["junction"]["lights"]["classes"]
    major = np.isin(kind, [part["classes"].index(c) for c in lit]) & ((flags & part["flags"]["roundabout"]) == 0)
    a, b = starts[:-1].astype(int), starts[1:].astype(int) - 1
    leaving = defaultdict(list)
    for lanes, node, here, there in ((forward, first, a, a + 1), (backward, last, b, b - 1)):
        for e in np.flatnonzero(major & (lanes > 0)):
            way = points[there[e]] - points[here[e]]
            leaving[int(node[e])].append((int(kind[e]), way / max(float(np.hypot(*way)), 1e-6), points[here[e]]))
    spots = []
    for ways in leaving.values():
        main = min(ways, key=lambda w: w[0])
        if any(abs(float(main[1] @ way)) < 0.7 for _, way, _ in ways):
            spots.append(main[2])
    tree = shapely.STRtree(shapely.points(spots))
    total = changed = 0
    for path in sorted((ctx.out / "roads").glob("*.json")):
        text = path.read_text()
        data = json.loads(text)
        shared = defaultdict(int)
        for row in data["r"]:
            for spot in {(row[8][k], row[8][k + 1]) for k in range(0, len(row[8]), 2)}:
                shared[spot] += 1
        corners = sorted(spot for spot, count in shared.items() if count > 1)
        near = np.unique(tree.query(shapely.points(corners), predicate="dwithin", distance=1.5)[0]) if corners else []
        data.pop("c", None)
        if len(near):
            data["c"] = [v for k in near for v in corners[k]]
        total += len(near)
        after = json.dumps(data, separators=(",", ":"))
        if after != text:
            changed += write_file(path, after)
    log(f"Esquinas con semáforo: {len(spots)} cruces, {total} esquinas en los cuadros de calles ({changed} cuadros cambian)")
    ctx.save_part("corners", {})
