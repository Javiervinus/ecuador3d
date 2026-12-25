"""Los locales de las plantas bajas: el paso `shops`."""

from __future__ import annotations

import json
from collections import defaultdict
from pathlib import Path

import numpy as np
import shapely
from scipy.spatial import cKDTree

from world.base import ROOT, Ctx, log, overture_table, write_file
from world.osm import fetch_osm_roads
from world.roads import ROAD_WAYS
from world.search_places import search_places
from world.search_text import SearchText

# Contrato con src/world/buildingFormat.ts: cada edificio de la lista "s" lleva SHOP_FIELDS valores
# y después SHOP_NAMED_FIELDS por cada negocio (el último, el índice de su letrero en "sn").
SHOP_FIELDS = 5
SHOP_NAMED_FIELDS = 4


def shop_sign_letters(value: str, sg: dict, glyphs: set[str]) -> str:
    """`value` con solo las letras de la fuente de los letreros (`glyphs`): en mayúsculas, sin los
    signos de `dropChars` y sin las tildes que la fuente no tiene (queda la Ñ); lo demás, espacio."""
    import unicodedata

    out: list[str] = []
    for ch in unicodedata.normalize("NFC", unicodedata.normalize("NFKC", value).upper()):
        if ch in sg["dropChars"]:
            continue
        base = ch if ch in glyphs else unicodedata.normalize("NFD", ch)[0]
        out.append(base if base in glyphs else " ")
    return " ".join("".join(out).split())


def shop_sign_text(
    source: str, kind: dict, sg: dict, glyphs: set[str], tails: list[list[str]], brand: bool = False
) -> str:
    """Texto del letrero de un negocio (config `shops.sign`, letras de shop_sign_letters).

    Se queda con lo que va antes del primer separador (`separators`: lo que sigue suele ser la
    sucursal), sin las siglas de sociedad (`dropWords`) y sin la sucursal al final (`tails`: "…
    URDESA", "… NORTE", "… 2"). Si pasa de `maxChars` letras, se quitan primero las palabras
    genéricas del comienzo (`leadingWords`, las de todos y las del tipo: "COMERCIAL …", "FARMACIAS
    …") y después palabras del final, sin dejar colgando un conector (`connectors`: "DE", "Y"… ni,
    al final, `danglingWords`: "SAN", "DR."…); una sola palabra muy larga se corta. Un artículo al
    comienzo (`articles`: "LA", "EL", "MI"…) es parte del nombre ("MI COMISARIATO", "LA ESQUINA"):
    se quita solo si así cabe más del nombre ("FONDA D' MI APA" y no "LA FONDA D'"), y nunca en una
    marca (`brand`: "MI COMISARIATO" y no "COMISARIATO ALBORADA"). Sin signos
    sueltos en las puntas (`trimChars`), que tampoco cuentan al comparar palabras ("DR." es "DR").
    Si del nombre hasta el separador quedan menos de `minChars` letras ("G - Ink"), va el nombre
    entero; si tampoco, vacío (sin letrero)."""
    drop = set(sg["dropWords"])
    leading = {*sg["leadingWords"], *kind.get("leadingWords", [])}
    articles = set(sg["articles"])
    links = set(sg["connectors"]) - articles
    dangling = links | articles | set(sg["danglingWords"])
    trim = sg["trimChars"]
    limit = int(sg["maxChars"])

    def size(ws: list[str]) -> int:
        return len(" ".join(ws))

    def among(word: str, group: set[str]) -> bool:
        return word in group or word.strip(trim) in group

    def trim_end(ws: list[str]) -> None:
        while len(ws) > 1:
            tail = next((t for t in tails if len(t) < len(ws) and ws[-len(t) :] == t), None)
            if tail:
                del ws[-len(tail) :]
            elif among(ws[-1], dangling) or ws[-1].isdigit():
                ws.pop()
            else:
                break

    def cut(ws: list[str]) -> str:
        ws = list(ws)
        while size(ws) > limit and len(ws) > 1:
            ws.pop()
        trim_end(ws)
        return " ".join(ws)[:limit].strip(trim)

    def fit(value: str) -> str:
        words = [w for w in shop_sign_letters(value, sg, glyphs).split() if w not in drop]
        trim_end(words)
        # Sin la palabra genérica tampoco queda un conector suelto al comienzo ("DE MARISCOS…");
        # uno propio del nombre sí ("DE PRATI").
        while size(words) > limit and len(words) > 1 and words[0] in leading:
            words.pop(0)
            while len(words) > 1 and among(words[0], links):
                words.pop(0)
        options = [cut(words)]
        if not brand and size(words) > limit and len(words) > 1 and words[0] in articles:
            options.append(cut(words[1:]))
        return max(options, key=len)

    head = source
    for sep in sg["separators"]:
        part = head.split(sep)[0]
        if shop_sign_letters(part, sg, glyphs):
            head = part
    for candidate in (head, source):
        text = fit(candidate)
        if sum(ch.isalnum() for ch in text) >= sg["minChars"]:
            return text
    return ""


def shop_places(ctx: Ctx, text: SearchText, glyphs: set[str]) -> list[dict]:
    """Negocios de vitrina: los lugares de `search_places` (sin cambiarlo) cuya categoría del
    buscador es de algún tipo de local (`shops.kinds`), con al menos `minConfidence` y sin los
    consultorios con nombre de persona (`excludeNamePrefixes`: "Dr. …"). Cada uno con su tipo, su
    prioridad (qué letrero va primero si no caben todos) y el texto de su letrero (ver
    shop_sign_text). La marca sale de la misma tabla de Overture del buscador y se usa solo si todas
    sus palabras están en el nombre ("Pizza Hut" de "Pizza Hut Alborada"): a veces trae la de otro.
    Sin marca propia, un nombre que empieza con una cadena conocida (`chainMinPlaces`) se queda
    solo con ella: "Tía Guasmo" → TIA."""
    sc = ctx.cfg["shops"]
    categories = ctx.cfg["search"]["places"]["categories"]
    kind_of = {label: k for k, kind in enumerate(sc["kinds"]) for label in kind["categories"]}
    unknown = [label for label in kind_of if all(c["label"] != label for c in categories)]
    if unknown:
        raise SystemExit(
            f"config/region.json → shops.kinds usa categorías que no están en search.places: {unknown}"
        )
    table = overture_table(ctx, "place", ctx.cfg["search"]["places"]["columns"])
    brands: dict[str, str] = {}
    for names, brand in zip(table.column("names").to_pylist(), table.column("brand").to_pylist(), strict=True):
        label = (((brand or {}).get("names") or {}).get("primary") or "").strip()
        primary = ((names or {}).get("primary") or "").strip()
        if label and primary:
            brands.setdefault(text.plain(primary), label)
    excluded = [text.tokens(p) for p in sc["excludeNamePrefixes"]]
    stop = set(ctx.cfg["search"]["text"]["stopwords"])
    # Sucursales al final del nombre: las palabras de `trailingWords` y los barrios (paso `places`).
    sg = sc["sign"]
    tails = [shop_sign_letters(w, sg, glyphs).split() for w in sg["trailingWords"]]
    zones_path = ctx.out / "zones.json"
    if zones_path.exists():
        tails += [shop_sign_letters(z["name"], sg, glyphs).split() for z in json.loads(zones_path.read_text())["zones"]]
    else:
        log("  Aviso: falta zones.json (paso places); los letreros no pierden el barrio del final")
    tails = sorted((t for t in tails if t), key=len, reverse=True)
    rows = []
    for p in search_places(ctx, text):
        kind = kind_of.get(categories[p["cat"]]["label"]) if p["cat"] < len(categories) else None
        if kind is None or p["conf"] < sc["minConfidence"]:
            continue
        toks = text.tokens(p["name"])
        if not any(toks[: len(e)] == e for e in excluded):
            rows.append((p, kind, toks))
    # Cadenas: las marcas de al menos `chainMinPlaces` de estos negocios, tal cual y sin las
    # palabras genéricas del comienzo ("Almacenes Tía" → "tía") ni `brandSuffixes` al final
    # ("Supermaxi Ecuador" → "supermaxi"). Un negocio de un tipo de la cadena cuyo nombre empieza
    # con una ("Tía Guasmo", "Pizza Hut Vergeles") lleva en el letrero solo la marca, como está en
    # su nombre. Los tipos de una cadena: los de los negocios con su marca y aquellos en que al menos
    # `chainMinPlaces` nombres empiezan con ella (las sucursales de Tía están como víveres y sin
    # marca; "Tía Trenzas", una peluquería, no es una).
    generic = {
        t
        for w in [*sg["leadingWords"], *(w for k in sc["kinds"] for w in k.get("leadingWords", []))]
        for t in text.tokens(w)
    }
    suffixes = [text.tokens(w) for w in sg["brandSuffixes"]]
    branches: dict[str, int] = defaultdict(int)
    for p, _, _ in rows:
        branches[brands.get(p["key"], "")] += 1
    chains: dict[tuple[str, ...], set[int]] = defaultdict(set)
    for p, kind, _ in rows:
        label = brands.get(p["key"], "")
        if not label or branches[label] < sg["chainMinPlaces"]:
            continue
        full = text.tokens(label)
        bare = list(full)
        while bare and bare[0] in generic:
            bare.pop(0)
        for suffix in suffixes:
            if suffix and len(suffix) < len(bare) and bare[-len(suffix) :] == suffix:
                del bare[-len(suffix) :]
        for key in {tuple(full), tuple(bare)}:
            if any(t not in stop and t not in generic for t in key):
                chains[key].add(kind)

    def chain_start(name: str) -> tuple[str, tuple[str, ...]]:
        # La cadena más corta con que empieza el nombre (sin la sucursal: "Mi Comisariato" de "Mi
        # Comisariato Alborada", aunque esa también sea una marca): sus palabras en el nombre y su clave.
        words = shop_sign_letters(name, sg, glyphs).split()
        for k in range(1, len(words) + 1):
            key = tuple(text.tokens(" ".join(words[:k])))
            if key in chains:
                return " ".join(words[:k]), key
        return "", ()

    starts = [chain_start(p["name"]) for p, _, _ in rows]
    named_like: dict[tuple[tuple[str, ...], int], int] = defaultdict(int)
    for (_, key), (_, kind, _) in zip(starts, rows, strict=True):
        if key:
            named_like[key, kind] += 1
    for (key, kind), n in named_like.items():
        if n >= sg["chainMinPlaces"]:
            chains[key].add(kind)

    # A una marca solo se le quita `brandSuffixes` del final: el resto es suyo ("Banco Guayaquil").
    brand_tails = [t for t in (shop_sign_letters(w, sg, glyphs).split() for w in sg["brandSuffixes"]) if t]
    out = []
    for (p, kind, toks), (head, key) in zip(rows, starts, strict=True):
        brand = brands.get(p["key"], "")
        words = [t for t in text.tokens(brand) if t not in stop]
        use_brand = bool(words) and len(brand) < len(p["name"]) and set(words) <= set(toks)
        prefix = head if not use_brand and kind in chains.get(key, ()) else ""
        source = brand if use_brand else prefix or p["name"]
        known = use_brand or bool(prefix)
        sign = shop_sign_text(source, sc["kinds"][kind], sg, glyphs, brand_tails if known else tails, known)
        if sign:
            priority = sc["kinds"][kind]["priority"] + sc["confidenceWeight"] * p["conf"]
            out.append({"x": p["x"], "z": p["z"], "kind": kind, "priority": priority, "sign": sign})
    return out


def drawn_streets(ctx: Ctx, ways_path: Path) -> tuple[np.ndarray, list[dict]]:
    """Los ejes de las calles que dibujó `roads`, y la vía de OSM de cada uno."""
    ids = set(np.load(ways_path)["ids"].tolist())
    ways = [el for el in fetch_osm_roads(ctx)["elements"] if el["type"] == "way" and el["id"] in ids]
    lines = []
    for el in ways:
        lon = np.fromiter((p["lon"] for p in el["geometry"]), np.float64)
        lat = np.fromiter((p["lat"] for p in el["geometry"]), np.float64)
        lines.append(shapely.linestrings(np.column_stack(ctx.frame.lonlat_to_local(lon, lat))))
    return np.asarray(lines, dtype=object), ways


def shop_owners(xy: np.ndarray, polys: np.ndarray, tree: shapely.STRtree, front: float) -> np.ndarray:
    """El edificio de cada negocio (-1 = ninguno): el que lo contiene (el de muro más
    cercano si son varios) o, si cae afuera, el que tiene su muro a menos de `front` m."""
    pts = shapely.points(xy)
    owner = np.full(len(xy), -1, dtype=np.int64)
    hit_p, hit_b = tree.query(pts, predicate="within")
    if len(hit_p):
        wall = shapely.distance(pts[hit_p], shapely.get_exterior_ring(polys[hit_b]))
        order = np.lexsort([wall, hit_p])
        first = np.unique(hit_p[order], return_index=True)[1]
        owner[hit_p[order][first]] = hit_b[order][first]
    rest = np.flatnonzero(owner < 0)
    if len(rest):
        near = tree.query_nearest(pts[rest], max_distance=front, all_matches=False)
        owner[rest[near[0]]] = near[1]
    return owner


def commercial_buildings(ctx: Ctx, text: SearchText, polys: np.ndarray, is_biz: np.ndarray, lines: np.ndarray, ways: list[dict]) -> np.ndarray:
    """Qué edificios están en una zona o en una calle comercial (ver step_shops). `is_biz`: los que tienen negocios;
    `lines` y `ways`: las calles que dibuja `roads`, y de qué vía de OSM es cada una."""
    # Zonas comerciales: cuántos de los edificios de alrededor tienen negocios.
    reps = shapely.get_coordinates(shapely.point_on_surface(polys))
    rules, biz = ctx.cfg["shops"]["commercial"], np.flatnonzero(is_biz)
    zc = rules["zone"]
    radius = float(zc["radius"])
    around = cKDTree(reps).query_ball_point(reps, radius, return_length=True)
    busy = cKDTree(reps[biz]).query_ball_point(reps, radius, return_length=True) if len(biz) else np.zeros(len(polys))
    commercial = (busy >= zc["minBuildings"]) & (busy >= zc["minShare"] * around)

    # Calles comerciales: edificios con negocios sobre la misma calle (las que dibuja `roads`), cerca.
    stc = rules["street"]
    street = np.asarray(
        [text.street_key(el["tags"]["name"]) if el.get("tags", {}).get("name") else f"#{el['id']}" for el in ways],
        dtype=object,
    )
    b_idx, road = shapely.STRtree(lines).query_nearest(
        polys, max_distance=float(stc["roadMeters"]), all_matches=False
    )
    on_road = shapely.get_coordinates(shapely.get_point(shapely.shortest_line(lines[road], polys[b_idx]), 0))
    key_of = street[road]
    for key in np.unique(key_of[is_biz[b_idx]]):
        same = key_of == key
        count = cKDTree(on_road[same & is_biz[b_idx]]).query_ball_point(
            on_road[same], float(stc["length"]), return_length=True
        )
        count -= is_biz[b_idx[same]]
        commercial[b_idx[same][count >= stc["minBuildings"]]] = True
    return commercial


def shop_fronts(fc: dict, xy: np.ndarray, named: dict[int, list[int]], polys: np.ndarray, tree: shapely.STRtree, lines: np.ndarray) -> np.ndarray:
    """Dónde va el letrero de cada negocio (`named`: los de cada edificio) en la fachada del suyo."""
    # El punto más cercano al negocio del muro de su edificio que da a
    # una calle (a menos de `facade.roadMeters` de una) sin estar pegado a otro edificio (medianera,
    # a menos de `facade.partyWallMeters`); si no hay, el del muro libre y, si tampoco, el del muro.
    # Si no, los negocios ubicados en el medio de una cuadra quedan en una medianera escondida.
    party = float(fc["partyWallMeters"])
    reach = float(fc["roadMeters"])
    road_tree = shapely.STRtree(lines)
    front = xy.copy()
    for b, members in named.items():
        poly = polys[b]
        ring = shapely.get_exterior_ring(poly)
        near = tree.query(poly, predicate="dwithin", distance=party)
        near = near[near != b]
        free = ring
        if len(near):
            # Redondeados al guardarse, algunos anillos quedan inválidos: se validan antes de unirlos.
            free = shapely.difference(ring, shapely.buffer(shapely.union_all(shapely.make_valid(polys[near])), party))
        roads = road_tree.query(poly, predicate="dwithin", distance=reach)
        side = None
        if len(roads):
            side = shapely.intersection(free, shapely.buffer(shapely.union_all(lines[roads]), reach))
        target = next((g for g in (side, free) if g is not None and not shapely.is_empty(g)), ring)
        line = shapely.shortest_line(target, shapely.points(xy[members]))
        front[members] = shapely.get_coordinates(shapely.get_point(line, 0))
    return front


def read_buildings(files: list[Path]) -> tuple[list[dict], np.ndarray, list[tuple[int, int]]]:
    """Los chunks de edificios sin sus locales, y las plantas de todos (sin las filas de gradería de los estadios) con su
    chunk y su puesto en él."""
    chunks: list[dict] = []
    polys, owners = [], []
    for c, path in enumerate(files):
        data = json.loads(path.read_text())
        data.pop("s", None)
        data.pop("sn", None)
        chunks.append(data)
        stands = set(data.get("g", []))
        for k, b in enumerate(data["b"]):
            shell, *holes = (np.asarray(r, dtype=np.float64).reshape(-1, 2) for r in b[3:])
            if k in stands or len(shell) < 3:
                continue
            polys.append(shapely.Polygon(shell, [h for h in holes if len(h) >= 3]))
            owners.append((c, k))
    return chunks, np.asarray(polys, dtype=object), owners


def step_shops(ctx: Ctx) -> None:
    """Locales comerciales reales en las plantas bajas: listas "s" y "sn" de cada chunk de edificios.

    Cada negocio de vitrina (ver shop_places) va al edificio que lo contiene o, si cae afuera (en la
    vereda o en la calle), al que tenga su muro a menos de `frontMeters`. Además tienen locales,
    genéricos, los edificios de las zonas comerciales, donde Overture no conoce todos los negocios:
    en un radio de `zone.radius` m, al menos `zone.minBuildings` edificios con negocios que sean
    además una parte `zone.minShare` de todos (el centro, la Bahía); o sobre la misma calle (la más
    cercana a menos de `street.roadMeters`, por su nombre), al menos `street.minBuildings` edificios
    con negocios a menos de `street.length` m (una avenida comercial en un barrio residencial). En
    el resto, nada: ventanas, puertas y rejas. Los genéricos llevan los dos tipos de negocio más
    comunes a menos de `mixRadius` m, para que sus letreros cuadren con lo que hay alrededor.

    "s", por edificio con locales: [índice en "b", comercial (0/1), tipo A, tipo B, parte de A (%)]
    y, por negocio (del más importante al menos, hasta `maxNamedPerBuilding`), [x, z (m, marco
    local) de su letrero en la fachada que da a la calle (ver `facade`), tipo, índice de su letrero
    en "sn"]. Los tipos son índices de `shops.kinds` (el manifest lleva sus nombres). Lo lee
    src/world/buildingWorker.ts. Si se rehace el paso `buildings`, hay que correr este de nuevo, y
    después `skyline`."""
    sc = ctx.cfg["shops"]
    folder = ctx.out / "buildings"
    if not folder.exists():
        raise SystemExit(f"Falta {folder}: corre antes el paso buildings")
    ways_path = ctx.cache / ROAD_WAYS
    if not ways_path.exists():
        raise SystemExit(f"Falta {ways_path}: corre antes el paso roads")
    text = SearchText(ctx.cfg["search"]["text"])
    game = json.loads((ROOT / "config" / "game.json").read_text())
    glyphs = set(game["buildings"]["facade"]["shops"]["lettering"]["letters"])
    places = shop_places(ctx, text, glyphs)

    files = sorted(folder.glob("*.json"))
    chunks, polys_arr, owners = read_buildings(files)
    n = len(polys_arr)
    tree = shapely.STRtree(polys_arr)

    xy = np.asarray([(p["x"], p["z"]) for p in places], dtype=np.float64).reshape(-1, 2)
    owner = shop_owners(xy, polys_arr, tree, float(sc["frontMeters"]))
    placed = np.flatnonzero(owner >= 0)
    named: dict[int, list[int]] = defaultdict(list)
    for p in sorted(placed, key=lambda p: -places[p]["priority"]):
        named[int(owner[p])].append(int(p))
    biz = np.asarray(sorted(named), dtype=np.int64)
    is_biz = np.zeros(n, dtype=bool)
    is_biz[biz] = True

    lines_arr, ways = drawn_streets(ctx, ways_path)
    reps = shapely.get_coordinates(shapely.point_on_surface(polys_arr))
    commercial = commercial_buildings(ctx, text, polys_arr, is_biz, lines_arr, ways)

    front = shop_fronts(sc["facade"], xy, named, polys_arr, tree, lines_arr)

    # Los dos tipos de negocio más comunes alrededor de cada edificio con locales.
    kinds = len(sc["kinds"])
    kind_arr = np.asarray([p["kind"] for p in places], dtype=np.int64)
    with_shops = np.flatnonzero(commercial | is_biz)
    mix = np.zeros((n, 3), dtype=np.int64)
    hits_of = cKDTree(xy).query_ball_point(reps[with_shops], float(sc["mixRadius"]))
    for b, hits in zip(with_shops, hits_of, strict=True):
        counts = np.bincount(kind_arr[hits], minlength=kinds) if hits else np.zeros(kinds, dtype=np.int64)
        for p in named.get(int(b), []):
            counts[places[p]["kind"]] += 1
        top = np.argsort(-counts, kind="stable")[:2]
        total = counts[top].sum()
        mix[b] = (top[0], top[1] if counts[top[1]] else top[0], round(100 * counts[top[0]] / total) if total else 100)

    # Listas "s" y "sn" de cada chunk.
    per_chunk: dict[int, list[list]] = defaultdict(list)
    cap = int(sc["maxNamedPerBuilding"])
    used = np.zeros(kinds, dtype=np.int64)
    for b in with_shops:
        c, k = owners[b]
        entry = [int(k), int(commercial[b]), *(int(v) for v in mix[b])]
        for p in named.get(int(b), [])[:cap]:
            place = places[p]
            entry += [round(float(front[p, 0]), 1), round(float(front[p, 1]), 1), place["kind"], place["sign"]]
            used[place["kind"]] += 1
        per_chunk[c].append(entry)
    for c, entries in per_chunk.items():
        entries.sort(key=lambda e: e[0])
        signs: dict[str, int] = {}
        for entry in entries:
            for f in range(SHOP_FIELDS + SHOP_NAMED_FIELDS - 1, len(entry), SHOP_NAMED_FIELDS):
                entry[f] = signs.setdefault(entry[f], len(signs))
        chunks[c]["s"] = entries
        chunks[c]["sn"] = list(signs)
    for path, data in zip(files, chunks, strict=True):
        write_file(path, json.dumps(data, ensure_ascii=False, separators=(",", ":")))

    generic = int((commercial & ~is_biz).sum())
    log(
        f"Locales: {int(used.sum())} negocios con letrero (de {len(places)} de vitrina) en {len(biz)} edificios · "
        f"{generic} edificios más con locales genéricos (zonas y calles comerciales) · "
        + ", ".join(f"{kind['id']} {int(v)}" for kind, v in zip(sc["kinds"], used, strict=True))
    )
    ctx.save_part(
        "shops",
        {
            "shops": {
                "kinds": [kind["id"] for kind in sc["kinds"]],
                "named": int(used.sum()),
                "buildings": len(biz),
                "generic": generic,
            }
        },
    )
