"""Edificios que pisan una avenida o que no existen: el paso `avenues`."""

from __future__ import annotations

import itertools
import json
import zlib
from collections.abc import Callable
from pathlib import Path

import numpy as np
import shapely

from world.base import RING_DECIMALS, ROOT, Ctx, Frame, load_heightmap, log, polygon_parts, polygon_rings, write_file
from world.lanes import shade_again
from world.shops import SHOP_FIELDS, SHOP_NAMED_FIELDS
from world.skyline import step_skyline


def drop_buildings(data: dict, gone: set[int]) -> None:
    """Saca edificios de un chunk. Los tejados, los locales y las gradas guardan el número de su edificio: se corren."""
    place, n = {}, 0
    for b in range(len(data["b"])):
        if b not in gone:
            place[b] = n
            n += 1
    data["b"] = [item for b, item in enumerate(data["b"]) if b not in gone]
    for key in ("r", "s"):
        if key in data:
            data[key] = [[place[e[0]], *e[1:]] for e in data[key] if e[0] in place]
    if "g" in data:
        data["g"] = [place[k] for k in data["g"] if k in place]


def absent_buildings(ctx: Ctx, source: str, before: dict[Path, str], touch: Callable[[object], None]) -> None:
    """Saca las plantas que en la foto aérea no son un edificio (`source`: un punto adentro de cada una y sus m²). Los
    contornos de los datos traen miles de solares, jardines, canchas, sombras y carros. Con otra planta en el punto,
    más grande que la que se miró (`slack` veces), no hace nada."""
    fr = ctx.frame
    spec = json.loads((ROOT / source).read_text())
    points = np.asarray(spec["points"], dtype=float)
    x, z = fr.lonlat_to_local(points[:, 1], points[:, 0])
    tree = shapely.STRtree(shapely.points(x, z))
    spots = {fr.chunk_of(float(a), float(b)) for a, b in zip(x, z)}
    total, area = 0, 0.0
    for i, j in sorted({(i + a, j + b) for i, j in spots for a in (-1, 0, 1) for b in (-1, 0, 1)}):
        path = ctx.out / "buildings" / f"{i}_{j}.json"
        if not path.exists():
            continue
        text = path.read_text()
        data = json.loads(text)
        plans = []
        for item in data["b"]:
            shell, *holes = (np.reshape(r, (-1, 2)) for r in item[3:])
            plans.append(shapely.make_valid(shapely.Polygon(shell, holes)))
        gone = {
            int(b)
            for b, p in zip(*tree.query(plans, predicate="contains"))
            if plans[b].area <= spec["slack"] * points[p, 2]
        } if plans else set()
        if not gone:
            continue
        before.setdefault(path, text)
        for b in gone:
            touch(plans[b])
            total, area = total + 1, area + plans[b].area
        drop_buildings(data, gone)
        write_file(path, json.dumps(data, ensure_ascii=False, separators=(",", ":")))
    log(f"  {total} plantas que no son un edificio, fuera: {area:.0f} m²")


def corridor(row: list) -> shapely.Geometry:
    """Lo que ocupa una calle de borde a borde, con sus veredas y lo de estacionar."""
    # En el marco local z crece al sur: la izquierda de la calle es el lado negativo de shapely.
    line = shapely.linestrings(np.reshape(row[8], (-1, 2)))
    left, right = row[1] + row[2] + row[12], row[1] + row[3] + row[13]
    return shapely.union_all(
        [shapely.buffer(line, row[1], cap_style="flat")]
        + [shapely.buffer(line, d, cap_style="flat", join_style="mitre", single_sided=True) for d in (-left, right)]
    )


def already(plan: shapely.Geometry, poly: shapely.Geometry) -> bool:
    """La planta `plan` ya es ese edificio, aunque el redondeo o un callejón le hayan quitado algo."""
    return shapely.area(shapely.intersection(plan, poly)) > 0.8 * shapely.area(shapely.union(plan, poly))


def buildings_at(folder: Path, fr: Frame, here: shapely.Point, plans: list[shapely.Geometry]) -> tuple[list[tuple[Path, int, shapely.Geometry]], list[shapely.Geometry]]:
    """Los edificios que tienen adentro el punto de una corrección (archivo, puesto y planta), o el que ya quedó con la
    planta que ella le pone (`plans`). Con `plans`, también las plantas de todos los de alrededor."""
    ci, cj = fr.chunk_of(here.x, here.y)
    # El edificio va en el chunk de su punto interior: puede ser el de al lado.
    found, own, around = [], [], []
    for i, j in itertools.product(range(ci - 1, ci + 2), range(cj - 1, cj + 2)):
        path = folder / f"{i}_{j}.json"
        for b, item in enumerate(json.loads(path.read_text())["b"] if path.exists() else []):
            shell, *holes = (np.reshape(r, (-1, 2)) for r in item[3:])
            poly = shapely.make_valid(shapely.Polygon(shell, holes))
            if poly.contains(here):
                found.append((path, b, poly))
            if plans:
                around.append(poly)
                if already(plans[0], poly):
                    own.append((path, b, poly))
    # Su planta ya está en el mapa: es esa, aunque el punto caiga en otra de las que dejó o en el patio.
    return (own if len(own) == 1 else found), around


def opened(ctx: Ctx, path: Path, laid: shapely.Geometry, plan: shapely.Geometry) -> bool:
    """¿`plan` es la planta `laid` que puso una corrección, menos la calle que le abrió después el paso `alleys`? Ponerla
    otra vez entera volvería a tapar esa calle."""
    if not already(laid, plan) or shapely.area(shapely.difference(plan, laid)) > 0.5:
        return False
    lanes, fr = ctx.cfg["buildings"]["alleys"], ctx.frame
    foot = 0.5 * float(lanes["footpaths"]["wide"])
    ways = [(w["line"], 0.5 * float(w["wide"])) for w in lanes["open"]["paths"]] + [(w, foot) for w in lanes["footpaths"]["open"]]
    ways = [(shapely.linestrings([fr.lonlat_to_local(q[1], q[0]) for q in line]), half) for line, half in ways]
    i, j = (int(v) for v in path.stem.split("_"))
    for near in itertools.product(range(i - 1, i + 2), range(j - 1, j + 2)):
        street = ctx.out / "roads" / f"{near[0]}_{near[1]}.json"
        rows = json.loads(street.read_text())["r"] if street.exists() else []
        ways += [(shapely.linestrings(np.reshape(row[8], (-1, 2))), max(foot, float(row[1]))) for row in rows]
    slack = 2 * float(ctx.cfg["buildings"]["simplifyTolerance"])
    near = [shapely.buffer(line, half + slack) for line, half in ways if shapely.distance(line, laid) < half]
    return shapely.area(shapely.difference(shapely.difference(laid, plan), shapely.union_all(near))) < 0.5


def cut_plan(ctx: Ctx, fix: dict, path: Path, poly: shapely.Geometry, here: shapely.Point) -> shapely.Geometry | None:
    """La planta `poly` sin lo que pisa las calles de alrededor, o None si no pisa ninguna."""
    ac = ctx.cfg["buildings"]["avenues"]
    side, grid = 0.5 * float(ac["minWidth"]), 10.0**-RING_DECIMALS
    i, j = (int(v) for v in path.stem.split("_"))
    floor = fix.get("minPriority", ac["minPriority"])
    rows = {}
    for near in itertools.product(range(i - 1, i + 2), range(j - 1, j + 2)):
        street = ctx.out / "roads" / f"{near[0]}_{near[1]}.json"
        for row in json.loads(street.read_text())["r"] if street.exists() else []:
            lane = shapely.buffer(shapely.linestrings(np.reshape(row[8], (-1, 2))), row[1], cap_style="flat")
            if row[0] >= floor and shapely.area(shapely.intersection(lane, poly)) > 1:
                rows[json.dumps(row[8])] = row
    if not rows:
        return None
    curb = fix.get("to") == "curb"
    rest = shapely.difference(poly, shapely.union_all([corridor([*row[:2], 0, 0, *row[4:12], 0, 0] if curb else row) for row in rows.values()]))
    body = shapely.buffer(shapely.buffer(rest, -side, join_style="mitre"), side, join_style="mitre")
    body = shapely.simplify(shapely.intersection(body, rest), ctx.cfg["buildings"]["simplifyTolerance"])
    parts = polygon_parts(np.asarray([shapely.make_valid(shapely.set_precision(body, grid))], dtype=object))
    parts = sorted((p for p in parts if p.area >= ac["minArea"]), key=lambda p: -p.area)
    if fix.get("drop"):
        parts = [p for p in parts if p.contains(here)]
    if len(parts) != 1 or not parts[0].contains(here):
        ctx.skip("buildings.avenues", fix["at"], f"recortado queda en {len(parts)} pedazos", fix)
        return None
    return parts[0]


def step_avenues(ctx: Ctx) -> None:
    """Corrige, uno por uno, los edificios que pisan una avenida y ya se vieron en la foto aérea (config
    buildings.avenues.list): `cut` le quita a la planta lo que pisa las calles de clase `minPriority` o más (la suya
    si la entrada la dice: una calle de barrio), hasta
    el borde de afuera de su vereda (con `to: "curb"`, solo hasta el bordillo; con `drop`, sin los pedazos que queden sueltos), `shape` le pone la planta medida en la foto (`ring`, [lat, lon]; `also`, los otros edificios de
    un predio que los datos dan como un solo bloque; `height`, sus metros sobre el suelo cuando el bloque trae los de un
    lote vacío; sin `ring` cambia solo el alto) y `remove` saca un bloque que en la foto no es un edificio. `at` es un punto [lat, lon] adentro de lo que queda. No hay regla para toda la ciudad: lo que no está en la lista no se toca.
    `absent` es el archivo de las plantas que se sacan sin más (ver `absent_buildings`).

    Trabaja sobre un mundo ya hecho y se puede correr otra vez sin que cambie nada. Rehace el horizonte y la
    oclusión de alrededor; después va `npm run streets`, que mira los edificios."""
    ac = ctx.cfg["buildings"]["avenues"]
    fr = ctx.frame
    folder = ctx.out / "buildings"
    grid = 10.0**-RING_DECIMALS

    ground = load_heightmap(ctx, "solid")
    sink, tolerance = float(ctx.cfg["buildings"]["baseSink"]), float(ctx.cfg["buildings"]["seatTolerance"])

    def seated(item: list, plan: object) -> list[float]:
        """Base y techo de una planta nueva: la misma regla de step_seat, con el alto del bloque de donde sale."""
        ring = np.asarray(plan.exterior.coords)
        base = float(np.min(ground.drawn(ring[:, 0], ring[:, 1]))) - sink
        shift = base - item[0] if abs(base - item[0]) > tolerance else 0.0
        return [round(item[0] + shift, 2), round(item[1] + shift, 2)]

    def lift(data: dict, b: int, height: float) -> float:
        """Deja un edificio con `height` m sobre el suelo, y su cumbrera (altura absoluta) sube o baja con él. Devuelve cuánto cambió."""
        item = data["b"][b]
        by = round(item[0] + sink + height - item[1], 2)
        if abs(by) < 0.05:
            return 0.0
        item[1] = round(item[1] + by, 2)
        for roof in data.get("r", []):
            if roof[0] == b:
                roof[4] = round(roof[4] + by, 2)
        return by

    done = {"cut": "recortado", "shape": "con su planta", "remove": "quitado"}
    dirty = np.zeros((fr.nx, fr.nz), dtype=bool)
    reach = max(float(d) for d in ctx.cfg["ao"]["distances"])
    before = {}

    def touch(poly: object) -> None:
        x0, z0, x1, z1 = poly.bounds
        i0, j0 = fr.chunk_of(x0 - reach, z0 - reach)
        i1, j1 = fr.chunk_of(x1 + reach, z1 + reach)
        dirty[max(i0, 0) : i1 + 1, max(j0, 0) : j1 + 1] = True

    def laid(fix: dict) -> list[shapely.Geometry]:
        """Las plantas que deja una corrección: la suya y las de al lado."""
        rings = (fix["ring"], *fix.get("also", [])) if "ring" in fix else ()
        return [shapely.set_precision(shapely.Polygon(np.column_stack(fr.lonlat_to_local(*np.array(r, dtype=float)[:, ::-1].T))), grid) for r in rings]

    absent_buildings(ctx, ac["absent"], before, touch)
    new = [plan for fix in ac["list"] for plan in laid(fix)]
    for fix in ac["list"]:
        x, z = fr.lonlat_to_local(fix["at"][1], fix["at"][0])
        here = shapely.Point(float(x), float(z))
        plans = laid(fix)
        found, around = buildings_at(folder, fr, here, plans)
        # Lo que se quitó en otra pasada: ya no hay nada, o está la planta nueva que ocupó su sitio.
        if fix["do"] == "remove" and (not found or any(already(plan, found[0][2]) for plan in new)):
            continue
        if len(found) != 1:
            ctx.skip("buildings.avenues", fix["at"], f"{len(found)} edificios, no uno", fix)
            continue
        path, b, poly = found[0]
        data = json.loads(path.read_text())
        item = data["b"][b]
        kept = None
        if fix["do"] == "cut":
            kept = cut_plan(ctx, fix, path, poly, here)
            if kept is None:
                continue
            # Recortar de nuevo lo ya recortado no quita nada: solo mueve el contorno dentro de su tolerancia.
            if shapely.area(kept) > shapely.area(poly) - 0.5:
                continue
        elif fix["do"] == "shape":
            kept, *others = plans or (poly,)
            others = [o for o in others if not any(already(o, p) for p in around)]  # las que dejó otra pasada no se repiten
            if shapely.area(shapely.symmetric_difference(kept, poly)) < 0.5 or opened(ctx, path, kept, poly):
                if "height" not in fix or not lift(data, b, float(fix["height"])):
                    continue
                touch(poly)
                before.setdefault(path, path.read_text())
                write_file(path, json.dumps(data, ensure_ascii=False, separators=(",", ":")))
                log(f"  con su alto {path.stem}#{b}: {fix['height']:.1f} m · {fix['why']}")
                continue
            for n, other in enumerate(others):
                data["b"].append([*seated(item, other), zlib.crc32(f"{item[2]}:{n}".encode()) & 0xFFFF, *polygon_rings(other)])
            item[:2] = seated(item, kept)
            if "height" in fix:
                item[1] = round(item[0] + sink + fix["height"], 2)
        elif fix["do"] != "remove":
            raise SystemExit(f"buildings.avenues: no existe «{fix['do']}»")
        touch(poly)
        before.setdefault(path, path.read_text())
        if kept is not None:
            data["b"][b] = [*item[:3], *polygon_rings(kept)]
            # Una teja se arma sobre la planta entera: el recortado queda con losa. Su local se corre al muro nuevo.
            data["r"] = [r for r in data.get("r", []) if r[0] != b]
            wall = shapely.get_exterior_ring(kept)
            for entry in data.get("s", []):
                if entry[0] == b:
                    for f in range(SHOP_FIELDS, len(entry), SHOP_NAMED_FIELDS):
                        sign = wall.interpolate(wall.project(shapely.Point(entry[f : f + 2])))
                        entry[f : f + 2] = [round(float(sign.x), 1), round(float(sign.y), 1)]
        else:
            drop_buildings(data, {b})
        write_file(path, json.dumps(data, ensure_ascii=False, separators=(",", ":")))
        log(f"  {done[fix['do']]} {path.stem}#{b}: {poly.area:.0f} -> {kept.area if kept is not None else 0:.0f} m² · {fix['why']}")
    ctx.save_part("avenues", {})
    if not before:
        log("Avenidas: nada por corregir")
        return
    shade_again(ctx, [(int(i), int(j)) for i, j in np.argwhere(dirty)], before)
    step_skyline(ctx)
