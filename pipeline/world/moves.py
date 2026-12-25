"""Las calles que se corren a donde las muestra la foto: el paso `moves`."""

from __future__ import annotations

import json

import numpy as np
import shapely
from scipy.spatial import cKDTree

from world.base import Ctx, log, write_file
from world.interchanges import keep_corner_draw
from world.lamps import LAMP_DTYPE
from world.roads import PARKING_DTYPE
from world.traffic import drop_edges, drop_segments, edges_with, split_knots


def listed_gone(ctx: Ctx, manifest: dict) -> list[tuple[np.ndarray, np.ndarray]]:
    """Los segmentos que sobran (`gone`), en metros. Si uno es ahora parte de un tramo más largo del tráfico o de las veredas,
    esa calle se queda como está en todos lados."""
    fr = ctx.frame
    items = [(move, q) for move in ctx.cfg["roads"]["moves"] for q in move.get("gone", [])]
    gone = [tuple(np.array(fr.lonlat_to_local(q[k][1], q[k][0]), float) for k in ("from", "to")) for _, q in items]
    longer = {g for name in ("traffic", "walks") for g, _, whole in edges_with((ctx.out / manifest[name]["url"]).read_bytes(), manifest[name], gone) if not whole}
    for g in sorted(longer):
        ctx.skip("roads.moves → gone", items[g][1]["from"], "el tramo que sobra ahora es parte de uno más largo", items[g][0])
    return [segment for g, segment in enumerate(gone) if g not in longer]


def step_moves(ctx: Ctx) -> None:
    """Corre a su sitio las calles que OSM dibuja sobre un edificio que sí está donde dice la foto (config
    roads.moves): cada vértice de `points` pasa de `from` a `to` ([lat, lon]) en todas las calles que lo comparten,
    así los cruces siguen unidos; con `only` (clases de vía), solo en esas, y las demás se quedan donde están. Con `add`,
    el vértice todavía no existe: se pone en la calle que pasa por `from`. `lanes` deja con tantos carriles (y su ancho),
    o con `width` m si es de las que no llevan líneas, la calle que pasa por cada punto de su lista, `gone` quita un segmento entero (de `from` a `to`, como estaba) que en la
    foto no es calle, y `walk` y `park` con esos anchos de vereda y de estacionar (izquierda, derecha; null deja el que tenía). De paso quita los pasos peatonales de roads.crossings.none, que en
    la foto no están. Cambia lo que guarda ejes: las calles, el tráfico y las veredas; los postes y los autos estacionados de esas calles se corren
    con ellas, menos los de un tramo que estaba en otra parte (más de `moveCarry` m): esos los quita `npm run streets`.

    `apart` separa un cruce que en OSM quedó juntado con otro lejano (ver knots.py): las calles que llegan a `at` desde los
    puntos de `with` se unen en `to`; con `cross`, también con la calle que pasa por ahí. Se hace antes que lo demás.

    Trabaja sobre un mundo ya hecho y se puede correr otra vez sin que cambie nada. Después va `npm run streets`."""
    fr = ctx.frame
    classes = ctx.cfg["roads"]["classes"]
    carry = float(ctx.cfg["roads"]["moveCarry"])
    split_knots(ctx)
    local = [
        (np.array(fr.lonlat_to_local(p["from"][1], p["from"][0]), float), np.array(fr.lonlat_to_local(p["to"][1], p["to"][0]), float))
        for move in ctx.cfg["roads"]["moves"]
        for p in move["points"]
    ]
    # Qué clases de vía mueve cada vértice: todas, o las de su lista.
    only = [move.get("only") for move in ctx.cfg["roads"]["moves"] for _ in move["points"]]
    entry = np.array([m for m, move in enumerate(ctx.cfg["roads"]["moves"]) for _ in move["points"]], dtype=int)
    old, new = (np.array([m[k] for m in local]).reshape(-1, 2) for k in (0, 1))
    listed = cKDTree(np.concatenate([old, new]))
    extra = np.flatnonzero([bool(p.get("add")) for move in ctx.cfg["roads"]["moves"] for p in move["points"]])
    lanes = [
        (np.array(fr.lonlat_to_local(q["at"][1], q["at"][0]), float), int(q.get("lanes", 0)), q["class"], q, m)
        for m, move in enumerate(ctx.cfg["roads"]["moves"])
        for q in move.get("lanes", [])
    ]
    bare = [(np.array(fr.lonlat_to_local(q["at"][1], q["at"][0]), float), float(q["radius"])) for q in ctx.cfg["roads"]["crossings"].get("none", [])]
    manifest = ctx.manifest()
    gone = listed_gone(ctx, manifest)

    widened: set[int] = set()  # qué entradas de `lanes` encontraron su calle

    def seen(pts: np.ndarray, allowed: np.ndarray, of: np.ndarray, snap: float) -> np.ndarray:
        """Qué vértices de la lista están en su lugar de antes y cuáles en el nuevo (2 × vértice). `allowed`: qué vértices mueve
        cada calle; `of`: de qué calle es cada punto."""
        k = np.isfinite(listed.query(pts, distance_upper_bound=snap)[0])
        pts, allowed = pts[k], allowed[of[k]]
        return np.array([(allowed & (np.hypot(*(pts[:, None] - q[None]).transpose(2, 0, 1)) < snap)).any(axis=0) for q in (old, new)])

    def settled(here: np.ndarray, there: np.ndarray) -> tuple[np.ndarray, set[int]]:
        """Lo que ya se corrió en una pasada anterior: vértices que no se tocan y entradas de `moves`. Una calzada puede
        llegar a donde estaba la otra, y ahí un vértice parece sin correr: lo dicen los demás de su entrada."""
        done = {int(m) for m in np.unique(entry) if (there & ~here & (entry == m)).sum() > (here & ~there & (entry == m)).sum()}
        return np.isin(entry, list(done)) & here & there, done

    def moved(pts: np.ndarray, snap: float, allowed: np.ndarray, of: np.ndarray) -> np.ndarray:
        """Cuál de los vértices de la lista es cada punto (-1 = ninguno), si su clase de vía lo mueve (como en `seen`)."""
        out = np.full(len(pts), -1)
        k = np.flatnonzero(np.isfinite(listed.query(pts, distance_upper_bound=snap)[0]))
        d = np.where(allowed[of[k]], np.hypot(*(pts[k, None] - old[None]).transpose(2, 0, 1)), np.inf)
        out[k] = np.where(d.min(axis=1) < snap, d.argmin(axis=1), -1)
        return out

    def missing(pts: np.ndarray, may: np.ndarray, snap: float) -> list[tuple[int, int]]:
        """Los vértices de `extra` que le faltan a una calle: (antes de cuál de los suyos va, cuál es)."""
        out = []
        for v in extra[may[extra]]:
            if min(np.hypot(*(pts - q[v]).T).min() for q in (old, new)) < snap:
                continue
            a, d = pts[:-1], np.diff(pts, axis=0)
            t = ((old[v] - a) * d).sum(axis=1) / np.maximum((d * d).sum(axis=1), 1e-9)
            gap = np.where((t > 0) & (t < 1), np.hypot(*(a + d * t[:, None] - old[v]).T), np.inf)
            if gap.min() < 0.6:
                out.append((int(gap.argmin()) + 1 + float(t[gap.argmin()]) * 1e-3, int(v)))
        return sorted(out)

    def nearest(pts: np.ndarray, name: str, done: set[int]) -> tuple[int, dict]:
        """Los carriles que le tocan a una calle según `lanes` (o 0), y esa entrada: sus puntos valen antes de correrla."""
        line = shapely.linestrings(pts)
        here = [k for k, (at, _, c, _, m) in enumerate(lanes) if c == name and m not in done and line.distance(shapely.Point(at)) < 1.0]
        widened.update(here)
        return (lanes[here[0]][1], lanes[here[0]][3]) if here else (0, {})

    dec = int(ctx.cfg["roads"]["decimals"])
    lines: list[tuple[np.ndarray, np.ndarray, float]] = []  # eje de antes, cuánto se corre y hasta dónde llega la vereda
    count = 0
    chunks = {fr.chunk_of(float(x) + dx, float(z) + dz) for x, z in [*old, *(p for ends in gone for p in ends), *(at for at, *_ in lanes), *(at for at, _ in bare)] for dx in (-fr.chunk, 0, fr.chunk) for dz in (-fr.chunk, 0, fr.chunk)}
    paths = [ctx.out / "roads" / f"{i}_{j}.json" for i, j in sorted(chunks)]
    tiles = {path: json.loads(path.read_text()) for path in paths if path.exists()}
    for data in tiles.values():
        data["r"] = drop_segments(data["r"], gone)
    mine = {p: np.array([w is None or p in {classes[c]["priority"] for c in w} for w in only]) for p in {row[0] for data in tiles.values() for row in data["r"]}}
    spotted = np.zeros((2, len(old)), dtype=bool)
    for data in tiles.values():
        for row in data["r"]:
            pts = np.reshape(row[8], (-1, 2)).astype(float)
            spotted |= seen(pts, mine[row[0]][None], np.zeros(len(pts), dtype=int), 0.3)
    still, done = settled(*spotted)
    corrected = done  # lo que ya venía corregido de otra pasada
    fresh = ~np.isin(entry, list(done))  # lo ya corrido no gana vértices: otra calle puede pasar ahora por donde estaba
    for path, data in tiles.items():
        drawn, trail = [row[8] for row in data["r"]], []
        for row in data["r"]:
            pts = np.reshape(row[8], (-1, 2)).astype(float)
            may = mine[row[0]]
            named = next((c for _, _, c, _, _ in lanes if classes[c]["priority"] == row[0]), None)
            n, spec = nearest(pts, named, done) if named else (0, {})
            if n and n != row[5]:
                row[1], row[5] = round(0.5 * n * float(ctx.cfg["roads"]["laneWidth"]), 2), n
            row[1] = spec["width"] / 2 if "width" in spec else row[1]
            for key, first in (("walk", 2), ("park", 12)):
                for side, width in enumerate(spec.get(key, [])):
                    if width is not None:
                        row[first + side] = float(width)
            for before, v in reversed(missing(pts, may & fresh, 0.3)):
                at = int(before)
                arc = np.hypot(*(old[v] - pts[at - 1])) + row[9][at - 1]
                pts = np.insert(pts, at, old[v], axis=0)
                row[8], row[9] = pts.ravel().tolist(), [*row[9][:at], round(float(arc), dec), *row[9][at:]]
            k = moved(pts, 0.3, (may & ~still)[None], np.zeros(len(pts), dtype=int))
            shift = np.where((k >= 0)[:, None], new[k] - old[k], 0.0)
            lines.append((pts, shift, row[1] + max(row[2] + row[12], row[3] + row[13])))
            if row[11] and bare:
                spots = np.column_stack([np.interp(row[11], row[9], pts[:, k]) for k in (0, 1)])
                row[11] = [v for v, spot in zip(row[11], spots) if all(np.hypot(*(spot - at)) > reach for at, reach in bare)]
            if not shift.any():
                continue
            after = pts + shift
            was = np.asarray(row[9], dtype=float)
            arc = was[0] + np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(after, axis=0).T))])
            row[8] = np.round(after, dec).ravel().tolist()
            row[9] = np.round(arc, dec).tolist()
            trail += [(tuple(a), tuple(b)) for a, b in zip(pts.tolist(), np.reshape(row[8], (-1, 2)).tolist(), strict=True)]
            row[10] = [round(float(np.interp(v, was, arc) + max(0.0, v - was[-1]) + min(0.0, v - was[0])), dec) if k % 2 == 0 else v for k, v in enumerate(row[10])]
            row[11] = [round(float(np.interp(v, was, arc)), dec) for v in row[11]]
            count += 1
        keep_corner_draw(data, trail, drawn)
        if data["r"]:
            write_file(path, json.dumps(data, separators=(",", ":")))
    detached = 0
    for name, kind_at in (("traffic", 3), ("walks", 9)):  # la columna de la clase de vía: src/world/traffic.ts y pedestrians.ts
        part = manifest[name]
        raw = bytearray(drop_edges((ctx.out / part["url"]).read_bytes(), part, gone))
        edges = int(part["edges"])
        at = 4 * (3 * edges + 1)
        pts = np.frombuffer(raw, dtype="<i2", count=part["points"] * 2, offset=at).reshape(-1, 2) * float(part["unit"])
        ends = np.frombuffer(raw, dtype="<u4", count=edges * 2).copy()  # nodo de salida de cada tramo y, después, el de llegada
        start = np.frombuffer(raw, dtype="<u4", count=edges + 1, offset=8 * edges).astype(int)
        kinds = np.frombuffer(raw, dtype=np.uint8, count=edges, offset=at + 4 * part["points"] + kind_at * edges)
        may = np.array([[w is None or c in w for w in only] for c in part["classes"]])[kinds]
        # Cerca de un vértice que le falta o de una calle con otros carriles (aunque ella no se corra).
        spots = np.concatenate([old[extra], np.reshape([at for at, *_ in lanes], (-1, 2))])
        near = np.unique(np.searchsorted(start, np.flatnonzero(np.isfinite(cKDTree(spots).query(pts, distance_upper_bound=fr.chunk)[0])), side="right") - 1) if len(extra) or lanes else []
        here = seen(pts, may, np.repeat(np.arange(edges), np.diff(start)), 0.45)
        spotted |= here
        still, done = settled(*here)
        grown: dict[int, list[tuple[float, int]]] = {}
        for e in near:
            piece = pts[start[e] : start[e + 1]]
            if len(piece) < 2:
                continue
            grown |= {e: m} if (m := missing(piece, may[e], 0.45)) else {}
            if name == "traffic" and (n := nearest(piece, part["classes"][kinds[e]], done)[0]):
                column = at + 4 * part["points"] + e  # los de ida; los de vuelta, si los hay, un tramo de columna después
                raw[column], raw[column + edges] = (n - n // 2, n // 2) if n > 1 and raw[column + edges] else (n, raw[column + edges])
        if grown:
            tail = bytes(raw[at + 4 * part["points"] :])
            for e in sorted(grown, reverse=True):
                for before, v in reversed(grown[e]):
                    pts = np.insert(pts, start[e] + int(before), old[v], axis=0)
                    start[e + 1 :] += 1
            part["points"] = len(pts)
            raw = bytearray(ends.astype("<u4").tobytes() + start.astype("<u4").tobytes() + np.round(pts / float(part["unit"])).astype("<i2").tobytes() + tail)
        k = moved(pts, 0.45, may & ~still, np.repeat(np.arange(edges), np.diff(start)))
        out = np.round(np.where((k >= 0)[:, None], new[k], pts) / float(part["unit"])).astype("<i2")
        raw[at : at + out.nbytes] = out.tobytes()
        # Si solo se fue una parte de las calles de un cruce, las que se quedan ya no lo comparten; si llegó a otro cruce, es de ese.
        tip = np.concatenate([start[:-1], start[1:] - 1])
        for v in range(len(old)):
            went = k[tip] == v
            shared = np.isin(ends, np.unique(ends[went])) & ~went
            there = ~went & (out[tip] == np.round(new[v] / float(part["unit"]))).all(axis=1)
            if went.any() and shared.any() and there.any():
                ends[went] = ends[there][0]
                detached += 1
            elif went.any() and shared.any():
                ends[went] = part["nodes"]
                part["nodes"] = int(part["nodes"]) + 1
                detached += 1
        raw[: ends.nbytes] = ends.astype("<u4").tobytes()
        write_file(ctx.out / part["url"], bytes(raw))
        ctx.save_part(name, {name: part})
    for k, (_, _, name, q, m) in enumerate(lanes):
        if k not in widened and m not in corrected:
            ctx.skip("roads.moves → lanes", q["at"], f"ninguna calle «{name}» pasa por ahí", ctx.cfg["roads"]["moves"][m])
    # Un vértice que no está donde estaba ni donde tenía que quedar, en ninguna red: OSM cambió esa calle.
    listed_points = [(move, p) for move in ctx.cfg["roads"]["moves"] for p in move["points"]]
    for v in np.flatnonzero(~spotted.any(axis=0)):
        move, point = listed_points[v]
        if not point.get("add"):
            ctx.skip("roads.moves", point["from"], "ninguna calle tiene ese vértice", move)

    if count:
        axes = shapely.STRtree([shapely.linestrings(p) for p, _, _ in lines])
        moving = shapely.STRtree([shapely.linestrings(p) for p, shift, _ in lines if shift.any()])

        def carried(pts: np.ndarray) -> np.ndarray:
            """Lo que se corre un poste o un auto: lo mismo que el eje de su calle a su altura."""
            out = np.zeros_like(pts)
            near = np.unique(moving.query(shapely.points(pts), predicate="dwithin", distance=30)[0])
            for k in near:
                here = shapely.Point(pts[k])
                gaps = [(axes.geometries[r].distance(here) - lines[r][2], r) for r in axes.query(here.buffer(30))]
                if not gaps or min(gaps)[0] > 1.5:
                    continue
                axis, shift, _ = lines[min(gaps)[1]]
                arc = np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(axis, axis=0).T))])
                s = axes.geometries[min(gaps)[1]].project(here)
                if np.hypot(*shift.T).max() < carry:
                    out[k] = [np.interp(s, arc, shift[:, 0]), np.interp(s, arc, shift[:, 1])]
            return out

        lamps = np.frombuffer(bytearray((ctx.out / "lamps.bin").read_bytes()), dtype=LAMP_DTYPE)
        unit = float(manifest["lamps"]["unit"])
        by = carried(np.column_stack([lamps["x"], lamps["z"]]) * unit)
        lamps["x"], lamps["z"] = lamps["x"] + np.round(by[:, 0] / unit).astype(np.int16), lamps["z"] + np.round(by[:, 1] / unit).astype(np.int16)
        write_file(ctx.out / "lamps.bin", lamps.tobytes())
        cars = np.frombuffer(bytearray((ctx.out / "parking.bin").read_bytes()), dtype=PARKING_DTYPE)
        step = np.iinfo(np.uint16).max
        for i, j, first, n in manifest["parking"]["chunks"]:
            if (i, j) not in chunks:
                continue
            some = cars[first : first + n]
            x0, z0 = fr.chunk_origin(i, j)
            by = carried(np.column_stack([x0 + some["x"] / step * fr.chunk, z0 + some["z"] / step * fr.chunk]))
            for key, d in (("x", by[:, 0]), ("z", by[:, 1])):
                some[key] = np.clip(some[key].astype(float) + np.round(d / fr.chunk * step), 0, step)
        write_file(ctx.out / "parking.bin", cars.tobytes())
    ctx.save_part("moves", {})
    log(f"Calles corridas: {len(local)} vértices, {count} tramos dibujados")
