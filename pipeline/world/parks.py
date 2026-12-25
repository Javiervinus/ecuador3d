"""Parques y canchas, su piso y la superficie de cada una: los pasos `pitch_surfaces` y `park_floors`."""

from __future__ import annotations

import json

import numpy as np
import shapely
from scipy.spatial import cKDTree

from world.base import ROOT, Ctx, log, polygon_parts, polygon_rings, write_file
from world.imagery import fetch_tiles, load_tile, lonlat_to_px
from world.osm import osm_area_geometries, overpass_fetch

PITCH_SPORTS = ("other", "soccer", "basketball", "volleyball", "tennis")  # contrato con src/formats/ground.ts
PITCH_SURFACES = ("photo", "grass", "turf", "hard", "earth", "sand", "blue", "teal")
SAME_PITCH = 5  # m entre los centros de una cancha en el mapa y en OSM para que sea la misma


def pitch_points(ctx: Ctx, frame) -> tuple[np.ndarray, np.ndarray]:
    """Los puntos de una cancha donde se mira la foto: uno por metro, sin sus orillas."""
    inside = ctx.cfg["grounds"]["pitchPhoto"]["inside"]
    cx, cz, ax, az, half, side = frame[:6]
    u, v = (np.linspace(-inside, inside, 2 * int(max(6, h)) + 1) * h for h in (half, side))
    u, v = (m.ravel() for m in np.meshgrid(u, v))
    return cx + ax * u - az * v, cz + az * u + ax * v


def fetch_pitch_photo(ctx: Ctx, frames: list) -> None:
    """La foto de esas canchas, que nadie más baja entera: el paso de los árboles solo trae la de los parques."""
    zoom, size = ctx.cfg["grounds"]["pitchPhoto"]["zoom"], ctx.cfg["imagery"]["tileSize"]
    tiles: set[tuple[int, int]] = set()
    for frame in frames:
        px, py = lonlat_to_px(*ctx.frame.local_to_lonlat(*pitch_points(ctx, frame)), zoom, size)
        tiles |= set(zip((px // size).astype(int).tolist(), (py // size).astype(int).tolist(), strict=True))
    if failed := fetch_tiles(ctx, zoom, sorted(tiles)):
        log(f"  Aviso: {failed} tiles z{zoom} no se pudieron descargar (sin foto, vale la etiqueta)")


def pitch_surface(ctx: Ctx, sport: int, tagged: int, frame) -> int:
    """Superficie de una cancha según la foto aérea: la etiqueta de OSM falta o se equivoca en muchas.

    Cuenta qué parte de la cancha es azul, turquesa, oscura (césped sintético) o verde; si nada alcanza, vale la etiqueta.
    """
    pc = ctx.cfg["grounds"]["pitchPhoto"]
    half = frame[4]
    seen = sample_tiles(ctx, *pitch_points(ctx, frame), pc["zoom"])
    # Lo que no tiene foto viene en -1, y con esos números parecería una cancha azul.
    seen = seen[seen[:, 0] >= 0]
    if not len(seen):
        return tagged
    r, g, b = seen.astype(float).T
    light = 0.2126 * r + 0.7152 * g + 0.0722 * b
    if PITCH_SPORTS[sport] == "soccer" or PITCH_SURFACES[tagged] in ("grass", "turf"):
        dark = np.mean(light < pc["dark"])
        green = np.mean((g > r * 1.03) & (g > b * 1.12) & (light >= pc["dark"]))
        small = half <= pc["smallHalf"] and (green >= pc["greenShare"] or np.median(light) < pc["smallDark"])
        if dark >= pc["turfShare"] or small:
            return PITCH_SURFACES.index("turf")
        if green >= pc["greenShare"]:
            return PITCH_SURFACES.index("grass")
    blue = np.mean((b > r * 1.12) & (b > g * 1.02))
    teal = np.mean((g > r * 1.12) & (b > r * 1.08) & (b <= g * 1.02) & (light > pc["dark"]))
    if blue + teal >= pc["paintShare"] and np.median(light) < pc["pale"]:
        return PITCH_SURFACES.index("blue" if blue >= teal * 0.8 else "teal")
    return tagged


def step_pitch_surfaces(ctx: Ctx) -> None:
    """Vuelve a decidir la superficie de las canchas en los chunks de calles ya hechos.

    Parte de la etiqueta de OSM, no de lo guardado: ahí ya está decidida, y si estaba mal no hay cómo saberlo.
    """
    changed = files = strange = 0
    chunks = sorted((ctx.out / "roads").glob("*.json"))
    fetch_pitch_photo(ctx, [pitch[2:8] for path in chunks for pitch in json.loads(path.read_text()).get("f", [])])
    _, tagged = tagged_features(ctx)
    centers = cKDTree([frame[:2] for _, _, frame, _ in tagged])
    for path in chunks:
        text = path.read_text()
        content = json.loads(text)
        for pitch in content.get("f", []):
            # En OSM pudieron moverla un poco desde que se armó el mapa.
            away, k = centers.query(pitch[2:4])
            same = away <= SAME_PITCH and tagged[k][0] == pitch[0]
            strange += not same
            surface = pitch_surface(ctx, pitch[0], tagged[k][1] if same else pitch[1], pitch[2:8])
            changed += surface != pitch[1]
            pitch[1] = surface
        now = json.dumps(content, separators=(",", ":"))
        if now != text:
            write_file(path, now)
            files += 1
    log(f"Canchas: {changed} con otra superficie, en {files} chunks; {strange} ya no están en OSM y parten de lo guardado")


def step_park_floors(ctx: Ctx) -> None:
    """Pisos de adoquín de un parque (pipeline/plans/planting/<parque>.json → `floors`) en los chunks de calles ya hechos.

    Las explanadas y paseos medidos sobre la foto y los senderos a pie, a su ancho, son un solo piso de borde recto:
    un sendero de 2 m no cabe en la textura de las calles, y la foto pone tierra entre las baldosas.
    Se suma a lo que ya haya: para achicar un piso hay que rehacer antes las calles.
    """
    fr = ctx.frame
    margin = ctx.cfg["roads"]["chunkMargin"]
    for source in sorted((ROOT / "pipeline/plans/planting").glob("*.json")):
        look = json.loads(source.read_text()).get("floors") if source.name != "species.json" else None
        if not look:
            continue
        zone = shapely.Polygon(look["zone"])
        own = [shapely.Polygon(ring) for ring in look["areas"]]
        own += [shapely.LineString(walk["line"]).buffer(walk["width"] / 2, cap_style="flat") for walk in look["walks"]]
        own = shapely.union_all(own)
        # Donde no va asfalto, haya o no explanada.
        plain = shapely.union_all([own, *(shapely.Polygon(ring) for ring in look["noAsphalt"])])
        material = ctx.cfg["roads"]["materials"].index(look["material"])
        for path in sorted((ctx.out / "roads").glob("*_*.json")):
            i, j = map(int, path.stem.split("_"))
            x0, z0 = fr.xmin + i * fr.chunk, fr.zmin + j * fr.chunk
            box = shapely.box(x0 - margin, z0 - margin, x0 + fr.chunk + margin, z0 + fr.chunk + margin)
            if not zone.union(shapely.Polygon(look.get("lawn", look["zone"]))).intersects(box):
                continue
            content = json.loads(path.read_text())
            polygon = lambda ring: shapely.make_valid(shapely.Polygon(np.reshape(ring, (-1, 2))))
            before = [a for a in content["a"] if a[0] == material and zone.contains(polygon(a[1]).centroid)]
            shapes = [own, *(shapely.difference(polygon(a[1]), shapely.union_all([polygon(hole) for hole in a[2:]])) for a in before)]
            asphalt = []
            for road in content["r"]:
                line = shapely.LineString(np.reshape(road[8], (-1, 2)))
                inside = line.intersection(plain)
                foot = road[0] <= look["footPriority"]
                if not zone.contains(line.centroid) or not (foot or (road[0] == look["footPriority"] + 1 and inside.length > look["inside"] * line.length)):
                    continue
                half = max(look["path"] / 2, road[1])
                # Un sendero de asfalto sigue siéndolo, menos donde cruza una explanada.
                if foot and road[4] == 0:
                    asphalt.append(line.difference(plain).buffer(half, quad_segs=4))
                    line = inside
                road[4] = material
                shapes.append(line.buffer(half, quad_segs=4))
            pitches = [polygon(f[8]) for f in content.get("f", [])]
            clip = box.difference(shapely.union_all(pitches).buffer(look["gap"]))
            content["a"] = [a for a in content["a"] if a not in before]
            parts = 0
            for kind, group in ((material, shapes), (0, asphalt)):
                floor = shapely.union_all(group).intersection(clip).simplify(0.1)
                rings = [[kind, *polygon_rings(p, 2)] for p in polygon_parts(np.asarray([floor], dtype=object)) if p.area > 1]
                content["a"] += [ring for ring in rings if ring not in content["a"]]
                parts += len(rings)
            # Lo demás del parque es pasto, menos junto a las calles de carros.
            if "lawn" in look:
                cars = [shapely.LineString(np.reshape(r[8], (-1, 2))).buffer(r[1] + max(r[2], r[3]) + look["lawnGap"]) for r in content["r"] if r[0] >= look["lawnCars"]]
                lawn = shapely.Polygon(look["lawn"]).buffer(0).intersection(box).difference(shapely.union_all(cars)).simplify(0.5)
                content["g"] = [polygon_rings(p, 1) for p in polygon_parts(np.asarray([lawn], dtype=object)) if p.area > 20]
            write_file(path, json.dumps(content, separators=(",", ":")))
            log(f"  {path.name}: {parts} pisos")


def ground_features(ctx: Ctx) -> tuple[list, list]:
    """Lo de `tagged_features`, con la superficie de cada cancha según la foto."""
    parks, pitches = tagged_features(ctx)
    fetch_pitch_photo(ctx, [frame for _, _, frame, _ in pitches])
    return parks, [(sport, pitch_surface(ctx, sport, tag, frame), frame, poly) for sport, tag, frame, poly in pitches]


def tagged_features(ctx: Ctx) -> tuple[list, list]:
    """Parques (y plazas, jardines, césped) y canchas deportivas de OSM, en el marco local.

    Devuelve los polígonos de parque y, por cancha, (deporte, superficie de la etiqueta, marco, polígono):
    el marco es el rectángulo orientado (centro, eje largo, medio largo y medio ancho) sobre
    el que el shader dibuja las líneas.
    """
    gc = ctx.cfg["grounds"]
    elements = overpass_fetch(ctx, gc["select"], "grounds", "parques y canchas")["elements"]

    def any_tag(tags: dict, spec: dict) -> bool:
        return any(tags.get(k) in v for k, v in spec.items())

    sport_of = {v: PITCH_SPORTS.index(name) for name, values in gc["sports"].items() for v in values}
    surface_of = {v: PITCH_SURFACES.index(name) for name, values in gc["surfaces"].items() for v in values}
    parks, pitches = [], []
    for el, geom in osm_area_geometries(ctx.frame, elements):
        tags = el.get("tags", {})
        geom = shapely.simplify(geom, gc["simplify"], preserve_topology=True)
        polys = [g for g in polygon_parts(np.asarray([geom], dtype=object)) if g.area >= gc["minArea"]]
        if any_tag(tags, gc["pitches"]):
            sports = [sport_of[v] for v in tags.get("sport", "").split(";") if v.strip() in sport_of]
            sport = sports[0] if sports else 0
            surface = surface_of.get(tags.get("surface"), 0)
            for poly in polys:
                with np.errstate(divide="ignore", invalid="ignore"):
                    rect = np.asarray(shapely.oriented_envelope(poly).exterior.coords)[:4]
                sides = np.diff(np.vstack([rect, rect[:1]]), axis=0)
                lens = np.hypot(sides[:, 0], sides[:, 1])
                if lens.min() <= 0:
                    continue
                k = int(np.argmax(lens[:2]))
                axis = sides[k] / lens[k]
                center = rect.mean(axis=0)
                frame = (*center, *axis, lens[k] / 2, lens[1 - k] / 2)
                pitches.append((sport, surface, frame, poly))
        elif any_tag(tags, gc["parks"]):
            parks += polys
    return parks, pitches


def sample_tiles(ctx: Ctx, x: np.ndarray, z: np.ndarray, zoom: int) -> np.ndarray:
    """Color RGB de la foto (tiles en caché) en puntos locales; -1 donde falta el tile."""
    ts = ctx.cfg["imagery"]["tileSize"]
    out = np.full((len(x), 3), -1, dtype=np.int16)
    if not len(x):
        return out
    lon, lat = ctx.frame.local_to_lonlat(x, z)
    px, py = lonlat_to_px(lon, lat, zoom, ts)
    tx, ty = (px // ts).astype(np.int64), (py // ts).astype(np.int64)
    key = tx * (1 << 24) + ty
    order = np.argsort(key, kind="stable")
    for group in np.split(order, np.flatnonzero(np.diff(key[order])) + 1):
        tile = load_tile(str(ctx.cache), zoom, int(tx[group[0]]), int(ty[group[0]]), ts)
        if tile is None:
            continue
        cx = np.clip((px[group] - tx[group] * ts).astype(np.int64), 0, tile.shape[1] - 1)
        cy = np.clip((py[group] - ty[group] * ts).astype(np.int64), 0, tile.shape[0] - 1)
        out[group] = tile[cy, cx]
    return out


def color_features(rgb: np.ndarray) -> np.ndarray:
    """Luminancia y dos ejes de color: cálido-frío (r-b) y magenta-verde."""
    r, g, b = (rgb[:, k].astype(np.float64) for k in range(3))
    return np.column_stack([(r + g + b) / 3, r - b, (r + b) / 2 - g])


def neighborhood_prior(
    points: np.ndarray, labels: np.ndarray, query: np.ndarray, classes: list[int], ph: dict, skip_self: bool
) -> np.ndarray:
    """Fracción (ponderada por distancia) de cada material entre las calles etiquetadas más cercanas."""
    k = ph["priorNeighbors"] + (1 if skip_self else 0)
    dist, idx = cKDTree(points).query(query, k=k)
    if skip_self:
        dist, idx = dist[:, 1:], idx[:, 1:]
    weight = np.exp(-dist / ph["priorScale"])
    out = np.stack([(weight * (labels[idx] == c)).sum(axis=1) for c in classes], axis=1)
    total = out.sum(axis=1, keepdims=True)
    return np.divide(out, total, out=np.zeros_like(out), where=total > 0)


def surface_votes(
    train_x: np.ndarray,
    train_y: np.ndarray,
    train_p: np.ndarray,
    query_x: np.ndarray,
    query_p: np.ndarray,
    classes: list[int],
    ph: dict,
) -> np.ndarray:
    """Votos por material de los k vecinos en (color de la foto, material de las calles de alrededor).

    Los barrios suelen ser parejos (una ciudadela entera de hormigón, un sector de tierra),
    así que el vecindario pesa tanto como el color.
    """
    prior_train = neighborhood_prior(train_p, train_y, train_p, classes, ph, skip_self=True)
    prior_query = neighborhood_prior(train_p, train_y, query_p, classes, ph, skip_self=False)
    mu = train_x.mean(axis=0)
    sd = train_x.std(axis=0)
    sd[sd == 0] = 1
    a = np.hstack([(train_x - mu) / sd, prior_train * ph["priorWeight"]])
    b = np.hstack([(query_x - mu) / sd, prior_query * ph["priorWeight"]])
    _, idx = cKDTree(a).query(b, k=ph["neighbors"])
    return np.stack([(train_y[idx] == c).mean(axis=1) for c in classes], axis=1)


def cross_validate(
    x: np.ndarray, y: np.ndarray, p: np.ndarray, classes: list[int], ph: dict, rng: np.random.Generator
) -> tuple[float, np.ndarray, float, float]:
    """Exactitud general, matriz de confusión, fracción segura (voto >= minVote) y su exactitud."""
    fold = rng.integers(0, ph["folds"], len(x))
    votes = np.zeros((len(x), len(classes)))
    for f in range(ph["folds"]):
        test = fold == f
        votes[test] = surface_votes(x[~test], y[~test], p[~test], x[test], p[test], classes, ph)
    pred = np.asarray(classes)[votes.argmax(axis=1)]
    sure = votes.max(axis=1) >= ph["minVote"]
    confusion = np.array([[int(np.sum((y == a) & (pred == b))) for b in classes] for a in classes])
    return float((pred == y).mean()), confusion, float(sure.mean()), float((pred == y)[sure].mean())
