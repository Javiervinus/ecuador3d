"""Calles chicas tapadas por una planta: el paso `alleys` (la cuenta está en alleys.py)."""

from __future__ import annotations

import io
import itertools
import json
import math
import multiprocessing
import os
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from pathlib import Path

import numpy as np
import shapely
from PIL import Image
from rasterio.features import rasterize
from rasterio.transform import Affine

import alleys
from world.base import (
    RING_DECIMALS,
    Ctx,
    Heightmap,
    cached_download,
    load_heightmap,
    log,
    polygon_parts,
    polygon_rings,
    write_file,
)
from world.imagery import lonlat_to_px, tile_path
from world.parks import sample_tiles
from world.shops import SHOP_FIELDS, SHOP_NAMED_FIELDS
from world.sky import horizon_scan
from world.skyline import step_skyline


def aerial_light(ctx: Ctx, x: np.ndarray, z: np.ndarray, zoom: int) -> np.ndarray:
    """Luz (0-255) de la foto aérea en puntos locales, bajando los tiles que falten; NaN donde no hay foto."""
    ts = ctx.cfg["imagery"]["tileSize"]
    px, py = lonlat_to_px(*ctx.frame.local_to_lonlat(x.ravel(), z.ravel()), zoom, ts)
    todo = [
        t
        for t in np.unique(np.column_stack([px // ts, py // ts]).astype(int), axis=0).tolist()
        if not tile_path(ctx.cache, zoom, *t).exists()
    ]
    url = ctx.cfg["imagery"]["urlTemplate"]
    with ThreadPoolExecutor(max_workers=ctx.cfg["imagery"]["concurrency"]) as pool:
        list(pool.map(lambda t: cached_download(ctx, url.format(z=zoom, x=t[0], y=t[1]), tile_path(ctx.cache, zoom, *t)), todo))
    rgb = sample_tiles(ctx, x.ravel(), z.ravel(), zoom).astype(np.float32)
    rgb[rgb[:, 0] < 0] = np.nan
    return (rgb @ np.array([0.3, 0.59, 0.11], np.float32)).reshape(x.shape)


def shape_of(item: list) -> object:
    shell, *holes = (np.reshape(r, (-1, 2)) for r in item[3:])
    return shapely.make_valid(shapely.Polygon(shell, [h for h in holes if len(h) >= 3]))


class Plans:
    """Las plantas de los edificios mientras se abren las calles: dónde está escrita cada una, su forma, si es una mancha
    adivinada, y lo que cambió."""

    def __init__(self, ctx: Ctx) -> None:
        self.ctx = ctx
        self.ac = ctx.cfg["buildings"]["alleys"]
        self.simplify = float(ctx.cfg["buildings"]["simplifyTolerance"])
        self.reach = max(float(d) for d in ctx.cfg["ao"]["distances"])
        self.report = alleys.Report()
        self.kept: dict[str, int] = {}
        self.dirty = np.zeros((ctx.frame.nx, ctx.frame.nz), dtype=bool)
        self.before: dict[Path, str] = {}
        self.tiles: dict[Path, dict] = {}
        self.where, self.shapes, self.guess = [], [], []
        for path in sorted((ctx.out / "buildings").glob("*.json")):
            data = json.loads(path.read_text())
            stands = set(data.get("g", []))
            for b, item in enumerate(data["b"]):
                self.shapes.append(shape_of(item))
                self.where.append((path, -1 if b in stands else b))
                self.guess.append(b not in stands and alleys.guessed(np.reshape(item[3], (-1, 2)), float(self.ac["guess"]["share"])))

    def replace(self, k: int, parts: list) -> None:
        """La planta `k` pasa a ser `parts[0]`; las demás son edificios nuevos, al final de su cuadro. Sin partes, se va: su
        lugar queda vacío hasta escribir el cuadro, para que los otros no cambien de número."""
        path, b = self.where[k]
        if path not in self.tiles:
            self.before[path] = path.read_text()
            self.tiles[path] = json.loads(self.before[path])
        data = self.tiles[path]
        item = data["b"][b]
        x0, z0, x1, z1 = self.shapes[k].bounds
        i0, j0 = self.ctx.frame.chunk_of(x0 - self.reach, z0 - self.reach)
        i1, j1 = self.ctx.frame.chunk_of(x1 + self.reach, z1 + self.reach)
        self.dirty[max(i0, 0) : i1 + 1, max(j0, 0) : j1 + 1] = True
        if not parts:
            data["b"][b] = None
            self.where[k] = (path, -1)
            self.shapes[k] = shapely.Polygon()
            return
        data["b"][b] = [*item[:3], *polygon_rings(parts[0])]
        for n, part in enumerate(parts[1:], 1):
            self.where.append((path, len(data["b"])))
            # Con otra semilla: que las casas de los dos lados no salgan iguales.
            data["b"].append([*item[:2], (item[2] + 40503 * n) % 65536, *polygon_rings(part)])
            self.shapes.append(shape_of(data["b"][-1]))
            self.guess.append(self.guess[k])
        # Como en `avenues`: el recortado queda con losa, y su letrero se corre al muro nuevo.
        data["r"] = [r for r in data.get("r", []) if r[0] != b]
        wall = shapely.get_exterior_ring(parts[0])
        for entry in data.get("s", []):
            if entry[0] == b:
                for f in range(SHOP_FIELDS, len(entry), SHOP_NAMED_FIELDS):
                    sign = wall.interpolate(wall.project(shapely.Point(entry[f : f + 2])))
                    entry[f : f + 2] = [round(float(sign.x), 1), round(float(sign.y), 1)]
        self.shapes[k] = shape_of(data["b"][b])

    def trim(self, k: int, lane: object, rule: dict | None = None) -> str | None:
        """Le quita la calzada a la planta `k`; por qué no, si se deja, o nada si ya no la pisaba. Con `rule` (una senda medida
        a mano), queda lo que quede."""
        got = alleys.cut(self.shapes[k], lane, rule or self.ac, self.simplify, 10.0**-RING_DECIMALS, polygon_parts, self.guess[k] or rule is not None)
        if self.guess[k]:
            # Sin la rejilla de `cut`: con ella, GEOS 3.14 a veces devuelve vacío el encogido de una planta de 450 m².
            got = [part for part in got if shapely.buffer(shapely.set_precision(part, 0), -0.5 * float(self.ac["guess"]["narrow"])).area > 0]
        if isinstance(got, str):
            return got
        # Recortar de nuevo lo ya recortado: lo que asoma a la calle es lo que da la tolerancia del contorno.
        if rule is None and len(got) == 1 and shapely.area(shapely.symmetric_difference(got[0], self.shapes[k])) < 0.5:
            return "ya estaba"
        self.report.left["por una senda medida" if rule else ("manchas recortadas" if got else "manchas quitadas") if self.guess[k] else "recortes"] += 1
        self.report.left["partidos en dos o más"] += len(got) > 1
        self.replace(k, got)
        return None

    def write(self) -> None:
        """Escribe los cuadros que cambiaron. Los edificios que se fueron dejan su lugar, y los números de tejados, locales y
        gradas se corren."""
        for path, data in self.tiles.items():
            number = {b: n for n, b in enumerate(b for b, item in enumerate(data["b"]) if item is not None)}
            data["b"] = [item for item in data["b"] if item is not None]
            for key in ("r", "s"):
                if key in data:
                    data[key] = [[number[e[0]], *e[1:]] for e in data[key] if e[0] in number]
            if "g" in data:
                data["g"] = [number[b] for b in data["g"] if b in number]
            write_file(path, json.dumps(data, ensure_ascii=False, separators=(",", ":")))


class Lanes:
    """Las calles que se abren entre esas plantas, y dónde no se abre nada: bajo un puente y en los lugares de `skip`."""

    def __init__(self, ctx: Ctx, plans: Plans) -> None:
        self.ctx, self.plans = ctx, plans
        self.ac = ctx.cfg["buildings"]["alleys"]
        self.zoom = int(self.ac["photo"]["zoom"])
        fr = ctx.frame
        self.away = shapely.union_all([shapely.Point(*(float(v) for v in fr.lonlat_to_local(s["at"][1], s["at"][0]))).buffer(float(s["radius"])) for s in self.ac["skip"]])
        decks = [
            shapely.buffer(shapely.linestrings(np.reshape(d["pts"], (-1, 3))[:, :2]), 0.5 * d["width"], cap_style="flat")
            for d in json.loads((ctx.out / "bridges.json").read_text())["bridges"]
        ]
        self.over = shapely.STRtree(decks)
        self.fixed = shapely.STRtree([shapely.Point(*(float(v) for v in fr.lonlat_to_local(f["at"][1], f["at"][0]))) for f in ctx.cfg["buildings"]["avenues"]["list"] if f["do"] != "remove"])
        rows, seen, self.streets = [], set(), []
        for path in sorted((ctx.out / "roads").glob("*.json")):
            for k, row in enumerate(json.loads(path.read_text())["r"]):
                key = json.dumps(row[8])
                if key in seen:
                    continue
                seen.add(key)
                self.streets.append(row)
                if row[0] not in self.ac["priorities"]:
                    continue
                rows.append(alleys.Row(f"{path.stem}#{k}", np.reshape(row[8], (-1, 2)).astype(float)))
        log(f"Callejones: {len(plans.shapes)} edificios, {len(rows)} calles chicas")
        self.rows = alleys.chains(rows)
        self.lines = shapely.STRtree([shapely.LineString(r.xz) for r in self.rows])

    def open_up(self, todo: list, report: alleys.Report) -> list:
        """Al abrir una punta puede quedar a la vista otra casa que también tapaba: se repite hasta que no cambia nada, con las
        calles que seguían tapadas (las que devuelve) y las que pasan junto a lo recién recortado."""
        for _ in range(8):
            tree = shapely.STRtree(self.plans.shapes)
            lanes, shut = alleys.find_paths(todo, tree, lambda x, z: aerial_light(self.ctx, x, z, self.zoom), self.ac, report)
            report = alleys.Report()
            crossed = defaultdict(list)
            for lane in shapely.difference(np.asarray(lanes, dtype=object), self.away) if lanes else []:
                # Debajo de un puente no se abre nada.
                if not len(self.over.query(lane, predicate="intersects")):
                    for k in tree.query(lane, predicate="intersects").tolist():
                        crossed[k].append(lane)
            done = []
            self.plans.kept.clear()
            for k, own in sorted(crossed.items()):
                lane = shapely.union_all(own)
                if self.plans.where[k][1] < 0 or shapely.area(shapely.intersection(self.plans.shapes[k], lane)) < 1:
                    continue
                was = self.plans.shapes[k]
                why = self.plans.trim(k, lane)
                if why is None:
                    done.append(was)
                elif why != "ya estaba":
                    self.plans.kept[why] = self.plans.kept.get(why, 0) + 1
            if not done:
                return shut
            todo = self.beside(shut, done)
        log("  Aviso: después de 8 vueltas todavía quedaba algo por abrir")
        return shut

    def beside(self, shut: list, done: list) -> list:
        near = self.lines.query(done, predicate="dwithin", distance=2 * alleys.REACH)[1]
        return list({r.key: r for r in [*shut, *(self.rows[i] for i in np.unique(near))]}.values())

    def open_by_hand(self) -> None:
        """Las sendas medidas a mano, siempre: la planta que las pisa está mal, la haya medido alguien o no."""
        hand = {**self.ac, "minArea": self.ac["open"]["minArea"]}
        paths = [shapely.buffer(shapely.linestrings([self.ctx.frame.lonlat_to_local(q[1], q[0]) for q in w["line"]]), 0.5 * float(w["wide"])) for w in self.ac["open"]["paths"]]
        if paths:
            paths = shapely.union_all(paths)
            # Lo que asoma menos que la tolerancia del contorno ya está recortado; una esquina, por chica que sea, no: ahí se traba quien sube.
            for k in shapely.STRtree(self.plans.shapes).query(shapely.buffer(paths, -self.plans.simplify), predicate="intersects").tolist():
                if self.plans.where[k][1] >= 0 and shapely.area(shapely.intersection(self.plans.shapes[k], shapely.buffer(paths, -self.plans.simplify))) >= 0.02:
                    self.plans.trim(k, paths, hand)

    def open_footpaths(self) -> None:
        """Las peatonales de barrio (config/footpaths.json): una mancha no las tapa nunca, y una casa medida les deja paso donde
        la foto lo muestra."""
        foot = self.ac["footpaths"]
        half = 0.5 * float(foot["wide"])
        ribbons = [shapely.buffer(shapely.linestrings(np.reshape(r[8], (-1, 2))), max(half, float(r[1]))) for r in self.streets if r[0] == 1]
        passages = [shapely.buffer(shapely.linestrings([self.ctx.frame.lonlat_to_local(q[1], q[0]) for q in w]), half) for w in foot["open"]]
        for lanes, blobs in ((ribbons, True), (passages, False)):
            # Debajo de un puente no se abre nada: la senda que llega a uno se abre hasta donde empieza.
            lanes = [shapely.difference(lane, shapely.union_all(self.over.geometries[self.over.query(lane)])) for lane in shapely.difference(np.asarray(lanes, dtype=object), self.away)] if lanes else []
            lanes = [lane for lane in lanes if not lane.is_empty]
            crossed = defaultdict(list)
            for n, k in zip(*shapely.STRtree(self.plans.shapes).query(np.asarray(lanes, dtype=object), predicate="intersects").tolist(), strict=True):
                crossed[k].append(lanes[n])
            opened = 0
            for k, own in sorted(crossed.items()):
                lane = shapely.union_all(own)
                if self.plans.where[k][1] < 0 or (blobs and (not self.plans.guess[k] or len(self.fixed.query(self.plans.shapes[k], predicate="intersects")))):
                    continue
                if shapely.area(shapely.intersection(self.plans.shapes[k], shapely.buffer(lane, -self.plans.simplify))) >= 0.5:
                    opened += self.plans.trim(k, lane) is None
            log(f"  Peatonales: {opened} {'manchas' if blobs else 'casas medidas'} dejan paso")

    def clear_guesses(self) -> list:
        """Las manchas pierden además lo que pisan de una calle que ya tiene paso: ahí la calle existe, y la mancha no se midió.
        Donde la foto no muestra la calle (un techo la cubre, o los datos la traen corrida) se quedan. Devuelve las plantas
        de antes de las que cambiaron."""
        streets = [r for r in self.streets if r[0] >= self.ac["guess"]["minPriority"]]
        beyond = float(self.ac["guess"]["beyond"])
        paved = shapely.STRtree([shapely.buffer(shapely.linestrings(np.reshape(r[8], (-1, 2))), r[1] + beyond, cap_style="flat") for r in streets])
        spared = shapely.union_all([self.away, *(shapely.Point(*mid).buffer(0.5 * size + alleys.REACH) for mid, size in self.plans.report.unseen)])
        done = []
        for k in np.flatnonzero(self.plans.guess).tolist():
            near = paved.query(self.plans.shapes[k], predicate="intersects") if self.plans.where[k][1] >= 0 else []
            if not len(near) or len(self.over.query(self.plans.shapes[k], predicate="intersects")) or len(self.fixed.query(self.plans.shapes[k], predicate="intersects")):
                continue
            lane = shapely.difference(shapely.union_all(paved.geometries[near]), spared)
            was = self.plans.shapes[k]
            # Lo que asoma menos que la tolerancia del contorno ya está recortado.
            if shapely.area(shapely.intersection(was, shapely.buffer(lane, -self.plans.simplify))) >= 1 and self.plans.trim(k, lane) is None:
                done.append(was)
        return done


def step_alleys(ctx: Ctx) -> None:
    """Abre las calles chicas que la planta de un edificio tapa de lado a lado (ver alleys.py): donde no queda hueco
    para pasar y la foto aérea muestra la calle, la planta se recorta hasta el bordillo. Ningún edificio medido se borra; el
    que junta casas de los dos lados queda en dos. Las sendas de `buildings.alleys.open` (medidas a mano) se abren siempre, y las peatonales de barrio, según config/footpaths.json. Las manchas de `presence_fill` (`alleys.guessed`) pierden además lo que pisan
    de toda calle de clase `guess.minPriority` o más, y la que se queda sin casa se va. No mira gradas de estadio, los lugares de
    `buildings.alleys.skip` ni, entre las manchas, lo que `buildings.avenues.list` ya dejó con su planta.

    Trabaja sobre un mundo ya hecho y se puede correr otra vez sin que cambie nada. Rehace el horizonte y la oclusión de
    alrededor; después va `npm run streets`, que mira los edificios."""
    plans = Plans(ctx)
    lanes = Lanes(ctx, plans)
    lanes.open_by_hand()
    lanes.open_footpaths()
    shut = lanes.open_up(lanes.rows, plans.report)
    if done := lanes.clear_guesses():
        lanes.open_up(lanes.beside(shut, done), alleys.Report())
    plans.write()
    ctx.save_part("alleys", {})
    log("  " + " · ".join([f"{name}: {metres / 1000:.1f} km" for name, metres in plans.report.metres.items()]))
    log("  " + " · ".join(f"{name}: {n}" for name, n in plans.report.left.items()) + " | se dejan · " + " · ".join(f"{name}: {n}" for name, n in plans.kept.items()))
    if not plans.tiles:
        log("Callejones: nada por abrir")
        return
    shade_again(ctx, [(int(i), int(j)) for i, j in np.argwhere(plans.dirty)], plans.before)
    step_skyline(ctx)


# Lo que comparten los procesos de `shade_again` (se hereda al abrirlos).
SHADE: dict = {}


def shade_chunk(spot: tuple[int, int]) -> bool:
    """La oclusión de un chunk otra vez (ver `shade_again`)."""
    i, j = spot
    fr, ac, out, now, before, was = (SHADE[k] for k in ("frame", "ao", "out", "heightmap", "before", "was"))
    path = out / "ao" / f"{i}_{j}.webp"
    if not path.exists():
        return False
    res, unit = float(ac["resolution"]), float(ac["heightUnit"])
    distances = [float(d) for d in ac["distances"]]
    n, pad = round(fr.chunk / res), math.ceil(max(distances) / res)
    size, quantum = n + 2 * pad, float(ac["svfStep"])
    x0, z0 = fr.chunk_origin(i, j)
    wx0, wz0 = x0 - pad * res, z0 - pad * res
    gx, gz = np.meshgrid(wx0 + (np.arange(size) + 0.5) * res, wz0 + (np.arange(size) + 0.5) * res)

    def scan(texts: dict[Path, str], ground: Heightmap) -> tuple[np.ndarray, np.ndarray]:
        dem = ground.sample(gx.ravel(), gz.ravel()).reshape(size, size).astype(np.float32)
        shapes = []
        for near in itertools.product(range(i - 1, i + 2), range(j - 1, j + 2)):
            folder = out / "buildings" / f"{near[0]}_{near[1]}.json"
            for b in json.loads(texts.get(folder) or folder.read_text())["b"] if folder.exists() else []:
                shell, *holes = [np.reshape(r, (-1, 2)) for r in b[3:]]
                if len(shell) >= 3:
                    shapes.append((shapely.Polygon(shell, [h for h in holes if len(h) >= 3]), float(b[1])))
        shapes.sort(key=lambda s: s[1])
        top = dem
        if shapes:
            top = np.maximum(dem, rasterize(shapes, out_shape=(size, size), transform=Affine(res, 0, wx0, 0, res, wz0), fill=-1e9, dtype="float32"))
        return horizon_scan(top, dem[pad : pad + n, pad : pad + n], pad, res, int(ac["directions"]), distances)

    old = np.asarray(Image.open(path).convert("RGB"), dtype=np.float32)
    (svf0, h0), (svf1, h1) = scan(before, was), scan({}, now)
    moved = (np.abs(svf1 - svf0) > 1e-4) | (np.abs(h1 - h0) > 1e-3)
    if not moved.any():
        return False
    sky = np.round(svf1 * 255 / quantum) * quantum
    leafy = np.minimum(np.round((old[..., 1] + (svf1 - svf0) * 255) / quantum) * quantum, sky)
    new = np.stack([sky, leafy, np.round(h1 / unit)], axis=-1)
    done = np.where(moved[..., None], np.clip(new, 0, 255), old).astype(np.uint8)
    blob = io.BytesIO()
    Image.fromarray(done, "RGB").save(blob, "WEBP", lossless=True, method=int(ac["webpEffort"]), quality=100)
    return write_file(path, blob.getvalue())


def shade_again(ctx: Ctx, chunks: list[tuple[int, int]], before: dict[Path, str], was: Heightmap | None = None) -> None:
    """Oclusión ambiental de `chunks` después de cambiar edificios de un mundo ya hecho, sin el mosaico de copas:
    el cielo que tapan edificios y relieve se calcula de nuevo, y el que tapan además las copas cambia lo mismo.
    `before`: lo que decían los chunks de edificios que cambiaron; `was`: el relieve de antes, si también cambió."""
    now = load_heightmap(ctx)
    SHADE.update(frame=ctx.frame, ao=ctx.cfg["ao"], out=ctx.out, heightmap=now, before=before, was=was or now)
    with ProcessPoolExecutor(max_workers=min(3, os.cpu_count() or 1), mp_context=multiprocessing.get_context("fork")) as pool:
        done = sum(pool.map(shade_chunk, chunks, chunksize=4))
    SHADE.clear()
    log(f"Oclusión ambiental: {done} chunks de nuevo")
