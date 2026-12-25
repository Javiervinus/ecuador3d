"""Huellas y alturas de los edificios: el paso `buildings`."""

from __future__ import annotations

import itertools
import json
import math
import urllib.parse
import zlib
from collections import defaultdict
from pathlib import Path

import numpy as np
import rasterio
import shapely
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.features import shapes as raster_shapes
from rasterio.transform import Affine
from rasterio.windows import from_bounds
from scipy import ndimage

from world.base import (
    GDAL_ENV,
    RING_DECIMALS,
    Ctx,
    Frame,
    Heightmap,
    cached_download,
    http_get,
    load_heightmap,
    log,
    overture_table,
    polygon_parts,
    polygon_rings,
    to_local_geoms,
    wkb_array,
    write_file,
)
from world.osm import osm_area_geometries, overpass_fetch


def list_gcs(list_url: str, prefix: str, user_agent: str) -> list[str]:
    names, token = [], None
    while True:
        q = {"prefix": prefix, "maxResults": "1000", "fields": "items(name),nextPageToken"}
        if token:
            q["pageToken"] = token
        data = json.loads(http_get(f"{list_url}?{urllib.parse.urlencode(q)}", user_agent))
        names += [i["name"] for i in data.get("items", [])]
        token = data.get("nextPageToken")
        if not token:
            return names


def open_buildings_rasters(ctx: Ctx) -> tuple[dict[str, np.ndarray], float]:
    """Mosaicos de Open Buildings 2.5D sobre el marco local, uno por banda de `openBuildings.bands`.

    Cada banda se busca por su nombre en el GeoTIFF y se remuestrea a `sampleResolution`
    con su propio método; NaN = sin dato. Cada banda queda en caché por separado.
    """
    ob = ctx.cfg["buildings"]["openBuildings"]
    fr = ctx.frame
    res = float(ob["sampleResolution"])
    emin, nmin, emax, nmax = fr.utm_bounds()
    paths = {
        key: ctx.cache
        / f"open-buildings-{zlib.crc32(json.dumps([fr.utm_bounds(), ob['date'], res, spec], sort_keys=True).encode()):08x}.npy"
        for key, spec in ob["bands"].items()
    }
    todo = [key for key, path in paths.items() if not path.exists()]
    if not todo:
        return {key: np.load(path) for key, path in paths.items()}, res

    epsg = fr.projection.split(":")[1]
    suffix = f"_EPSG_{epsg}_{ob['date']}.json"
    manifests = [n for n in list_gcs(ob["listUrl"], ob["manifestPrefix"], ctx.cfg["userAgent"]) if n.endswith(suffix)]
    if not manifests:
        raise RuntimeError(f"No hay manifiestos de Open Buildings para EPSG:{epsg} y fecha {ob['date']}")

    bucket_path = ob["listUrl"].rstrip("/").split("/b/")[1].split("/")[0]
    tiles = []
    for name in manifests:
        path = cached_download(ctx, f"{ob['gcsHttpBase']}{bucket_path}/{name}", ctx.cache / "ob" / Path(name).name)
        man = json.loads(path.read_text())
        for ts in man["tilesets"]:
            for src in ts["sources"]:
                a, d = src["affineTransform"], src["dimensions"]
                x0, y1 = a["translateX"], a["translateY"]
                x1, y0 = x0 + d["width"] * a["scaleX"], y1 + d["height"] * a["scaleY"]
                if x0 < emax and x1 > emin and y0 < nmax and y1 > nmin:
                    gs = man["uriPrefix"] + src["uris"][0]
                    tiles.append((gs.replace("gs://", ob["gcsHttpBase"]), (x0, y0, x1, y1)))

    cols = round((emax - emin) / res)
    rows = round((nmax - nmin) / res)
    out = {key: np.full((rows, cols), np.nan, dtype=np.float32) for key in todo}
    by_method: dict[str, list[str]] = defaultdict(list)
    for key in todo:
        by_method[ob["bands"][key]["resampling"]].append(key)
    with rasterio.Env(**GDAL_ENV):
        for url, (x0, y0, x1, y1) in tiles:
            ix0, iy0, ix1, iy1 = max(emin, x0), max(nmin, y0), min(emax, x1), min(nmax, y1)
            c0 = round((ix0 - emin) / res)
            r0 = round((nmax - iy1) / res)
            w = min(round((ix1 - ix0) / res), cols - c0)
            h = min(round((iy1 - iy0) / res), rows - r0)
            if w <= 0 or h <= 0:
                continue
            log(f"Open Buildings 2.5D ({', '.join(todo)}): {Path(url).name} ({w}×{h} px)")
            with rasterio.open(f"/vsicurl/{url}") as ds:
                index = {name: k + 1 for k, name in enumerate(ds.descriptions)}
                win = from_bounds(ix0, iy0, ix1, iy1, ds.transform)
                for method, keys in by_method.items():
                    bands = [index[ob["bands"][key]["name"]] for key in keys]
                    data = ds.read(bands, window=win, out_shape=(len(bands), h, w), resampling=Resampling[method])
                    for key, band in zip(keys, data, strict=True):
                        valid = np.isfinite(band) if ds.nodata is None else (band != ds.nodata) & np.isfinite(band)
                        region = out[key][r0 : r0 + h, c0 : c0 + w]
                        region[valid] = band[valid]
    for key, data in out.items():
        np.save(paths[key], data)
    return {key: out[key] if key in out else np.load(path) for key, path in paths.items()}, res


def per_polygon_percentile(ids: np.ndarray, values: np.ndarray, count: int, pct: float) -> np.ndarray:
    result = np.full(count + 1, np.nan, dtype=np.float32)
    mask = (ids > 0) & np.isfinite(values) & (values > 0)
    if not mask.any():
        return result
    i, v = ids[mask], values[mask]
    order = np.lexsort((v, i))
    i, v = i[order], v[order]
    uniq, start, n = np.unique(i, return_index=True, return_counts=True)
    pick = start + np.floor((n - 1) * pct / 100.0).astype(np.int64)
    result[uniq] = v[pick]
    return result


def outline_footprints(
    oc: dict, fr: Frame, polys: np.ndarray, presence: np.ndarray, res: float, min_presence: float
) -> np.ndarray:
    """Huellas que no son un edificio sino el contorno de un terreno o de un conjunto (un patio
    de autos, una fábrica con sus galpones, un barrio entero sobre un cerro): dibujadas, son una
    losa de cientos de metros que tapa calles y patios (y, en ladera, un muro de decenas de metros).

    Se reconocen porque Open Buildings ve adentro varios techos sueltos (al menos `minRoofs`) y el
    mayor no cubre ni `maxLargestRoof` de la huella; un edificio de verdad es un solo techo que la
    llena. Solo se miran las de al menos `minArea` m² y sin patios interiores (un estadio es un
    anillo de graderías: su huella lleva la cancha como hueco). Donde Open Buildings no ve nada
    (edificios más nuevos que su foto) la huella se queda.
    """
    presence = np.nan_to_num(presence)
    rows, cols = presence.shape
    flagged = np.zeros(len(polys), dtype=bool)
    candidates = np.flatnonzero((shapely.area(polys) >= oc["minArea"]) & (shapely.get_num_interior_rings(polys) == 0))
    for k in candidates:
        minx, minz, maxx, maxz = polys[k].bounds
        c0, c1 = max(int((minx - fr.xmin) // res), 0), min(int((maxx - fr.xmin) // res) + 1, cols)
        r0, r1 = max(int((minz - fr.zmin) // res), 0), min(int((maxz - fr.zmin) // res) + 1, rows)
        if c1 <= c0 or r1 <= r0:
            continue
        inside = rasterize(
            [(polys[k], 1)],
            out_shape=(r1 - r0, c1 - c0),
            transform=Affine(res, 0, fr.xmin + c0 * res, 0, res, fr.zmin + r0 * res),
            fill=0,
            dtype="uint8",
        ).astype(bool)
        footprint = inside.sum()
        if not footprint:
            continue
        labels, roofs = ndimage.label((presence[r0:r1, c0:c1] >= min_presence) & inside)
        if roofs < oc["minRoofs"]:
            continue
        largest = np.bincount(labels.ravel())[1:].max()
        flagged[k] = largest < oc["maxLargestRoof"] * footprint
    return flagged


def polygonal(geoms: np.ndarray) -> np.ndarray:
    """Solo la parte con área de cada geometría, como multipolígono (un recorte con grilla puede
    dejar líneas o puntos sueltos junto a los polígonos, y la resta siguiente no los acepta)."""
    out = np.empty(len(geoms), dtype=object)
    out[:] = shapely.MultiPolygon()
    parts, idx = shapely.get_parts(geoms, return_index=True)
    # Una colección puede traer multipolígonos adentro: se abren también.
    multi = shapely.get_type_id(parts) == 6
    if multi.any():
        sub, sub_idx = shapely.get_parts(parts[multi], return_index=True)
        parts = np.concatenate([parts[~multi], sub])
        idx = np.concatenate([idx[~multi], idx[multi][sub_idx]])
    keep = shapely.get_type_id(parts) == 3
    parts, idx = parts[keep], idx[keep]
    order = np.argsort(idx, kind="stable")
    shapely.multipolygons(parts[order], indices=idx[order], out=out)
    return out


def resolve_overlaps(
    oc: dict, polys: np.ndarray, tops: np.ndarray, min_area: float
) -> tuple[np.ndarray, np.ndarray, int, int]:
    """Edificios que se pisan: cada uno pierde lo que ocupan los más altos que él.

    Overture trae huellas superpuestas (una parte de un edificio mapeada aparte en OSM,
    contornos imprecisos de casas vecinas). Donde dos comparten un tramo de pared, esas dos
    paredes quedan en el mismo plano y en el juego titilan a cuadros (se pelean la
    profundidad). Restándole a cada huella las de los más altos que la pisan (a igual techo,
    gana la de más área), la silueta de la ciudad queda igual y no queda pared repetida: el
    de adentro más bajo desaparece (su techo ya quedaba escondido), el podio de una torre
    queda como un anillo alrededor y la franja que se pisan dos casas queda para la más alta.
    Los pedazos de menos de `min_area` m² se descartan. Se recorta sobre la misma grilla con que
    se guardan los anillos (`RING_DECIMALS`): así el redondeo al guardar no los deforma.

    Devuelve las huellas nuevas, de qué huella original sale cada una y cuántas se recortaron
    y se quitaron.
    """
    n = len(polys)
    grid = 10.0**-RING_DECIMALS
    rank = np.empty(n, dtype=np.int64)
    rank[np.lexsort((np.arange(n), -shapely.area(polys), -tops))] = np.arange(n)
    a, b = shapely.STRtree(polys).query(polys, predicate="intersects")
    # `a` pierde lo que pisa `b`, que va antes (más alto); tocarse por un borde no molesta.
    m = rank[b] < rank[a]
    a, b = a[m], b[m]
    m = shapely.area(shapely.intersection(polys[a], polys[b], grid_size=grid)) > oc["minOverlap"]
    a, b = a[m], b[m]
    if not len(a):
        return polys, np.arange(n), 0, 0
    # De a una resta por vuelta: en la vuelta k, cada edificio resta su k-ésimo vecino más alto.
    order = np.lexsort((b, a))
    a, b = a[order], b[order]
    first = np.r_[0, np.flatnonzero(np.diff(a)) + 1]
    turn = np.arange(len(a)) - np.repeat(first, np.diff(np.r_[first, len(a)]))
    cut = polys.copy()
    for k in range(int(turn.max()) + 1):
        s = turn == k
        cut[a[s]] = polygonal(shapely.difference(cut[a[s]], polys[b[s]], grid_size=grid))
    trimmed = np.unique(a)
    parts, owner = shapely.get_parts(cut[trimmed], return_index=True)
    owner = trimmed[owner]
    ok = (shapely.get_type_id(parts) == 3) & (shapely.area(parts) >= min_area)
    parts, owner = parts[ok], owner[ok]
    untouched = np.setdiff1d(np.arange(n), trimmed)
    dropped = len(trimmed) - len(np.unique(owner))
    return np.concatenate([polys[untouched], parts]), np.concatenate([untouched, owner]), len(trimmed) - dropped, dropped


def terrace_on_slopes(
    tc: dict,
    fr: Frame,
    hm: Heightmap,
    polys: np.ndarray,
    height: np.ndarray,
    source: np.ndarray,
    seeds: np.ndarray,
    heights: np.ndarray,
    res: float,
    pct: float,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, int, int]:
    """Casas escalonadas en las laderas.

    Donde las casas van pegadas (Las Peñas, los cerros), la foto ve una cuadra entera como un
    solo techo, y un edificio así, sobre un cerro, se dibujaría con un muro de decenas de metros
    del lado de abajo. Toda huella con más de `maxRelief` m de desnivel, en un suelo de pendiente
    mayor que `minSlope` (la del plano que mejor lo ajusta bajo ella), se parte en terrazas a lo
    largo de la pendiente (cada una con a lo sumo ese desnivel y al menos `minDepth` m de fondo)
    y cada terraza en casas de `width` m a lo largo de la curva de nivel, con las juntas corridas
    al azar entre filas. Cada casa lleva su altura medida por Open Buildings (percentil `pct` de
    sus píxeles) y su propia semilla (su color). Las alturas de OSM (fuentes en
    `keepHeightSources`) son de todo el edificio: ese se parte solo en terrazas y conserva su altura.

    Devuelve huellas, alturas, fuentes y semillas nuevas, más cuántas huellas se partieron y en
    cuántas piezas.
    """
    polys = polys.copy()
    max_relief = float(tc["maxRelief"])
    width = float(tc["width"])
    step = float(tc["sample"])
    whole = set(tc["keepHeightSources"])
    rows, cols = heights.shape
    ring_xy, ring_idx = shapely.get_coordinates(shapely.get_exterior_ring(polys), return_index=True)
    ground = hm.sample(ring_xy[:, 0], ring_xy[:, 1])
    low = np.full(len(polys), np.inf)
    high = np.full(len(polys), -np.inf)
    np.minimum.at(low, ring_idx, ground)
    np.maximum.at(high, ring_idx, ground)
    steep = np.flatnonzero(high - low > max_relief)
    if not len(steep):
        return polys, height, source, seeds, 0, 0

    new_polys, new_height, new_source, new_seeds = [], [], [], []
    for k in steep:
        poly = polys[k]
        minx, minz, maxx, maxz = poly.bounds
        gx, gz = np.meshgrid(np.arange(minx, maxx + step, step), np.arange(minz, maxz + step, step))
        gx, gz = gx.ravel(), gz.ravel()
        inside = shapely.contains_xy(poly, gx, gz)
        outer = np.asarray(poly.exterior.coords)
        xs = np.concatenate([outer[:, 0], gx[inside]])
        zs = np.concatenate([outer[:, 1], gz[inside]])
        cx, cz = float(xs.mean()), float(zs.mean())
        fit, *_ = np.linalg.lstsq(np.column_stack([xs - cx, zs - cz, np.ones_like(xs)]), hm.sample(xs, zs), rcond=None)
        slope = math.hypot(fit[0], fit[1])
        # En terreno casi plano el desnivel sale del tamaño (un galpón largo), no de un cerro.
        if slope < float(tc["minSlope"]):
            continue
        ux, uz = fit[0] / slope, fit[1] / slope
        vx, vz = -uz, ux
        depth = max(max_relief / slope, float(tc["minDepth"]))
        keep_height = int(source[k]) in whole
        pu = (outer[:, 0] - cx) * ux + (outer[:, 1] - cz) * uz
        pv = (outer[:, 0] - cx) * vx + (outer[:, 1] - cz) * vz
        rng = np.random.default_rng(int(seeds[k]) * 7919 + int(tc["seed"]))
        cells = []
        for r in range(math.floor(pu.min() / depth), math.ceil(pu.max() / depth)):
            u0, u1 = r * depth, (r + 1) * depth
            if keep_height:
                edges = np.array([pv.min() - 1.0, pv.max() + 1.0])
            else:
                edges = np.arange(pv.min() - rng.uniform(0.0, width), pv.max() + width, width)
            for v0, v1 in itertools.pairwise(edges):
                corners = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
                cells.append(shapely.Polygon([(cx + u * ux + v * vx, cz + u * uz + v * vz) for u, v in corners]))
        pieces = polygon_parts(shapely.intersection(np.asarray(cells, dtype=object), poly))
        pieces = pieces[shapely.area(pieces) >= float(tc["minArea"])]
        if len(pieces) < 2:
            continue
        piece_height = np.full(len(pieces), height[k])
        if not keep_height:
            c0, c1 = max(int((minx - fr.xmin) // res), 0), min(int((maxx - fr.xmin) // res) + 1, cols)
            r0, r1 = max(int((minz - fr.zmin) // res), 0), min(int((maxz - fr.zmin) // res) + 1, rows)
            if c1 > c0 and r1 > r0:
                ids = rasterize(
                    [(p, i + 1) for i, p in enumerate(pieces)],
                    out_shape=(r1 - r0, c1 - c0),
                    transform=Affine(res, 0, fr.xmin + c0 * res, 0, res, fr.zmin + r0 * res),
                    fill=0,
                    dtype="int32",
                )
                measured = per_polygon_percentile(ids, heights[r0:r1, c0:c1], len(pieces), pct)[1:]
                piece_height = np.where(np.isfinite(measured) & (measured > 0), measured, height[k])
        polys[k] = None
        new_polys.extend(pieces)
        new_height.extend(piece_height)
        new_source.extend([source[k]] * len(pieces))
        new_seeds.extend(zlib.crc32(f"{seeds[k]}:{i}".encode()) & 0xFFFF for i in range(len(pieces)))

    split = np.asarray([p is None for p in polys])
    if not split.any():
        return polys, height, source, seeds, 0, 0
    keep = ~split
    return (
        np.concatenate([polys[keep], np.asarray(new_polys, dtype=object)]),
        np.concatenate([height[keep], np.asarray(new_height)]),
        np.concatenate([source[keep], np.asarray(new_source, dtype=source.dtype)]),
        np.concatenate([seeds[keep], np.asarray(new_seeds, dtype=seeds.dtype)]),
        int(split.sum()),
        len(new_polys),
    )


def stadium_stands(
    ctx: Ctx, fr: Frame, hm: Heightmap, polys: np.ndarray, height: np.ndarray
) -> tuple[np.ndarray, list[tuple[object, float, float]], list[str]]:
    """Graderías de los estadios (`leisure=stadium` de OSM), fila por fila.

    Las huellas de un estadio son sus tribunas, pero dibujadas como edificio salen como un
    bloque de oficinas con ventanas y locales. Se toma la cancha (`leisure=pitch`) más grande que
    tenga adentro (si no hay, el estadio queda como está) y las huellas que caen al menos
    `minInside` dentro del estadio agrandado `siteMargin` m y a no más de `maxGap` m de la
    cancha. Cada tribuna (pieza conexa de las huellas) se
    rehace en filas de `rowDepth` m de fondo que siguen el contorno de la cancha: el hueco de la
    tribuna que la rodea, o la cancha agrandada hasta tocar la tribuna. La primera fila queda a
    `front` m sobre la cancha y cada una sube lo necesario para llegar al alto medido de la
    tribuna en la última, entre `riser` (mínimo y máximo) por fila.

    Devuelve qué huellas eran tribunas (salen de los edificios comunes), las filas (polígono,
    base, techo) y los nombres de los estadios rehechos.
    """
    sc = ctx.cfg["buildings"]["stadiums"]
    gc = ctx.cfg["grounds"]
    stands_mask = np.zeros(len(polys), dtype=bool)
    rows: list[tuple[object, float, float]] = []
    names: list[str] = []
    elements = overpass_fetch(ctx, sc["select"], "stadiums", "estadios")["elements"]
    sites = [
        (el, geom)
        for el, geom in osm_area_geometries(fr, elements)
        if el.get("tags", {}).get("sport") not in sc["excludeSports"] and sc["minArea"] <= geom.area <= sc["maxArea"]
    ]
    if not sites:
        return stands_mask, rows, names
    pitch_elements = overpass_fetch(ctx, gc["select"], "grounds", "parques y canchas")["elements"]
    pitches = np.asarray(
        [
            geom
            for el, geom in osm_area_geometries(fr, pitch_elements)
            if el.get("tags", {}).get("leisure") in gc["pitches"]["leisure"]
        ],
        dtype=object,
    )
    pitch_tree = shapely.STRtree(pitches) if len(pitches) else None
    tree = shapely.STRtree(polys)
    depth = float(sc["rowDepth"])
    front = float(sc["front"])
    riser_min, riser_max = (float(v) for v in sc["riser"])
    for el, site in sites:
        if pitch_tree is None:
            break
        inside = pitch_tree.query(site, predicate="intersects")
        inside = inside[
            shapely.area(shapely.intersection(pitches[inside], site)) >= sc["minInside"] * shapely.area(pitches[inside])
        ]
        if not len(inside):
            continue
        pitch = pitches[inside[np.argmax(shapely.area(pitches[inside]))]]
        if pitch.geom_type != "Polygon":
            pitch = max(polygon_parts(np.asarray([pitch])), key=lambda g: g.area)
        # Tribunas: dentro del estadio (con un margen: el contorno de OSM a veces es de antes de
        # una ampliación) y a no más de `maxGap` m de la cancha.
        area = site.buffer(float(sc["siteMargin"]))
        members = tree.query(area, predicate="intersects")
        members = members[
            (shapely.area(shapely.intersection(polys[members], area)) >= sc["minInside"] * shapely.area(polys[members]))
            & (shapely.distance(polys[members], pitch) <= float(sc["maxGap"]))
        ]
        if not len(members):
            continue
        # Nivel de la cancha: la mediana del suelo bajo ella.
        px, pz = shapely.get_coordinates(pitch.exterior).T
        base = float(np.median(hm.sample(np.append(px, pitch.centroid.x), np.append(pz, pitch.centroid.y))))
        stands = shapely.difference(shapely.union_all(polys[members]), pitch)
        built = 0
        for stand in polygon_parts(np.asarray([stands])):
            if stand.area < sc["minStandArea"]:
                continue
            hole = next(
                (shapely.Polygon(ring) for ring in stand.interiors if shapely.Polygon(ring).contains(pitch.centroid)),
                None,
            )
            ref = hole if hole is not None else pitch.buffer(stand.distance(pitch), join_style="round")
            sx, sz = shapely.get_coordinates(stand.exterior).T
            reach = float(shapely.distance(ref, shapely.points(sx, sz)).max())
            count = max(math.ceil(reach / depth), 1)
            near = tree.query(stand, predicate="intersects")
            top = float(np.max(height[near[np.isin(near, members)]], initial=float(sc["minTop"])))
            top = min(max(top, float(sc["minTop"])), float(sc["maxTop"]))
            riser = min(max((top - front) / count, riser_min), riser_max)
            inner = ref
            for r in range(count):
                outer = ref.buffer((r + 1) * depth, join_style="round")
                band = shapely.intersection(stand, shapely.difference(outer, inner))
                inner = outer
                for part in polygon_parts(np.asarray([band])):
                    if part.area < sc["minRowArea"]:
                        continue
                    part = part.simplify(sc["simplify"])
                    if part.is_empty or part.geom_type != "Polygon":
                        continue
                    ring = shapely.get_coordinates(part.exterior)
                    y0 = float(hm.sample(ring[:, 0], ring[:, 1]).min())
                    # Una fila enterrada entera (la tribuna metida en un cerro) no se dibuja.
                    if base + front + r * riser <= y0:
                        continue
                    rows.append((part, y0, base + front + r * riser))
                    built += 1
        if built:
            stands_mask[members] = True
            names.append(el.get("tags", {}).get("name", str(el["id"])))
    return stands_mask, rows, names


def presence_fill(
    fc: dict, fr: Frame, polys: np.ndarray, rasters: dict[str, np.ndarray], res: float, pct: float
) -> tuple[np.ndarray, np.ndarray]:
    """Edificios que Open Buildings 2.5D ve en la foto pero que no tienen huella en Overture.

    Las huellas (Google/Microsoft ML y OSM) omiten sobre todo galpones grandes y casas nuevas.
    Cada mancha de presencia lejos de toda huella se vectoriza con la probabilidad interpolada
    (para no heredar la escalera de los píxeles de 4 m) y se regulariza a rectángulo cuando lo es.
    Devuelve los polígonos y su altura medida (NaN si la mancha no trae altura).
    """
    presence = np.nan_to_num(rasters["presence"])
    heights = rasters["height"]
    shape = presence.shape
    foot = rasterize(
        ((p, 1) for p in polys),
        out_shape=shape,
        transform=Affine(res, 0, fr.xmin, 0, res, fr.zmin),
        fill=0,
        dtype="uint8",
        all_touched=True,
    ).astype(bool)
    clear = ndimage.binary_dilation(foot, iterations=int(fc["clearancePx"]))
    labels, _ = ndimage.label((presence >= fc["minPresence"]) & ~clear)
    up = int(fc["upsample"])
    block = np.ones((up, up), dtype=bool)
    min_px = fc["minArea"] / (res * res)
    out_polys, out_h = [], []
    for k, sl in enumerate(ndimage.find_objects(labels), 1):
        if sl is None or (labels[sl] == k).sum() < min_px:
            continue
        # Un píxel de margen: el borde fino lo decide la probabilidad interpolada, no el píxel grueso.
        rs = slice(max(sl[0].start - 1, 0), min(sl[0].stop + 1, shape[0]))
        cs = slice(max(sl[1].start - 1, 0), min(sl[1].stop + 1, shape[1]))
        win = labels[rs, cs]
        own = win == k
        # El borde contra huellas vecinas se recorta después en vectorial (sin escalera de 4 m).
        allowed = ndimage.binary_dilation(own) & ((win == 0) | own)
        fine = ndimage.zoom(presence[rs, cs], up, order=1, mode="nearest", grid_mode=True)
        mask = (fine >= fc["minPresence"]) & np.kron(allowed, block)
        hv = heights[rs, cs][own & (np.nan_to_num(heights[rs, cs]) > 0)]
        h = float(np.percentile(hv, pct)) if hv.size else math.nan
        tr = Affine(res / up, 0, fr.xmin + cs.start * res, 0, res / up, fr.zmin + rs.start * res)
        for geom, _ in raster_shapes(mask.astype(np.uint8), mask=mask, transform=tr):
            poly = shapely.Polygon(geom["coordinates"][0]).simplify(fc["simplify"])
            if not poly.is_valid or poly.area < fc["minArea"]:
                continue
            with np.errstate(divide="ignore", invalid="ignore"):  # GEOS deja banderas de coma flotante
                rect = shapely.oriented_envelope(poly)
            out_polys.append(rect if poly.area / rect.area >= fc["minRectangularity"] else poly)
            out_h.append(h)
    fill = np.asarray(out_polys, dtype=object)
    if not len(fill):
        return fill, np.asarray(out_h)
    # Donde la mancha toca una huella vecina se le resta esa huella (más una junta) y queda la parte mayor.
    gap = float(fc["gap"])
    hit, other = shapely.STRtree(polys).query(fill, predicate="dwithin", distance=gap)
    for f in np.unique(hit):
        near = shapely.buffer(shapely.union_all(polys[other[hit == f]]), gap, join_style="mitre")
        rest = polygon_parts(np.asarray([shapely.difference(fill[f], near)]))
        fill[f] = max(rest, key=lambda g: g.area) if len(rest) else None
    ok = np.asarray([g is not None and g.area >= fc["minArea"] for g in fill])
    return fill[ok], np.asarray(out_h)[ok]


def footprint_heights(
    bc: dict, fr: Frame, polys: np.ndarray, centers: tuple[np.ndarray, np.ndarray], raster: np.ndarray, res: float, told: np.ndarray, floors: np.ndarray
) -> tuple[np.ndarray, np.ndarray]:
    """El alto de cada huella y de dónde sale: el que dice Overture (0, `told`), sus pisos (1, `floors`), el que midió Open
    Buildings (2, `raster`) o el de siempre (3)."""
    n, (rx, rz) = len(polys), centers
    id_grid = rasterize(
        [(p, k + 1) for k, p in enumerate(polys)],
        out_shape=raster.shape,
        transform=Affine(res, 0, fr.xmin, 0, res, fr.zmin),
        fill=0,
        dtype="int32",
    )
    ob_h = per_polygon_percentile(id_grid, raster, n, float(bc["heightPercentile"]))[1:]
    # Huellas muy chicas que no cubren ningún píxel: se usa el píxel del centro.
    missing = ~np.isfinite(ob_h)
    if missing.any():
        c = np.clip(((rx[missing] - fr.xmin) / res).astype(int), 0, raster.shape[1] - 1)
        r = np.clip(((rz[missing] - fr.zmin) / res).astype(int), 0, raster.shape[0] - 1)
        ob_h[missing] = raster[r, c]

    h_floors = floors * float(bc["floorHeight"])
    height = np.where(
        np.isfinite(told) & (told > 0),
        told,
        np.where(
            np.isfinite(h_floors) & (h_floors > 0),
            h_floors,
            np.where(np.isfinite(ob_h) & (ob_h > 0), ob_h, float(bc["defaultHeight"])),
        ),
    )
    source = np.where(
        np.isfinite(told) & (told > 0),
        0,
        np.where(np.isfinite(h_floors) & (h_floors > 0), 1, np.where(np.isfinite(ob_h) & (ob_h > 0), 2, 3)),
    )
    return height, source


def add_stands(ctx: Ctx, chunks: dict[tuple[int, int], list], stand_rows: list[tuple]) -> tuple[int, dict[tuple[int, int], list[int]]]:
    """Suma a sus chunks las filas de gradería. Devuelve cuántas son, y cuáles de cada chunk son filas."""
    bc, fr = ctx.cfg["buildings"], ctx.frame
    # Filas de gradería: van con su propia base y techo; "g" lista sus índices en el chunk. Las
    # vecinas se pisan un poco (cada escalón monta sobre el anterior): la más alta se queda con eso,
    # como entre edificios, para que no queden paredes repetidas en el borde del estadio.
    if stand_rows:
        row_polys, row_of, _, _ = resolve_overlaps(
            bc["overlaps"],
            np.asarray([part for part, _, _ in stand_rows], dtype=object),
            np.asarray([y1 for _, _, y1 in stand_rows]),
            0.0,
        )
        stand_rows = [(row_polys[k], *stand_rows[r][1:], r) for k, r in enumerate(row_of)]
    stand_index: dict[tuple[int, int], list[int]] = defaultdict(list)
    sink = float(bc["baseSink"])
    for part, y0, y1, r in stand_rows:
        rep = part.representative_point()
        key = (
            min(max(int((rep.x - fr.xmin) // fr.chunk), 0), fr.nx - 1),
            min(max(int((rep.y - fr.zmin) // fr.chunk), 0), fr.nz - 1),
        )
        items = chunks.setdefault(key, [])
        stand_index[key].append(len(items))
        seed = zlib.crc32(f"stand:{r}".encode()) & 0xFFFF
        items.append([round(y0 - sink, 2), round(y1, 2), seed, *polygon_rings(part)])
    return len(stand_rows), stand_index


def step_buildings(ctx: Ctx) -> None:
    bc = ctx.cfg["buildings"]
    fr = ctx.frame
    table = overture_table(ctx, "building", ["id", "geometry", "height", "num_floors", "is_underground"])
    geoms = shapely.from_wkb(wkb_array(table))
    n_src = len(geoms)

    def num_col(name: str) -> np.ndarray:
        if name not in table.column_names:
            return np.full(n_src, np.nan)
        return np.asarray(table.column(name).to_numpy(), dtype=np.float64)

    ov_height, ov_floors = num_col("height"), num_col("num_floors")
    ids = table.column("id").to_pylist()
    underground = (
        np.asarray([bool(u) for u in table.column("is_underground").to_pylist()])
        if "is_underground" in table.column_names
        else np.zeros(n_src, dtype=bool)
    )

    parts, src_idx = shapely.get_parts(geoms, return_index=True)
    keep = (shapely.get_type_id(parts) == 3) & ~underground[src_idx]
    parts, src_idx = parts[keep], src_idx[keep]
    parts = to_local_geoms(ctx, parts)
    parts = shapely.simplify(shapely.make_valid(parts), bc["simplifyTolerance"], preserve_topology=True)
    # make_valid/simplify pueden devolver multipolígonos: se vuelven a separar.
    parts2, sub_idx = shapely.get_parts(parts, return_index=True)
    is_poly = shapely.get_type_id(parts2) == 3
    polys, src_idx = parts2[is_poly], src_idx[sub_idx[is_poly]]
    reps = shapely.point_on_surface(polys)
    rx, rz = shapely.get_x(reps), shapely.get_y(reps)
    inside = (
        (shapely.area(polys) >= bc["minArea"]) & (rx >= fr.xmin) & (rx < fr.xmax) & (rz >= fr.zmin) & (rz < fr.zmax)
    )
    polys, src_idx, rx, rz = polys[inside], src_idx[inside], rx[inside], rz[inside]
    rasters, res = open_buildings_rasters(ctx)
    outline = outline_footprints(
        bc["outline"], fr, polys, rasters["presence"], res, float(bc["fill"]["minPresence"])
    )
    if outline.any():
        log(
            f"Contornos que no son un edificio: {int(outline.sum())} huellas "
            f"({shapely.area(polys[outline]).sum() / 1e6:.2f} km²); adentro quedan los techos que ve Open Buildings"
        )
        keep = ~outline
        polys, src_idx, rx, rz = polys[keep], src_idx[keep], rx[keep], rz[keep]
    n = len(polys)
    log(f"Edificios: {n} huellas (de {n_src} en Overture)")

    heights_raster = rasters["height"]
    height, source = footprint_heights(bc, fr, polys, (rx, rz), heights_raster, res, ov_height[src_idx], ov_floors[src_idx])
    seeds = np.asarray([zlib.crc32(str(ids[s]).encode()) & 0xFFFF for s in src_idx], dtype=np.int64)

    fill, fill_h = presence_fill(bc["fill"], fr, polys, rasters, res, float(bc["heightPercentile"]))
    if len(fill):
        freps = shapely.point_on_surface(fill)
        fx, fz = shapely.get_x(freps), shapely.get_y(freps)
        measured = np.isfinite(fill_h) & (fill_h > 0)
        polys = np.concatenate([polys, fill])
        rx, rz = np.concatenate([rx, fx]), np.concatenate([rz, fz])
        height = np.concatenate([height, np.where(measured, fill_h, float(bc["defaultHeight"]))])
        source = np.concatenate([source, np.where(measured, 4, 3)])
        fill_seeds = [zlib.crc32(f"ob:{x:.1f}:{z:.1f}".encode()) & 0xFFFF for x, z in zip(fx, fz, strict=True)]
        seeds = np.concatenate([seeds, np.asarray(fill_seeds, dtype=np.int64)])
        n = len(polys)
        fill_km2 = shapely.area(fill).sum() / 1e6
        log(f"Edificios sin huella en Overture, desde Open Buildings 2.5D: {len(fill)} ({fill_km2:.2f} km²)")

    hm = load_heightmap(ctx, "solid")
    stand_mask, stand_rows, stadiums = stadium_stands(ctx, fr, hm, polys, height)
    if stand_mask.any():
        keep = ~stand_mask
        polys, height, source, seeds = polys[keep], height[keep], source[keep], seeds[keep]
        log(
            f"Estadios con graderías: {', '.join(stadiums)} · "
            f"{int(stand_mask.sum())} huellas → {len(stand_rows)} filas"
        )
    polys, height, source, seeds, split, pieces = terrace_on_slopes(
        bc["terrace"], fr, hm, polys, height, source, seeds, heights_raster, res, float(bc["heightPercentile"])
    )
    del rasters, heights_raster
    if split:
        log(f"Casas escalonadas en ladera: {split} huellas partidas en {pieces} piezas")
    reps = shapely.point_on_surface(polys)
    tops = hm.sample(shapely.get_x(reps), shapely.get_y(reps)) + np.clip(height, float(bc["minHeight"]), float(bc["maxHeight"]))
    polys, origin, trimmed, dropped = resolve_overlaps(bc["overlaps"], polys, tops, float(bc["minArea"]))
    height, source, seeds = height[origin], source[origin], seeds[origin]
    if trimmed or dropped:
        log(f"Edificios que se pisaban: {trimmed} recortados y {dropped} quitados (quedaban tapados por otros más altos)")
    n = len(polys)
    reps = shapely.point_on_surface(polys)
    rx, rz = shapely.get_x(reps), shapely.get_y(reps)
    height = np.clip(height, float(bc["minHeight"]), float(bc["maxHeight"]))
    ground_center = hm.sample(rx, rz)
    # Base = punto más bajo del terreno bajo el contorno (vectorizado: una sola consulta al heightmap).
    ring_xy, ring_idx = shapely.get_coordinates(shapely.get_exterior_ring(polys), return_index=True)
    ground_min = np.full(n, np.inf)
    np.minimum.at(ground_min, ring_idx, hm.drawn(ring_xy[:, 0], ring_xy[:, 1]))
    y0s = np.round(ground_min - float(bc["baseSink"]), 2)
    y1s = np.round(ground_center + height, 2)
    ci = np.clip(np.floor((rx - fr.xmin) / fr.chunk).astype(int), 0, fr.nx - 1)
    cj = np.clip(np.floor((rz - fr.zmin) / fr.chunk).astype(int), 0, fr.nz - 1)
    chunks: dict[tuple[int, int], list] = {}
    for k, poly in enumerate(polys):
        chunks.setdefault((int(ci[k]), int(cj[k])), []).append(
            [float(y0s[k]), float(y1s[k]), int(seeds[k]), *polygon_rings(poly)]
        )
    stands, stand_index = add_stands(ctx, chunks, stand_rows)

    out_dir = ctx.out / "buildings"
    out_dir.mkdir(parents=True, exist_ok=True)
    for old in out_dir.glob("*.json"):
        old.unlink()
    index = []
    for (i, j), items in sorted(chunks.items()):
        data = {"b": items, **({"g": stand_index[(i, j)]} if stand_index.get((i, j)) else {})}
        write_file(out_dir / f"{i}_{j}.json", json.dumps(data, separators=(",", ":")))
        index.append([i, j, len(items)])

    labels = ["Overture", "pisos", "Open Buildings", "por defecto", "huella nueva (Open Buildings)"]
    counts = {name: int((source == k).sum()) for k, name in enumerate(labels)}
    tallest = float(height.max()) if n else 0.0
    log(f"Alturas por fuente: {counts} · más alto {tallest:.0f} m · mediana {float(np.median(height)):.1f} m")
    ctx.save_part(
        "buildings",
        {
            "buildings": {
                "url": "buildings/{i}_{j}.json",
                "count": n + stands,
                "chunks": index,
                "heightSources": counts,
            }
        },
    )
