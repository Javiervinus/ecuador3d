"""Techos de teja o losa: el paso `roofs`."""

from __future__ import annotations

import json
import warnings

import numpy as np
import shapely

from world.base import Ctx, log, write_file
from world.imagery import download_tiles
from world.parks import sample_tiles

# Contrato con src/world/buildingFormat.ts (ROOF_KIND); la losa plana no se lista.
ROOF_GABLE = 1
ROOF_HIP = 2


def stable_random(seed: np.ndarray, salt: int) -> np.ndarray:
    """Pseudoaleatorio estable (0..1) a partir de la semilla de cada edificio."""
    x = np.sin(seed * 12.9898 + salt * 78.233) * 43758.5453
    return x - np.floor(x)


def hue_sat_val(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Tono en grados (-180..180, 0 = rojo), saturación y valor de colores RGB 0..255."""
    c = rgb / 255.0
    r, g, b = c[:, 0], c[:, 1], c[:, 2]
    mx, mn = c.max(axis=1), c.min(axis=1)
    d = mx - mn
    safe = np.where(d > 0, d, 1)
    sector = np.where(mx == r, ((g - b) / safe) % 6, np.where(mx == g, (b - r) / safe + 2, (r - g) / safe + 4))
    hue = (np.where(d > 0, sector, 0) * 60 + 180) % 360 - 180
    sat = np.divide(d, mx, out=np.zeros_like(d), where=mx > 0)
    return hue, sat, mx


def step_roofs(ctx: Ctx) -> None:
    """Techos de teja (a dos o cuatro aguas) donde la foto muestra teja sobre una casa; losa en el resto.

    Agrega a cada chunk de edificios la lista "r": [índice, tipo, ángulo de la cumbrera, pendiente,
    altura de la cumbrera]. Si se rehace el paso `buildings`, hay que correr este de nuevo.
    """
    rc = ctx.cfg["buildings"]["roofs"]
    failed = download_tiles(ctx, rc["zoom"])
    if failed:
        log(f"  Aviso: {failed} tiles z{rc['zoom']} no se pudieron descargar (esos edificios quedan con losa)")
    tile = rc["tile"]
    offsets = np.asarray(rc["sampleOffsets"], dtype=np.float64)
    grid = np.array([(a, b) for a in offsets for b in offsets])
    total = pitched = hips = 0
    for path in sorted((ctx.out / "buildings").glob("*.json")):
        data = json.loads(path.read_text())
        data.pop("r", None)
        items = data["b"]
        n = len(items)
        total += n
        if n:
            polys = np.array(
                [shapely.Polygon(np.asarray(b[3], dtype=np.float64).reshape(-1, 2)) for b in items], dtype=object
            )
            y0 = np.array([b[0] for b in items], dtype=np.float64)
            y1 = np.array([b[1] for b in items], dtype=np.float64)
            seeds = np.array([b[2] for b in items], dtype=np.float64)
            solid = np.array([len(b) == 4 for b in items])
            area = shapely.area(polys)
            # Rectángulo orientado mínimo: da la forma, el lado largo (cumbrera) y dónde mirar la foto.
            with warnings.catch_warnings(), np.errstate(divide="ignore", invalid="ignore"):
                warnings.simplefilter("ignore")
                env = shapely.oriented_envelope(polys)
            is_rect = shapely.get_type_id(env) == 3
            corners = np.full((n, 4, 2), np.nan)
            if is_rect.any():
                ring = shapely.get_coordinates(shapely.get_exterior_ring(env[is_rect]))
                corners[is_rect] = ring.reshape(-1, 5, 2)[:, :4]
            e1 = corners[:, 1] - corners[:, 0]
            e2 = corners[:, 2] - corners[:, 1]
            l1, l2 = np.hypot(e1[:, 0], e1[:, 1]), np.hypot(e2[:, 0], e2[:, 1])
            along = np.where((l1 >= l2)[:, None], e1, e2)
            half_w, half_l = np.minimum(l1, l2) / 2, np.maximum(l1, l2) / 2
            with np.errstate(divide="ignore", invalid="ignore"):
                rect = area / (l1 * l2)
                aspect = half_l / half_w
            # Las filas de gradería de un estadio (lista "g") no son casas.
            stand = np.zeros(n, dtype=bool)
            stand[data.get("g", [])] = True
            house = (
                solid
                & ~stand
                & is_rect
                & (area >= rc["minArea"])
                & (area <= rc["maxArea"])
                & (rect >= rc["minRectangularity"])
                & (aspect <= rc["maxAspect"])
                & (y1 - y0 <= rc["maxHeight"])
            )
            chosen = np.zeros(0, dtype=np.int64)
            if house.any():
                idx = np.flatnonzero(house)
                center = corners[idx].mean(axis=1)
                pts = (
                    center[:, None, :]
                    + grid[None, :, :1] * e1[idx][:, None, :]
                    + grid[None, :, 1:] * e2[idx][:, None, :]
                )
                flat = pts.reshape(-1, 2)
                owner = np.repeat(idx, len(grid))
                inside = shapely.contains_xy(polys[owner], flat[:, 0], flat[:, 1])
                rgb = sample_tiles(ctx, flat[inside, 0], flat[inside, 1], rc["zoom"]).astype(np.float64)
                own = owner[inside][rgb[:, 0] >= 0]
                rgb = rgb[rgb[:, 0] >= 0]
                order = np.argsort(own, kind="stable")
                own, rgb = own[order], rgb[order]
                cuts = np.flatnonzero(np.diff(own)) + 1
                owners = [g[0] for g in np.split(own, cuts) if len(g)]
                if owners:
                    med = np.array([np.median(g, axis=0) for g in np.split(rgb, cuts) if len(g)])
                    hue, sat, val = hue_sat_val(med)
                    tiled = (
                        (hue >= tile["hueMin"])
                        & (hue <= tile["hueMax"])
                        & (sat >= tile["minSaturation"])
                        & (val >= tile["minValue"])
                    )
                    chosen = np.asarray(owners, dtype=np.int64)[tiled]
            if len(chosen):
                hip = (aspect[chosen] <= rc["hipMaxAspect"]) & (stable_random(seeds[chosen], 1) < rc["hipShare"])
                lo, hi = rc["slopeDeg"]
                slope = np.tan(np.radians(lo + (hi - lo) * stable_random(seeds[chosen], 2)))
                # La altura medida queda a media agua: cumbrera por encima, alero por debajo.
                ridge = y1[chosen] + rc["ridgeAboveMeasured"] * slope * half_w[chosen]
                angle = np.arctan2(along[chosen, 1], along[chosen, 0])
                data["r"] = [
                    [int(k), ROOF_HIP if h else ROOF_GABLE, round(float(a), 4), round(float(s), 3), round(float(y), 2)]
                    for k, h, a, s, y in zip(chosen, hip, angle, slope, ridge, strict=True)
                ]
                pitched += len(chosen)
                hips += int(hip.sum())
        write_file(path, json.dumps(data, separators=(",", ":")))
    log(f"Techos de teja: {pitched} de {total} edificios ({pitched / max(total, 1):.1%}), {hips} a cuatro aguas")
    ctx.save_part("roofs", {"roofs": {"pitched": pitched, "hip": hips, "buildings": total}})
