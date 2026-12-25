"""Lugares con nombre, sus fotos y a dónde se llega: los pasos `landmarks` y `places`."""

from __future__ import annotations

import io
import json
import re
import time
import urllib.error
import urllib.parse
import zlib
from collections import defaultdict
from collections.abc import Callable
from pathlib import Path

import numpy as np
import shapely
from PIL import Image
from scipy.spatial import cKDTree

from world.base import ROOT, Ctx, http_get, load_heightmap, log, polygon_parts, write_file
from world.osm import osm_area_geometries, overpass_fetch
from world.roads import building_footprints


def network_points(ctx: Ctx, name: str, step: float) -> np.ndarray:
    """Puntos (x, z) por donde pasa una red del pipeline (walks.bin, traffic.bin), cada `step` m
    a lo largo de sus tramos (un puente largo puede ser una sola recta entre sus dos extremos).
    Formato: from, to e inicio de cada tramo (uint32) y los puntos de a pares int16 en `unit` m."""
    part = ctx.manifest()[name]
    raw = (ctx.out / part["url"]).read_bytes()
    edges, count = part["edges"], part["points"]
    starts = np.frombuffer(raw, dtype="<u4", count=edges + 1, offset=4 * 2 * edges).astype(np.int64)
    pts = np.frombuffer(raw, dtype="<i2", count=count * 2, offset=4 * (3 * edges + 1))
    pts = pts.reshape(-1, 2).astype(np.float64) * float(part["unit"])
    # Segmentos dentro de cada tramo (el último punto de un tramo no se une al primero del otro).
    inner = np.ones(max(count - 1, 0), dtype=bool)
    inner[starts[1:-1] - 1] = False
    a = pts[:-1][inner]
    b = pts[1:][inner]
    n = np.maximum(np.ceil(np.hypot(*(b - a).T) / step).astype(np.int64), 1)
    seg = np.repeat(np.arange(len(a)), n)
    t = (np.arange(int(n.sum())) - np.repeat(np.cumsum(n) - n, n)) / np.repeat(n, n)
    return np.vstack([a[seg] + (b - a)[seg] * t[:, None], pts])


def arrival_snapper(ctx: Ctx) -> Callable[[float, float], tuple[float, float, str]]:
    """Dónde se llega a un punto (x, z): al mismo, salvo que caiga en el agua o dentro de un
    edificio (el centro de un puente, un museo); entonces, al punto más cercano de la red peatonal
    o, si no hay a menos de `geocoder.arrival.snap` m, de la de tráfico (las dos pasan por los
    tableros de los puentes). Devuelve (x, z, motivo), con el motivo vacío si no se movió."""
    ac = ctx.cfg["geocoder"]["arrival"]
    snap = float(ac["snap"])
    hm = load_heightmap(ctx)
    water_level = ctx.terrain_part()["waterLevel"]
    footprints = shapely.STRtree(building_footprints(ctx, 0.0)[0])
    networks = [network_points(ctx, name, float(ac["step"])) for name in ac["networks"]]
    trees = [cKDTree(pts) for pts in networks]

    def arrive(x: float, z: float) -> tuple[float, float, str]:
        wet = float(hm.sample(x, z)[0]) < water_level
        inside = len(footprints.query(shapely.Point(x, z), predicate="within")) > 0
        if wet or inside:
            for pts, tree in zip(networks, trees, strict=True):
                dist, k = tree.query([x, z])
                if dist <= snap:
                    return float(pts[k][0]), float(pts[k][1]), f"{'agua' if wet else 'edificio'}, {dist:.0f} m"
        return x, z, ""

    return arrive


def step_landmarks(ctx: Ctx) -> None:
    """Lugares del panel: cada uno buscado por nombre en Nominatim (`query`) o, si el nombre es
    ambiguo, por su elemento de OSM (`osm`, p. ej. "W177730447"), o puesto a mano (`lat`, `lon`)
    si OSM lo parte o lo cambia de elemento. Guarda su centro (cx, cz: el marcador) y el punto al que se llega (x, z): el mismo, salvo que caiga en el agua o dentro de
    un edificio (el centro de un puente, un museo); entonces, el punto más cercano de la red
    peatonal o, si no hay a menos de `arrival.snap` m, de la de tráfico (las dos pasan por los
    tableros de los puentes)."""
    gc = ctx.cfg["geocoder"]
    b = ctx.cfg["bbox"]
    fr = ctx.frame
    cache_path = ctx.cache / "geocode.json"
    cache = json.loads(cache_path.read_text()) if cache_path.exists() else {}
    viewbox = f"{b['west']},{b['north']},{b['east']},{b['south']}"
    landmarks, last = [], 0.0
    for lm in ctx.cfg["landmarks"]:
        if "lat" in lm:
            x, z = fr.lonlat_to_local(lm["lon"], lm["lat"])
            landmarks.append({"name": lm["name"], "lat": lm["lat"], "lon": lm["lon"], "x": float(x), "z": float(z)})
            continue
        if "osm" in lm:
            key = f"osm:{lm['osm']}"
            url = f"{gc['lookupUrl']}?{urllib.parse.urlencode({'osm_ids': lm['osm'], 'format': 'jsonv2'})}"
        else:
            key = f"{lm['query']}|{viewbox}"
            q = urllib.parse.urlencode(
                {"q": lm["query"], "format": "jsonv2", "limit": 1, "viewbox": viewbox, "bounded": 1}
            )
            url = f"{gc['url']}?{q}"
        if key not in cache:
            wait = gc["minIntervalMs"] / 1000 - (time.time() - last)
            if wait > 0:
                time.sleep(wait)
            cache[key] = json.loads(http_get(url, ctx.cfg["userAgent"]))
            last = time.time()
        hits = cache[key]
        if not hits:
            ctx.skip("landmarks", lm["name"], "Nominatim no lo encuentra en el mapa")
            continue
        lon, lat = float(hits[0]["lon"]), float(hits[0]["lat"])
        x, z = fr.lonlat_to_local(lon, lat)
        landmarks.append({"name": lm["name"], "lat": lat, "lon": lon, "x": float(x), "z": float(z)})
    cache_path.write_text(json.dumps(cache, ensure_ascii=False, indent=1))

    arrive = arrival_snapper(ctx)
    moved = []
    for lm in landmarks:
        lm["cx"], lm["cz"] = round(lm["x"], 1), round(lm["z"], 1)
        x, z, why = arrive(lm["x"], lm["z"])
        if why:
            moved.append(f"{lm['name']} ({why})")
        lm["x"], lm["z"] = round(x, 1), round(z, 1)
    if moved:
        log(f"  Llegada corrida a la red caminable: {', '.join(moved)}")
    spawn = next((lm for lm in landmarks if lm["name"] == ctx.cfg["spawn"]), None)
    if spawn is None:
        if all(lm["name"] != ctx.cfg["spawn"] for lm in ctx.cfg["landmarks"]):
            raise SystemExit(f"config/region.json: se entra por '{ctx.cfg['spawn']}' (spawn), que no está en landmarks")
        spawn = landmarks[0] if landmarks else None
        ctx.skip("spawn", ctx.cfg["spawn"], f"Nominatim no lo encuentra en el mapa: se entra por '{spawn['name']}'" if spawn else "no se encontró ningún lugar")
    log(f"Lugares: {len(landmarks)} de {len(ctx.cfg['landmarks'])}")
    ctx.save_part("landmarks", {"landmarks": landmarks, "spawn": spawn})


def place_thumb(photo: Path, path: Path, tc: dict, focus: list[float] | None) -> None:
    """Miniatura cuadrada de la foto de una ficha (la lista de lugares del menú de pausa): el
    recorte se centra en `focus` (x %, y %) si el lugar lo trae, igual que la ficha."""
    img = Image.open(photo).convert("RGB")
    w, h = img.size
    side = min(w, h)
    fx, fy = (focus or [50, 50])[:2]
    x0 = min(max(w * fx / 100 - side / 2, 0), w - side)
    y0 = min(max(h * fy / 100 - side / 2, 0), h - side)
    size = int(tc["size"])
    img = img.crop((round(x0), round(y0), round(x0) + side, round(y0) + side)).resize((size, size), Image.LANCZOS)
    blob = io.BytesIO()
    img.save(blob, "WEBP", quality=int(tc["quality"]), method=6)
    write_file(path, blob.getvalue())


class ContactRequired(Exception):
    """El sitio pide un contacto en el User-Agent y no hay uno configurado: no se le pide nada, no se inventa."""


def commons_get(ctx: Ctx, url: str) -> bytes:
    """Wikimedia pide un contacto en el User-Agent de los programas. Sin `places.photos.contact`
    no se le pide nada, y quedan las fotos que ya están."""
    contact = ctx.cfg["places"]["photos"]["contact"]
    if not contact:
        raise ContactRequired("Wikimedia pide un contacto para descargar fotos: falta places.photos.contact en config/region.json")
    return http_get(url, f"{ctx.cfg['userAgent']} ({contact})")


def commons_photo(ctx: Ctx, title: str, width: int, path: Path) -> dict:
    """Foto de Wikimedia Commons (`title` = "File:…") a `width` px en `path`, con el crédito que
    pide su licencia: autor (sin HTML), licencia y la página del archivo."""
    pc = ctx.cfg["places"]["photos"]
    q = urllib.parse.urlencode(
        {
            "action": "query",
            "titles": title,
            "prop": "imageinfo",
            "iiprop": "url|extmetadata",
            "iiurlwidth": width,
            "format": "json",
        }
    )
    info_path = ctx.cache / "commons" / f"{zlib.crc32(q.encode()):08x}.json"
    if not info_path.exists():
        info_path.parent.mkdir(parents=True, exist_ok=True)
        info_path.write_bytes(commons_get(ctx, f"{pc['api']}?{q}"))
    pages = json.loads(info_path.read_text())["query"]["pages"]
    info = next(iter(pages.values()))["imageinfo"][0]
    meta = info.get("extmetadata", {})

    def text(key: str) -> str:
        return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", meta.get(key, {}).get("value", ""))).strip()

    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(commons_get(ctx, info["thumburl"]))
    return {
        "artist": text("Artist"),
        "license": text("LicenseShortName"),
        "source": info["descriptionurl"],
    }


def step_places(ctx: Ctx) -> None:
    """Lugares con ficha (config/places.json) y barrios para el título de zona.

    - Zonas: los límites administrativos de OSM (`places.zones.select`) de los niveles en
      `levels` (barrio, parroquia, cantón), simplificados; el juego muestra el más chico que
      contiene al jugador. Del nombre se quitan los prefijos de `stripPrefixes` ("Parroquia …") y
      se corrigen los de `rename` (tildes que faltan en OSM: "Duran").
    - Dónde está cada ficha y a dónde lleva su botón "Ir aquí" (ver place_anchors).
    - Fotos de las fichas: de Wikimedia Commons (`photo.file` de cada lugar), a `photos.width`
      px, con autor, licencia y enlace para el crédito.
    """
    pc = ctx.cfg["places"]
    zc = pc["zones"]
    fr = ctx.frame
    levels = {int(k): v for k, v in zc["levels"].items()}
    elements = overpass_fetch(ctx, zc["select"], "zones", "barrios y parroquias")["elements"]
    zones = []
    for el, geom in osm_area_geometries(fr, elements):
        tags = el.get("tags", {})
        name = tags.get("name", "")
        level = int(tags.get("admin_level", "0") or 0)
        if not name or level not in levels:
            continue
        for prefix in zc["stripPrefixes"]:
            name = name.removeprefix(prefix)
        name = zc["rename"].get(name, name)
        rings = []
        for part in polygon_parts(np.asarray([geom.simplify(zc["simplify"])])):
            if part.area >= zc["minArea"]:
                rings.append(np.round(np.asarray(part.exterior.coords)[:-1]).astype(int).ravel().tolist())
        if rings:
            box = [round(v) for v in geom.bounds]
            zones.append({"name": name, "kind": levels[level], "bbox": box, "rings": rings})
    # De la más chica a la más grande: la primera que contiene al jugador es la que se muestra.
    zones.sort(key=lambda z: (z["bbox"][2] - z["bbox"][0]) * (z["bbox"][3] - z["bbox"][1]))
    write_file(ctx.out / "zones.json", json.dumps({"zones": zones}, ensure_ascii=False, separators=(",", ":")))

    places = json.loads((ROOT / "config" / "places.json").read_text())["places"]
    anchors = place_anchors(ctx, places)
    photos, kept = {}, 0
    known = ctx.manifest().get("places", {}).get("photos", {})
    for place in places:
        photo = place.get("photo")
        if not photo:
            continue
        rel = f"places/{place['id']}.jpg"
        thumb = f"places/{place['id']}.thumb.webp"
        try:
            credit = commons_photo(ctx, photo["file"], int(pc["photos"]["width"]), ctx.out / rel)
            place_thumb(ctx.out / rel, ctx.out / thumb, pc["photos"]["thumb"], photo.get("focus"))
            photos[place["id"]] = {"url": rel, "thumb": thumb, **credit}
        except ContactRequired as err:
            # Sin contacto no se descarga nada: valen la foto y el crédito que el mundo ya tenía.
            if place["id"] in known and (ctx.out / rel).exists() and (ctx.out / thumb).exists():
                photos[place["id"]] = known[place["id"]]
                kept += 1
            else:
                log(f"  Aviso: sin foto para '{place['id']}': {err}")
        except (RuntimeError, KeyError, StopIteration, urllib.error.HTTPError) as err:
            log(f"  Aviso: sin foto para '{place['id']}' ({photo['file']}): {err}")
    kinds = defaultdict(int)
    for z in zones:
        kinds[z["kind"]] += 1
    log(f"Zonas: {dict(kinds)} · fotos de lugares: {len(photos)} de {sum(1 for p in places if p.get('photo'))} ({kept} de las que ya estaban)")
    ctx.save_part("places", {"places": {"zones": "zones.json", "anchors": anchors, "photos": photos}})


def place_anchors(ctx: Ctx, places: list[dict]) -> dict[str, list[float]]:
    """Centro (el marcador y la cercanía que abre la ficha) y punto de llegada ("Ir aquí") de cada
    lugar con ficha, como [cx, cz, x, z]. `anchor` es un lugar del panel (`landmark`, ya con su
    llegada), un ícono construido a mano (`monument`, por su id en config/game.json) o `lat` y
    `lon`; en los dos últimos, la llegada se corre fuera del agua y de los edificios igual que la
    de los lugares del panel (ver arrival_snapper)."""
    fr = ctx.frame
    landmarks = {lm["name"]: lm for lm in json.loads((ctx.parts / "landmarks.json").read_text())["landmarks"]}
    game = json.loads((ROOT / "config" / "game.json").read_text())
    monuments = {m["id"]: m for m in game["monuments"]["list"]}
    arrive = None
    anchors, moved = {}, []
    for place in places:
        a = place["anchor"]
        if "landmark" in a:
            lm = landmarks.get(a["landmark"])
            if lm is None:
                if all(listed["name"] != a["landmark"] for listed in ctx.cfg["landmarks"]):
                    raise SystemExit(f"config/places.json: '{place['id']}' usa el lugar '{a['landmark']}', que no está en config/region.json → landmarks")
                ctx.skip("places", place["id"], f"su lugar '{a['landmark']}' no se encontró al armar el mapa", {"file": "config/places.json"})
                continue
            anchors[place["id"]] = [lm["cx"], lm["cz"], lm["x"], lm["z"]]
            continue
        if "monument" in a:
            mon = monuments.get(a["monument"])
            if mon is None:
                raise SystemExit(
                    f"config/places.json: '{place['id']}' usa el ícono '{a['monument']}', que no está en "
                    "config/game.json → monuments.list"
                )
            lat, lon = mon["lat"], mon["lon"]
        elif "lat" in a and "lon" in a:
            lat, lon = a["lat"], a["lon"]
        else:
            raise SystemExit(f"config/places.json: '{place['id']}' necesita anchor.landmark, anchor.monument o lat y lon")
        if arrive is None:
            arrive = arrival_snapper(ctx)
        cx, cz = (float(v) for v in fr.lonlat_to_local(lon, lat))
        x, z, why = arrive(cx, cz)
        if why:
            moved.append(f"{place['id']} ({why})")
        anchors[place["id"]] = [round(cx, 1), round(cz, 1), round(x, 1), round(z, 1)]
    if moved:
        log(f"  Llegada corrida a la red caminable: {', '.join(moved)}")
    return anchors
