"""La foto satelital y sus teselas: el paso `imagery`."""

from __future__ import annotations

import io
import math
import shutil
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

from world.base import Ctx, Frame, cached_download, log, write_file


def lonlat_to_px(lon, lat, zoom: int, tile_size: int):
    scale = (2**zoom) * tile_size
    lat_r = np.radians(np.asarray(lat))
    x = (np.asarray(lon) + 180.0) / 360.0 * scale
    y = (1.0 - np.log(np.tan(lat_r) + 1.0 / np.cos(lat_r)) / math.pi) / 2.0 * scale
    return x, y


def tile_path(cache: Path, z: int, x: int, y: int) -> Path:
    """Misma estructura que usa el proxy de tiles del juego (server/tileProxy.ts)."""
    return cache / "imagery" / str(z) / str(x) / f"{y}.jpg"


@lru_cache(maxsize=512)
def load_tile(cache: str, z: int, x: int, y: int, tile_size: int) -> np.ndarray | None:
    p = tile_path(Path(cache), z, x, y)
    if not p.exists():
        return None
    try:
        return np.asarray(Image.open(p).convert("RGB"))[:tile_size, :tile_size]
    except OSError:
        return None


def render_local(
    fr: Frame, zoom: int, tile_size: int, cache: str, rect: tuple[float, float, float, float], out_w: int, out_h: int
) -> np.ndarray:
    """Reproyecta tiles Web Mercator (en caché) a una imagen alineada al marco local.

    rect = (x0, z0, ancho_m, alto_m); la fila 0 es el borde norte (z0).
    """
    x0, z0, width_m, height_m = rect
    grid = 65
    gx, gz = np.meshgrid(
        x0 + np.linspace(0.5 / out_w, 1 - 0.5 / out_w, grid) * width_m,
        z0 + np.linspace(0.5 / out_h, 1 - 0.5 / out_h, grid) * height_m,
    )
    lon, lat = fr.local_to_lonlat(gx, gz)
    px, py = lonlat_to_px(lon, lat, zoom, tile_size)
    # La proyección es suave: se calcula exacta en una grilla gruesa y se interpola.
    rr, cc = np.meshgrid(np.linspace(0, grid - 1, out_h), np.linspace(0, grid - 1, out_w), indexing="ij")
    full_px = ndimage.map_coordinates(px, [rr, cc], order=1)
    full_py = ndimage.map_coordinates(py, [rr, cc], order=1)
    tx0, tx1 = int(full_px.min() // tile_size), int(full_px.max() // tile_size)
    ty0, ty1 = int(full_py.min() // tile_size), int(full_py.max() // tile_size)
    mosaic = np.empty(((ty1 - ty0 + 1) * tile_size, (tx1 - tx0 + 1) * tile_size, 3), dtype=np.uint8)
    mosaic[:] = (96, 104, 92)
    for tx in range(tx0, tx1 + 1):
        for ty in range(ty0, ty1 + 1):
            tile = load_tile(cache, zoom, tx, ty, tile_size)
            if tile is not None:
                r0, c0 = (ty - ty0) * tile_size, (tx - tx0) * tile_size
                mosaic[r0 : r0 + tile.shape[0], c0 : c0 + tile.shape[1]] = tile
    coords = [full_py - ty0 * tile_size - 0.5, full_px - tx0 * tile_size - 0.5]
    out = np.empty((out_h, out_w, 3), dtype=np.uint8)
    for ch in range(3):
        band = ndimage.map_coordinates(mosaic[..., ch].astype(np.float32), coords, order=1, mode="nearest")
        out[..., ch] = np.clip(band, 0, 255).astype(np.uint8)
    return out


def download_tiles(ctx: Ctx, zoom: int) -> int:
    """Descarga (con caché) los tiles de un zoom que cubren el mundo. Devuelve cuántos faltaron."""
    im = ctx.cfg["imagery"]
    ts = im["tileSize"]
    w, s, e, n = ctx.frame.geo_bounds(0.001)
    x0, y1 = lonlat_to_px(w, s, zoom, ts)
    x1, y0 = lonlat_to_px(e, n, zoom, ts)
    tiles = [
        (tx, ty) for tx in range(int(x0 // ts), int(x1 // ts) + 1) for ty in range(int(y0 // ts), int(y1 // ts) + 1)
    ]
    return fetch_tiles(ctx, zoom, tiles)


def fetch_tiles(ctx: Ctx, zoom: int, tiles: list[tuple[int, int]]) -> int:
    im = ctx.cfg["imagery"]
    todo = [t for t in tiles if not tile_path(ctx.cache, zoom, *t).exists()]
    log(f"Imagen z{zoom}: {len(tiles)} tiles ({len(todo)} por descargar)")

    def fetch(t: tuple[int, int]) -> bool:
        try:
            cached_download(ctx, im["urlTemplate"].format(z=zoom, x=t[0], y=t[1]), tile_path(ctx.cache, zoom, *t))
            return True
        except Exception:  # noqa: BLE001 — un tile faltante se rellena con color neutro
            return False

    failed = 0
    with ThreadPoolExecutor(max_workers=im["concurrency"]) as pool:
        for k, ok in enumerate(pool.map(fetch, todo), 1):
            failed += 0 if ok else 1
            if k % 500 == 0:
                log(f"  {k}/{len(todo)} tiles")
    return failed


def step_imagery(ctx: Ctx) -> None:
    """Foto general del mundo (lejos + minimapa) y tiles para detectar árboles.

    La imagen de alta resolución NO se pre-hornea: el juego la pide bajo demanda al
    proxy local (server/tileProxy.ts), que comparte esta misma caché.
    """
    im = ctx.cfg["imagery"]
    ov = im["overview"]
    fr = ctx.frame
    for zoom in (ov["zoom"], im["treesZoom"]):
        failed = download_tiles(ctx, zoom)
        if failed:
            log(f"  Aviso: {failed} tiles z{zoom} no se pudieron descargar")

    width_m, height_m = fr.xmax - fr.xmin, fr.zmax - fr.zmin
    scale = ov["maxSize"] / max(width_m, height_m)
    out_w, out_h = round(width_m * scale), round(height_m * scale)
    img = render_local(
        fr, ov["zoom"], im["tileSize"], str(ctx.cache), (fr.xmin, fr.zmin, width_m, height_m), out_w, out_h
    )
    blob = io.BytesIO()
    Image.fromarray(img).save(blob, "JPEG", quality=im["jpegQuality"], optimize=True)
    write_file(ctx.out / "overview.jpg", blob.getvalue())

    # Restos del formato anterior (texturas pre-horneadas por chunk).
    for old in ("imagery", "minimap.jpg"):
        target = ctx.out / old
        if target.is_dir():
            shutil.rmtree(target)
        elif target.exists():
            target.unlink()
    log(f"Vista general {out_w}×{out_h} px ({width_m / out_w:.1f} m/px)")
    ctx.save_part(
        "imagery",
        {
            "imagery": {"attribution": im["attribution"]},
            "overview": {"url": "overview.jpg", "width": out_w, "height": out_h},
        },
    )
