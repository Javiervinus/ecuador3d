"""Agua y relieve: los pasos `water` y `terrain`."""

from __future__ import annotations

import itertools
import json
import math

import numpy as np
import rasterio
import shapely
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.merge import merge
from rasterio.transform import Affine
from rasterio.warp import reproject
from scipy import ndimage, sparse
from scipy.sparse.linalg import spsolve as sparse_solve

from world.base import (
    HEIGHTMAP_FORMAT,
    Ctx,
    Frame,
    cached_download,
    decode_heightmap,
    encode_heightmap,
    local_bounds_box,
    log,
    overture_table,
    polygon_parts,
    polygon_rings,
    to_local_geoms,
    wkb_array,
    write_file,
)


def step_water(ctx: Ctx) -> None:
    """Agua de Overture unida en polígonos sin superposiciones, separada en ríos de agua dulce
    (los de `freshNames`: Guayas, Daule, Babahoyo; llevan lechuguines) y el resto (esteros,
    brazos de mar, lagos). `fresh` dice cuál es cuál, polígono por polígono."""
    wc = ctx.cfg["water"]
    table = overture_table(ctx, "water", ["id", "subtype", "class", "geometry", "names"])
    geoms = shapely.from_wkb(wkb_array(table))
    classes = set(wc["classes"])
    cls = table.column("class").to_pylist() if "class" in table.column_names else [None] * len(geoms)
    sub = table.column("subtype").to_pylist() if "subtype" in table.column_names else [None] * len(geoms)
    names = table.column("names").to_pylist() if "names" in table.column_names else [None] * len(geoms)
    types = shapely.get_type_id(geoms)
    keep = np.array(
        [(t in (3, 6)) and (c in classes or s in classes) for t, c, s in zip(types, cls, sub, strict=True)], dtype=bool
    )
    fresh_names = [n.lower() for n in wc["freshNames"]]
    is_fresh = np.array(
        [any(f in ((n or {}).get("primary") or "").lower() for f in fresh_names) for n in names], dtype=bool
    )
    frame_box = local_bounds_box(ctx.frame)
    local = shapely.make_valid(to_local_geoms(ctx, geoms[keep]))
    merged = shapely.intersection(shapely.union_all(local), frame_box)
    fresh_local = shapely.make_valid(to_local_geoms(ctx, geoms[keep & is_fresh]))
    fresh = shapely.intersection(merged, shapely.union_all(fresh_local)) if len(fresh_local) else shapely.Polygon()
    rest = shapely.difference(merged, fresh)
    polys: list = []
    kinds: list[int] = []
    for kind, part in ((1, fresh), (0, rest)):
        part = shapely.simplify(part, wc["simplifyTolerance"], preserve_topology=True)
        for p in polygon_parts(np.array([part])):
            if p.area >= wc["minArea"]:
                polys.append(p)
                kinds.append(kind)
    write_file(
        ctx.out / "water.json",
        json.dumps({"polygons": [polygon_rings(p) for p in polys], "fresh": kinds}, separators=(",", ":")),
    )
    area_km2 = sum(p.area for p in polys) / 1e6
    fresh_km2 = sum(p.area for p, k in zip(polys, kinds, strict=True) if k) / 1e6
    log(f"Agua: {len(polys)} polígonos, {area_km2:.2f} km² ({fresh_km2:.2f} km² de río de agua dulce)")
    ctx.save_part("water", {"water": {"url": "water.json", "polygons": len(polys)}})


def dem_tile_names(tc: dict, bounds: tuple[float, float, float, float]) -> list[str]:
    w, s, e, n = bounds
    names = []
    for lat in range(math.floor(s), math.floor(n) + 1):
        for lon in range(math.floor(w), math.floor(e) + 1):
            lat_s = f"{'N' if lat >= 0 else 'S'}{abs(lat):02d}"
            lon_s = f"{'E' if lon >= 0 else 'W'}{abs(lon):03d}"
            names.append(tc["demNameTemplate"].format(lat=lat_s, lon=lon_s))
    return names


def flatten_zones(dst: np.ndarray, zones: list[dict], fr: Frame, s: float, water: np.ndarray) -> None:
    """Zonas planas (config → terrain.flatZones). En un centro denso el DSM guarda bultos de
    varios metros donde hay manzanas enteras de edificios altos, más anchas que la ventana de
    `buildingRemovalWindowPx` (en la 9 de Octubre, ~4 m sobre unos 200 m de avenida que en la
    realidad es plana). Dentro de la zona el suelo sale de una apertura con una ventana más
    grande (`window`, m), sin mirar el agua, suavizada (`smooth`, m) y mezclada con el relieve de
    afuera a lo largo de `blend` m. Solo baja: el suavizado no puede subir la orilla ni un
    bajo real. Los cerros tienen que quedar fuera del polígono: la apertura grande los
    aplastaría."""
    transform = Affine(s, 0, fr.xmin - s / 2, 0, s, fr.zmin - s / 2)
    for zone in zones:
        pts = [fr.lonlat_to_local(lon, lat) for lat, lon in zone["polygon"]]
        poly = shapely.Polygon([(float(x), float(z)) for x, z in pts])
        inside = rasterize([(poly, 1)], out_shape=dst.shape, transform=transform, fill=0, dtype="uint8").astype(bool)
        if not inside.any():
            log(f"Aviso: la zona plana {zone['name']} no cae en el mapa")
            continue
        k = max(1, round(float(zone["window"]) / s))
        pad = k + math.ceil(float(zone["blend"]) / s) + math.ceil(3 * float(zone["smooth"]) / s)
        rows, cols = np.nonzero(inside)
        r0, r1 = max(0, rows.min() - pad), min(dst.shape[0], rows.max() + pad + 1)
        c0, c1 = max(0, cols.min() - pad), min(dst.shape[1], cols.max() + pad + 1)
        sub = dst[r0:r1, c0:c1]
        wet = water[r0:r1, c0:c1]
        # El agua no entra en la ventana: si no, la orilla se hundiría hacia el nivel del río.
        land = np.where(wet, np.inf, sub)
        opened = ndimage.grey_dilation(ndimage.grey_erosion(land, size=(k, k)), size=(k, k))
        opened = np.where(np.isfinite(opened), opened, sub)
        # Suavizado solo con lo que es tierra (convolución normalizada).
        sigma = float(zone["smooth"]) / s
        dry = (~wet).astype(np.float32)
        num = ndimage.gaussian_filter(np.where(wet, 0.0, opened), sigma)
        den = ndimage.gaussian_filter(dry, sigma)
        opened = np.minimum(np.where(den > 1e-3, num / np.maximum(den, 1e-3), opened), sub)
        dist = ndimage.distance_transform_edt(~inside[r0:r1, c0:c1]) * s
        weight = np.clip(1 - dist / float(zone["blend"]), 0, 1)
        weight[wet] = 0
        result = sub * (1 - weight) + opened * weight
        change = result - sub
        log(f"Zona plana {zone['name']}: {int(inside.sum())} celdas, baja hasta {-change.min():.1f} m (mediana {-np.median(change[inside[r0:r1, c0:c1]]):.1f} m)")
        dst[r0:r1, c0:c1] = result


def level_polygon(item: dict, fr: Frame) -> shapely.Polygon:
    return shapely.Polygon([tuple(float(v) for v in fr.lonlat_to_local(lon, lat)) for lat, lon in item["polygon"]])


def level_surface(zone: dict, domain: np.ndarray, fr: Frame, s: float) -> np.ndarray:
    """Cota de cada celda de `domain` para una zona con nivel: la fija (`level`) o, con `lines`
    (polilíneas de [lat, lon, cota]), la superficie más suave que pasa por ellas (ecuación de
    Laplace: entre dos líneas reparte el desnivel; más allá de la última, sigue llana)."""
    if "level" in zone:
        return np.full(domain.shape, float(zone["level"]))
    total = np.zeros(domain.shape)
    hits = np.zeros(domain.shape)
    for line in zone["lines"]:
        pts = np.array([[*fr.lonlat_to_local(lon, lat), level] for lat, lon, level in line], dtype=np.float64)
        for a, b in itertools.pairwise(pts):
            t = np.linspace(0, 1, max(2, math.ceil(math.hypot(*(b - a)[:2]) / (s / 4))))[:, None]
            x, z, level = (a + (b - a) * t).T
            r, c = np.round((z - fr.zmin) / s).astype(int), np.round((x - fr.xmin) / s).astype(int)
            np.add.at(total, (r, c), level)
            np.add.at(hits, (r, c), 1)
    fixed = domain & (hits > 0)
    return relax(np.where(fixed, total / np.maximum(hits, 1), 0.0), fixed, domain)


def relax(values: np.ndarray, fixed: np.ndarray, domain: np.ndarray) -> np.ndarray:
    """La superficie más suave (Laplace) de `domain` que pasa por `values` en `fixed`. Entre los
    fijos nunca deja picos ni hoyos."""
    out = values.astype(np.float64)
    free = domain & ~fixed
    ids = np.full(domain.shape, -1)
    ids[free] = np.arange(int(free.sum()))
    rows, cols = np.nonzero(free)
    me = ids[free]
    diag, rhs = np.zeros(len(me)), np.zeros(len(me))
    links = []
    for dr, dc in ((0, 1), (0, -1), (1, 0), (-1, 0)):
        nr, nc = np.clip(rows + dr, 0, domain.shape[0] - 1), np.clip(cols + dc, 0, domain.shape[1] - 1)
        # Las celdas de afuera no cuentan: el borde queda llano.
        near = domain[nr, nc]
        diag += near
        rhs += np.where(near & fixed[nr, nc], out[nr, nc], 0.0)
        link = near & free[nr, nc]
        links.append((me[link], ids[nr[link], nc[link]]))
    i, j = (np.concatenate(v) for v in zip(*links, strict=True))
    system = sparse.csr_matrix((np.full(len(i), -1.0), (i, j)), shape=(len(me), len(me))) + sparse.diags(np.maximum(diag, 1e-9))
    out[free] = sparse_solve(system.tocsc(), rhs)
    return out


def soften_foot(out: np.ndarray, base: np.ndarray, keep: np.ndarray, water: np.ndarray, foot: dict, cliffs: np.ndarray, s: float) -> np.ndarray:
    """Pie de un cerro guardado (`keep`) donde una zona bajó el suelo de al lado: en lugar de un
    muro, una falda que sube del nivel de la calle al del cerro. Abarca `width` metros desde el
    borde y sigue cerro arriba mientras haga falta para no pasar de `slope` (m por m). El cerro
    de más adentro no cambia; en `cliffs` queda el muro."""
    lowered = ~keep & ~water & (np.abs(out - base) > 0.3)
    edge = ndimage.binary_dilation(keep, np.ones((3, 3))) & lowered
    if not edge.any():
        return out
    start = np.argwhere(edge)
    rows, cols = np.nonzero(keep & ~water & ~cliffs)
    near, cap = np.full(len(rows), np.inf), np.full(len(rows), np.inf)
    for r, c in start:
        away = np.hypot(rows - r, cols - c) * s
        near = np.minimum(near, away)
        cap = np.minimum(cap, out[r, c] + float(foot["slope"]) * away)
    chosen = (near <= float(foot["width"])) | (out[rows, cols] > cap)
    band = np.zeros_like(keep)
    band[rows[chosen], cols[chosen]] = True
    around = ndimage.binary_dilation(band) & ~water
    window = np.s_[rows.min() - 2 : rows.max() + 3, cols.min() - 2 : cols.max() + 3]
    result = out.copy()
    result[window] = np.where(band[window], relax(out[window], ~band[window], around[window]), out[window])
    change = (result - out)[band]
    log(f"Falda del cerro: {int(band.sum())} celdas, de {change.min():+.1f} a {change.max():+.1f} m")
    return result


def apply_levels(
    base: np.ndarray, levels: dict, fr: Frame, s: float, water_level: float
) -> tuple[np.ndarray, np.ndarray]:
    """Zonas con nivel propio (config → terrain.levels): mandan sobre el satélite, suben o bajan.

    `zones`: en orden (la última gana), cada una con su polígono, su cota (ver `level_surface`) y
    `blend`, los metros hacia afuera en que se mezcla con el relieve (0 = muro); `quays`, si está,
    es la cota de los muelles que caen adentro (ver `quay_tops`). `keep`: polígonos que ninguna
    zona toca (los cerros): donde una zona llega hasta ahí, el pie queda como un muro del ancho de
    una celda, o como una falda si tiene `foot` (ver `soften_foot`). El agua (lo hundido bajo su nivel) tampoco se toca: las orillas quedan donde están.
    `river`: polígonos donde el relieve baja al fondo del río, cerros incluidos (la tierra que
    asoma delante de un paseo con su propio borde). Devuelve el relieve con y sin `river`; sobre el
    segundo se apoyan las cosas: una casa del borde no se va al fondo."""
    transform = Affine(s, 0, fr.xmin - s / 2, 0, s, fr.zmin - s / 2)

    def cells(shape) -> np.ndarray:
        return rasterize([(shape, 1)], out_shape=base.shape, transform=transform, fill=0, dtype="uint8").astype(bool)

    out = base.astype(np.float64)
    locked = base < water_level
    for item in levels.get("keep", []):
        locked |= cells(level_polygon(item, fr))
    for zone in levels.get("zones", []):
        poly, blend = level_polygon(zone, fr), float(zone["blend"])
        inside = cells(poly)
        if not inside.any():
            log(f"Aviso: la zona con nivel {zone['name']} no cae en el mapa")
            continue
        domain = cells(poly.buffer(blend)) | inside
        rows, cols = np.nonzero(domain)
        window = np.s_[rows.min() : rows.max() + 1, cols.min() : cols.max() + 1]
        dist = ndimage.distance_transform_edt(~np.pad(inside, 1))[1:-1, 1:-1][window] * s
        t = np.clip(1 - dist / blend, 0, 1) if blend > 0 else inside[window].astype(np.float64)
        weight = np.where(locked[window] | ~domain[window], 0.0, t * t * (3 - 2 * t))
        surface = level_surface(zone, domain, fr, s)[window]
        before = out[window].copy()
        out[window] = before * (1 - weight) + surface * weight
        change = (out[window] - before)[weight > 0]
        log(f"Nivel {zone['name']}: {int((weight > 0).sum())} celdas, de {change.min():+.1f} a {change.max():+.1f} m")
    for item in levels.get("keep", []):
        if foot := item.get("foot"):
            cliffs = np.zeros(base.shape, dtype=bool)
            for cliff in foot.get("cliffs", []):
                cliffs |= cells(level_polygon(cliff, fr))
            out = soften_foot(out, base, cells(level_polygon(item, fr)), base < water_level, foot, cliffs, s)
    solid = out.astype(np.float32)
    drawn = solid.copy()
    for item in levels.get("river", []):
        drawn[cells(level_polygon(item, fr))] = base.min()  # el fondo, como el resto del agua
    return drawn, solid


def raise_lakes(ctx: Ctx, base: np.ndarray, lakes: dict, water_level: float) -> tuple[np.ndarray, dict, np.ndarray]:
    """Los lagos que no están al nivel del río (config → terrain.levels.lakes). El paso `terrain` hunde toda el
    agua hasta el fondo del río, y un lago de loma queda como un hoyo de decenas de metros.

    `list`: [lat, lon, nivel]: el lecho sube a `depth` m bajo su nivel y la orilla queda al menos `freeboard` m
    sobre él. `dry`: [lat, lon] de lo que los datos dan como agua y en la foto aérea no lo es (tanques, zanjas,
    lotes): el suelo pasa parejo de orilla a orilla. Devuelve el relieve, lo que va en water.json (sin lo
    seco, que queda en `dry` para poder repetir el paso, y con `lakes`: qué polígono es, su nivel, y hasta dónde
    se dibuja, las celdas que tocan su lecho: la orilla la marca el terreno, no el borde del dibujo) y el nivel
    del agua sobre cada celda del lecho (NaN en tierra)."""
    fr, s = ctx.frame, float(ctx.cfg["terrain"]["gridSpacing"])
    data = json.loads((ctx.out / "water.json").read_text())
    rings = [*data["polygons"], *data.get("dry", [])]
    fresh = [*data["fresh"], *[0] * len(data.get("dry", []))]
    shapes = np.asarray([shapely.make_valid(shapely.Polygon(shell, holes)) for shell, *holes in ([np.reshape(r, (-1, 2)) for r in p] for p in rings)], dtype=object)

    def cells(items: list) -> np.ndarray:
        window = Affine(s, 0, fr.xmin - s / 2, 0, s, fr.zmin - s / 2)
        return rasterize([(p, 1) for p in items], out_shape=base.shape, transform=window, fill=0, dtype="uint8").astype(bool)

    def owner(lat: float, lon: float) -> int | None:
        here = shapely.Point(*(float(v) for v in fr.lonlat_to_local(lon, lat)))
        found = np.flatnonzero(shapely.contains(shapes, here))
        if len(found) != 1:
            ctx.skip("terrain.levels.lakes", [lat, lon], f"{len(found)} polígonos de agua, no uno")
            return None
        return int(found[0])

    dry = sorted(k for at in lakes["dry"] if (k := owner(*at)) is not None)
    levels = {k: level for lat, lon, level in lakes["list"] if (k := owner(lat, lon)) is not None}
    around = np.ones((3, 3), dtype=bool)
    wet = cells([p for k, p in enumerate(shapes) if k not in dry])
    out = base.astype(np.float64)
    drawn = {}
    surface = np.where(wet, water_level, np.nan)
    for k, level in levels.items():
        inside = cells([shapes[k]])
        surface[inside] = level
        z, x = np.argwhere(inside).T * s + [[fr.zmin], [fr.xmin]]
        others = shapely.union_all(np.delete(shapes, [k, *dry]))
        drawn[k] = shapely.difference(shapely.union_all(shapely.box(x - s, z - s, x + s, z + s)), others)
        out[inside] = level - float(lakes["depth"])
        shore = ndimage.binary_dilation(inside, around) & ~wet
        out[shore] = np.maximum(out[shore], level + float(lakes["freeboard"]))
    hollow = cells([shapes[k] for k in dry]) & ~wet
    domain = ndimage.binary_dilation(hollow, around) & ~wet
    out = np.where(hollow, relax(np.where(hollow, 0.0, out), domain & ~hollow, domain), out)
    kept = [k for k in range(len(rings)) if k not in dry]
    data = {
        "polygons": [rings[k] for k in kept],
        "fresh": [fresh[k] for k in kept],
        "lakes": [
            {"polygon": kept.index(k), "level": level, "outline": [polygon_rings(p) for p in polygon_parts(np.asarray([shapely.simplify(drawn[k], 0.5)], dtype=object))]}
            for k, level in levels.items()
        ],
        "dry": [rings[k] for k in dry],
    }
    log(f"Lagos: {len(levels)} a su nivel y {len(dry)} que no son agua; {int((out != base).sum())} celdas suben hasta {(out - base).max():.0f} m")
    return out.astype(np.float32), data, surface


def raise_banks(ctx: Ctx, land: np.ndarray, surface: np.ndarray, water: dict, banks: dict, water_level: float) -> tuple[np.ndarray, list[dict]]:
    """Las orillas (config → terrain.levels.banks). `surface`: el nivel del agua sobre cada celda del lecho, NaN en tierra.

    El relieve guarda una altura cada `gridSpacing` m, y una calle sobre un dique angosto entre dos piscinas cae en
    celdas del lecho: bajaba hasta el fondo. Las que pisa una calle a nivel (no un puente) suben con la tierra de al
    lado y quedan al menos `road` m sobre el agua; en `skip` ([lat, lon, radio]) la calle es un muelle y no hay dique.
    La tierra queda al menos `freeboard` m sobre el agua. Devuelve el relieve y hasta dónde se dibuja el agua, por
    clase: sus polígonos con `reach` m más, porque el terreno baja al lecho de una celda a la otra, y el agua que
    acababa en su polígono dejaba una zanja seca. Lo que sobra queda debajo de la orilla."""
    fr, s = ctx.frame, float(ctx.cfg["terrain"]["gridSpacing"])
    out = land.astype(np.float64)
    wet = ~np.isnan(surface)
    low = ~wet & (out < water_level + float(banks["freeboard"]))
    out[low] = water_level + float(banks["freeboard"])
    decks = []
    if (ctx.out / "bridges.json").exists():
        for bridge in json.loads((ctx.out / "bridges.json").read_text())["bridges"]:
            if bridge["kind"] != "quay":
                line = shapely.linestrings(np.reshape(bridge["pts"], (-1, 3))[:, :2])
                decks.append(shapely.buffer(line, bridge["width"] / 2 + bridge["margin"] + float(banks["deck"])))
    decks += [shapely.Point(*(float(v) for v in fr.lonlat_to_local(lon, lat))).buffer(radius) for lat, lon, radius in banks["skip"]]
    streets = {json.dumps(r[8]): r[1] for path in sorted((ctx.out / "roads").glob("*.json")) for r in json.loads(path.read_text())["r"]}
    points = []
    for path, half in streets.items():
        line = np.reshape(json.loads(path), (-1, 2)).astype(np.float64)
        c, r = ((line - [fr.xmin, fr.zmin]) / s).T
        r0, r1, c0, c1 = (int(np.clip(v, 0, m)) for v, m in ((r.min() - 2, wet.shape[0]), (r.max() + 3, wet.shape[0]), (c.min() - 2, wet.shape[1]), (c.max() + 3, wet.shape[1])))
        if not wet[r0:r1, c0:c1].any():
            continue
        arc = np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(line, axis=0).T))])
        at = np.linspace(0, arc[-1], max(2, math.ceil(arc[-1] / (s / 4)) + 1))
        middle = np.column_stack([np.interp(at, arc, line[:, 0]), np.interp(at, arc, line[:, 1])])
        ahead = np.gradient(middle, axis=0)
        side = np.column_stack([-ahead[:, 1], ahead[:, 0]]) / np.maximum(np.hypot(*ahead.T), 1e-9)[:, None]
        points += [middle + side * across for across in (-half, 0.0, half)]
    dike = np.zeros(wet.shape, dtype=bool)
    if points:
        xz = np.concatenate(points)
        covered, _ = shapely.STRtree(decks).query(shapely.points(xz), predicate="intersects") if decks else ([], [])
        c, r = (np.delete((xz - [fr.xmin, fr.zmin]) / s, covered, axis=0)).astype(int).T
        for dr, dc in itertools.product((0, 1), (0, 1)):
            dike[np.clip(r + dr, 0, wet.shape[0] - 1), np.clip(c + dc, 0, wet.shape[1] - 1)] = True
        dike &= wet
    if dike.any():
        shore = ndimage.binary_dilation(dike, np.ones((3, 3))) & ~wet
        out[dike] = np.maximum(relax(np.where(dike, 0.0, out), shore, dike | shore), surface + float(banks["road"]))[dike]
    own = {lake["polygon"] for lake in water.get("lakes", [])}
    pools = [
        shapely.union_all([shapely.make_valid(shapely.Polygon(np.reshape(p[0], (-1, 2)), [np.reshape(h, (-1, 2)) for h in p[1:]])) for k, p in enumerate(water["polygons"]) if k not in own and water["fresh"][k] == kind])
        for kind in (0, 1)
    ]
    reach = float(banks["reach"])
    river = shapely.difference(shapely.buffer(pools[1], reach, join_style="bevel"), pools[0])
    still = shapely.difference(shapely.buffer(pools[0], reach, join_style="bevel"), river)
    shores = [
        {"fresh": kind, "outline": [polygon_rings(p) for p in polygon_parts(np.asarray([shapely.make_valid(shapely.set_precision(shapely.simplify(area, reach / 5), 0.1))], dtype=object))]}
        for kind, area in ((0, still), (1, river))
    ]
    log(f"Orillas: {int(dike.sum())} celdas del lecho suben a dique bajo una calle y {int(low.sum())} de tierra asoman del agua")
    return out.astype(np.float32), shores


def leveled_heightmap(ctx: Ctx, base: np.ndarray, water_level: float) -> tuple[dict[str, bytes], dict]:
    """Aplica `terrain.levels` a un relieve y lo deja listo para guardar: archivos y parte del
    manifest. Aparte de `heightmap.bin` (el único que baja el juego) quedan dos recortes con las
    zonas: `heightmap-base.bin`, el relieve de antes, con el que `settle` puede poner otros niveles
    sin bajar el DEM; y `heightmap-solid.bin`, sin lo hundido por `river`, donde se apoyan las cosas."""
    tc = ctx.cfg["terrain"]
    fr = ctx.frame
    s = float(tc["gridSpacing"])
    levels = tc.get("levels", {})
    info = {"format": HEIGHTMAP_FORMAT, "width": base.shape[1], "height": base.shape[0]}
    # Los niveles van sobre lo que se guarda, no sobre el DEM: así `settle` da después lo mismo.
    raw, scale, offset = encode_heightmap(base)
    base = decode_heightmap(raw, {**info, "scale": scale, "offset": offset})
    files, filled = {}, base
    if "lakes" in levels and (ctx.out / "water.json").exists():
        filled, water, surface = raise_lakes(ctx, base, levels["lakes"], water_level)
        filled, water["shores"] = raise_banks(ctx, filled, surface, water, levels["banks"], water_level)
        files["water.json"] = json.dumps(water, separators=(",", ":"))
    drawn, solid = apply_levels(filled, levels, fr, s, water_level)
    span = (float(min(base.min(), drawn.min())), float(max(base.max(), solid.max())))
    raw, scale, offset = encode_heightmap(drawn, span)
    files["heightmap.bin"] = raw
    part = {
        "url": "heightmap.bin",
        **info,
        "scale": scale,
        "offset": offset,
        "spacing": s,
        "xmin": fr.xmin,
        "zmin": fr.zmin,
    }
    rows, cols = np.nonzero((drawn != base) | (solid != base))
    if len(rows):
        r0, r1, c0, c1 = int(rows.min()), int(rows.max()) + 1, int(cols.min()), int(cols.max()) + 1
        for layer, heights in (("base", base), ("solid", solid)):
            url = f"heightmap-{layer}.bin"
            files[url] = encode_heightmap(heights[r0:r1, c0:c1], span)[0]
            part[layer] = {"url": url, "row": r0, "col": c0, "height": r1 - r0, "width": c1 - c0}
    return files, {"heightmap": part, "waterLevel": round(water_level, 3)}


def step_terrain(ctx: Ctx) -> None:
    tc = ctx.cfg["terrain"]
    fr = ctx.frame
    s = float(tc["gridSpacing"])
    width = round((fr.xmax - fr.xmin) / s) + 1
    height = round((fr.zmax - fr.zmin) / s) + 1
    geo = fr.geo_bounds(0.01)

    paths = []
    for name in dem_tile_names(tc, geo):
        url = tc["demUrlTemplate"].format(name=name)
        log(f"DEM {name}")
        paths.append(cached_download(ctx, url, ctx.cache / "dem" / f"{name}.tif"))

    datasets = [rasterio.open(p) for p in paths]
    try:
        mosaic, mosaic_tr = merge(datasets, bounds=geo)
        src_crs = datasets[0].crs
        nodata = datasets[0].nodata
    finally:
        for d in datasets:
            d.close()
    dem = mosaic[0].astype(np.float32)
    if nodata is not None:
        dem[dem == nodata] = 0.0
    # El DSM trae edificios y árboles como bultos: una apertura morfológica los
    # quita sin borrar los cerros (Santa Ana, del Carmen), que son mucho más anchos.
    k = int(tc["buildingRemovalWindowPx"])
    dem = ndimage.grey_opening(dem, size=(k, k))
    dem = ndimage.gaussian_filter(dem, float(tc["smoothSigmaPx"]))

    emin, _, _, nmax = fr.utm_bounds()
    dst = np.zeros((height, width), dtype=np.float32)
    reproject(
        dem,
        dst,
        src_transform=mosaic_tr,
        src_crs=src_crs,
        dst_transform=Affine(s, 0, emin - s / 2, 0, -s, nmax + s / 2),
        dst_crs=fr.projection,
        resampling=Resampling.bilinear,
    )

    water_level = 0.0
    mask = np.zeros(dst.shape, dtype=bool)
    water_path = ctx.out / "water.json"
    if water_path.exists():
        polys = []
        for rings in json.loads(water_path.read_text())["polygons"]:
            shell, *holes = [np.asarray(r).reshape(-1, 2) for r in rings]
            polys.append(shapely.Polygon(shell, holes))
        if polys:
            mask = rasterize(
                [(p, 1) for p in polys],
                out_shape=dst.shape,
                transform=Affine(s, 0, fr.xmin - s / 2, 0, s, fr.zmin - s / 2),
                fill=0,
                dtype="uint8",
            ).astype(bool)
    else:
        log("Aviso: no hay water.json; corre el paso 'water' antes de 'terrain'")
    flatten_zones(dst, tc.get("flatZones", []), fr, s, mask)
    if mask.any():
        water_level = float(np.median(dst[mask]))
        dst[mask] = water_level - float(tc["waterDepth"])

    files, part = leveled_heightmap(ctx, dst, water_level)
    for name, data in files.items():
        write_file(ctx.out / name, data)
    log(f"Terreno {width}×{height} @ {s} m · min {dst.min():.1f} · max {dst.max():.1f} · agua {water_level:.2f} m")
    ctx.save_part("terrain", part)
