"""Árboles del mapa de copas y de la foto: los pasos `trees` y `park_trees`."""

from __future__ import annotations

import json
import math
import os
import shutil
import zlib
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import rasterio
import shapely
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.transform import Affine
from rasterio.warp import reproject
from scipy import ndimage
from scipy.spatial import cKDTree

from world.base import (
    GDAL_ENV,
    ROOT,
    Ctx,
    Frame,
    chunk_building_rings,
    local_polygons_from_rings,
    log,
    polygon_parts,
    read_heightmap,
    write_file,
)
from world.imagery import fetch_tiles, lonlat_to_px, render_local
from world.osm import overpass_fetch
from world.parks import ground_features


def tile_quadkey(tx: int, ty: int, zoom: int) -> str:
    """Quadkey de Bing/Web Mercator para el tile (tx, ty) en `zoom`."""
    return "".join(str(((tx >> (zoom - 1 - b)) & 1) | (((ty >> (zoom - 1 - b)) & 1) << 1)) for b in range(zoom))


def canopy_raster(ctx: Ctx) -> tuple[Path, float]:
    """Mosaico de altura de copas (m, uint8) sobre el marco local, en caché como .npy.

    Fuente: Meta/WRI Global Canopy Height v2 (COG de 1,2 m en Web Mercator, un archivo por
    quadkey). Distingue árboles de césped y trae la altura real de cada copa.
    """
    cc = ctx.cfg["trees"]["canopy"]
    fr = ctx.frame
    res = float(cc["resolution"])
    key = zlib.crc32(json.dumps([fr.utm_bounds(), cc], sort_keys=True).encode())
    path = ctx.cache / f"canopy-{key:08x}.npy"
    if path.exists():
        return path, res
    w, s, e, n = fr.geo_bounds(0.0)
    z = int(cc["quadkeyZoom"])
    x0, y1 = lonlat_to_px(w, s, z, 1)
    x1, y0 = lonlat_to_px(e, n, z, 1)
    keys = [tile_quadkey(tx, ty, z) for tx in range(int(x0), int(x1) + 1) for ty in range(int(y0), int(y1) + 1)]
    nodata = int(cc["nodata"])
    out = np.full((round((fr.zmax - fr.zmin) / res), round((fr.xmax - fr.xmin) / res)), nodata, dtype=np.uint8)
    emin, _, _, nmax = fr.utm_bounds()
    with rasterio.Env(**GDAL_ENV):
        for qk in keys:
            log(f"Altura de copas: {qk}")
            tile = np.full_like(out, nodata)
            with rasterio.open(f"/vsicurl/{cc['urlTemplate'].format(quadkey=qk)}") as ds:
                reproject(
                    rasterio.band(ds, 1),
                    tile,
                    src_nodata=nodata,
                    dst_transform=Affine(res, 0, emin, 0, -res, nmax),
                    dst_crs=fr.projection,
                    dst_nodata=nodata,
                    resampling=Resampling.nearest,
                    num_threads=os.cpu_count() or 1,
                )
            valid = tile != nodata
            out[valid] = tile[valid]
    np.save(path, out)
    log(f"Altura de copas: {100 * float((out != nodata).mean()):.1f}% con dato")
    return path, res


_TREE_STATE: dict = {}


def _tree_worker_state(out: str, frame_dict: dict, canopy_path: str | None) -> dict:
    """Heightmap, agua y altura de copas se cargan una vez por proceso."""
    if not _TREE_STATE:
        _TREE_STATE["hm"] = read_heightmap(Path(out), frame_dict["_heightmap"], "solid")
        water = local_polygons_from_rings(json.loads((Path(out) / "water.json").read_text())["polygons"])
        _TREE_STATE["water"] = water
        _TREE_STATE["water_index"] = shapely.STRtree(water)
        _TREE_STATE["canopy"] = np.load(canopy_path, mmap_mode="r") if canopy_path else None
    return _TREE_STATE


def keep_off_roads(
    out: str, i: int, j: int, xs: np.ndarray, zs: np.ndarray, rc: dict, blocked_at
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Troncos que caen sobre la calzada: se corren al borde de la calle (la copa sigue
    tapando la calle, como en las avenidas arboladas). Si ahí chocan con otra calle, una
    casa u otro árbol, se descartan. Devuelve x, z y la máscara de árboles que quedan."""
    keep = np.ones(len(xs), dtype=bool)
    f = Path(out) / "roads" / f"{i}_{j}.json"
    recs = json.loads(f.read_text())["r"] if f.exists() else []
    if not recs or not len(xs):
        return xs, zs, keep
    lines = np.asarray([shapely.LineString(np.asarray(r[8]).reshape(-1, 2)) for r in recs], dtype=object)
    # Calzada más el estacionamiento del lado más ancho (campos 12 y 13 del registro de `roads`).
    edge = np.asarray([r[1] + (max(r[12], r[13]) if len(r) > 13 else 0.0) for r in recs]) + float(rc["clearance"])
    index = shapely.STRtree(shapely.buffer(lines, edge))
    hit_pt, hit_road = index.query(shapely.points(xs, zs), predicate="intersects")
    if not len(hit_pt):
        return xs, zs, keep
    moved, first = np.unique(hit_pt, return_index=True)
    road = hit_road[first]
    along = shapely.line_locate_point(lines[road], shapely.points(xs[moved], zs[moved]))
    axis = shapely.line_interpolate_point(lines[road], along)
    ax, az = shapely.get_x(axis), shapely.get_y(axis)
    dx, dz = xs[moved] - ax, zs[moved] - az
    # Justo sobre el eje no hay lado preferido: se usa la normal del tramo.
    ahead = shapely.line_interpolate_point(lines[road], along + float(rc["clearance"]))
    tx, tz = shapely.get_x(ahead) - ax, shapely.get_y(ahead) - az
    on_axis = np.hypot(dx, dz) < 1e-3
    dx, dz = np.where(on_axis, -tz, dx), np.where(on_axis, tx, dz)
    norm = np.maximum(np.hypot(dx, dz), 1e-6)
    xs, zs = xs.copy(), zs.copy()
    xs[moved] = ax + dx / norm * edge[road]
    zs[moved] = az + dz / norm * edge[road]
    still, _ = index.query(shapely.points(xs[moved], zs[moved]), predicate="within")
    keep[moved[np.unique(still)]] = False
    keep[moved[blocked_at(xs[moved], zs[moved])]] = False
    # Un árbol corrido no se amontona sobre otro que ya estaba en la vereda.
    fixed = np.setdiff1d(np.flatnonzero(keep), moved)
    if len(fixed):
        dist, _ = cKDTree(np.column_stack([xs[fixed], zs[fixed]])).query(np.column_stack([xs[moved], zs[moved]]))
        keep[moved[dist < float(rc["minSpacing"])]] = False
    return xs, zs, keep


def disk(radius_px: float) -> np.ndarray:
    r = math.ceil(radius_px)
    yy, xx = np.mgrid[-r : r + 1, -r : r + 1]
    return xx * xx + yy * yy <= radius_px * radius_px


def tree_chunk(args: tuple) -> tuple[int, int, int]:
    """Proceso aparte: árboles de un chunk.

    Cada copa es un máximo local del mapa de altura de copas (ventana que crece con la altura);
    su radio sale del área de copa más cercana a ese máximo y su color, de la foto satelital.
    """
    i, j, frame_dict, tc, im, cache, out, canopy_path, res = args
    fr = Frame(**{k: v for k, v in frame_dict.items() if not k.startswith("_")})
    state = _tree_worker_state(out, frame_dict, canopy_path)
    crown = tc["crown"]
    windows = sorted(tc["peakWindows"])
    x0, z0 = fr.chunk_origin(i, j)
    margin = max(r for _, r in windows) + float(crown["max"])
    full = state["canopy"]
    c0 = max(math.floor((x0 - margin - fr.xmin) / res), 0)
    r0 = max(math.floor((z0 - margin - fr.zmin) / res), 0)
    c1 = min(math.ceil((x0 + fr.chunk + margin - fr.xmin) / res), full.shape[1])
    r1 = min(math.ceil((z0 + fr.chunk + margin - fr.zmin) / res), full.shape[0])
    raw = np.asarray(full[r0:r1, c0:c1])
    chm = np.where(raw == tc["canopy"]["nodata"], 0, raw).astype(np.float32)
    wx, wz = fr.xmin + c0 * res, fr.zmin + r0 * res
    rows, cols = chm.shape

    # Ni sobre el agua ni dentro (o pegado) a un edificio: el mapa de copas es de 2011-2019.
    box = shapely.box(wx, wz, wx + cols * res, wz + rows * res)
    obstacles = list(state["water"][state["water_index"].query(box)])
    rings = [ring for di in (-1, 0, 1) for dj in (-1, 0, 1) for ring in chunk_building_rings(out, i + di, j + dj)]
    if rings:
        near = shapely.buffer(local_polygons_from_rings([list(x) for x in rings]), float(tc["buildingBuffer"]))
        obstacles += list(near[shapely.intersects(near, box)])
    blocked = np.zeros((rows, cols), dtype=bool)
    if obstacles:
        blocked = rasterize(
            [(geom, 1) for geom in obstacles],
            out_shape=(rows, cols),
            transform=Affine(res, 0, wx, 0, res, wz),
            fill=0,
            dtype="uint8",
        ).astype(bool)
    chm[blocked] = 0

    def blocked_at(xs: np.ndarray, zs: np.ndarray) -> np.ndarray:
        c = np.clip(((xs - wx) / res).astype(int), 0, cols - 1)
        r = np.clip(((zs - wz) / res).astype(int), 0, rows - 1)
        return blocked[r, c]

    smooth = ndimage.gaussian_filter(chm, float(tc["smoothSigmaPx"]))
    canopy = smooth >= float(tc["minHeight"])
    peaks = np.zeros_like(canopy)
    for k, (h_min, radius) in enumerate(windows):
        h_max = windows[k + 1][0] if k + 1 < len(windows) else math.inf
        local = smooth >= ndimage.maximum_filter(smooth, footprint=disk(radius / res))
        peaks |= canopy & local & (smooth >= h_min) & (smooth < h_max)
    labels, n = ndimage.label(peaks)
    path = Path(out) / "trees" / f"{i}_{j}.bin"
    if not n:
        return i, j, 0
    # Una meseta de varios píxeles es una sola copa.
    centers = np.rint(np.asarray(ndimage.center_of_mass(peaks, labels, range(1, n + 1)))).astype(int)
    pr, pc = centers[:, 0], centers[:, 1]
    seeds = np.zeros((rows, cols), dtype=np.int32)
    seeds[pr, pc] = np.arange(1, n + 1)
    dist, (nr, nc) = ndimage.distance_transform_edt(seeds == 0, return_indices=True)
    owner = seeds[nr, nc]
    in_crown = canopy & (dist * res <= float(crown["max"]))
    area = np.bincount(owner[in_crown], minlength=n + 1)[1:] * res * res
    radius = np.clip(np.sqrt(area / math.pi), float(crown["min"]), float(crown["max"]))
    height = ndimage.maximum_filter(chm, size=3)[pr, pc]
    xs = wx + (pc + 0.5) * res
    zs = wz + (pr + 0.5) * res
    core = (xs >= x0) & (xs < x0 + fr.chunk) & (zs >= z0) & (zs < z0 + fr.chunk) & (height >= tc["minHeight"])
    xs, zs, height, radius, area = xs[core], zs[core], height[core], radius[core], area[core]

    # Color real del follaje; si hoy la foto muestra algo claro (techo, losa) la copa ya no existe.
    size = round(fr.chunk / im["treesMetersPerPixel"])
    ppx = fr.chunk / size
    img = render_local(fr, im["treesZoom"], im["tileSize"], cache, (x0, z0, fr.chunk, fr.chunk), size, size)
    img = ndimage.uniform_filter(img.astype(np.float32), size=(tc["colorWindowPx"], tc["colorWindowPx"], 1))
    at_row = np.clip(((zs - z0) / ppx).astype(int), 0, size - 1)
    at_col = np.clip(((xs - x0) / ppx).astype(int), 0, size - 1)
    rgb = img[at_row, at_col]
    keep = rgb.mean(axis=1) <= tc["brightnessMax"]
    xs, zs, keep_roads = keep_off_roads(out, i, j, xs, zs, tc["roads"], blocked_at)
    keep &= keep_roads
    xs, zs, height, radius, area, rgb = xs[keep], zs[keep], height[keep], radius[keep], area[keep], rgb[keep]
    if len(xs) > tc["maxPerChunk"]:
        # Se quedan las copas más grandes, un poco más anchas para no abrir claros en el bosque.
        order = np.argsort(area)[::-1][: tc["maxPerChunk"]]
        grow = min(math.sqrt(area.sum() / max(area[order].sum(), 1e-6)), float(crown["maxInflate"]))
        xs, zs, height, area, rgb = xs[order], zs[order], height[order], area[order], rgb[order]
        radius = radius[order] * grow
    if not len(xs):
        return i, j, 0
    # La altura del mapa viene en metros enteros: se reparte dentro del metro para no ver escalones.
    rng = np.random.default_rng([tc["seed"], i, j])
    height = np.minimum(height + rng.uniform(-0.5, 0.5, len(height)), float(tc["maxHeight"]))
    ys = state["hm"].sample(xs, zs)
    np.column_stack([xs, ys, zs, height, radius, rgb / 255.0]).astype("<f4").tofile(path)
    return i, j, len(xs)


def step_trees(ctx: Ctx) -> None:
    """Árboles desde el mapa de altura de copas (dónde y qué tan altos) con el color de la foto."""
    fr = ctx.frame
    canopy_path, res = canopy_raster(ctx)
    out_dir = ctx.out / "trees"
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True)
    for old in ("trees.bin", "trees-color.bin"):
        (ctx.out / old).unlink(missing_ok=True)

    frame_dict = {**fr.__dict__, "_heightmap": ctx.terrain_part()["heightmap"]}
    jobs = [
        (i, j, frame_dict, ctx.cfg["trees"], ctx.cfg["imagery"], str(ctx.cache), str(ctx.out), str(canopy_path), res)
        for j in range(fr.nz)
        for i in range(fr.nx)
    ]
    workers = max(1, (os.cpu_count() or 2) - 1)
    index = []
    total = 0
    with ProcessPoolExecutor(max_workers=workers) as pool:
        for done, (i, j, count) in enumerate(pool.map(tree_chunk, jobs, chunksize=24), 1):
            if count:
                index.append([i, j, count])
                total += count
            if done % 400 == 0 or done == len(jobs):
                log(f"  árboles: {done}/{len(jobs)} chunks")
    log(f"Árboles: {total} en {len(index)} chunks")
    ctx.save_part(
        "trees",
        {"trees": {"url": "trees/{i}_{j}.bin", "stride": 8, "count": total, "chunks": sorted(index)}},
    )
    step_park_trees(ctx)


def ground_zones(folder: Path) -> list[tuple[str, Path]]:
    """Nombre y archivo de cada zona con suelo propio, en el mismo orden que el juego (`zoneFiles.ts`): las de los
    parques (`folder`) y las de los barrios, que se llaman como su carpeta."""
    zones = [(path.stem, path) for path in folder.glob("*.json")]
    zones += [(path.parent.name, path) for path in (ROOT / "config" / "districts").glob("*/ground.json")]
    return sorted(zones, key=lambda zone: f"{zone[0]}.json")


def park_areas(ctx: Ctx) -> object:
    """Parques, plazas y jardines de OSM donde la foto manda: sin canchas, sin las zonas que se plantan
    aparte (config/grounds/zones y el `ground.json` de cada barrio) y sin los de `photo.skip`."""
    pc = ctx.cfg["trees"]["photo"]
    fr = ctx.frame
    parks, pitches = ground_features(ctx)
    # El contorno que OSM dejó abierto se cierra en línea recta.
    elements = overpass_fetch(ctx, ctx.cfg["grounds"]["select"], "grounds", "parques y canchas")["elements"]
    for m in (m for el in elements for m in el.get("members", []) if m["ref"] in pc["closeWays"]):
        xy = fr.lonlat_to_local([p["lon"] for p in m["geometry"]], [p["lat"] for p in m["geometry"]])
        parks.append(shapely.make_valid(shapely.Polygon(np.column_stack(xy))))
    at = [shapely.Point(*map(float, fr.lonlat_to_local(lon, lat))) for lat, lon in (s["at"] for s in pc["skip"])]
    own = [
        shapely.make_valid(shapely.Polygon(level["polygon"]))
        for name, path in ground_zones(ROOT / pc["zonesDir"])
        if name not in pc["zonesFromPhoto"]
        for level in json.loads(path.read_text())["levels"]
    ]
    planted = shapely.union_all(np.asarray(own, dtype=object))
    # Un parque que es parte de una zona ya plantada queda entero como está, también en sus orillas.
    share = float(pc["zoneShare"])
    parks = [p for p in parks if not any(p.contains(q) for q in at) and p.intersection(planted).area < p.area * share]
    world = shapely.box(fr.xmin, fr.zmin, fr.xmax, fr.zmax)
    out = shapely.union_all(np.asarray([*(poly for *_, poly in pitches), planted], dtype=object))
    return shapely.intersection(shapely.difference(shapely.union_all(np.asarray(parks, dtype=object)), out), world)


def photo_crowns(img: np.ndarray, pc: dict) -> np.ndarray:
    """Copas que se ven en la foto: manchas verdes más oscuras que lo claro de su alrededor (césped,
    tierra o adoquín). Devuelve fila, columna y radio (m) de cada una."""
    res = float(pc["resolution"])
    soft = float(pc["smooth"]) / res
    img = ndimage.gaussian_filter(img.astype(np.float32), (soft, soft, 0))
    light = img @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
    bg = pc["background"]
    k = max(1, round(float(bg["step"]) / res))
    around = ndimage.percentile_filter(light[::k, ::k], bg["percentile"], footprint=disk(float(bg["radius"]) / (res * k)))
    around = ndimage.gaussian_filter(around, 2).repeat(k, 0).repeat(k, 1)[: light.shape[0], : light.shape[1]]
    leafy = (img[..., 1] - img[..., 0] > pc["green"]["overRed"]) & (img[..., 1] - img[..., 2] > pc["green"]["overBlue"])
    mask = ndimage.binary_opening((light < around * float(pc["ratio"])) & (light < float(pc["lightMax"])) & leafy)
    inside = ndimage.distance_transform_edt(mask) * res
    deep = ndimage.gaussian_filter(inside, float(pc["merge"]) / res)
    peaks = mask & (deep >= ndimage.maximum_filter(deep, footprint=disk(float(pc["apart"]) / res)))
    labels, n = ndimage.label(peaks)
    if not n:
        return np.zeros((0, 3))
    centers = np.rint(np.asarray(ndimage.center_of_mass(peaks, labels, range(1, n + 1)))).astype(int)
    seeds = np.zeros(mask.shape, dtype=np.int32)
    seeds[centers[:, 0], centers[:, 1]] = np.arange(1, n + 1)
    dist, (nr, nc) = ndimage.distance_transform_edt(seeds == 0, return_indices=True)
    near = mask & (dist * res <= float(pc["crown"]["max"]))
    area = np.bincount(seeds[nr, nc][near], minlength=n + 1)[1:] * res * res
    radius = np.minimum(np.sqrt(area / math.pi), float(pc["crown"]["max"]))
    keep = radius >= float(pc["crown"]["min"])
    return np.column_stack([centers, radius])[keep]


def park_tree_chunk(args: tuple) -> tuple[int, int, int, int]:
    """Proceso aparte: árboles de los parques de un chunk que la foto ve y el mapa de copas no.

    El mapa de copas es de 2011-2019 y los parques nuevos o replantados salen casi vacíos. Van al final
    del archivo del chunk, después de los `base` del paso `trees`, que no cambian de lugar ni de orden
    (config/streets los nombra por su número). Devuelve i, j, `base` y cuántos se agregaron."""
    i, j, base, area_wkb, frame_dict, tc, im, cache, out, thickets = args
    fr = Frame(**{k: v for k, v in frame_dict.items() if not k.startswith("_")})
    pc = tc["photo"]
    res = float(pc["resolution"])
    x0, z0 = fr.chunk_origin(i, j)
    path = Path(out) / "trees" / f"{i}_{j}.bin"
    old = np.fromfile(path, dtype="<f4").reshape(-1, 8)[:base] if path.exists() else np.zeros((0, 8), dtype="<f4")
    area = shapely.from_wkb(area_wkb)
    margin = math.ceil(float(pc["background"]["radius"]) + float(pc["crown"]["max"]))
    ax, az, bx, bz = area.bounds
    ax, az = max(math.floor(ax), x0) - margin, max(math.floor(az), z0) - margin
    bx, bz = min(math.ceil(bx), x0 + fr.chunk) + margin, min(math.ceil(bz), z0 + fr.chunk) + margin
    size = round((bx - ax) / res), round((bz - az) / res)
    img = render_local(fr, pc["zoom"], im["tileSize"], cache, (ax, az, bx - ax, bz - az), *size)
    found = photo_crowns(img, pc)
    rows, cols = found[:, 0].astype(int), found[:, 1].astype(int)
    xs, zs, radius = ax + (cols + 0.5) * res, az + (rows + 0.5) * res, found[:, 2]
    rgb = ndimage.uniform_filter(img.astype(np.float32), size=(5, 5, 1))[rows, cols]

    rings = [ring for di in (-1, 0, 1) for dj in (-1, 0, 1) for ring in chunk_building_rings(out, i + di, j + dj)]
    houses = local_polygons_from_rings([list(x) for x in rings]) if rings else np.zeros(0, dtype=object)
    state = _tree_worker_state(out, frame_dict, None)
    water = state["water"][state["water_index"].query(area)]
    solid = shapely.STRtree(np.concatenate([shapely.buffer(houses, float(tc["buildingBuffer"])), water]))

    def blocked_at(px: np.ndarray, pz: np.ndarray) -> np.ndarray:
        hit = np.ones(len(px), dtype=bool)
        points = shapely.points(px, pz)
        hit[:] = ~shapely.contains(area, points)
        hit[np.unique(solid.query(points, predicate="intersects")[0])] = True
        return hit

    keep = ~blocked_at(xs, zs) & (xs >= x0) & (xs < x0 + fr.chunk) & (zs >= z0) & (zs < z0 + fr.chunk)
    # Los que el mapa de copas ya trae, no se repiten.
    if len(old):
        near = cKDTree(old[:, [0, 2]]).query_ball_point(np.column_stack([xs, zs]), float(tc["crown"]["max"]))
        for t, ids in enumerate(near):
            if ids and (np.hypot(old[ids, 0] - xs[t], old[ids, 2] - zs[t]) < np.maximum(old[ids, 4], radius[t]) * float(pc["inCrown"])).any():
                keep[t] = False
    xs, zs, keep_roads = keep_off_roads(out, i, j, xs, zs, pc["roads"], blocked_at)
    keep &= keep_roads
    xs, zs, radius, rgb = xs[keep], zs[keep], radius[keep], rgb[keep]
    # De la copa más ancha a la más angosta; la que nace dentro de otra es la misma, o su sombra.
    order = np.argsort(-radius, kind="stable")
    if len(order):
        touching = cKDTree(np.column_stack([xs, zs])).query_ball_point(np.column_stack([xs, zs]), radius * float(pc["inCrown"]))
        gone = np.zeros(len(order), dtype=bool)
        for t in order:
            if not gone[t]:
                gone[[k for k in touching[t] if k != t and radius[k] <= radius[t]]] = True
        order = order[~gone[order]]
    order = order[: int(pc["maxPerChunk"])]
    xs, zs, radius, rgb = xs[order], zs[order], radius[order], rgb[order]
    rng = np.random.default_rng([tc["seed"], i, j, 18])
    spread = float(pc["heightSpread"])
    height = np.interp(radius, *np.array(pc["heightByCrown"], dtype=float).T) * rng.uniform(1 - spread, 1 + spread, len(radius))
    new = np.column_stack([xs, zs, height, radius, rgb / 255.0])
    for thicket, ring_wkb in zip(pc["thickets"], thickets):
        here = shapely.intersection(shapely.from_wkb(ring_wkb), area)
        if here.is_empty:
            continue
        # Monte cerrado: entre los árboles, una mata por celda, en su punto más oscuro (su sombra). Lleva el
        # radio en negativo: el juego la dibuja sin tronco.
        step = max(1, round(float(thicket["every"]) / res))
        soft = ndimage.gaussian_filter(img.astype(np.float32), (1, 1, 0))
        light = soft @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
        leafy = (soft[..., 1] - soft[..., 0] > pc["green"]["overRed"]) & (soft[..., 1] - soft[..., 2] > pc["green"]["overBlue"])
        light = np.where(leafy, light, 255.0)
        h, w = light.shape[0] // step * step, light.shape[1] // step * step
        cells = light[:h, :w].reshape(h // step, step, w // step, step).swapaxes(1, 2).reshape(h // step, w // step, -1)
        darkest = cells.argmin(axis=2)
        cr, cc = np.nonzero(cells.min(axis=2) < float(thicket["lightMax"]))
        rows, cols = cr * step + darkest[cr, cc] // step, cc * step + darkest[cr, cc] % step
        bx, bz = ax + (cols + 0.5) * res, az + (rows + 0.5) * res
        ok = shapely.contains_xy(here, bx, bz) & ~blocked_at(bx, bz) & (bx >= x0) & (bx < x0 + fr.chunk) & (bz >= z0) & (bz < z0 + fr.chunk)
        bx, bz, clear = keep_off_roads(out, i, j, bx, bz, pc["roads"], blocked_at)
        tone = ndimage.uniform_filter(img.astype(np.float32), size=(5, 5, 1))[rows, cols]
        size = rng.uniform(0, 1, len(bx))
        r = np.interp(size, [0, 1], thicket["radius"])
        others = np.vstack([old[:, [0, 2, 4]], new[:, [0, 1, 3]]])
        ok &= clear
        if len(others):
            tree = cKDTree(others[:, :2])
            for t in np.flatnonzero(ok):
                ids = tree.query_ball_point([bx[t], bz[t]], float(tc["crown"]["max"]))
                if ids and (np.hypot(others[ids, 0] - bx[t], others[ids, 1] - bz[t]) < others[ids, 2] * float(thicket["gap"])).any():
                    ok[t] = False
        height = np.interp(size, [0, 1], thicket["height"])
        new = np.vstack([new, np.column_stack([bx, bz, height, -r, tone / 255.0])[ok]])
    ys = state["hm"].sample(new[:, 0], new[:, 1])
    new = np.column_stack([new[:, 0], ys, new[:, 1:]]).astype("<f4")
    if len(old) or len(new):
        write_file(path, np.vstack([old, new]).tobytes())
    return i, j, len(old), len(new)


def step_park_trees(ctx: Ctx) -> None:
    """Completa los árboles de todos los parques y plazas con los que ve la foto satelital de hoy."""
    fr = ctx.frame
    pc = ctx.cfg["trees"]["photo"]
    part = ctx.parts / "trees.json"
    info = json.loads((part if part.exists() else ctx.out / "manifest.json").read_text())["trees"]
    base = {(i, j): n for i, j, n, *_ in info["chunks"]}
    parks = park_areas(ctx)
    tree = shapely.STRtree(polygon_parts(np.asarray([parks], dtype=object)))
    frame_dict = {**fr.__dict__, "_heightmap": ctx.terrain_part()["heightmap"]}
    thickets = []
    for thicket in pc["thickets"]:
        lat, lon = np.array(thicket["ring"], dtype=float).T
        thickets.append(shapely.to_wkb(shapely.Polygon(np.column_stack(fr.lonlat_to_local(lon, lat)))))
    jobs, tiles = [], set()
    margin = float(pc["background"]["radius"]) + float(pc["crown"]["max"]) + 1
    for i in range(fr.nx):
        for j in range(fr.nz):
            x0, z0 = fr.chunk_origin(i, j)
            box = shapely.box(x0, z0, x0 + fr.chunk, z0 + fr.chunk)
            here = tree.query(box, predicate="intersects")
            if not len(here):
                if (i, j) in base:
                    path = ctx.out / info["url"].format(i=i, j=j)
                    rows = path.read_bytes()
                    write_file(path, rows[: base[i, j] * info["stride"] * 4])
                    jobs.append((i, j, base[i, j]))
                continue
            area = shapely.intersection(shapely.union_all(tree.geometries[here]), box)
            ax, az, bx, bz = area.bounds
            lon, lat = fr.local_to_lonlat([ax - margin, bx + margin], [bz + margin, az - margin])
            px, py = lonlat_to_px(lon, lat, pc["zoom"], 1)
            tiles |= {(x, y) for x in range(int(px[0]), int(px[1]) + 1) for y in range(int(py[1]), int(py[0]) + 1)}
            jobs.append((i, j, base.get((i, j), 0), shapely.to_wkb(area), frame_dict, ctx.cfg["trees"], ctx.cfg["imagery"], str(ctx.cache), str(ctx.out), thickets))
    failed = fetch_tiles(ctx, pc["zoom"], sorted(tiles))
    if failed:
        log(f"  Aviso: {failed} tiles z{pc['zoom']} no se pudieron descargar")
    chunks = {(i, j): [i, j, n] for i, j, n in (job for job in jobs if len(job) == 3)}
    jobs = [job for job in jobs if len(job) > 3]
    with ProcessPoolExecutor(max_workers=min(3, os.cpu_count() or 1)) as pool:
        for i, j, n, more in pool.map(park_tree_chunk, jobs, chunksize=8):
            if n or more:
                chunks[i, j] = [i, j, n, more] if more else [i, j, n]
    added = sum(c[3] for c in chunks.values() if len(c) > 3)
    log(f"Árboles de parques vistos en la foto: {added} en {sum(len(c) > 3 for c in chunks.values())} chunks")
    ctx.save_part("trees", {"trees": {**info, "chunks": sorted(chunks.values())}})
