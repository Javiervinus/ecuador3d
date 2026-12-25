"""Los negocios y lugares del buscador, de Overture y de OSM."""

from __future__ import annotations

import itertools
import math
from collections import defaultdict

import numpy as np
import shapely

from world.base import Ctx, log, overture_table, to_local_geoms, wkb_array
from world.osm import osm_area_geometries, overpass_fetch
from world.search_text import SearchText


def search_category_index(
    text: SearchText, categories: list[dict]
) -> tuple[dict[str, int], list[tuple[list[str], int]]]:
    """Categoría de cada clave de Overture y los comienzos de nombre que la delatan (`prefixes`:
    "Hospital …", "Farmacia …"), normalizados y del más largo al más corto."""
    by_key: dict[str, int] = {}
    phrases: list[tuple[list[str], int]] = []
    for k, cat in enumerate(categories):
        for key in cat["keys"]:
            if key in by_key:
                log(f"  Aviso: la clave '{key}' está en dos categorías del buscador; vale la primera")
            by_key.setdefault(key, k)
        phrases += [(text.tokens(phrase), k) for phrase in cat.get("prefixes", [])]
    phrases.sort(key=lambda item: -len(item[0]))
    return by_key, phrases


def search_name_category(toks: list[str], phrases: list[tuple[list[str], int]]) -> int | None:
    """Categoría que dice el comienzo del nombre (la frase más larga que calce), o None."""
    return next((k for words, k in phrases if toks[: len(words)] == words), None)


def search_places(ctx: Ctx, text: SearchText) -> list[dict]:
    """Negocios y lugares de Overture Places con `minConfidence` o más y no cerrados, con su
    categoría en español: la primera de su taxonomía (de la más específica a la más general) que
    esté en `categories` o, si esa es muy general (`generic`: "health_care" para el Hospital Luis
    Vernaza) o no hay, la que diga el comienzo del nombre; las vistosas (`confirm`: centro
    comercial, hospital…) necesitan una palabra del nombre o mucha confianza. La marca va de nombre
    alternativo. Los del mismo nombre a menos de `dedupeMeters` son el mismo (queda el de más
    confianza)."""
    pc = ctx.cfg["search"]["places"]
    fr = ctx.frame
    table = overture_table(ctx, "place", pc["columns"])
    geoms = to_local_geoms(ctx, shapely.from_wkb(wkb_array(table)))
    xy = shapely.get_coordinates(shapely.point_on_surface(geoms))
    by_key, phrases = search_category_index(text, pc["categories"])
    fallback = len(pc["categories"])
    label_of = {cat["label"]: k for k, cat in enumerate(pc["categories"])}
    confirm_words = {
        k: [text.plain(w) for w in cat["confirm"]["words"]]
        for k, cat in enumerate(pc["categories"])
        if "confirm" in cat
    }
    closed = set(pc["closedStatuses"])
    found = []
    for r, row in enumerate(table.drop(["geometry"]).to_pylist()):
        name = " ".join(((row.get("names") or {}).get("primary") or "").split())
        conf = float(row.get("confidence") or 0.0)
        x, z = xy[r]
        if not name or conf < pc["minConfidence"] or row.get("operating_status") in closed:
            continue
        if not (fr.xmin < x < fr.xmax and fr.zmin < z < fr.zmax):
            continue
        tax = row.get("taxonomy") or {}
        legacy = row.get("categories") or {}
        chain = [tax.get("primary"), legacy.get("primary"), row.get("basic_category")]
        chain += reversed(tax.get("hierarchy") or [])
        cat = next((by_key[c] for c in chain if c in by_key), fallback)
        toks = text.tokens(name)
        plain = " ".join(toks)
        named = search_name_category(toks, phrases)
        if named is not None and (cat == fallback or pc["categories"][cat].get("generic")):
            cat = named
        confirm = pc["categories"][cat].get("confirm") if cat < fallback else None
        if confirm and not any(w in plain for w in confirm_words[cat]):
            # Overture exagera las categorías vistosas ("hospital" a un consultorio, "shopping_mall" a
            # una peluquería). Sin una palabra del nombre que lo confirme vale, en orden, la que diga
            # el nombre, otra de sus categorías o, si trae otras que no conocemos o tiene poca
            # confianza, `otherwise` (su `confidence` es la de que el lugar exista, no la categoría).
            others = [*(legacy.get("alternate") or []), *(tax.get("alternates") or [])]
            alternates = [by_key[c] for c in others if c in by_key and "confirm" not in pc["categories"][by_key[c]]]
            if named is not None and named != cat:
                cat = named
            elif alternates:
                cat = alternates[0]
            elif others or conf < confirm["confidence"]:
                cat = label_of[confirm["otherwise"]]
        brand = (((row.get("brand") or {}).get("names") or {}).get("primary") or "").strip()
        alt = [brand] if brand and text.plain(brand) not in plain else []
        weight = pc["categories"][cat]["weight"] if cat < fallback else pc["fallback"]["weight"]
        rank = min(weight + pc["confidenceWeight"] * conf, 1.0)
        found.append({"name": name, "alt": alt, "cat": cat, "rank": rank, "conf": conf, "key": plain})
        found[-1].update(x=float(x), z=float(z))
    # Duplicados: mismo nombre y casi el mismo lugar.
    found.sort(key=lambda p: -p["conf"])
    kept: dict[str, list[dict]] = defaultdict(list)
    near = float(pc["dedupeMeters"])
    places = []
    for p in found:
        if any(math.hypot(p["x"] - q["x"], p["z"] - q["z"]) < near for q in kept[p["key"]]):
            continue
        kept[p["key"]].append(p)
        places.append(p)
    log(f"  Negocios y lugares: {len(places)} (de {table.num_rows} de Overture; {len(found) - len(places)} repetidos)")
    return places


def search_osm_places(ctx: Ctx, text: SearchText) -> list[dict]:
    """Lugares con nombre de OSM (`osmPlaces.select`: negocios, oficinas, salud, turismo, recreo,
    historia y los centros comerciales, que en Guayaquil suelen estar dibujados como uso de suelo),
    con su categoría en español: la de su etiqueta (`osmPlaces.tags`, "clave=valor"; si no está, el
    valor como clave de Overture de `places.categories`; si tampoco, la de la clave en `defaults`) o,
    si esa es muy general, la que diga el comienzo del nombre. Los de `skip` (bebederos, buzones…)
    no van.

    Cada uno con su punto (el nodo o uno dentro del área) y su forma, contra la que se validan las
    posiciones de Overture (ver search_merge_places); sus otros nombres (`altTags`) de alternativos,
    y un poco más de importancia si es notable (`notable.tags`: tiene artículo en Wikidata)."""
    oc = ctx.cfg["search"]["osmPlaces"]
    pc = ctx.cfg["search"]["places"]
    fr = ctx.frame
    categories = pc["categories"]
    by_key, phrases = search_category_index(text, categories)
    fallback = len(categories)
    label_of = {cat["label"]: k for k, cat in enumerate(categories)}
    label_of[pc["fallback"]["label"]] = fallback
    unknown = sorted({v for v in [*oc["tags"].values(), *oc["defaults"].values()] if v not in label_of})
    if unknown:
        raise SystemExit(
            f"config/region.json → search.osmPlaces usa categorías que no están en search.places: {unknown}"
        )
    skip = set(oc["skip"])
    elements = overpass_fetch(ctx, oc["select"], "search-places", "lugares con nombre")["elements"]
    shapes = {id(el): geom for el, geom in osm_area_geometries(fr, [e for e in elements if e["type"] != "node"])}
    places = []
    for el in elements:
        tags = el.get("tags", {})
        name = " ".join(tags.get("name", "").split())
        key = next((k for k in oc["keys"] if k in tags), None)
        if not name or key is None or f"{key}={tags[key]}" in skip:
            continue
        if el["type"] == "node":
            geom = shapely.Point(*(float(v) for v in fr.lonlat_to_local(el["lon"], el["lat"])))
        elif id(el) in shapes:
            geom = shapes[id(el)]
        else:
            # Vías abiertas y relaciones que no son áreas: la línea o los puntos de sus miembros.
            pts = [p for p in el.get("geometry") or [] if p]
            pts = pts or [p for m in el.get("members", []) for p in m.get("geometry") or [] if p]
            if not pts:
                continue
            x, z = fr.lonlat_to_local(np.array([p["lon"] for p in pts]), np.array([p["lat"] for p in pts]))
            xz = np.column_stack([x, z])
            geom = shapely.LineString(xz) if el["type"] == "way" and len(pts) > 1 else shapely.MultiPoint(xz)
        if geom.is_empty:
            continue
        if isinstance(geom, shapely.LineString):
            spot = geom.interpolate(0.5, normalized=True)
        elif isinstance(geom, shapely.MultiPoint):
            spot = geom.centroid
        else:
            spot = shapely.point_on_surface(geom)
        x, z = (float(v) for v in shapely.get_coordinates(spot)[0])
        if not (fr.xmin < x < fr.xmax and fr.zmin < z < fr.zmax):
            continue
        label = oc["tags"].get(f"{key}={tags[key]}")
        if label is not None:
            cat = label_of[label]
        else:
            cat = by_key.get(tags[key], label_of[oc["defaults"].get(key, pc["fallback"]["label"])])
        toks = text.tokens(name)
        named = search_name_category(toks, phrases)
        if named is not None and (cat == fallback or categories[cat].get("generic")):
            cat = named
        alt: list[str] = []
        for tag in oc["altTags"]:
            for value in tags.get(tag, "").split(";"):
                value = " ".join(value.split())
                # La marca o el alternativo que ya están en el nombre ("KFC" de "KFC - San Marino") sobran.
                if value and not set(text.tokens(value)) <= set(toks) and value not in alt:
                    alt.append(value)
        notable = any(t in tags for t in oc["notable"]["tags"])
        weight = categories[cat]["weight"] if cat < fallback else pc["fallback"]["weight"]
        rank = weight + pc["confidenceWeight"] * oc["confidence"] + (oc["notable"]["weight"] if notable else 0.0)
        places.append({"name": name, "alt": alt, "cat": cat, "rank": min(rank, 1.0), "key": " ".join(toks)})
        places[-1].update(x=x, z=z, geom=geom, osm=f"{el['type']}/{el['id']}", notable=notable)
    log(f"  Lugares de OSM: {len(places)} (de {len(elements)} elementos con nombre)")
    return places


# Cómo se parecen los nombres, de más a menos (gana el nivel más bajo): los tres primeros y
# `within` con la misma categoría son el mismo lugar; los otros solo corrigen la posición.
SAME_WORDS, SAME_LOOSE, SAME_OWN, WITHIN, CONTAINS = range(5)


class PlaceNames:
    """Cómo se comparan los nombres de dos lugares (config `osmPlaces.match`)."""

    def __init__(self, ctx: Ctx, text: SearchText) -> None:
        sc = ctx.cfg["search"]
        self.text = text
        self.mc = sc["osmPlaces"]["match"]
        pc = sc["places"]
        self.cats = pc["categories"]
        self.fallback = len(self.cats)
        self.groups = [c["group"] for c in self.cats] + [pc["fallback"]["group"]]
        self.weights = [c["weight"] for c in self.cats] + [pc["fallback"]["weight"]]
        self.stop = set(sc["text"]["stopwords"])
        self.ignore = {t for w in self.mc["ignoreWords"] for t in self.text.tokens(w)}
        # Genéricas: las de los nombres y alias de las categorías (no las de `prefixes`: "Tía" y "Supermaxi"
        # son marcas) y `genericWords`.
        phrases = [w for c in self.cats for w in [c["label"], *c.get("aliases", [])]]
        self.generic = {t for w in [*phrases, *self.mc["genericWords"]] for t in self.text.tokens(w)}
        self.far = {k for k, c in enumerate(self.cats) if c["label"] in set(self.mc["farCategories"])}
        self.holds = {k for k, c in enumerate(self.cats) if c["label"] in set(self.mc["containers"])}

    def words(self, name: str) -> frozenset[str]:
        """Las palabras del nombre sin las vacías ni las de `ignoreWords`."""
        return frozenset(t for t in self.text.tokens(name) if t not in self.stop and t not in self.ignore)

    def full(self, name: str) -> frozenset[str]:
        """Las palabras del nombre sin las vacías."""
        return frozenset(t for t in self.text.tokens(name) if t not in self.stop)

    def glued(self, name: str, trim: bool = False) -> str:
        """Las palabras en orden y juntas ("Entre Ríos" = "EntreRíos"); con `trim`, sin las de categoría
        del comienzo, que dicen qué es ("CC. Riocentro EntreRios" = "Riocentro Entre Ríos")."""
        toks = [t for t in self.text.tokens(name) if t not in self.stop and t not in self.ignore]
        while trim and toks and toks[0] not in self.own(frozenset(toks[:1])):
            toks.pop(0)
        return "".join(toks)

    def own(self, ws: frozenset[str]) -> frozenset[str]:
        """Las palabras que distinguen el nombre: sin las de categoría, las genéricas ni las muy cortas."""
        return frozenset(t for t in ws if t not in self.generic and len(t) >= self.mc["minWordLength"])

    def vague(self, cat: int) -> bool:
        """Si la categoría es muy general."""
        return cat == self.fallback or bool(self.cats[cat].get("generic"))


def sites(points: list[tuple[float, float]], near_m: float) -> int:
    """En cuántos lugares distintos (a más de `near_m` entre sí) están estos puntos."""
    seen: list[tuple[float, float]] = []
    for x, z in points:
        if all(math.hypot(x - a, z - b) > near_m for a, b in seen):
            seen.append((x, z))
    return len(seen)


class OsmIndex:
    """Los lugares de OSM, para encontrar cuál es el mismo que uno de Overture. Por las palabras del nombre y los alternativos
    (con y sin `ignoreWords`), por las propias y la categoría, y por palabra del nombre principal (para los contenidos)."""

    def __init__(self, names: PlaceNames, osm: list[dict], places: list[dict], near_m: float) -> None:
        self.names, self.osm = names, osm
        self.by_full: dict[frozenset, set[int]] = defaultdict(set)
        self.by_words: dict[frozenset, set[int]] = defaultdict(set)
        self.by_own: dict[tuple[frozenset, int], set[int]] = defaultdict(set)
        self.by_glued: dict[str, set[int]] = defaultdict(set)
        self.by_glued_own: dict[tuple[str, int], set[int]] = defaultdict(set)
        self.by_token: dict[str, list[int]] = defaultdict(list)
        spots: dict[frozenset, list[tuple[float, float]]] = defaultdict(list)
        self.osm_words = []
        for j, q in enumerate(osm):
            for name in [q["name"], *q["alt"]]:
                ws = names.words(name)
                if not names.own(names.full(name)):
                    continue
                self.by_full[names.full(name)].add(j)
                if names.own(ws):
                    self.by_words[ws].add(j)
                    self.by_glued[names.glued(name)].add(j)
                    spots[ws].append((q["x"], q["z"]))
                if len(names.own(ws)) >= names.mc["minCoreTokens"]:
                    self.by_own[(names.own(ws), q["cat"])].add(j)
                    self.by_glued_own[(names.glued(name, trim=True), q["cat"])].add(j)
            self.osm_words.append(names.words(q["name"]))
            for t in self.osm_words[-1]:
                self.by_token[t].append(j)
        self.osm_sites = {form: sites(points, near_m) for form, points in spots.items()}
        self.by_rarest: dict[str, list[int]] = defaultdict(list)
        for j, ws in enumerate(self.osm_words):
            if names.own(ws):
                self.by_rarest[min(ws, key=lambda t: (len(self.by_token[t]), t))].append(j)
        self.ovt_count: dict[frozenset, int] = defaultdict(int)
        for p in places:
            self.ovt_count[names.words(p["name"])] += 1

    def radius(self, level: int, form: frozenset, p: dict, q: dict) -> float:
        """A cuántos metros valen como el mismo lugar `p`, de Overture, y `q`, de OSM, si se parecen en `form`."""
        names, mc = self.names, self.names.mc
        if self.osm_sites.get(form, 0) >= 2 or self.ovt_count[form] >= mc["chainCount"]:
            return mc["chainMeters"]
        drawn = not isinstance(q["geom"], (shapely.Point, shapely.MultiPoint)) or q["notable"]
        alike = p["cat"] == q["cat"] or len(names.own(form)) >= mc["minCoreTokens"]
        if level < WITHIN and drawn and alike and (p["cat"] in names.far or q["cat"] in names.far):
            return mc["farMeters"]
        big = names.weights[q["cat"] if level == CONTAINS else p["cat"]] >= mc["importantWeight"]
        return mc["meters"] if big else mc["smallMeters"]

    def alike(self, p: dict) -> dict[int, int]:
        """Los de OSM que se llaman parecido a `p`, y cuánto."""
        names, mc = self.names, self.names.mc
        ws = names.words(p["name"])
        mine = names.own(ws)
        if not names.own(names.full(p["name"])):
            return {}
        levels: dict[int, int] = {}
        loose = [*self.by_words.get(ws, ()), *self.by_glued.get(names.glued(p["name"]), ())] if mine else []
        core = [*self.by_own.get((mine, p["cat"]), ()), *self.by_glued_own.get((names.glued(p["name"], trim=True), p["cat"]), ())]
        for level, js in (
            (SAME_WORDS, self.by_full.get(names.full(p["name"]), ())),
            (SAME_LOOSE, loose),
            (SAME_OWN, core if len(mine) >= mc["minCoreTokens"] else ()),
        ):
            for j in js:
                levels.setdefault(j, level)
        if mine:
            # Contenidos: el nombre dentro del de OSM (lo busca su palabra más rara), del mismo grupo; o
            # el de OSM dentro del nombre (lo buscan sus palabras más raras), si tiene otros adentro.
            rarest = min(ws, key=lambda t: len(self.by_token.get(t, ())))
            for j in self.by_token.get(rarest, ()):
                if ws < self.osm_words[j] and names.groups[self.osm[j]["cat"]] == names.groups[p["cat"]]:
                    levels.setdefault(j, WITHIN)
            for j in (j for t in ws for j in self.by_rarest.get(t, ())):
                if self.osm_words[j] < ws and self.osm[j]["cat"] in names.holds:
                    levels.setdefault(j, CONTAINS)
        return levels

    def match(self, p: dict) -> tuple[int, int, float] | None:
        """El de OSM que es el mismo lugar que `p`: cuál, cuánto se parecen los nombres y a cuántos metros está."""
        names, mc = self.names, self.names.mc
        ws = names.words(p["name"])
        spot = shapely.Point(p["x"], p["z"])
        found = []
        for j, level in self.alike(p).items():
            q = self.osm[j]
            form = self.osm_words[j] if level == CONTAINS else ws
            if level >= WITHIN and len(names.own(form)) < mc["minCoreTokens"]:
                continue
            # Con una sola palabra propia ("Guangala", "Orquídeas") el nombre dice poco: además, del mismo
            # grupo de categorías (un barrio no es la tienda que se llama como él).
            if len(names.own(form)) < mc["minCoreTokens"] and names.groups[p["cat"]] != names.groups[q["cat"]]:
                continue
            d = float(shapely.distance(spot, q["geom"]))
            if d <= self.radius(level, form, p, q):
                found.append((level, d, j))
        if not found:
            return None
        found.sort()
        level, d, j = found[0]
        # Varios igual de parecidos y lejos entre sí: el nombre se repite, vale solo si está al lado.
        rivals = [self.osm[k] for lv, _, k in found[1:] if lv == level]
        spread = max((math.hypot(self.osm[j]["x"] - r["x"], self.osm[j]["z"] - r["z"]) for r in rivals), default=0.0)
        if spread > mc["chainMeters"] and d > mc["chainMeters"]:
            return None
        if level == WITHIN and p["cat"] != self.osm[j]["cat"]:
            level = CONTAINS
        return j, level, d


def add_names(text: SearchText, p: dict, extra: list[str]) -> None:
    """Suma a un lugar los nombres alternativos que no tenía."""
    names = {text.plain(n) for n in [p["name"], *p["alt"]]}
    for n in extra:
        if text.plain(n) not in names:
            p["alt"].append(n)
            names.add(text.plain(n))


def settle_matches(
    names: PlaceNames, places: list[dict], osm: list[dict], matched: dict[int, list[tuple[int, int, float]]], notable: float
) -> tuple[list[dict], set[int], set[int]]:
    """Lleva cada lugar emparejado a donde dice OSM y junta los repetidos. Devuelve los que se movieron, los de Overture que
    sobran y los de OSM que ya están. `notable`: cuánto sube el peso de uno notable."""
    moves: list[dict] = []

    def move(i: int, q: dict, d: float) -> None:
        p = places[i]
        if d > names.mc["keepMeters"]:
            meters = math.hypot(q["x"] - p["x"], q["z"] - p["z"])
            moves.append({"name": p["name"], "from": (p["x"], p["z"]), "to": (q["x"], q["z"]), "meters": meters})
            moves[-1]["osm"] = q
            p["x"], p["z"] = q["x"], q["z"]

    drop: set[int] = set()
    covered: set[int] = set()
    for j, hits in matched.items():
        q = osm[j]
        for level, i, d in hits:
            if level == CONTAINS:
                move(i, q, d)
        same = [(i, d) for level, i, d in hits if level < CONTAINS]
        # Varios de Overture con ese nombre y lejos entre sí pueden ser locales distintos: se juntan solo
        # si uno ya estaba en el de OSM (los demás son copias mal puestas); si ninguno, no se toca nada.
        pairs = itertools.combinations(same, 2)
        spread = max(
            (math.hypot(places[a]["x"] - places[b]["x"], places[a]["z"] - places[b]["z"]) for (a, _), (b, _) in pairs),
            default=0.0,
        )
        if not same or (spread > names.mc["chainMeters"] and all(d > names.mc["keepMeters"] for _, d in same)):
            continue
        covered.add(j)
        rep, d = max(same, key=lambda h: places[h[0]].get("conf", 0.0))
        p = places[rep]
        move(rep, q, d)
        add_names(names.text, p, [*(places[i]["name"] for i, _ in same if i != rep), q["name"], *q["alt"]])
        drop.update(i for i, _ in same if i != rep)
        if names.vague(p["cat"]) and not names.vague(q["cat"]):
            p["cat"] = q["cat"]
        if q["notable"]:
            p["rank"] = min(p["rank"] + notable, 1.0)
    return moves, drop, covered


def add_missing(names: PlaceNames, out: list[dict], osm: list[dict], covered: set[int], near_m: float) -> tuple[int, int]:
    """Suma a `out` los de OSM sin pareja, sin repetir los que ya están (en una grilla de `near_m`). Devuelve cuántos sumó y
    cuántos ya estaban con otro nombre."""
    grid: dict[tuple[int, int], list[int]] = defaultdict(list)

    def cell(p: dict) -> tuple[int, int]:
        return math.floor(p["x"] / near_m), math.floor(p["z"] / near_m)

    def twin(q: dict) -> int | None:
        """Uno que ya está y es el mismo: mismas palabras; o del mismo grupo de categorías y con las
        propias de uno en las del otro ("KFC" y "KFC - San Marino"); o, a `twinMeters`, del mismo grupo y
        compartiendo al menos `twinShare` de las propias ("Hospital del Día Efrén Jurado López" y
        "Hospital Dr. Efren Jurado Day Lopez") o con todas las palabras de uno en el otro ("Farmacia" y
        "Farmacia Cruz Azul", "Jardines Plaza" y "Centro comercial Jardines Plaza")."""
        qw = names.words(q["name"])
        cx, cz = cell(q)
        for k in (k for dx in (-1, 0, 1) for dz in (-1, 0, 1) for k in grid[(cx + dx, cz + dz)]):
            p = out[k]
            d = math.hypot(p["x"] - q["x"], p["z"] - q["z"])
            if d >= near_m:
                continue
            pw = names.words(p["name"])
            if pw == qw or (names.own(pw) and names.glued(p["name"]) == names.glued(q["name"])):
                return k
            if names.groups[p["cat"]] != names.groups[q["cat"]]:
                continue
            if names.own(pw) and names.glued(p["name"], trim=True) == names.glued(q["name"], trim=True):
                return k
            a, b = names.own(pw), names.own(qw)
            if a and b and (a <= b or b <= a):
                return k
            if d < names.mc["twinMeters"] and (pw <= qw or qw <= pw or len(a & b) >= names.mc["twinShare"] * len(a | b) > 0):
                return k
        return None

    for k, p in enumerate(out):
        grid[cell(p)].append(k)
    order = sorted(
        (j for j in range(len(osm)) if j not in covered),
        key=lambda j: (not osm[j]["notable"], isinstance(osm[j]["geom"], shapely.Point), -osm[j]["rank"], j),
    )
    added = absorbed = 0
    for j in order:
        q = osm[j]
        k = twin(q)
        if k is not None:
            add_names(names.text, out[k], [q["name"], *q["alt"]])
            if q["notable"]:
                out[k]["rank"] = max(out[k]["rank"], q["rank"])
            absorbed += 1
            continue
        out.append({key: q[key] for key in ("name", "alt", "cat", "rank", "key", "x", "z")})
        grid[cell(out[-1])].append(len(out) - 1)
        added += 1
    return added, absorbed


def search_merge_places(
    ctx: Ctx, text: SearchText, places: list[dict], osm: list[dict]
) -> tuple[list[dict], list[dict]]:
    """Valida las posiciones de los lugares de Overture contra los de OSM y suma los que OSM tiene y
    Overture no (config `osmPlaces.match`).

    Un lugar de Overture y uno de OSM son el mismo si sus nombres (o los alternativos de OSM) tienen:
    las mismas palabras en cualquier orden; las mismas sin las de `ignoreWords` ("Mall del sol
    Guayaquil" = "Mall del Sol"); las mismas palabras propias (sin las de categoría ni
    `genericWords`), al menos `minCoreTokens`, y la misma categoría ("CC. Riocentro EntreRios" =
    "Riocentro Entrerios"); o todas las del de Overture están en el de OSM, del mismo grupo de
    categorías ("Terminal Terrestre Jaime Roldós" en "Terminal Terrestre Municipal - Dr. Jaime Roldós
    Aguilera"). Los nombres sin palabras propias ("Farmacia", "Iglesia") no se emparejan nunca, y
    con una sola ("Guangala") tienen que ser además del mismo grupo. Y tienen que estar cerca:
    - a `chainMeters` si el nombre se repite (una cadena: OSM lo tiene en más de un sitio, o
      Overture `chainCount` veces);
    - a `farMeters` si se llaman igual (no si uno está en el otro), es de una categoría que suele
      ser única (`farCategories`), el de OSM está dibujado como área o es notable, y comparten
      categoría o `minCoreTokens` palabras propias;
    - si no, a `meters` los de categorías importantes (peso `importantWeight` o más) y a
      `smallMeters` los demás (dos negocios chicos del mismo nombre lejos suelen ser dos locales).
    Si hay varios candidatos gana el de nombre más parecido y, entre esos, el más cercano; si esos
    quedan lejos entre sí, el nombre se trata como de cadena.

    Emparejado, el lugar queda donde dice OSM (en Guayaquil los lugares importantes están bien
    puestos ahí), salvo que ya esté dentro de su forma o a `keepMeters` de ella. Los de Overture que
    caen en el mismo de OSM son uno (queda el de más confianza, con los otros nombres de
    alternativos; si están lejos entre sí, solo si uno ya estaba ahí: si no, pueden ser locales
    distintos) y toma la categoría de OSM si la suya es muy general. Si el nombre de Overture está en
    el de OSM pero con otra categoría del grupo ("Hospital Luis Vernaza" en "Consulta Externa …
    Hospital Luis Vernaza"), o si contiene el de uno de OSM que suele tener otros adentro
    (`containers`: una tienda "… San Marino" en el centro comercial San Marino), solo se corrige la
    posición, sin juntarlos.

    Los de OSM sin pareja se suman (primero los notables y los dibujados como área), salvo que a
    menos de `dedupeMeters` ya haya uno con las mismas palabras, o del mismo grupo de categorías y
    con las palabras propias de uno dentro de las del otro: ese se queda con su nombre de
    alternativo. Al
    final, los nombres de `places.aliases` ("Palacio Municipal").

    Devuelve los lugares y los que se movieron (nombre, desde, hasta, metros y el de OSM)."""
    oc = ctx.cfg["search"]["osmPlaces"]
    pc = ctx.cfg["search"]["places"]
    near_m = float(oc["dedupeMeters"])
    names = PlaceNames(ctx, text)

    # Los comienzos de nombre de las categorías con `prefixesWin` mandan sobre lo que digan las
    # etiquetas: una "Metrovía …" o "Parada …" es una parada aunque la marquen como terminal.
    _, winners = search_category_index(text, [c if c.get("prefixesWin") else {**c, "prefixes": []} for c in names.cats])
    for p in (*places, *osm):
        named = search_name_category(text.tokens(p["name"]), winners)
        if named is not None:
            p["cat"] = named

    index = OsmIndex(names, osm, places, near_m)
    matched: dict[int, list[tuple[int, int, float]]] = defaultdict(list)
    for i, p in enumerate(places):
        found = index.match(p)
        if found:
            j, level, d = found
            matched[j].append((level, i, d))
    moves, drop, covered = settle_matches(names, places, osm, matched, oc["notable"]["weight"])
    out = [p for i, p in enumerate(places) if i not in drop]
    added, absorbed = add_missing(names, out, osm, covered, near_m)

    aliases = {text.plain(k): v for k, v in pc.get("aliases", {}).items()}
    for p in out:
        add_names(text, p, [a for n in [p["name"], *p["alt"]] for a in aliases.get(text.plain(n), [])])
    far_moves = sum(m["meters"] > oc["reportMeters"] for m in moves)
    log(
        f"  Validados con OSM: {sum(len(h) for h in matched.values())} lugares de Overture · {len(moves)} movidos "
        f"({far_moves} más de {oc['reportMeters']} m) · {len(drop)} repetidos juntados · "
        f"{added} de OSM que Overture no tenía ({absorbed} ya estaban con otro nombre)"
    )
    return out, moves
