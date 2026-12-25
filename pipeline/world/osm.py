"""Lo que se pide a OpenStreetMap (Overpass) y cómo se leen sus etiquetas."""

from __future__ import annotations

import gzip
import json
import re
import urllib.error
import urllib.parse
import zlib
from collections import defaultdict

import numpy as np
import shapely

from world.base import Ctx, Frame, http_get, log

_WIDTH_RE = re.compile(r"^\s*(\d+(?:[.,]\d+)?)\s*(?:m|mts?|meters?|metros?)?\s*$", re.IGNORECASE)
_LANES_RE = re.compile(r"^\s*(\d+)")
_SPEED_RE = re.compile(r"^\s*(\d+(?:\.\d+)?)\s*(mph)?", re.IGNORECASE)
KMH_PER_MPH = 1.609344


def parse_width(value: str | None) -> float | None:
    m = _WIDTH_RE.match(value or "")
    return float(m.group(1).replace(",", ".")) if m else None


def parse_lanes(value: str | None) -> int | None:
    m = _LANES_RE.match(value or "")
    return int(m.group(1)) if m else None


def parse_speed(value: str | None) -> float | None:
    """maxspeed de OSM en km/h (acepta "50", "50 km/h" y "30 mph")."""
    m = _SPEED_RE.match(value or "")
    if not m:
        return None
    return float(m.group(1)) * (KMH_PER_MPH if m.group(2) else 1.0)


def overpass_fetch(ctx: Ctx, statements: list[str], name: str, label: str) -> dict:
    """Consulta Overpass (sentencias acotadas al bbox del mundo), con caché por consulta y
    probando cada servidor configurado hasta que uno responda."""
    op = ctx.cfg["roads"]["overpass"]
    w, s, e, n = ctx.frame.geo_bounds(op["bboxMarginDeg"])
    box = f"{s:.5f},{w:.5f},{n:.5f},{e:.5f}"
    body = "".join(f"{statement}({box});" for statement in statements)
    query = f"[out:json][timeout:{op['timeoutSeconds']}];({body});out body geom qt;"
    path = ctx.cache / f"osm-{name}-{zlib.crc32(query.encode()):08x}.json.gz"
    if path.exists():
        return json.loads(gzip.decompress(path.read_bytes()))
    errors = []
    for endpoint in op["endpoints"]:
        log(f"Descargando {label} de OSM desde {endpoint} (puede tardar unos minutos)…")
        try:
            raw = http_get(
                f"{endpoint}?{urllib.parse.urlencode({'data': query})}",
                ctx.cfg["userAgent"],
                retries=op["retriesPerEndpoint"],
                timeout=op["httpTimeoutSeconds"],
            )
            data = json.loads(raw)
        except (RuntimeError, ValueError, urllib.error.HTTPError) as err:
            errors.append(f"{endpoint}: {err}")
            continue
        remark = data.get("remark", "")
        if "elements" not in data or "error" in remark:
            errors.append(f"{endpoint}: {remark or 'respuesta sin elementos'}")
            continue
        path.write_bytes(gzip.compress(raw))
        log(f"  {len(data['elements'])} elementos de OSM")
        return data
    raise RuntimeError("Ningún servidor Overpass respondió:\n  " + "\n  ".join(errors))


def fetch_osm_roads(ctx: Ctx) -> dict:
    """Calles, estacionamientos y cruces peatonales de OSM."""
    return overpass_fetch(ctx, ctx.cfg["roads"]["overpass"]["select"], "roads", "calles")


def osm_area_geometries(fr: Frame, elements: list[dict]) -> list[tuple[dict, object]]:
    """Polígonos locales de las áreas de OSM: vías cerradas y relaciones multipolígono o de límite
    administrativo (anillos externos armados con polygonize, menos los internos)."""
    parts: list[tuple[int, str, list[dict]]] = []
    for k, el in enumerate(elements):
        if el["type"] == "way":
            geom = el.get("geometry") or []
            if len(geom) >= 4 and el["nodes"][0] == el["nodes"][-1] and all(p is not None for p in geom):
                parts.append((k, "way", geom))
        elif el["type"] == "relation" and el.get("tags", {}).get("type") in ("multipolygon", "boundary"):
            for m in el.get("members", []):
                geom = m.get("geometry") or []
                if m.get("type") == "way" and len(geom) >= 2 and all(p is not None for p in geom):
                    parts.append((k, "inner" if m.get("role") == "inner" else "outer", geom))
    if not parts:
        return []
    counts = np.array([len(g) for _, _, g in parts], dtype=np.int64)
    starts = np.concatenate([[0], np.cumsum(counts)])
    lon = np.fromiter((p["lon"] for _, _, g in parts for p in g), np.float64, int(starts[-1]))
    lat = np.fromiter((p["lat"] for _, _, g in parts for p in g), np.float64, int(starts[-1]))
    x, z = fr.lonlat_to_local(lon, lat)
    rings: dict[int, dict[str, list]] = defaultdict(lambda: {"way": [], "outer": [], "inner": []})
    for (k, role, _), a, b in zip(parts, starts[:-1], starts[1:], strict=True):
        rings[k][role].append(np.column_stack([x[a:b], z[a:b]]))
    out = []
    for k, r in rings.items():
        if r["way"]:
            geom = shapely.make_valid(shapely.Polygon(r["way"][0]))
        else:
            outer = shapely.polygonize([shapely.LineString(c) for c in r["outer"]])
            inner = shapely.polygonize([shapely.LineString(c) for c in r["inner"]])
            geom = shapely.difference(shapely.make_valid(outer), shapely.make_valid(inner))
        if not geom.is_empty and geom.area > 0:
            out.append((elements[k], geom))
    return out
