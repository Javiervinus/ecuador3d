"""Volver a apoyar un mundo ya hecho en otro suelo: los pasos `settle` y `seat`."""

from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import shapely

from world.aerial import aerial_building_tops, aerial_clearance
from world.base import Ctx, Heightmap, decode_heightmap, load_heightmap, local_polygons_from_rings, log, write_file
from world.bridges import BRIDGES_BASE, quay_tops
from world.ground import leveled_heightmap
from world.lanes import shade_again
from world.sky import chunk_building_tops
from world.skyline import step_skyline


def settle_buildings(ctx: Ctx, new: Heightmap, delta: Heightmap, chunks: list[tuple[int, int]]) -> tuple[dict[Path, str], int]:
    """Edificios de `chunks` sobre el suelo nuevo, con las mismas reglas que el paso `buildings`: la
    base, en lo más bajo de su contorno; el techo sube o baja lo que su punto interior (conserva su
    altura). Las gradas de estadio se corren enteras."""
    sink = float(ctx.cfg["buildings"]["baseSink"])
    files: dict[Path, str] = {}
    moved = 0
    for i, j in chunks:
        path = ctx.out / "buildings" / f"{i}_{j}.json"
        if not path.exists():
            continue
        data = json.loads(path.read_text())
        items = data["b"]
        stands = np.zeros(len(items), dtype=bool)
        stands[data.get("g", [])] = True
        rings = [[np.reshape(r, (-1, 2)) for r in b[3:]] for b in items]
        polys = np.asarray([shapely.Polygon(shell, holes) for shell, *holes in rings], dtype=object)
        reps = shapely.point_on_surface(polys)
        rise = delta.sample(shapely.get_x(reps), shapely.get_y(reps))
        xy, owner = shapely.get_coordinates(shapely.get_exterior_ring(polys), return_index=True)
        touched = np.abs(rise) > 0
        touched[owner[np.abs(delta.sample(xy[:, 0], xy[:, 1])) > 0]] = True
        low = np.full(len(items), np.inf)
        np.minimum.at(low, owner, new.drawn(xy[:, 0], xy[:, 1]))
        for k in np.flatnonzero(touched):
            b = items[k]
            b[0] = round(b[0] + float(rise[k]), 2) if stands[k] else round(float(low[k]) - sink, 2)
            b[1] = round(b[1] + float(rise[k]), 2)
        if touched.any():
            files[path] = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
            moved += int(touched.sum())
    return files, moved


def settle_trees(ctx: Ctx, new: Heightmap, delta: Heightmap, chunks: list[tuple[int, int]]) -> tuple[dict[Path, bytes], int]:
    files: dict[Path, bytes] = {}
    moved = 0
    for i, j in chunks:
        path = ctx.out / "trees" / f"{i}_{j}.bin"
        if not path.exists():
            continue
        rows = np.fromfile(path, dtype="<f4").reshape(-1, 8)
        touched = np.abs(delta.sample(rows[:, 0], rows[:, 2])) > 0
        if touched.any():
            rows[touched, 1] = new.sample(rows[touched, 0], rows[touched, 2])
            files[path] = rows.tobytes()
            moved += int(touched.sum())
    return files, moved


def settle_bridges(ctx: Ctx, new: Heightmap, delta: Heightmap, water_level: float, lakes: list[tuple[float, object]], name: str = "bridges.json") -> tuple[str, int]:
    """Puentes sobre el suelo nuevo, sin volver a pedir OSM. Cada punto del tablero sube o baja lo
    que el suelo debajo: las rampas y estribos siguen en tierra, los pasos elevados conservan su
    gálibo, los puentes que comparten un punto siguen unidos, y sobre el agua (que no se mueve) la
    altura es la misma. Una pasarela sobre el agua baja hacia su orilla nueva con la pendiente de
    su tipo. Los muelles se calculan de nuevo (`quay_tops`). Postes y palmeras van con su tablero.
    `lakes`: hasta dónde llega el agua de cada lago con nivel propio y su contorno: ningún tablero queda debajo."""
    bc = ctx.cfg["bridges"]
    data = json.loads((ctx.out / name).read_text())
    decks = []
    for bridge in data["bridges"]:
        pts = np.array(bridge["pts"], dtype=np.float64).reshape(-1, 3)
        xz, y = pts[:, :2], pts[:, 2]
        rise = delta.sample(xz[:, 0], xz[:, 1])
        dry = np.full(len(y), -np.inf)
        for level, outline in lakes:
            dry[shapely.intersects_xy(outline, xz[:, 0], xz[:, 1])] = level
        if not np.abs(rise).any() and not (y < dry).any():
            continue
        step = np.hypot(*np.diff(xz, axis=0).T)
        half = bridge["width"] / 2 + bridge["margin"]
        if bridge["kind"] == "quay":
            # El borde del agua, medio ancho a la izquierda del eje guardado.
            edge = xz.copy()
            for _ in range(8):
                t = np.gradient(edge, axis=0)
                t /= np.maximum(np.hypot(t[:, 0], t[:, 1]), 1e-9)[:, None]
                right = np.column_stack([-t[:, 1], t[:, 0]])
                edge = (edge + xz - right * half) / 2
            after, _ = quay_tops(ctx, edge, right, new, water_level)
        else:
            after = y + rise
            ground = new.sample(xz[:, 0], xz[:, 1])
            if bridge["kind"] != "road" and (ground < water_level).any():
                climb = np.maximum(np.abs(np.diff(y)), step * float(bc["grade"][bridge["kind"]]))
                cap = np.full(len(y), np.inf)
                cap[0], cap[-1] = after[0], after[-1]
                for k in range(1, len(y)):
                    cap[k] = min(cap[k], cap[k - 1] + climb[k - 1])
                for k in range(len(y) - 2, -1, -1):
                    cap[k] = min(cap[k], cap[k + 1] + climb[k])
                after[1:-1] = np.maximum(np.minimum(after, cap), ground)[1:-1]
            after = np.maximum(after, dry)
            # Un viaducto de `raised` lleva la altura que da la foto: el suelo baja y el piso se queda.
            for item in bc.get("overpass", {}).get("raised", []) if bridge["kind"] == "road" else []:
                line = np.asarray(item["line"], dtype=float)
                spots, axis = shapely.points(line[:, :2]), shapely.LineString(xz)
                if shapely.distance(axis, spots).max() <= 2:
                    at, arc = shapely.line_locate_point(axis, spots), np.concatenate([[0.0], np.cumsum(step)])
                    order, k = np.argsort(at), np.flatnonzero((arc >= at.min()) & (arc <= at.max()))
                    after[k] = np.maximum(after[k], np.interp(arc[k], at[order], line[order, 2]))
        bridge["pts"] = [round(float(v), 2) for trio in zip(xz[:, 0], xz[:, 1], after, strict=True) for v in trio]
        decks.append((shapely.LineString(xz), np.concatenate([[0.0], np.cumsum(step)]), y, after, half))
    lines = np.asarray([d[0] for d in decks], dtype=object)
    for item in (*data["lamps"], *data["palms"]):
        best, shift = math.inf, None
        point = shapely.Point(item[0], item[1])
        for k in np.flatnonzero(shapely.distance(lines, point) <= [d[4] + 0.5 for d in decks]) if len(decks) else ():
            line, arc, y, after, _ = decks[k]
            at = line.project(point)
            gap = abs(float(np.interp(at, arc, y)) - item[2])
            if gap < best:
                best, shift = gap, float(np.interp(at, arc, after - y))
        if shift is not None and best < 0.5:
            item[2] = round(item[2] + shift, 2)
    return json.dumps(data, separators=(",", ":"), ensure_ascii=False), len(decks)


def aerial_heights(ctx: Ctx, line: dict, hm: Heightmap, water_level: float, polys: np.ndarray, tops: np.ndarray, roofs: list) -> np.ndarray:
    """Suelo, cable y punta de cada apoyo de una línea ya guardada sobre `hm`, con las reglas de
    `step_aerial`. `roofs`: el edificio de cada estación (índice en `polys`; None = abierta)."""
    ac = ctx.cfg["aerialways"]
    sc, pc = ac["station"], ac["pylon"]
    tree = shapely.STRtree(polys)
    owner = {p: k for k, s in enumerate(line["stations"]) for p in (s["point"], *(b[0] for b in s["portals"]))}
    skip = {int(c) for r in roofs if r is not None for c in tree.query(polys[r], predicate="intersects")}
    points, tips = [], []
    for k, (kind, x, z, *_) in enumerate(line["points"]):
        at = line["points"][line["stations"][owner[k]]["point"]] if k in owner else line["points"][k]
        ground = float(hm.sample(at[1], at[2])[0])
        base = ground if k in owner else max(ground, water_level)
        if k in owner:
            roof = roofs[owner[k]]
            cable = ground + float(sc["cableHeight"])
            if roof is not None:
                cable = min(cable, float(tops[roof]) - float(sc["headroom"]))
            cable = max(cable, ground + float(sc["minCableHeight"]))
            tips.append(float(tops[roof]) if roof is not None else None)
        else:
            cable = base + float(pc["waterHeight"] if ground < water_level else pc["height"]) - float(pc["cableBelowTop"])
            tips.append(None)
        points.append({"kind": kind, "x": x, "z": z, "ground": ground, "base": base, "cable": cable, "free": k not in owner})
    aerial_clearance(ac, points, hm, water_level, tree, tops, skip, line["gauge"], line["catenary"])
    below = float(pc["cableBelowTop"])
    return np.array(
        [[p["ground"], p["cable"], tip if tip is not None else p["cable"] + (below if p["free"] else 0)] for p, tip in zip(points, tips, strict=True)]
    )


def step_settle(ctx: Ctx) -> None:
    """Pone los niveles de `terrain.levels` en un mundo ya hecho y vuelve a apoyar lo que guarda
    alturas absolutas (edificios, horizonte, árboles, puentes y muelles, teleféricos), sin caché ni
    descargas. Lo demás (calles, veredas, postes, carros, gente, monumentos) lee el suelo al jugar.

    El relieve nuevo sale del de antes de los niveles (`heightmap-base.bin`), así que da lo mismo
    correrlo una vez o varias, y sirve para cambiar los niveles cuando haga falta. El `ao` no se
    toca (guarda cuánto cielo se ve desde el suelo, y suelo y edificios se mueven juntos), salvo donde
    un lago hundido subió más que la hondura del río: ahí el hoyo tapaba cielo."""
    # Las cosas están sobre el suelo firme (`solid`): lo que baja con `river` no las arrastra.
    old = load_heightmap(ctx, "solid")
    water_level = float(ctx.terrain_part()["waterLevel"])
    bed = load_heightmap(ctx, "base").data
    files, part = leveled_heightmap(ctx, bed, water_level)
    drawn_same = files["heightmap.bin"] == (ctx.out / "heightmap.bin").read_bytes()
    after = part["heightmap"]
    firm = decode_heightmap(files["heightmap.bin"], after)
    if "solid" in after:
        r, c, h, w = (after["solid"][k] for k in ("row", "col", "height", "width"))
        firm[r : r + h, c : c + w] = decode_heightmap(files["heightmap-solid.bin"], {**after, **after["solid"]})
    new = Heightmap(firm, old.xmin, old.zmin, old.spacing)
    delta = Heightmap(new.data - old.data, old.xmin, old.zmin, old.spacing)
    rows, cols = np.nonzero(delta.data)
    # Un lago que sube a su nivel no levanta el puente que lo cruza: el tablero ya iba de orilla a orilla.
    sunk = bed < water_level
    ashore = Heightmap(np.where(sunk, 0, delta.data), old.xmin, old.zmin, old.spacing)
    above = float(ctx.cfg["terrain"]["levels"].get("lakes", {}).get("freeboard", 0))
    lakes = [(k["level"] + above, shapely.union_all(local_polygons_from_rings(k["outline"]))) for k in json.loads(files.get("water.json", "{}")).get("lakes", [])]
    before_lakes: dict[Path, str] = {}
    if len(rows):
        fr = ctx.frame
        reach = old.spacing
        (x0, z0), (x1, z1) = [(old.xmin + c * old.spacing, old.zmin + r * old.spacing) for r, c in ((rows.min(), cols.min()), (rows.max(), cols.max()))]
        # Un chunk más por lado: un edificio va en el de su punto interior y puede asomar al vecino.
        i0, j0 = fr.chunk_of(x0 - reach - fr.chunk, z0 - reach - fr.chunk)
        i1, j1 = fr.chunk_of(x1 + reach + fr.chunk, z1 + reach + fr.chunk)
        chunks = [(i, j) for i in range(i0, i1 + 1) for j in range(j0, j1 + 1)]
        houses, n_houses = settle_buildings(ctx, new, delta, chunks)
        trees, n_trees = settle_trees(ctx, new, delta, chunks)
        bridges, n_bridges = settle_bridges(ctx, new, ashore, water_level, lakes)
        if (ctx.out / BRIDGES_BASE).exists():
            write_file(ctx.out / BRIDGES_BASE, settle_bridges(ctx, new, ashore, water_level, lakes, BRIDGES_BASE)[0])
        aerial = ctx.manifest().get("aerialways")
        before = []
        for line in aerial["lines"] if aerial else []:
            xs, zs = [p[1] for p in line["points"]], [p[2] for p in line["points"]]
            margin = float(ctx.cfg["aerialways"]["buildingMargin"])
            bounds = (min(xs) - margin, min(zs) - margin, max(xs) + margin, max(zs) + margin)
            polys, tops = aerial_building_tops(ctx, bounds)
            # El edificio de cada estación es el que hoy tiene su techo, el más cercano al centro.
            roofs = []
            for s in line["stations"]:
                same = np.flatnonzero(np.abs(tops - s["top"]) < 0.011) if s["top"] is not None else []
                here = shapely.Point(line["points"][s["point"]][1:3])
                roofs.append(int(same[np.argmin(shapely.distance(polys[same], here))]) if len(same) else None)
            before.append((line, bounds, roofs, aerial_heights(ctx, line, old, water_level, polys, tops, roofs)))
        before_lakes = {path: path.read_text() for path in houses}
        for path, content in {**houses, **trees, ctx.out / "bridges.json": bridges}.items():
            write_file(path, content)
        chunk_building_tops.cache_clear()
        for line, bounds, roofs, was in before:
            polys, tops = aerial_building_tops(ctx, bounds)
            shift = aerial_heights(ctx, line, new, water_level, polys, tops, roofs) - was
            for p, d in zip(line["points"], shift, strict=True):
                p[3:6] = [round(v + float(s), 2) for v, s in zip(p[3:6], d, strict=True)]
            for s in line["stations"]:
                if s["top"] is not None:
                    s["top"] = line["points"][s["point"]][5]
        if aerial:
            ctx.save_part("aerial", {"aerialways": aerial})
        d = delta.data[rows, cols]
        log(
            f"Suelo: {len(rows)} celdas, de {d.min():+.1f} a {d.max():+.1f} m · vuelven a apoyarse {n_houses} edificios"
            f" ({len(houses)} chunks), {n_trees} árboles y {n_bridges} puentes y muelles"
        )
    elif drawn_same:
        log("El suelo ya tiene los niveles de config")
    for name, content in files.items():
        write_file(ctx.out / name, content)
    ctx.save_part("terrain", part)
    raised = np.argwhere(sunk & (delta.data > float(ctx.cfg["terrain"]["waterDepth"]))) * old.spacing + [old.zmin, old.xmin]
    if len(raised):
        reach = max(float(d) for d in ctx.cfg["ao"]["distances"])
        chunks = {ctx.frame.chunk_of(x + a * reach, z + b * reach) for z, x in raised for a in (-1, 0, 1) for b in (-1, 0, 1)}
        shade_again(ctx, sorted((int(i), int(j)) for i, j in chunks), before_lakes, old)
    step_skyline(ctx)


def step_seat(ctx: Ctx) -> None:
    """Pasa por toda la ciudad la regla con que nace un edificio (la base, `baseSink` m bajo lo más bajo
    del suelo en su contorno) y corrige los que se apartan más de `seatTolerance` m: los que flotan y los
    que quedaron hundidos. El techo no se mueve. Las gradas de estadio tienen su propia base."""
    bc = ctx.cfg["buildings"]
    sink, tolerance, least = float(bc["baseSink"]), float(bc["seatTolerance"]), float(bc["minHeight"])
    ground = load_heightmap(ctx, "solid")
    floated = buried = 0
    for path in sorted((ctx.out / "buildings").glob("*.json")):
        data = json.loads(path.read_text())
        items = data["b"]
        if not items:
            continue
        rings = [np.reshape(b[3], (-1, 2)) for b in items]
        xy, owner = np.concatenate(rings), np.repeat(np.arange(len(items)), [len(r) for r in rings])
        low = np.full(len(items), np.inf)
        np.minimum.at(low, owner, ground.drawn(xy[:, 0], xy[:, 1]))
        off = np.array([b[0] for b in items]) - (low - sink)
        off[data.get("g", [])] = 0
        wrong = np.flatnonzero((off > sink + tolerance) | (off < -tolerance))
        for k in wrong:
            items[k][0] = round(float(low[k]) - sink, 2)
            items[k][1] = max(items[k][1], round(float(low[k]) + least, 2))
        floated += int((off[wrong] > 0).sum())
        buried += int((off[wrong] < 0).sum())
        if len(wrong):
            write_file(path, json.dumps(data, ensure_ascii=False, separators=(",", ":")))
    log(f"Edificios apoyados de nuevo: {floated} que flotaban y {buried} hundidos")
