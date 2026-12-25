"""Interruptor de los pasos a desnivel (`bridges.overpass.switch` en config/region.json).

`overpasses.py` ajusta la ciudad entera; aquí se parte lo que cambió en zonas que no se tocan y se deja pasar solo lo
prendido. Lo apagado sale del mundo tal cual lo dejó el paso `bridges`: mismo dibujo, choque, tráfico y alturas.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from functools import partial

import numpy as np
import shapely
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import connected_components

from overpasses import Fit, Join, Move, arc_of, clear_posts, move_lamps, parkable, points_of, runs_of, widen


def write_record(rec: dict) -> dict:
    p = np.round(rec["xyz"], 2)
    # `fitted`: las reglas nuevas del choque y del dibujo valen solo para él (src/world/bridges.ts).
    item = {**rec["head"], "pts": p.ravel().tolist(), "part": rec["part"].tolist(), "fitted": 1}
    if rec["open"].any():
        item["open"] = rec["open"].tolist()
    if rec.get("under"):
        item["under"] = rec["under"]
    return item


@dataclass
class Zone:
    """Un puente con todo lo que se mueve con él: tableros, rampas, calles corridas, cortes y pasos peatonales."""

    shape: object
    records: list[int]
    moves: list[int]
    nodes: list[int]
    cuts: list[int]
    name: str = ""
    on: bool = False


def as_before(rec: dict, was: dict) -> bool:
    """El tablero quedó igual (2 cm) a como lo dejó el paso `bridges`."""
    if rec["open"].any():
        return False
    p, q = rec["xyz"], points_of(was)
    a, b = shapely.LineString(p[:, :2]), shapely.LineString(q[:, :2])
    if abs(a.length - b.length) > 0.5 or a.hausdorff_distance(b) > 0.1:
        return False
    at = np.linspace(0, 1, max(2, int(a.length)))
    y, z = (np.interp(at * arc_of(v)[-1], arc_of(v), v[:, 2]) for v in (p, q))
    return bool(np.abs(y - z).max() < 0.02)


def zones_of(fit: Fit, gap: float) -> list[Zone]:
    """Parte lo que cambió en zonas que no se tocan (a menos de `gap` m): cada una se prende o se
    apaga sin tocar a las demás."""
    items: list[tuple[str, int, object]] = []
    for r, rec in enumerate(fit.records):
        was = fit.bridges[rec["base"]] if rec["base"] is not None else None
        if rec["head"]["kind"] == "quay" or (was is not None and as_before(rec, was)):
            continue
        wide = rec["head"]["width"] / 2 + rec["head"]["margin"]
        lines = [rec["xyz"][:, :2], *([points_of(was)[:, :2]] if was is not None else [])]
        items.append(("records", r, shapely.union_all([shapely.LineString(v).buffer(wide) for v in lines])))
    pieces = {p.ref: p for p in fit.net.pieces if p.kind == "street"}
    for k, m in enumerate(fit.moves):
        wide = 0.5 if m.walk else float(fit.net.half[pieces[m.edge].first])
        # Solo el pedazo que de verdad se corre.
        for a, b in runs_of(widen(np.hypot(*m.shift.T) > 0.05, 1)):
            if b - a > 1:
                items.append(("moves", k, shapely.union_all([shapely.LineString(v[a:b]).buffer(wide) for v in (m.axis, m.axis + m.shift)])))
    for e, (a, b) in fit.cuts.items():
        p = pieces[e]
        xy = fit.net.xy[p.first : p.first + p.count]
        whole = b <= a
        for lost in (p.s <= a, p.s >= b) if not whole else (p.s >= 0,):
            if lost.sum() > 1:
                items.append(("cuts", e, shapely.LineString(xy[lost]).buffer(float(fit.net.half[p.first]))))
    at_node = {n: fit.net.xy[q[0]] for n, q in zip(fit.net.node_ids, fit.net.nodes, strict=True) if isinstance(n, int)}
    for name, node in ((n[1] if isinstance(n, tuple) and n[0] == "over" else n, fit.net.xy[q[0]]) for n, q in zip(fit.net.node_ids, fit.net.nodes, strict=True)):
        if name in fit.split:
            at_node[name] = node
    items += [("nodes", n, shapely.Point(at_node[n]).buffer(1)) for n in fit.split]

    shapes = np.asarray([shape for _, _, shape in items], dtype=object)
    tree = shapely.STRtree(shapes)
    a, b = tree.query(shapes, predicate="dwithin", distance=gap)
    # Lo que es del mismo tramo va junto aunque no se toque.
    seen: dict[tuple[str, int], int] = {}
    same = [(seen.setdefault(("edge" if kind in ("moves", "cuts") else kind, fit.moves[k].edge if kind == "moves" and not fit.moves[k].walk else k if kind != "moves" else -1 - k), i), i) for i, (kind, k, _) in enumerate(items)]
    # Y un nodo, con los tableros y tramos que pasan por arriba.
    deck = {rec["source"]: i for i, (kind, k, _) in enumerate(items) if kind == "records" and (rec := fit.records[k])["source"] is not None}
    same += [(i, deck[-1 - over]) for i, (kind, k, _) in enumerate(items) if kind == "nodes" for over in fit.split[k] if over < 0 and -1 - over in deck]
    a, b = np.concatenate([a, [p for p, _ in same]]), np.concatenate([b, [q for _, q in same]])
    count, label = connected_components(csr_matrix((np.ones(len(a)), (a, b)), shape=(len(items), len(items))), directed=False)
    out = []
    for g in range(count):
        mine = np.flatnonzero(label == g)
        part = {kind: sorted({items[i][1] for i in mine if items[i][0] == kind}) for kind in ("records", "moves", "nodes", "cuts")}
        out.append(Zone(shapely.union_all(shapes[mine]), part["records"], part["moves"], part["nodes"], part["cuts"]))
    return sorted(out, key=lambda z: -z.shape.area)


def describe(zone: Zone, fit: Fit) -> dict:
    """Una zona, para los guiones que la recorren: nombre, estado, punto dentro de su tablero más largo y qué trae."""
    decks = [fit.records[r] for r in zone.records if fit.records[r]["source"] is not None]
    main = max(decks or [fit.records[r] for r in zone.records], key=lambda rec: arc_of(rec["xyz"])[-1], default=None)
    at = main["xyz"][len(main["xyz"]) // 2, :2].tolist() if main else shapely.get_coordinates(zone.shape.representative_point())[0].tolist()
    count = {"records": len(zone.records), "decks": len(decks), "moves": len(zone.moves), "nodes": len(zone.nodes), "cuts": len(zone.cuts)}
    return {
        "name": zone.name,
        "on": zone.on,
        "at": [round(v, 2) for v in at],
        "streets": sorted({rec["head"]["name"] for rec in decks if rec["head"]["name"]}),
        "box": [round(v, 1) for v in zone.shape.bounds],
        "count": count,
        "base": sorted(fit.order[fit.records[r]["base"]] for r in zone.records if fit.records[r]["base"] is not None),
        "edges": sorted({*(fit.moves[k].edge for k in zone.moves if not fit.moves[k].walk), *zone.cuts}),
        "shape": shapely.to_wkt(zone.shape.simplify(0.2), rounding_precision=1),
    }


def choose(zones: list[Zone], sw: dict, skip: Callable) -> list[Zone]:
    """El interruptor (`bridges.overpass.switch`): prende las zonas que están en `on` (`at`: un punto de cada una; las
    dos calzadas de un puente suelen ser dos). Todo lo que no está ahí se queda como lo dejó el paso `bridges`.
    `skip`: a quién se le avisa de un punto que ya no tiene puente, o lo comparte con uno apagado."""
    for on in (False, True):
        for item in sw["on" if on else "off"]:
            for at in item["at"]:
                here = shapely.Point(at)
                zone = min(zones, key=lambda z: z.shape.distance(here), default=None)
                if zone is None or zone.shape.distance(here) > sw["reach"]:
                    skip("bridges.overpass.switch", at, "ningún puente ajustado", item)
                    continue
                if on and zone.name and not zone.on:
                    skip("bridges.overpass.switch", at, f"ahora es el mismo puente que «{zone.name}», que va apagado", item)
                    continue
                if item["name"] not in zone.name:
                    zone.name = f"{zone.name}, {item['name']}" if zone.name else item["name"]
                zone.on = on
    return zones


def set_edges(bridges: list[dict], rules: list[dict]) -> int:
    """El borde de cada lado de un tablero prendido, donde la foto no tiene el muro de siempre (`edges`: [izquierda,
    derecha] según el sentido del eje). Cada punto de `at` va sobre el eje de su tablero; si está apagado, no hace nada."""
    lit = [b for b in bridges if b.get("fitted") and b["kind"] == "road"]
    lines = np.asarray([shapely.LineString(points_of(b)[:, :2]) for b in lit], dtype=object)
    done = 0
    for rule in rules if lit else []:
        for at in rule["at"]:
            far = shapely.distance(lines, shapely.Point(at))
            k = int(far.argmin())
            if far[k] < 1:
                lit[k]["edges"] = list(rule["edges"])
                done += 1
    return done


def outside_lanes(lamps: list[list], bridges: list[dict]) -> list[list]:
    """Sobran los postes que quedan dentro de la calzada de otro tablero a su misma altura: donde una rampa entra al
    puente, el borde de uno cae en medio del carril del otro."""
    road = [(b["width"] / 2 - 0.2, points_of(b)) for b in bridges if b["kind"] == "road"]
    lines = np.asarray([shapely.LineString(p[:, :2]) for _, p in road], dtype=object)
    feet = shapely.points([lamp[0] for lamp in lamps], [lamp[1] for lamp in lamps])
    drop = set()
    for k, j in shapely.STRtree(lines).query(feet, predicate="dwithin", distance=max((half for half, _ in road), default=0)).T.tolist():
        half, p = road[j]
        if shapely.distance(lines[j], feet[k]) < half and abs(np.interp(lines[j].project(feet[k]), arc_of(p), p[:, 2]) - lamps[k][2]) < 1:
            drop.add(k)
    return [lamp for k, lamp in enumerate(lamps) if k not in drop]


def apply(data: dict, fit: Fit, bc: dict, ground_flag: int, free: Callable, log: Callable, skip: Callable) -> tuple[dict, list[Move], dict[int, set], dict[int, tuple[float, float]], list[Join], Callable, Callable, list[Zone]]:
    """Lo que entra al mundo según el interruptor: tableros, postes y palmeras de `bridges.json`; ejes de calle o de paso
    que se corren; nodos que se separan; cortes; salidas nuevas; a dónde va cada poste de la calle que estorba
    (`clear_posts`), y qué auto estacionado sigue cabiendo (`parkable`). Lo apagado sale tal cual de `data`, en su
    mismo puesto; solo se le agregan las calzadas de abajo (`under`), para que sus columnas no caigan en un carril."""
    oc = bc["overpass"]
    zones = choose(zones_of(fit, float(oc["switch"]["gap"])), oc["switch"], skip)
    on = [z for z in zones if z.on]
    live = {r for z in on for r in z.records}
    off = [z.shape for z in zones if not z.on]
    lit = [z.shape for z in on]
    for r, rec in enumerate(fit.records):
        # Un muelle abre su baranda solo si todo lo que lo toca está prendido.
        if rec["head"]["kind"] == "quay" and rec["open"].any():
            near = shapely.LineString(rec["xyz"][:, :2]).buffer(rec["head"]["width"] / 2 + 1)
            if any(near.intersects(s) for s in lit) and not any(near.intersects(s) for s in off):
                live.add(r)
    changed = [rec for r, rec in enumerate(fit.records) if r in live]
    bridges = list(data["bridges"])
    for rec in changed:
        if rec["base"] is not None:
            bridges[fit.order[rec["base"]]] = write_record(rec)
    for r, rec in enumerate(fit.records):
        if r not in live and rec["base"] is not None and rec["under"]:
            k = fit.order[rec["base"]]
            bridges[k] = {**bridges[k], "under": rec["under"]}
    bridges += [write_record(rec) for rec in changed if rec["base"] is None]
    edged = set_edges(bridges, oc["switch"]["edges"])
    lamps = outside_lanes(move_lamps(data["lamps"], fit.bridges, changed, ground_flag), bridges)
    moves = [fit.moves[k] for k in sorted(k for z in on for k in z.moves)]
    split = {n: fit.split[n] for z in on for n in z.nodes}
    cuts = {e: fit.cuts[e] for z in on for e in z.cuts}
    joins = [j for j in fit.joins if j.edge in cuts]
    log(f"Interruptor: {len(on)} de {len(zones)} puentes prendidos ({', '.join(sorted({z.name for z in on})) or 'ninguno'}) · {len(changed)} tableros y rampas cambian · {edged} con borde propio")
    posts = partial(clear_posts, records=fit.records, changed=changed, net=fit.net, free=free, reach=float(oc["postReach"]), around=float(oc["postNear"]))
    cars = partial(parkable, changed=changed, **oc["parked"])
    return {**data, "bridges": bridges, "lamps": lamps}, moves, split, cuts, joins, posts, cars, zones
