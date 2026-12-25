"""Los teleféricos: el paso `aerial`."""

from __future__ import annotations

import itertools
import math
from dataclasses import dataclass

import numpy as np
import shapely

from world.base import Ctx, Heightmap, load_heightmap, log, polygon_parts
from world.bridges import bridge_chains
from world.osm import osm_area_geometries, overpass_fetch, parse_lanes, parse_width
from world.sky import chunk_building_tops

# Contrato con src/world/aerialways.ts: tipo de cada punto de una línea y de cada estación.
AERIAL_TOWER = 0
AERIAL_STATION = 1
AERIAL_PORTAL = 2
AERIAL_STATION_TYPES = ("terminal", "stop", "technical")


def aerial_chains(elements: list[dict], kinds: dict) -> list[dict]:
    """Líneas de teleférico de OSM (vías con `aerialway` de uno de los tipos de `kinds`); los
    tramos que comparten un extremo van encadenados. Por línea: ids y lon/lat de sus nodos en
    orden, tipo y etiquetas del primer tramo."""
    ways = [
        {**el, "_kind": el["tags"]["aerialway"]}
        for el in elements
        if el["type"] == "way"
        and el.get("tags", {}).get("aerialway") in kinds
        and el.get("geometry")
        and all(p is not None for p in el["geometry"])
    ]
    lines = []
    for chain in bridge_chains(ways):
        ids: list[int] = []
        lonlat: list[tuple[float, float]] = []
        for k, rev in chain:
            nodes = ways[k]["nodes"][::-1] if rev else ways[k]["nodes"]
            geom = ways[k]["geometry"][::-1] if rev else ways[k]["geometry"]
            skip = 1 if ids and ids[-1] == nodes[0] else 0
            ids.extend(nodes[skip:])
            lonlat.extend((p["lon"], p["lat"]) for p in geom[skip:])
        first = ways[chain[0][0]]
        lines.append({"ids": ids, "lonlat": lonlat, "tags": first["tags"], "kind": first["_kind"]})
    return lines


def aerial_building_tops(ctx: Ctx, bounds: tuple[float, float, float, float]) -> tuple[np.ndarray, np.ndarray]:
    """Huellas (polígonos locales) y techos (altura absoluta) de los edificios del paso
    `buildings` en los chunks que tocan `bounds` (x0, z0, x1, z1)."""
    folder = ctx.out / "buildings"
    if not folder.exists():
        raise SystemExit(f"Falta {folder}: corre antes el paso buildings")
    fr = ctx.frame
    i0, j0 = fr.chunk_of(bounds[0], bounds[1])
    i1, j1 = fr.chunk_of(bounds[2], bounds[3])
    polys, tops = [], []
    for i in range(i0, i1 + 1):
        for j in range(j0, j1 + 1):
            for top, rings in chunk_building_tops(str(ctx.out), i, j):
                shell = np.asarray(rings[0], dtype=np.float64).reshape(-1, 2)
                if len(shell) >= 3:
                    polys.append(shapely.Polygon(shell))
                    tops.append(top)
    return shapely.make_valid(np.asarray(polys, dtype=object)), np.asarray(tops, dtype=np.float64)


def aerial_supports(
    ids: list[int], x: np.ndarray, z: np.ndarray, tagged: dict[int, dict], areas: list[tuple[dict, object]], snap: float
) -> list[dict]:
    """Apoyos de una línea en orden: torres (nodos `aerialway=pylon`) y estaciones (nodos
    `aerialway=station` o vértices dentro de un área de estación). Los vértices sueltos se
    ignoran: sin torre, el cable no puede quebrarse ahí. Varios vértices dentro de la misma área
    son una sola estación (se queda el etiquetado, si lo hay)."""
    supports: list[dict] = []
    for k, nid in enumerate(ids):
        tags = tagged.get(nid, {})
        point = shapely.Point(x[k], z[k])
        area = next((a for a, (_, geom) in enumerate(areas) if geom.distance(point) <= snap), None)
        entry = {"x": float(x[k]), "z": float(z[k]), "id": nid, "tags": tags, "area": area}
        if tags.get("aerialway") == "pylon":
            supports.append({**entry, "kind": "tower"})
        elif tags.get("aerialway") == "station" or area is not None:
            last = supports[-1] if supports else None
            if last and last["kind"] == "station" and area is not None and last["area"] == area:
                if tags.get("aerialway") == "station":
                    last.update(entry)
                continue
            supports.append({**entry, "kind": "station"})
    return supports


def aerial_station_name(
    support: dict, areas: list[tuple[dict, object]], named: list[tuple[str, shapely.Point]], snap: float
) -> str | None:
    """Nombre de una estación: el de su nodo, el de su área o el de un nodo de estación con nombre
    dentro del área (o a menos de `snap` m del vértice)."""
    name = support["tags"].get("name")
    if name:
        return name
    geom = areas[support["area"]][1] if support["area"] is not None else None
    if geom is not None and areas[support["area"]][0].get("tags", {}).get("name"):
        return areas[support["area"]][0]["tags"]["name"]
    here = shapely.Point(support["x"], support["z"])
    for label, point in named:
        if (geom is not None and geom.distance(point) <= snap) or here.distance(point) <= snap:
            return label
    return None


def aerial_portal(
    center: tuple[float, float], toward: tuple[float, float], building
) -> tuple[float, float, float, float, float] | None:
    """Boca por la que la línea sale del edificio de la estación hacia el apoyo vecino: el último
    cruce del eje con el contorno (x, z), la normal de esa fachada hacia afuera (nx, nz) y cuánto
    hay desde ahí hasta la esquina más cercana de la fachada (el ancho que cabe a cada lado)."""
    ray = shapely.LineString([center, toward])
    hits = shapely.get_parts(np.asarray([ray.intersection(building.boundary)], dtype=object))
    points = [p for p in hits if p.geom_type == "Point"]
    if not points:
        return None
    cx, cz = center
    far = max(points, key=lambda p: math.hypot(p.x - cx, p.y - cz))
    best = None
    for part in shapely.get_parts(np.asarray([building], dtype=object)):
        c = np.asarray(part.exterior.coords)
        for a, b in itertools.pairwise(c):
            d = shapely.LineString([a, b]).distance(far)
            if best is None or d < best[0]:
                best = (d, a, b)
    if best is None:
        return None
    _, a, b = best
    ex, ez = b[0] - a[0], b[1] - a[1]
    length = math.hypot(ex, ez)
    if length <= 0:
        return None
    ex, ez = ex / length, ez / length
    nx, nz = -ez, ex
    # Hacia afuera: del lado del apoyo vecino.
    if nx * (toward[0] - far.x) + nz * (toward[1] - far.y) < 0:
        nx, nz = -nx, -nz
    along = (far.x - a[0]) * ex + (far.y - a[1]) * ez
    return far.x, far.y, nx, nz, max(0.0, min(along, length - along))


def aerial_clearance(
    ac: dict,
    points: list[dict],
    hm: Heightmap,
    water_level: float,
    tree: shapely.STRtree,
    tops: np.ndarray,
    skip: set[int],
    gauge: float,
    catenary: float,
) -> int:
    """Sube las torres libres hasta que el cable libra el suelo, los edificios y el río en todos
    los vanos (entre dos puntos que no sean el centro de una estación), con la catenaria como
    parábola: flecha = L² / (8·`catenary`). Cada vuelta corrige el punto que más falta en cada
    vano repartiendo la subida entre sus dos extremos (lo mínimo que lo arregla); subir una torre
    nunca empeora otro vano, así que termina. Cerca de una estación (`stationApproach` m de su
    boca) no se mira: ahí el cable baja a la estación a propósito. Devuelve las vueltas."""
    cc = ac["clearance"]
    pc = ac["pylon"]
    half = gauge / 2
    spans = [
        (a, a + 1)
        for a in range(len(points) - 1)
        if points[a]["kind"] != AERIAL_STATION and points[a + 1]["kind"] != AERIAL_STATION
    ]
    # Muestras de cada vano (fijas): posición, qué pide librar cada una.
    samples = []
    for a, b in spans:
        pa, pb = points[a], points[b]
        dx, dz = pb["x"] - pa["x"], pb["z"] - pa["z"]
        length = math.hypot(dx, dz)
        n = max(2, math.ceil(length / cc["step"]))
        t = np.arange(1, n) / n
        nx, nz = -dz / length, dx / length
        need = np.full(len(t), -np.inf)
        for side in (-half, 0.0, half):
            px = pa["x"] + dx * t + nx * side
            pz = pa["z"] + dz * t + nz * side
            ground = hm.sample(px, pz)
            need = np.maximum(need, ground + cc["ground"])
            need = np.where(ground < water_level, np.maximum(need, water_level + cc["water"]), need)
            hit_point, hit_poly = tree.query(shapely.points(px, pz), predicate="within")
            keep = ~np.isin(hit_poly, list(skip))
            roof = np.full(len(t), -np.inf)
            np.maximum.at(roof, hit_point[keep], tops[hit_poly[keep]])
            need = np.maximum(need, roof + cc["building"])
        # Junto a una boca de estación el cable baja a propósito.
        near = np.zeros(len(t), dtype=bool)
        if pa["kind"] == AERIAL_PORTAL:
            near |= t * length < cc["stationApproach"]
        if pb["kind"] == AERIAL_PORTAL:
            near |= (1 - t) * length < cc["stationApproach"]
        need[near] = -np.inf
        samples.append((t, need, length * length / (8 * catenary)))

    for rounds in range(1, cc["iterations"] + 1):
        moved = False
        for (a, b), (t, need, sag) in zip(spans, samples, strict=True):
            pa, pb = points[a], points[b]
            y = pa["cable"] + (pb["cable"] - pa["cable"]) * t - 4 * sag * t * (1 - t)
            deficit = need - y
            worst = int(np.argmax(deficit))
            d = float(deficit[worst])
            if d <= cc["tolerance"]:
                continue
            tw = float(t[worst])
            wa = (1 - tw) if pa["free"] else 0.0
            wb = tw if pb["free"] else 0.0
            norm = wa * wa + wb * wb
            if norm <= 1e-9:
                continue
            for p, w in ((pa, wa), (pb, wb)):
                if w > 0:
                    limit = p["base"] + pc["maxHeight"] - pc["cableBelowTop"]
                    raised = min(p["cable"] + d * w / norm, limit)
                    if raised > p["cable"] + 1e-6:
                        p["cable"] = raised
                        moved = True
        if not moved:
            return rounds
    return cc["iterations"]


def aerial_minutes(value: str | None) -> float | None:
    """`aerialway:duration` de OSM en minutos: "17", "17.5", "mm:ss" o "hh:mm:ss"."""
    try:
        parts = [float(v.replace(",", ".")) for v in (value or "").strip().split(":")]
    except ValueError:
        return None
    if len(parts) == 1:
        return parts[0]
    if len(parts) == 2:
        return parts[0] + parts[1] / 60
    return parts[0] * 60 + parts[1] + parts[2] / 60 if len(parts) == 3 else None


@dataclass
class Site:
    """Lo que rodea a una línea: el suelo, el río, los edificios de los datos y las estaciones de OSM."""

    hm: Heightmap
    water_level: float
    areas: list
    named: list[tuple[str, shapely.Point]]
    polys: np.ndarray
    tops: np.ndarray
    tree: shapely.STRtree


def tower_point(s: dict, ground: float, water_level: float, pc: dict) -> dict:
    """Una torre con su alto: el de config, el del tag o el de siempre (`free`: el cable la puede subir)."""
    base = max(ground, water_level)
    given = pc["heights"].get(str(s["id"])) or parse_width(s["tags"].get("height"))
    h = float(given) if given else float(pc["waterHeight"] if ground < water_level else pc["height"])
    h = min(max(h, float(pc["minHeight"])), float(pc["maxHeight"]))
    return {
        "kind": AERIAL_TOWER,
        "x": s["x"],
        "z": s["z"],
        "ground": ground,
        "base": base,
        "cable": base + h - float(pc["cableBelowTop"]),
        "free": not given,
    }


def station_house(site: Site, footprint: shapely.Geometry, match: float) -> tuple[shapely.Geometry | None, float | None, set[int]]:
    """El edificio de una estación en los datos (el que más calza con la huella de OSM, o el que tiene al nodo
    adentro), su techo, y qué edificios no estorban al cable. El contorno pone la fachada de las bocas."""
    skip: set[int] = set()
    building, top = None, None
    cand = site.tree.query(footprint, predicate="intersects")
    if len(cand):
        if footprint.geom_type == "Point":
            best = int(cand[np.argmax(site.tops[cand])])
        else:
            share = shapely.area(shapely.intersection(site.polys[cand], footprint)) / footprint.area
            best = int(cand[np.argmax(share)])
            best = best if share.max() >= match else -1
        if best >= 0:
            parts = polygon_parts(np.asarray([site.polys[best]], dtype=object))
            building = shapely.MultiPolygon(list(parts)) if len(parts) > 1 else parts[0]
            top = float(site.tops[best])
            skip.update(int(c) for c in site.tree.query(building, predicate="intersects"))
        elif footprint.geom_type != "Point":
            # El edificio llegó partido en piezas (escalonado en la ladera, como la técnica
            # en el Cerro del Carmen): si entre todas cubren la huella de OSM, esa huella es
            # la fachada y el techo, el de las piezas que quedan sobre todo adentro.
            inter = shapely.area(shapely.intersection(site.polys[cand], footprint))
            inside = cand[inter >= match * shapely.area(site.polys[cand])]
            if len(inside) and inter.sum() / footprint.area >= match:
                parts = polygon_parts(np.asarray([footprint], dtype=object))
                building = shapely.MultiPolygon(list(parts)) if len(parts) > 1 else parts[0]
                top = float(site.tops[inside].max())
                skip.update(int(c) for c in cand)
    return building, top, skip


def add_station(site: Site, ac: dict, supports: list[dict], k: int, points: list[dict], stations: list[dict]) -> set[int]:
    """Suma a la línea la estación `k` de sus apoyos: en `stations`, su nombre, su tipo y su techo; en `points`, sus
    bocas y su centro. Devuelve los edificios que no estorban al cable, que son los suyos."""
    sc, s = ac["station"], supports[k]
    d, nd = int(ac["decimals"]), int(ac["normalDecimals"])
    ground = float(site.hm.sample(s["x"], s["z"])[0])
    footprint = site.areas[s["area"]][1] if s["area"] is not None else shapely.Point(s["x"], s["z"])
    building, top, skip = station_house(site, footprint, sc["buildingMatch"])
    cable = ground + float(sc["cableHeight"])
    if top is not None:
        cable = min(cable, top - float(sc["headroom"]))
    cable = max(cable, ground + float(sc["minCableHeight"]))
    name = aerial_station_name(s, site.areas, site.named, float(sc["areaSnap"]))
    terminal = k == 0 or k == len(supports) - 1
    access = s["tags"].get("aerialway:access")
    kind_name = "terminal" if terminal else ("technical" if access == "no" or not name else "stop")
    index = len(stations)
    station = {
        "name": name,
        "type": AERIAL_STATION_TYPES.index(kind_name),
        "point": 0,
        "top": round(top, d) if top is not None else None,
        "portals": [],
    }
    stations.append(station)
    common = {"ground": ground, "base": ground, "cable": cable, "free": False, "station": index}
    # Boca hacia el apoyo anterior, centro (donde dan la vuelta en una terminal) y boca
    # hacia el siguiente.
    before = [supports[k - 1]] if k > 0 else []
    after = [supports[k + 1]] if k < len(supports) - 1 else []
    for nb in [*before, None, *after]:
        if nb is None:
            station["point"] = len(points)
            points.append({"kind": AERIAL_STATION, "x": s["x"], "z": s["z"], **common})
            continue
        portal = aerial_portal((s["x"], s["z"]), (nb["x"], nb["z"]), building) if building else None
        if portal is None:
            # Estación abierta (o la línea no cruza su fachada): boca sin fachada.
            dx, dz = nb["x"] - s["x"], nb["z"] - s["z"]
            span = math.hypot(dx, dz)
            reach = min(float(sc["openHalfLength"]), float(sc["openMaxShare"]) * span) / span
            portal = (s["x"] + dx * reach, s["z"] + dz * reach, 0.0, 0.0, 0.0)
        px, pz, nx, nz, room = portal
        station["portals"].append([len(points), round(nx, nd), round(nz, nd), round(room, d)])
        points.append({"kind": AERIAL_PORTAL, "x": px, "z": pz, **common})
    return skip


def aerial_rows(points: list[dict], stations: list[dict], below: float, d: int) -> tuple[list[list], list[float]]:
    """Los puntos de una línea como se guardan, y el alto de cada torre. `below`: cuánto cuelga el cable de la punta."""
    rows = []
    towers = []
    for p in points:
        top = p["cable"] + below if p["kind"] == AERIAL_TOWER else p["cable"]
        if p["kind"] != AERIAL_TOWER and stations[p["station"]]["top"] is not None:
            top = stations[p["station"]]["top"]
        rows.append([p["kind"], *(round(float(v), d) for v in (p["x"], p["z"], p["ground"], p["cable"], top))])
        if p["kind"] == AERIAL_TOWER:
            towers.append(top - p["base"])
    return rows, towers


def step_aerial(ctx: Ctx) -> None:
    """Teleféricos de OSM (la Aerovía Guayaquil–Durán): la línea con sus torres y estaciones.

    - Torres (`aerialway=pylon`): la altura del tag `height` o, si no hay, la de las fuentes
      (`pylon.height` en tierra, `pylon.waterHeight` en el río, o `pylon.heights` por id de
      OSM), subida lo justo para que el cable (catenaria) libre suelo, edificios y el gálibo del
      río (ver aerial_clearance).
    - Estaciones (nodos o áreas `aerialway=station`): terminal en las puntas; parada si tiene
      nombre; técnica (la de ángulo, sin pasajeros) si no. El cable entra a `station.cableHeight`
      sobre el suelo, bajo el techo de su edificio (el de los datos que calza con la huella de OSM)
      y por una boca en su fachada, donde la línea cruza el contorno; sin edificio, la estación
      queda abierta (bocas sin fachada a `station.openHalfLength` m del centro).
    """
    ac = ctx.cfg["aerialways"]
    sc = ac["station"]
    pc = ac["pylon"]
    fr = ctx.frame
    elements = overpass_fetch(ctx, ac["select"], "aerial", "teleféricos")["elements"]
    lines = aerial_chains(elements, ac["kinds"])
    if not lines:
        log("Sin teleféricos en el bbox")
        ctx.save_part("aerial", {})
        return
    hm = load_heightmap(ctx, "solid")
    water_level = float(ctx.terrain_part()["waterLevel"])
    tagged = {el["id"]: el.get("tags", {}) for el in elements if el["type"] == "node"}
    areas = osm_area_geometries(
        fr, [el for el in elements if el["type"] != "node" and el.get("tags", {}).get("aerialway") == "station"]
    )
    named = []
    for el in elements:
        tags = el.get("tags", {})
        if el["type"] == "node" and tags.get("aerialway") == "station" and tags.get("name"):
            nx, nz = fr.lonlat_to_local(el["lon"], el["lat"])
            named.append((tags["name"], shapely.Point(float(nx), float(nz))))

    out = []
    for line in lines:
        kind = ac["kinds"][line["kind"]]
        gauge, catenary = float(kind["gauge"]), float(kind["catenary"])
        lon = np.array([p[0] for p in line["lonlat"]])
        lat = np.array([p[1] for p in line["lonlat"]])
        x, z = fr.lonlat_to_local(lon, lat)
        supports = aerial_supports(line["ids"], x, z, tagged, areas, float(sc["areaSnap"]))
        if len(supports) < 2:
            continue
        margin = float(ac["buildingMargin"])
        bounds = (
            min(s["x"] for s in supports) - margin,
            min(s["z"] for s in supports) - margin,
            max(s["x"] for s in supports) + margin,
            max(s["z"] for s in supports) + margin,
        )
        polys, tops = aerial_building_tops(ctx, bounds)
        site = Site(hm, water_level, areas, named, polys, tops, shapely.STRtree(polys))

        points: list[dict] = []
        stations: list[dict] = []
        skip: set[int] = set()
        for k, s in enumerate(supports):
            if s["kind"] == "tower":
                points.append(tower_point(s, float(hm.sample(s["x"], s["z"])[0]), water_level, pc))
            else:
                skip |= add_station(site, ac, supports, k, points, stations)
        rounds = aerial_clearance(ac, points, hm, water_level, site.tree, tops, skip, gauge, catenary)
        capped = sum(
            1
            for p in points
            if p["kind"] == AERIAL_TOWER and p["cable"] + pc["cableBelowTop"] - p["base"] >= pc["maxHeight"] - 1e-3
        )
        if capped:
            log(f"Aviso: {capped} torres llegaron a pylon.maxHeight ({pc['maxHeight']} m) sin librar todo")

        rows, towers = aerial_rows(points, stations, float(pc["cableBelowTop"]), int(ac["decimals"]))
        length = float(np.hypot(np.diff([s["x"] for s in supports]), np.diff([s["z"] for s in supports])).sum())
        tags = line["tags"]
        occupancy = parse_lanes(tags.get("aerialway:occupancy"))
        duration = aerial_minutes(tags.get("aerialway:duration"))
        out.append(
            {
                "name": tags.get("name"),
                "kind": line["kind"],
                "gauge": gauge,
                "catenary": catenary,
                "occupancy": occupancy,
                "duration": duration,
                "points": rows,
                "stations": stations,
            }
        )
        names = ", ".join(f"{s['name'] or '(técnica)'} [{AERIAL_STATION_TYPES[s['type']]}]" for s in stations)
        log(
            f"Teleférico '{tags.get('name')}': {length:.0f} m, {len(towers)} torres de "
            f"{min(towers, default=0):.0f} a {max(towers, default=0):.0f} m (gálibo resuelto en {rounds} vueltas) · "
            f"estaciones: {names}"
        )
    ctx.save_part("aerial", {"aerialways": {"lines": out}} if out else {})
