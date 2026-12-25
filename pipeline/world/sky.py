"""Cuánto cielo se ve desde el suelo: los pasos `ao` y `deck_shade`."""

from __future__ import annotations

import io
import itertools
import json
import math
import os
import shutil
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
from pathlib import Path

import numpy as np
import shapely
from PIL import Image
from rasterio.features import rasterize
from rasterio.transform import Affine

import overpasses
from world.base import Ctx, Frame, load_heightmap, log, read_heightmap, write_file
from world.trees import canopy_raster

_AO_STATE: dict = {}


def _ao_worker_state(out: str, frame_dict: dict, canopy_path: str) -> dict:
    """Relieve y altura de copas: se cargan una vez por proceso."""
    if not _AO_STATE:
        _AO_STATE["hm"] = read_heightmap(Path(out), frame_dict["_heightmap"])
        _AO_STATE["canopy"] = np.load(canopy_path, mmap_mode="r")
        _AO_STATE["decks"] = open_decks(Path(out))
    return _AO_STATE


def open_decks(out: Path) -> list[tuple[np.ndarray, np.ndarray, float, float]]:
    """Tableros con aire debajo (las rampas van macizas): puntos (x, z, alto), qué tramos cuentan, medio ancho y espesor."""
    decks = []
    for b in json.loads((out / "bridges.json").read_text())["bridges"]:
        pts = np.asarray(b["pts"], dtype=np.float64).reshape(-1, 3)
        part = np.asarray(b["part"])
        hidden = np.asarray(b.get("open") or np.zeros(len(pts) - 1, dtype=int))[: len(pts) - 1] & overpasses.COVERED
        spans = (part[:-1] == 0) & (part[1:] == 0) & (hidden == 0) & (np.hypot(*np.diff(pts[:, :2], axis=0).T) > 1e-6)
        if spans.any():
            decks.append((pts, spans, 0.5 * float(b["width"]) + float(b["margin"]), float(b["deck"])))
    return decks


def deck_shade(decks: list, x: np.ndarray, z: np.ndarray, ground: np.ndarray, reach: float, clearance: list[float], bounce: float) -> np.ndarray:
    """Parte de la luz del cielo que le quitan al suelo los tableros que tiene encima o al lado (0…1, ponderada por el coseno).

    Cada tablero es una losa larga a su altura: tapa ½ (sen a + sen b), con a y b los ángulos desde la vertical
    hasta sus dos bordes. `bounce` de eso vuelve igual: la luz de lo soleado de alrededor, que rebota en la cara de
    abajo. Donde el aire de abajo no llega a `clearance` (m) no cuenta: ahí nadie ve el suelo, y oscurecería la
    calle que entra al puente."""
    total = np.zeros(x.shape)
    low, full = clearance
    for pts, spans, half, thick in decks:
        side = half + reach
        low_end, high_end = np.minimum(pts[:-1, :2], pts[1:, :2]), np.maximum(pts[:-1, :2], pts[1:, :2])
        close = spans & (high_end >= (x.min() - side, z.min() - side)).all(axis=1) & (low_end <= (x.max() + side, z.max() + side)).all(axis=1)
        if not close.any():
            continue
        best = np.full(x.shape, np.inf)
        off, top = np.zeros(x.shape), np.zeros(x.shape)
        for k in np.flatnonzero(close):
            (px, pz, py), (dx, dz, dy) = pts[k], pts[k + 1] - pts[k]
            length = math.hypot(dx, dz)
            along = ((x - px) * dx + (z - pz) * dz) / length
            on = np.clip(along, 0, length)
            across = np.abs((x - px) * dz - (z - pz) * dx) / length
            far = np.hypot(along - on, across)
            near = far < best
            best = np.where(near, far, best)
            off = np.where(near, across + np.abs(along - on), off)
            top = np.where(near, py + dy * on / length, top)
        rise = top - thick - ground
        air = np.clip((rise - low) / (full - low), 0, 1)
        rise = np.maximum(rise, low)
        edge = [v / np.hypot(v, rise) for v in (half + off, half - off)]
        total += np.where(best < side, 0.5 * (edge[0] + edge[1]) * air, 0)
    return np.minimum(total, 1) * (1 - bounce)


@lru_cache(maxsize=64)
def chunk_building_tops(out: str, i: int, j: int) -> tuple:
    """Techo (altura absoluta) y anillos de los edificios de un chunk."""
    f = Path(out) / "buildings" / f"{i}_{j}.json"
    return tuple((b[1], tuple(b[3:])) for b in json.loads(f.read_text())["b"]) if f.exists() else ()


def horizon_scan(
    surface: np.ndarray, ground: np.ndarray, pad: int, res: float, directions: int, distances: list[float]
) -> tuple[np.ndarray, np.ndarray]:
    """Cielo visible desde el suelo de cada celda y altura media de lo que lo tapa.

    Barre el horizonte en `directions` rumbos hasta la mayor de `distances` (m) sobre
    `surface` (alturas absolutas con un margen de `pad` celdas alrededor de `ground`). El
    cielo visible es el factor de vista de una superficie horizontal (ponderado por el coseno):
    promedio de cos² del ángulo del horizonte; 1 = cielo abierto. La altura es la de lo que
    marca el horizonte en cada rumbo, sobre el suelo de la celda.
    """
    n = ground.shape[0]
    svf = np.zeros((n, n), dtype=np.float32)
    height = np.zeros((n, n), dtype=np.float32)
    for k in range(directions):
        a = 2 * math.pi * k / directions
        best = np.zeros((n, n), dtype=np.float32)
        top = np.zeros((n, n), dtype=np.float32)
        seen: set[tuple[int, int]] = set()
        for d in distances:
            dx, dz = round(d * math.cos(a) / res), round(d * math.sin(a) / res)
            if (dx, dz) in seen or (dx == 0 and dz == 0):
                continue
            seen.add((dx, dz))
            rise = surface[pad + dz : pad + dz + n, pad + dx : pad + dx + n] - ground
            tan = rise / (math.hypot(dx, dz) * res)
            higher = tan > best
            best = np.where(higher, tan, best)
            top = np.where(higher, rise, top)
        svf += 1.0 / (1.0 + best * best)
        height += top
    return svf / directions, height / directions


def ao_chunk(args: tuple) -> tuple[int, int, bool]:
    """Proceso aparte: oclusión ambiental de un chunk (ver step_ao)."""
    i, j, frame_dict, ac, nodata, out, canopy_path, canopy_res = args
    fr = Frame(**{k: v for k, v in frame_dict.items() if not k.startswith("_")})
    state = _ao_worker_state(out, frame_dict, canopy_path)
    res = float(ac["resolution"])
    distances = [float(d) for d in ac["distances"]]
    n = round(fr.chunk / res)
    pad = math.ceil(max(distances) / res)
    size = n + 2 * pad
    x0, z0 = fr.chunk_origin(i, j)
    wx0, wz0 = x0 - pad * res, z0 - pad * res
    xs = wx0 + (np.arange(size) + 0.5) * res
    zs = wz0 + (np.arange(size) + 0.5) * res
    gx, gz = np.meshgrid(xs, zs)
    dem = state["hm"].sample(gx.ravel(), gz.ravel()).reshape(size, size).astype(np.float32)

    # Edificios del chunk y sus vecinos (los más altos encima), en alturas absolutas.
    tops = [t for di in (-1, 0, 1) for dj in (-1, 0, 1) for t in chunk_building_tops(out, i + di, j + dj)]
    shapes = []
    for top, rings in sorted(tops, key=lambda t: t[0]):
        shell, *holes = [np.asarray(r, dtype=np.float64).reshape(-1, 2) for r in rings]
        if len(shell) >= 3:
            shapes.append((shapely.Polygon(shell, [h for h in holes if len(h) >= 3]), float(top)))
    buildings = dem
    if shapes:
        roofs = rasterize(
            shapes, out_shape=(size, size), transform=Affine(res, 0, wx0, 0, res, wz0), fill=-1e9, dtype="float32"
        )
        buildings = np.maximum(dem, roofs)

    # Copas de árboles (altura sobre el suelo), del mosaico de altura de copas.
    canopy = state["canopy"]
    ci = np.clip(((xs - fr.xmin) / canopy_res).astype(int), 0, canopy.shape[1] - 1)
    cj = np.clip(((zs - fr.zmin) / canopy_res).astype(int), 0, canopy.shape[0] - 1)
    crown = np.asarray(canopy[np.ix_(cj, ci)], dtype=np.float32)
    crown[(crown == nodata) | (crown < float(ac["canopyMin"]))] = 0
    everything = np.maximum(buildings, dem + crown)

    ground = dem[pad : pad + n, pad : pad + n]
    svf_b, canyon = horizon_scan(buildings, ground, pad, res, int(ac["directions"]), distances)
    svf_a, _ = horizon_scan(everything, ground, pad, res, int(ac["directions"]), distances)
    inner = slice(pad, pad + n)
    shade = deck_shade(state["decks"], gx[inner, inner], gz[inner, inner], ground, **ac["decks"])
    svf_b, svf_a = svf_b * (1 - shade), svf_a * (1 - shade)
    if float(svf_a.min()) > float(ac["skipAbove"]):
        return i, j, False
    # Cuantizado en pasos de `svfStep`/255: la imagen comprime mucho mejor y, filtrada, no se nota.
    step = float(ac["svfStep"])
    svf = np.round(np.stack([svf_b, svf_a], axis=-1) * 255 / step) * step
    height = np.round(canyon / float(ac["heightUnit"]))[..., None]
    rgb = np.clip(np.concatenate([svf, height], axis=-1), 0, 255).astype(np.uint8)
    Image.fromarray(rgb, "RGB").save(
        Path(out) / "ao" / f"{i}_{j}.webp", lossless=True, method=int(ac["webpEffort"]), quality=100
    )
    return i, j, True


def step_ao(ctx: Ctx) -> None:
    """Oclusión ambiental precalculada: cuánto cielo ve el suelo en cada punto.

    Por chunk, una imagen WebP sin pérdida de `resolution` m por píxel: R = cielo visible entre edificios,
    relieve y tableros de puentes, G = lo mismo contando las copas de los árboles, B = altura media de lo que tapa
    el horizonte (en `heightUnit` m; las fachadas la usan para aclararse hacia arriba). El
    juego la aplica solo a la luz del cielo (la del sol ya tiene sus sombras). Los chunks a
    cielo abierto no llevan imagen.
    """
    fr = ctx.frame
    ac = ctx.cfg["ao"]
    canopy_path, canopy_res = canopy_raster(ctx)
    out_dir = ctx.out / "ao"
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True)
    frame_dict = {**fr.__dict__, "_heightmap": ctx.terrain_part()["heightmap"]}
    nodata = int(ctx.cfg["trees"]["canopy"]["nodata"])
    jobs = [
        (i, j, frame_dict, ac, nodata, str(ctx.out), str(canopy_path), canopy_res)
        for j in range(fr.nz)
        for i in range(fr.nx)
    ]
    workers = max(1, (os.cpu_count() or 2) - 1)
    index = []
    with ProcessPoolExecutor(max_workers=workers) as pool:
        for done, (i, j, written) in enumerate(pool.map(ao_chunk, jobs, chunksize=16), 1):
            if written:
                index.append([i, j])
            if done % 400 == 0 or done == len(jobs):
                log(f"  oclusión ambiental: {done}/{len(jobs)} chunks")
    size = sum(f.stat().st_size for f in out_dir.glob("*.webp"))
    log(f"Oclusión ambiental: {len(index)} chunks con sombra de cielo · {size / 1e6:.1f} MB")
    ctx.save_part(
        "ao",
        {
            "ao": {
                "url": "ao/{i}_{j}.webp",
                "resolution": float(ac["resolution"]),
                "texels": round(fr.chunk / float(ac["resolution"])),
                "heightUnit": float(ac["heightUnit"]),
                "chunks": sorted(index),
            }
        },
    )


def step_deck_shade(ctx: Ctx) -> None:
    """La sombra de cielo de los tableros (`deck_shade`) sobre la oclusión de un mundo ya hecho, sin rehacerla.

    `ao` entero vuelve a leer las copas del satélite, y el juego ya no tiene todos esos árboles (zonas despejadas,
    parques sembrados a mano): devuelve su sombra al suelo sin el árbol. Aquí la de las copas no se toca. Una vez
    por mundo: queda anotado en el manifest (`ao.decks`), y `overpasses` siempre sale de un mapa sin tableros."""
    fr, ac = ctx.frame, ctx.cfg["ao"]
    info = ctx.manifest()["ao"]
    if info.get("decks"):
        log("Sombra de los tableros: ya está en este mundo")
        return
    decks, ground = open_decks(ctx.out), load_heightmap(ctx)
    res, quantum = float(ac["resolution"]), float(ac["svfStep"])
    n = round(fr.chunk / res)
    index, touched = {tuple(c) for c in info["chunks"]}, 0
    near = set()
    for pts, _, half, _ in decks:
        side = half + float(ac["decks"]["reach"])
        for a, b in zip(pts[:-1, :2], pts[1:, :2]):
            i0, j0 = fr.chunk_of(*(np.minimum(a, b) - side))
            i1, j1 = fr.chunk_of(*(np.maximum(a, b) + side))
            near |= set(itertools.product(range(max(i0, 0), min(i1, fr.nx - 1) + 1), range(max(j0, 0), min(j1, fr.nz - 1) + 1)))
    for i, j in sorted(near):
        x0, z0 = fr.chunk_origin(i, j)
        gx, gz = np.meshgrid(x0 + (np.arange(n) + 0.5) * res, z0 + (np.arange(n) + 0.5) * res)
        shade = deck_shade(decks, gx, gz, ground.sample(gx.ravel(), gz.ravel()).reshape(n, n), **ac["decks"])
        path = ctx.out / "ao" / f"{i}_{j}.webp"
        old = np.asarray(Image.open(path).convert("RGB")) if (i, j) in index else np.full((n, n, 3), (255, 255, 0), np.uint8)
        done = old.copy()
        dark = np.round(old[..., :2] * (1 - shade[..., None]) / quantum) * quantum
        done[..., :2] = np.minimum(old[..., :2], dark)
        if (done == old).all() or ((i, j) not in index and done[..., 1].min() > 255 * float(ac["skipAbove"])):
            continue
        blob = io.BytesIO()
        Image.fromarray(done, "RGB").save(blob, "WEBP", lossless=True, method=int(ac["webpEffort"]), quality=100)
        write_file(path, blob.getvalue())
        index.add((i, j))
        touched += 1
    ctx.save_part("ao", {"ao": {**info, "decks": True, "chunks": sorted(map(list, index))}})
    log(f"Sombra de los tableros: {touched} chunks")
