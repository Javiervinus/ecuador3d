"""Cómo se juntan los pasos a desnivel con sus calles: el paso `overpasses` (la cuenta está en overpasses.py)."""

from __future__ import annotations

import hashlib
import json
import math
import pickle
from collections import defaultdict
from collections.abc import Callable
from functools import lru_cache
from pathlib import Path

import numpy as np
import shapely
from shapely.ops import substring

import overpass_switch
import overpasses
from world.base import Ctx, Heightmap, load_heightmap, local_polygons_from_rings, log, write_file
from world.bridges import BRIDGES_BASE
from world.lamps import LAMP_DTYPE, LAMP_GROUND
from world.networks import TRAFFIC_BRIDGE, read_network, save_network, shift_network
from world.roads import PARKING_DTYPE
from world.walks import WALK_BRIDGE, WALK_STEPS


def drawn_exit(paths: list[Path], tail: shapely.LineString, at: np.ndarray, dec: int) -> None:
    """La calle dibujada que seguía por `tail` (de donde se aparta hasta el final) va derecho a `at`."""
    turn = np.asarray(tail.coords[0])
    for path in paths:
        content = json.loads(path.read_text())
        rows, touched = [], False
        for r in content["r"]:
            p, s = np.reshape(r[8], (-1, 2)), np.asarray(r[9])
            here = shapely.points(p)
            gone = (shapely.distance(tail, here) < 0.8) & (shapely.line_locate_point(tail, here) > 0.5)
            first, last = bool(gone[0]), bool(gone[-1])
            along = shapely.LineString(p)
            if first == last or shapely.length(shapely.intersection(along, tail.buffer(0.8))) < 0.5 * min(tail.length, along.length):
                # Un pedazo que es todo de la cola no se dibuja más.
                touched |= bool(gone.all())
                rows += [] if gone.all() else [r]
                continue
            cut = float(np.interp(along.project(shapely.Point(turn)), overpasses.arc_of(p), s))
            far = math.dist(turn, at)
            stay = ~gone & ((s < cut - 0.5) if last else (s > cut + 0.5))
            new = [turn, at], [cut, cut + far if last else cut - far]
            p, s = (np.vstack([p[stay], new[0]]), np.r_[s[stay], new[1]]) if last else (np.vstack([new[0][::-1], p[stay]]), np.r_[new[1][::-1], s[stay]])
            r[8], r[9] = np.round(p, dec).ravel().tolist(), np.round(s, dec).tolist()
            rows.append(r)
            touched = True
        if touched:
            write_file(path, json.dumps({**content, "r": rows}, separators=(",", ":")))


def shift_beside(xz: np.ndarray, moves: list[overpasses.Move], reach: float) -> np.ndarray:
    """Cuánto se corre lo que está al borde de una calle movida (postes, carros parqueados)."""
    out = np.zeros_like(xz)
    for m in moves:
        near = np.flatnonzero((xz >= m.axis.min(axis=0) - reach).all(axis=1) & (xz <= m.axis.max(axis=0) + reach).all(axis=1))
        if not len(near):
            continue
        axis = shapely.LineString(m.axis)
        here = shapely.points(xz[near])
        ok = shapely.distance(axis, here) < reach
        at = shapely.line_locate_point(axis, here[ok])
        arc = overpasses.arc_of(m.axis)
        out[near[ok]] = np.column_stack([np.interp(at, arc, m.shift[:, j]) for j in (0, 1)])
    return out


def slide_streets(ctx: Ctx, manifest: dict, data: dict, slides: list[dict]) -> dict:
    """Corre un cruce entero que OSM dibuja a un lado de donde está en la foto (config bridges.overpass.slides): todo lo
    que va por sus calles se corre `by` metros [x, z] dentro de `box` [xmin, zmin, xmax, zmax] y cada vez menos en los
    `fade` metros de cada lado, así ninguna calle se parte. Los edificios no: esos sí están en su sitio. Escribe las
    calles, el tráfico, la red peatonal, los postes y los autos estacionados; devuelve los puentes (`data`) corridos."""
    boxes = [(np.asarray(s["box"], float), np.asarray(s["fade"], float), np.asarray(s["by"], float)) for s in slides]

    def slid(xz: np.ndarray) -> np.ndarray:
        out = xz.astype(float)
        for box, fade, by in boxes:
            gap = np.maximum(np.concatenate([box[:2] - xz, xz - box[2:]], axis=1), 0) / fade
            out += np.clip(1 - gap, 0, 1).prod(axis=1)[:, None] * by
        return out

    dec = int(ctx.cfg["roads"].get("decimals", 1))
    count = 0
    for path in sorted((ctx.out / "roads").glob("*.json")):
        content = json.loads(path.read_text())
        touched = False
        for r in content["r"]:
            was = np.reshape(r[8], (-1, 2)).astype(float)
            now = slid(was)
            if (now != was).any():
                r[8] = np.round(now, dec).ravel().tolist()
                touched = True
                count += 1
        if touched:
            write_file(path, json.dumps(content, separators=(",", ":")))
    for name in ("traffic", "walks"):
        _, _, starts, points, _ = read_network(ctx, manifest[name])
        save_network(ctx, manifest[name], np.split(slid(points), starts[1:-1]))
    lamps = np.frombuffer((ctx.out / "lamps.bin").read_bytes(), LAMP_DTYPE).copy()
    unit = float(manifest["lamps"]["unit"])
    feet = slid(np.column_stack([lamps["x"], lamps["z"]]) * unit)
    lamps["x"], lamps["z"] = np.round(feet / unit).astype(np.int16).T
    write_file(ctx.out / "lamps.bin", lamps.tobytes())
    cars = np.frombuffer((ctx.out / "parking.bin").read_bytes(), PARKING_DTYPE).copy()
    full, size = np.iinfo(np.uint16).max, ctx.frame.chunk
    corner = np.zeros((len(cars), 2))
    for i, j, a, c in manifest["parking"]["chunks"]:
        corner[a : a + c] = ctx.frame.chunk_origin(i, j)
    spots = np.column_stack([cars["x"], cars["z"]]) / full * size + corner
    cars["x"], cars["z"] = np.clip(np.round((slid(spots) - corner) / size * full), 0, full).astype(np.uint16).T
    write_file(ctx.out / "parking.bin", cars.tobytes())
    decks = 0
    for b in data["bridges"]:
        was = np.reshape(b["pts"], (-1, 3)).astype(float)
        now = np.round(np.column_stack([slid(was[:, :2]), was[:, 2]]), 2)
        if np.abs(now - was).max() > 0.005:
            b["pts"] = now.ravel().tolist()
            decks += 1
    for name in ("lamps", "palms"):
        for row in data[name]:
            row[0], row[1] = np.round(slid(np.asarray([row[:2]], float))[0], 2).tolist()
    log(f"  {len(slides)} cruces corridos a su sitio: {decks} tableros · {count} trazos de calle")
    return data


def ground_decks(ctx: Ctx, manifest: dict, data: dict, spots: list[dict]) -> dict:
    """Puentes de OSM que en la foto son una calle de barrio a nivel, con sus casas y esquinas (config
    bridges.overpass.ground; `at` [x, z] es un punto de su eje). El tablero se quita, su tráfico va por el suelo y la
    calle se dibuja como la que pasa por `like`. Sin `like`, OSM trae además la calle del suelo: queda esa, con el ancho
    del tablero, y se quita el tráfico repetido. Los postes del tablero bajan a la vereda. Devuelve `data` sin ellos."""
    rc, fr = ctx.cfg["roads"], ctx.frame
    dec, inset = int(rc.get("decimals", 1)), float(rc["lamps"]["curbInset"])
    part = manifest["traffic"]
    first, last, starts, points, rest = read_network(ctx, part)
    lines = np.split(points, starts[1:-1])
    middle = np.asarray([shapely.line_interpolate_point(shapely.LineString(p), 0.5, normalized=True) for p in lines], dtype=object)
    table = np.frombuffer(rest, "u1").reshape(-1, part["edges"]).copy()
    lamps = [np.frombuffer((ctx.out / "lamps.bin").read_bytes(), LAMP_DTYPE)]
    streets: dict[tuple[int, int], dict] = {}

    def around(line: shapely.Geometry, reach: float) -> list[tuple[int, int]]:
        """Los cuadros a menos de `reach` m de una línea, con sus calles ya leídas en `streets`."""
        x0, z0, x1, z1 = line.bounds
        (i0, j0), (i1, j1) = fr.chunk_of(x0 - reach, z0 - reach), fr.chunk_of(x1 + reach, z1 + reach)
        out = [(i, j) for i in range(i0, i1 + 1) for j in range(j0, j1 + 1)]
        for i, j in out:
            if (i, j) not in streets:
                streets[i, j] = json.loads((ctx.out / "roads" / f"{i}_{j}.json").read_text())
        return out

    changed = set()
    for spot in spots:
        near = [k for k, b in enumerate(data["bridges"]) if b["kind"] == "road" and shapely.LineString(overpasses.points_of(b)[:, :2]).distance(shapely.Point(spot["at"])) < 0.5]
        if len(near) != 1:
            ctx.skip("bridges.overpass.ground", spot["at"], f"{len(near)} puentes, no uno", spot)
            continue
        deck = data["bridges"].pop(near[0])
        axis = shapely.LineString(overpasses.points_of(deck)[:, :2])
        mine = (shapely.distance(axis, middle) < 1) & ((table[4] & TRAFFIC_BRIDGE) > 0)
        table[4, mine] &= 0xFF ^ TRAFFIC_BRIDGE
        if "like" not in spot:
            table[:2, mine] = 0
            half = deck["width"] / 2
            for chunk in around(axis, fr.chunk):
                for r in streets[chunk]["r"]:
                    if r[1] < half and shapely.LineString(np.reshape(r[8], (-1, 2))).intersection(axis.buffer(0.5)).length > 10:
                        r[1] = half
                        changed.add(chunk)
        else:
            there = shapely.Point(spot["like"])
            like = min((r for chunk in around(there, 0) for r in streets[chunk]["r"]), key=lambda r: shapely.LineString(np.reshape(r[8], (-1, 2))).distance(there))
            half = like[1]
            # Pasa por los vértices de las calles que cruza: ahí se arman las esquinas.
            joints = {tuple(v) for chunk in around(axis, 0) for r in streets[chunk]["r"] for v in np.reshape(r[8], (-1, 2)).tolist() if axis.distance(shapely.Point(v)) < 0.5}
            plain = [v for v in np.round(axis.simplify(0.15).coords, dec).tolist() if all(math.dist(v, j) > 2 for j in joints)]
            p = np.asarray(sorted([*joints, *plain], key=lambda v: axis.project(shapely.Point(v))))
            s = overpasses.arc_of(p)
            reach = half + max(like[12], like[13]) + max(like[2], like[3]) + float(rc["chunkMargin"])
            per_chunk: dict[tuple[int, int], list[int]] = defaultdict(list)
            for k in range(len(p) - 1):
                for chunk in around(shapely.LineString(p[k : k + 2]), reach):
                    per_chunk[chunk].append(k)
            for chunk, segs in per_chunk.items():
                for run in np.split(np.asarray(segs), np.flatnonzero(np.diff(segs) > 1) + 1):
                    a, b = int(run[0]), int(run[-1]) + 2
                    streets[chunk]["r"].append([*like[:8], p[a:b].ravel().tolist(), np.round(s[a:b], dec).tolist(), [], [], *like[12:]])
                changed.add(chunk)
        own = [k for k, lamp in enumerate(data["lamps"]) if axis.distance(shapely.Point(lamp[:2])) < deck["width"] / 2 + deck["margin"] + 1]
        poles = np.zeros(len(own), dtype=LAMP_DTYPE)
        for pole, k in zip(poles, own, strict=True):
            foot = np.asarray(data["lamps"][k][:2])
            on = np.asarray(axis.interpolate(axis.project(shapely.Point(foot))).coords[0])
            pole["x"], pole["z"] = np.round((on + (foot - on) / np.hypot(*(foot - on)) * (half + inset)) / float(manifest["lamps"]["unit"]))
            pole["h"] = round(data["lamps"][k][3] / float(manifest["lamps"]["heightUnit"]))
            pole["arm"] = round(data["lamps"][k][4] % (2 * math.pi) / (2 * math.pi) * 256) % 256
            pole["flags"], pole["seed"] = data["lamps"][k][5], k % 256
        lamps.append(poles)
        data["lamps"] = [lamp for k, lamp in enumerate(data["lamps"]) if k not in own]
        log(f"  {deck['name'] or 'Un puente'} es una calle a nivel: {axis.length:.0f} m, {int(mine.sum())} tramos de tráfico, {len(own)} postes")
    save_network(ctx, part, lines, np.stack([first, last]), table.tobytes())
    for i, j in changed:
        write_file(ctx.out / "roads" / f"{i}_{j}.json", json.dumps(streets[i, j], separators=(",", ":")))
    write_file(ctx.out / "lamps.bin", np.concatenate(lamps).tobytes())
    manifest["lamps"]["count"] = sum(map(len, lamps))
    ctx.save_part("overpasses", {"traffic": {**part, "fitted": True}, "lamps": manifest["lamps"]})
    return data


def cap_deck_lanes(ctx: Ctx, part: dict, bridges: list[dict]) -> None:
    """Un tramo de tráfico no lleva más carriles que el tablero por el que pasa (OSM a veces dice seis donde el puente
    tiene cinco): los que sobran irían metidos en el muro."""
    raw = bytearray((ctx.out / part["url"]).read_bytes())
    _, _, starts, points, rest = read_network(ctx, part)
    rows = np.frombuffer(rest, "u1").reshape(-1, part["edges"]).copy()
    decks = [b for b in bridges if b["kind"] == "road"]
    axes = np.asarray([shapely.LineString(overpasses.points_of(b)[:, :2]) for b in decks], dtype=object)
    for e in np.flatnonzero(rows[4] & TRAFFIC_BRIDGE):
        way = shapely.LineString(points[starts[e] : starts[e + 1]])
        spots = shapely.line_interpolate_point(way, np.linspace(0.1, 0.9, 9), normalized=True)
        far = shapely.distance(axes[:, None], spots).max(axis=1)
        k = int(far.argmin())
        while far[k] < 1 and decks[k]["lanes"] and int(rows[0, e]) + int(rows[1, e]) > decks[k]["lanes"]:
            rows[int(rows[1, e] > rows[0, e]), e] -= 1
    raw[len(raw) - len(rest) :] = rows.tobytes()
    write_file(ctx.out / part["url"], bytes(raw))


def keep_corner_draw(data: dict, moved: list[tuple[tuple[float, float], tuple[float, float]]], rows: list[list[float]]) -> None:
    """Los pasos cebra de una esquina se sortean con su posición (`paintCorners` en src/world/streetWear.ts): las que
    se corren a su sitio guardan en `m` dónde quedaron y dónde estaban la primera vez (x, z, x, z), y el sorteo no cambia.
    `moved`: vértices del cuadro, de dónde a dónde; `rows`: sus calles antes de correrlas (dos que comparten vértice, esquina)."""
    shared = defaultdict(int)
    for xz in rows:
        for spot in {(xz[k], xz[k + 1]) for k in range(0, len(xz), 2)}:
            shared[spot] += 1
    known = np.reshape(data.get("m", []), (-1, 4)).tolist()
    first = {(x, z): (x0, z0) for x, z, x0, z0 in known}
    for was, now in moved:
        if shared[was] > 1 and was != now:
            first[now] = first.pop(was, was)
    if first:
        data["m"] = [v for (x, z), (x0, z0) in sorted(first.items()) for v in (x, z, x0, z0)]


def move_drawn(paths: list[Path], moves: list[overpasses.Move], index: shapely.STRtree, step: float, dec: int) -> int:
    """Corre las calles dibujadas de los ejes que se mueven. Devuelve cuántos cuadros cambiaron."""
    changed = 0
    for path in paths:
        content = json.loads(path.read_text())
        before, spots = [r[8] for r in content["r"]], []
        for r in content["r"]:
            moved = overpasses.apply_moves(np.reshape(r[8], (-1, 2)), moves, index, step, np.asarray(r[9]))
            if moved is not None:
                was = dict(zip(r[9], zip(r[8][::2], r[8][1::2], strict=True), strict=True))
                r[8], r[9] = np.round(moved[0], dec).ravel().tolist(), np.round(moved[1], dec).tolist()
                spots += [(was[s], spot) for s, *spot in zip(r[9], r[8][::2], r[8][1::2], strict=True) if s in was]
        if spots:
            keep_corner_draw(content, [(a, tuple(b)) for a, b in spots], before)
            changed += write_file(path, json.dumps(content, separators=(",", ":")))
    return changed


def move_posts(ctx: Ctx, manifest: dict, hm: Heightmap, moves: list[overpasses.Move], reach: float, clear_posts: Callable) -> None:
    """Corre los postes con su calle, y saca los que quedarían en una calzada o en un tablero."""
    lamps = np.frombuffer((ctx.out / "lamps.bin").read_bytes(), LAMP_DTYPE).copy()
    unit = float(manifest["lamps"]["unit"])
    was = np.column_stack([lamps["x"], lamps["z"]]) * unit
    feet = was + shift_beside(was, moves, reach)
    spots = clear_posts(feet, hm.sample(*feet.T) + lamps["h"] * float(manifest["lamps"]["heightUnit"]))
    for k, axis in enumerate(("x", "z")):
        lamps[axis] = np.round(spots[:, k] / unit).astype(np.int16)
    write_file(ctx.out / "lamps.bin", lamps.tobytes())
    log(f"  {int((spots != feet).any(axis=1).sum())} postes de la calle salen de una calzada o de un tablero")


def move_cars(ctx: Ctx, manifest: dict, hm: Heightmap, moves: list[overpasses.Move], reach: float, parkable: Callable) -> dict:
    """Corre los autos estacionados con su calle, y quita los que ya no caben. Devuelve la parte del manifest."""
    fr = ctx.frame
    cars = np.frombuffer((ctx.out / "parking.bin").read_bytes(), PARKING_DTYPE).copy()
    full = np.iinfo(np.uint16).max
    corner = np.zeros((len(cars), 2))
    for i, j, a, c in manifest["parking"]["chunks"]:
        corner[a : a + c] = fr.chunk_origin(i, j)
    spots = np.column_stack([cars["x"], cars["z"]]) / full * fr.chunk + corner
    shift = shift_beside(spots, moves, reach)
    for k, axis in enumerate(("x", "z")):
        cars[axis] = np.clip(np.round((spots[:, k] + shift[:, k] - corner[:, k]) / fr.chunk * full), 0, full)
    # El que quedaría metido en una rampa o bajo un tablero donde no cabe, sobra.
    stays = parkable(spots + shift, hm.sample(*(spots + shift).T))
    write_file(ctx.out / "parking.bin", cars[stays].tobytes())
    chunks, first = [], 0
    for i, j, a, c in manifest["parking"]["chunks"]:
        count = int(stays[a : a + c].sum())
        if count:
            chunks.append([i, j, first, count])
        first += count
    log(f"  {int((~stays).sum())} autos estacionados sobran: quedaban metidos en una rampa o bajo un tablero")
    return {**manifest["parking"], "count": first, "chunks": chunks}


def cut_streets(
    ctx: Ctx, part: dict, cuts: dict[int, tuple[float, float]], joins: list[overpasses.Join], edges: list[np.ndarray], paths: list[Path], dec: int
) -> dict:
    """Recorta en la red de tráfico las calles que topan con una rampa, y les da su salida nueva (`joins`). `edges`: los ejes
    ya corridos. Devuelve la parte del manifest."""
    # El recorte va en metros del eje ya corrido. Cada punta cortada queda en un nodo propio: nadie
    # cruza de una a otra a través del muro.
    first, last, starts, points, rest = read_network(ctx, part)
    ends = np.stack([first, last]).astype("<u4")
    lines = np.split(points, starts[1:-1])
    free_node = part["nodes"]
    shut = [e for e, (a, b) in cuts.items() if b <= a]
    for e, (a, b) in sorted(cuts.items()):
        arc = overpasses.arc_of(lines[e])
        whole = b <= a
        for tip, cut in enumerate((a > 0 or whole, b < arc[-1] - 1 or whole)):
            if cut:
                ends[tip, e] = free_node
                free_node += 1
        if not whole:
            at = np.concatenate([[a], arc[(arc > a + 0.5) & (arc < b - 0.5)], [min(b, arc[-1])]])
            lines[e] = np.column_stack([np.interp(at, arc, lines[e][:, j]) for j in (0, 1)])
    raw = (ctx.out / part["url"]).read_bytes()
    # La que se cierra entera se queda sin carriles: nadie entra ni aparece en ella.
    rows = np.frombuffer(raw, "u1", offset=len(raw) - len(rest)).reshape(-1, part["edges"]).copy()
    rows[:2, shut] = 0
    for join in joins:
        # La vía a la que sale se parte ahí: el nodo nuevo es el de las tres.
        axis = shapely.LineString(lines[join.into])
        where = axis.project(shapely.Point(join.at))
        before, after = (shapely.get_coordinates(substring(axis, *part_)) for part_ in ((0, where), (where, axis.length)))
        tail = shapely.LineString(edges[join.edge])
        drawn_exit(paths, substring(tail, join.keep, tail.length), before[-1], dec)
        lines[join.edge] = np.vstack([lines[join.edge], before[-1:]])
        lines[join.into] = before
        lines.append(after)
        ends = np.column_stack([ends, [free_node, ends[1, join.into]]]).astype("<u4")
        ends[1, [join.edge, join.into]] = free_node
        rows = np.column_stack([rows, rows[:, join.into]])
        free_node += 1
    part = {**part, "edges": len(lines), "nodes": free_node}
    return save_network(ctx, part, lines, ends, rows.tobytes())


def drawn_streets(ctx: Ctx, manifest: dict, oc: dict) -> overpasses.Streets:
    """La red de tráfico, con el ancho y el material con que se dibuja cada calle."""
    part = manifest["traffic"]
    first, last, starts, points, rest = read_network(ctx, part)
    n = part["edges"]
    lanes = np.frombuffer(rest, "u1", n).astype(np.int64) + np.frombuffer(rest, "u1", n, n)
    flags = np.frombuffer(rest, "u1", n, 4 * n)
    edges = np.split(points, starts[1:-1])
    drawn = [r for path in sorted((ctx.out / "roads").glob("*.json")) for r in json.loads(path.read_text())["r"]]
    tree = shapely.STRtree([shapely.LineString(np.reshape(r[8], (-1, 2))) for r in drawn])
    middle = np.asarray([shapely.line_interpolate_point(shapely.LineString(p), 0.5, normalized=True) for p in edges], dtype=object)
    at, near = tree.query_nearest(middle, max_distance=1.0, all_matches=False)
    half = lanes * float(part["laneWidth"]) / 2
    look = [{"width": round(2 * w, 2), "lanes": 0, "oneway": True, "surface": "asphalt"} for w in half.tolist()]
    materials = manifest["roads"]["materials"]
    for e, k in zip(at.tolist(), near.tolist(), strict=True):
        r = drawn[k]
        half[e] = max(half[e], r[1])
        look[e] = {"width": round(2 * float(half[e]), 2), "lanes": r[5], "oneway": bool(r[6]), "surface": materials[r[4]]}
    ranks = [
        overpasses.LINK if c.endswith("_link") or c in oc["majorClasses"] else overpasses.LOCAL if c in oc["localClasses"] else overpasses.AVENUE
        for c in part["classes"]
    ]
    rank = np.asarray(ranks)[np.frombuffer(rest, "u1", n, 3 * n)]
    return overpasses.Streets(edges, first, last, (flags & TRAFFIC_BRIDGE) > 0, half, look, rank, np.stack([np.frombuffer(rest, "u1", n, k * n) for k in (0, 1)]))


def step_overpasses(ctx: Ctx) -> None:
    """Junta los puentes con las calles de alrededor (ver pipeline/overpasses.py): alturas de las
    rampas y de las calles que entran a ellas, bordes abiertos y calles de servicio que se corren a un
    lado (en la red de tráfico, la peatonal, las calles dibujadas, sus postes y sus carros
    parqueados). Solo entran los puentes prendidos en `bridges.overpass.switch`; los demás quedan como los
    dejó el paso `bridges`. No descarga nada: parte de `bridges-base.json` y de lo ya hecho. Va una sola vez
    sobre cada red: para repetirlo, antes hay que rehacer `roads`, `traffic` y `walks`."""
    bc = ctx.cfg["bridges"]
    fr = ctx.frame
    manifest = ctx.manifest()
    # Dos veces sobre la misma red correría las calles dos veces.
    if manifest["traffic"].get("fitted"):
        raise SystemExit("Los pasos a desnivel ya están puestos en esta red (o quedaron a medias): corre antes `roads`, `traffic`, `walks`, `lamps` y `parking`")
    base = ctx.out / BRIDGES_BASE
    if not base.exists():
        write_file(base, (ctx.out / "bridges.json").read_bytes())
    data = json.loads(base.read_text())
    if slides := bc["overpass"].get("slides"):
        # Desde aquí hay archivos corridos: si se corta, no se corren dos veces.
        ctx.save_part("overpasses", {"traffic": {**manifest["traffic"], "fitted": True}})
        data = slide_streets(ctx, manifest, data, slides)
    if spots := bc["overpass"].get("ground"):
        data = ground_decks(ctx, manifest, data, spots)

    part, oc = manifest["traffic"], bc["overpass"]
    chunk_paths = sorted((ctx.out / "roads").glob("*.json"))
    streets = drawn_streets(ctx, manifest, oc)
    edges = streets.points

    # Las escaleras del suelo: por ellas bajan los pasos peatonales.
    _, _, cut_at, spots, columns = read_network(ctx, manifest["walks"])
    signs = np.frombuffer(columns, "u1")[-manifest["walks"]["edges"] :]
    stairs = [line for line, sign in zip(np.split(spots, cut_at[1:-1]), signs, strict=True) if sign & WALK_STEPS and not sign & WALK_BRIDGE]

    hm = load_heightmap(ctx)
    water = shapely.STRtree(local_polygons_from_rings(json.loads((ctx.out / "water.json").read_text())["polygons"]))

    def wet(xy: np.ndarray) -> np.ndarray:
        out = np.zeros(len(xy), dtype=bool)
        out[np.unique(water.query(shapely.points(xy), predicate="within")[0])] = True
        return out

    @lru_cache(maxsize=None)
    def houses(i: int, j: int) -> shapely.STRtree:
        path = ctx.out / "buildings" / f"{i}_{j}.json"
        items = json.loads(path.read_text())["b"] if path.exists() else []
        return shapely.STRtree([shapely.Polygon(np.reshape(b[3], (-1, 2))) for b in items])

    def free(x: np.ndarray, z: np.ndarray) -> np.ndarray:
        out = np.ones(len(x), dtype=bool)
        here = shapely.points(x, z)
        for i, j in {fr.chunk_of(u + du, v + dv) for u, v in zip(x, z, strict=True) for du in (-60, 60) for dv in (-60, 60)}:
            out[np.unique(houses(i, j).query(here, predicate="within")[0])] = False
        return out

    # El ajuste tarda minutos y no depende del interruptor: prender o apagar un puente parte del guardado.
    rules = {**bc, "overpass": {**{k: v for k, v in oc.items() if k != "switch"}, "edges": oc["switch"]["edges"]}}
    seen = hashlib.sha256(json.dumps(rules, sort_keys=True).encode())
    for path in (base, ctx.out / part["url"], ctx.out / manifest["walks"]["url"], ctx.out / manifest["heightmap"]["url"], ctx.out / "water.json", Path(overpasses.__file__), *chunk_paths):
        seen.update(path.read_bytes())
    saved = ctx.cache / f"overpasses-{seen.hexdigest()[:16]}.pkl"
    if saved.exists():
        fit = pickle.loads(saved.read_bytes())
    else:
        fit = overpasses.fit_overpasses(data, streets, stairs, hm.sample, wet, free, bc, log)
        write_file(saved, pickle.dumps(fit))
    for item in fit.lost:
        ctx.skip("bridges.overpass.raised", item["line"][0][:2], "ningún tablero pasa por sus puntos", item)
    fitted, moves, split, cuts, joins, clear_posts, parkable, zones = overpass_switch.apply(data, fit, bc, LAMP_GROUND, free, log, ctx.skip)
    # Desde aquí se escribe en varios archivos: si se corta, el siguiente intento no parte de una red a medias.
    ctx.save_part("overpasses", {"traffic": {**part, "fitted": True}})
    write_file(ctx.cache / "overpass-zones.json", json.dumps([overpass_switch.describe(z, fit) for z in zones], ensure_ascii=False, indent=1))
    write_file(ctx.out / "bridges.json", json.dumps(fitted, separators=(",", ":"), ensure_ascii=False))
    parts = {"bridges": {**manifest["bridges"], "count": len(fitted["bridges"]), "lamps": len(fitted["lamps"])}, "lamps": manifest["lamps"]}

    dec = int(ctx.cfg["roads"].get("decimals", 1))
    if split:
        # Las vías que ya no se tocan dejan de compartir el nodo: nadie dobla de una a la otra.
        ends = np.stack([streets.start, streets.end]).astype("<u4")
        for k, (node, over) in enumerate(sorted(split.items())):
            here = np.isin(np.arange(part["edges"]), [e for e in over if e >= 0])
            ends[(ends == node) & (here | streets.bridge & any(e < 0 for e in over))] = part["nodes"] + k
        raw = (ctx.out / part["url"]).read_bytes()
        write_file(ctx.out / part["url"], ends.tobytes() + raw[ends.nbytes :])
        part = {**part, "nodes": part["nodes"] + len(split)}
        parts["traffic"] = part
    if moves:
        index = shapely.STRtree([shapely.LineString(m.axis) for m in moves])
        step = float(bc["overpass"]["step"])
        for m in moves:
            if not m.walk:
                edges[m.edge] = overpasses.lighten(m.axis + m.shift)
        part = parts["traffic"] = save_network(ctx, part, edges)
        walks = manifest["walks"]
        # Banderas: la última columna de walks.bin.
        on_deck = (np.frombuffer(read_network(ctx, walks)[4], "u1")[-walks["edges"] :] & WALK_BRIDGE) > 0
        parts["walks"] = shift_network(ctx, walks, moves, step, on_deck)
        changed = move_drawn(chunk_paths, moves, index, step, dec)
        streets_moved = [m for m in moves if not m.walk]
        reach = float(bc["overpass"]["shift"]["beside"])
        move_posts(ctx, manifest, hm, streets_moved, reach, clear_posts)
        parts["parking"] = move_cars(ctx, manifest, hm, streets_moved, reach, parkable)
        log(f"  {len(moves)} ejes corridos ({sum(m.walk for m in moves)} de pasos peatonales) · {changed} chunks de calles")
    if cuts:
        part = parts["traffic"] = cut_streets(ctx, part, cuts, joins, edges, chunk_paths, dec)
    cap_deck_lanes(ctx, parts.get("traffic", part), fitted["bridges"])
    parts["traffic"] = {**parts.get("traffic", part), "fitted": True}
    ctx.save_part("overpasses", parts)
