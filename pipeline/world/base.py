"""Lo común a todos los pasos: el marco local, la caché, las descargas, los archivos del mundo y el relieve guardado."""

from __future__ import annotations

import gzip
import json
import math
import time
import urllib.error
import urllib.request
import zlib
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import pyproj
import shapely
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[2]


GDAL_ENV = {
    "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR",
    "GDAL_HTTP_MAX_RETRY": "4",
    "GDAL_HTTP_RETRY_DELAY": "1",
    "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif",
}


def log(msg: str) -> None:
    print(f"[world] {msg}", flush=True)




@dataclass
class Frame:
    """x = metros al este del origen, z = metros al sur, y = altura (m s.n.m.)."""

    projection: str
    e0: float
    n0: float
    xmin: float
    zmin: float
    nx: int
    nz: int
    chunk: float

    @property
    def xmax(self) -> float:
        return self.xmin + self.nx * self.chunk

    @property
    def zmax(self) -> float:
        return self.zmin + self.nz * self.chunk

    def to_proj(self) -> pyproj.Transformer:
        return pyproj.Transformer.from_crs("EPSG:4326", self.projection, always_xy=True)

    def to_geo(self) -> pyproj.Transformer:
        return pyproj.Transformer.from_crs(self.projection, "EPSG:4326", always_xy=True)

    def utm_bounds(self) -> tuple[float, float, float, float]:
        return (self.e0 + self.xmin, self.n0 - self.zmax, self.e0 + self.xmax, self.n0 - self.zmin)

    def local_to_utm(self, x, z):
        return self.e0 + np.asarray(x), self.n0 - np.asarray(z)

    def utm_to_local(self, e, n):
        return np.asarray(e) - self.e0, self.n0 - np.asarray(n)

    def lonlat_to_local(self, lon, lat):
        e, n = self.to_proj().transform(lon, lat)
        return self.utm_to_local(e, n)

    def local_to_lonlat(self, x, z):
        e, n = self.local_to_utm(x, z)
        return self.to_geo().transform(e, n)

    def geo_bounds(self, margin_deg: float = 0.0) -> tuple[float, float, float, float]:
        emin, nmin, emax, nmax = self.utm_bounds()
        lon, lat = self.to_geo().transform(np.array([emin, emax, emin, emax]), np.array([nmin, nmin, nmax, nmax]))
        return (
            float(lon.min() - margin_deg),
            float(lat.min() - margin_deg),
            float(lon.max() + margin_deg),
            float(lat.max() + margin_deg),
        )

    def chunk_of(self, x: float, z: float) -> tuple[int, int]:
        i = math.floor((x - self.xmin) / self.chunk)
        j = math.floor((z - self.zmin) / self.chunk)
        return min(max(i, 0), self.nx - 1), min(max(j, 0), self.nz - 1)

    def chunk_origin(self, i: int, j: int) -> tuple[float, float]:
        return self.xmin + i * self.chunk, self.zmin + j * self.chunk


def build_frame(cfg: dict) -> Frame:
    b = cfg["bbox"]
    to_proj = pyproj.Transformer.from_crs("EPSG:4326", cfg["projection"], always_xy=True)
    e, n = to_proj.transform(
        [b["west"], b["east"], b["west"], b["east"]], [b["south"], b["south"], b["north"], b["north"]]
    )
    cs = float(cfg["chunkSize"])
    nx = math.ceil((max(e) - min(e)) / cs)
    nz = math.ceil((max(n) - min(n)) / cs)
    return Frame(
        projection=cfg["projection"],
        e0=round((min(e) + max(e)) / 2),
        n0=round((min(n) + max(n)) / 2),
        xmin=-nx * cs / 2,
        zmin=-nz * cs / 2,
        nx=nx,
        nz=nz,
        chunk=cs,
    )




@dataclass(frozen=True)
class Lost:
    """Una corrección de config que no encontró su lugar en los datos de hoy."""

    rule: str  # en qué lista está: `buildings.avenues`, `bridges.overpass.ground`…
    at: list[float] | str  # su punto o su nombre, tal como está escrito en config
    found: str
    why: str
    file: str

    def __str__(self) -> str:
        return f"{self.file} · {self.rule} · {self.at}: {self.found}" + (f" · {self.why}" if self.why else "")


@dataclass
class Ctx:
    cfg: dict
    assets: dict
    frame: Frame
    out: Path
    cache: Path
    lost: list[Lost] = field(default_factory=list)

    def skip(self, rule: str, at: list[float] | str, found: str, item: dict | None = None) -> None:
        """Salta una corrección atada a un punto donde ya no está lo que corregía: OSM y Overture cambian a diario, y
        una que se perdió no para el armado. La lista sale al final, y la corrida termina con código 1."""
        item = item or {}
        self.lost.append(Lost(rule, at, found, item.get("why") or item.get("name", ""), item.get("file", "config/region.json")))
        log(f"  se salta {self.lost[-1]}")

    @property
    def parts(self) -> Path:
        return self.cache / "parts"

    def save_part(self, name: str, data: dict) -> None:
        self.parts.mkdir(parents=True, exist_ok=True)
        (self.parts / f"{name}.json").write_text(json.dumps(data, ensure_ascii=False, indent=1))

    def terrain_part(self) -> dict:
        """El relieve guardado: del último paso `terrain`/`settle` o, sin caché, del manifest."""
        path = self.parts / "terrain.json"
        return json.loads((path if path.exists() else self.out / "manifest.json").read_text())

    def manifest(self) -> dict:
        """El manifest al día. `manifest.json` se escribe al final de la corrida: lo que un paso guardó después
        de esa vez (en esta corrida, o en una que se cayó) vale más, en el orden en que se guardó. Las redes
        (`traffic.bin`, `walks.bin`) tienen que casar con su parte: la de otro mundo que quedó en la caché, no."""
        path = self.out / "manifest.json"
        said = [(path.stat().st_mtime_ns, json.loads(path.read_text()))] if path.exists() else []
        since = said[0][0] if said else 0
        cached = sorted((p.stat().st_mtime_ns, p.name, p) for p in self.parts.glob("*.json"))
        said += [(at, json.loads(p.read_text())) for at, _, p in cached if at > since]
        out: dict = {}
        for _, some in said:
            out.update(some)
        for name in ("traffic", "walks"):
            if name in out:
                fits = [some[name] for _, some in said if name in some and network_fits(self.out, some[name])]
                if not fits:
                    raise SystemExit(f"{name}.bin no casa con lo que dicen el manifest ni la caché: rehaz el paso `{name}`")
                out[name] = fits[-1]
        return out


def network_fits(out: Path, part: dict) -> bool:
    """Si una red guardada (tramos, su inicio en los puntos y los puntos) es la que describe su parte del manifest."""
    path = out / part["url"]
    raw = path.read_bytes() if path.exists() else b""
    edges, points = part["edges"], part["points"]
    head = 4 * (3 * edges + 1)
    if len(raw) < head + 4 * points or (len(raw) - head - 4 * points) % max(edges, 1):
        return False
    starts = np.frombuffer(raw, "<u4", edges + 1, 8 * edges)
    return bool(starts[0] == 0 and starts[-1] == points and (np.diff(starts.astype(np.int64)) > 0).all())


def http_get(url: str, user_agent: str, retries: int = 4, timeout: int = 90) -> bytes:
    last: Exception | None = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": user_agent})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code in (400, 403, 404):
                raise
            last = e
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            last = e
        time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"No se pudo descargar {url}: {last}")


def cached_download(ctx: Ctx, url: str, path: Path) -> Path:
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        data = http_get(url, ctx.cfg["userAgent"])
        tmp = path.with_suffix(path.suffix + ".part")
        tmp.write_bytes(data)
        tmp.replace(path)
    return path


def write_file(path: Path, data: bytes | str) -> bool:
    """Guarda un archivo del mundo con un renombre: quien lo esté leyendo (u otra copia del mundo
    enlazada al mismo archivo) se queda con el de antes. Si ya dice lo mismo, no lo toca."""
    raw = data.encode() if isinstance(data, str) else data
    if path.exists() and path.read_bytes() == raw:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".part")
    tmp.write_bytes(raw)
    tmp.replace(path)
    return True


def wkb_array(table: pa.Table) -> np.ndarray:
    col = table.column("geometry").combine_chunks()
    if isinstance(col, pa.ExtensionArray):
        col = col.storage
    return np.asarray(col.to_pylist(), dtype=object)


def to_local_geoms(ctx: Ctx, geoms: np.ndarray) -> np.ndarray:
    tr = ctx.frame.to_proj()
    fr = ctx.frame

    def fn(coords: np.ndarray) -> np.ndarray:
        e, n = tr.transform(coords[:, 0], coords[:, 1])
        return np.column_stack([np.asarray(e) - fr.e0, fr.n0 - np.asarray(n)])

    return shapely.transform(geoms, fn)


def local_bounds_box(fr: Frame):
    return shapely.box(fr.xmin, fr.zmin, fr.xmax, fr.zmax)


def overture_table(ctx: Ctx, kind: str, columns: list[str]) -> pa.Table:
    ov = ctx.cfg["overture"]
    bbox = ctx.frame.geo_bounds(ov["bboxMarginDeg"])
    # La caché depende del bbox y la versión: si cambia la zona, se vuelve a descargar.
    key = zlib.crc32(json.dumps([kind, [round(v, 6) for v in bbox], ov["release"], columns]).encode())
    path = ctx.cache / f"overture-{kind}-{key:08x}.parquet"
    if path.exists():
        return pq.read_table(path)
    from overturemaps import core

    log(f"Descargando Overture '{kind}' para {bbox} (puede tardar un par de minutos)…")
    # stac=False: el catálogo STAC de la versión actual no indexa bien algunas zonas.
    reader = core.record_batch_reader(kind, bbox=bbox, release=ov["release"], stac=False)
    if reader is None:
        raise RuntimeError(f"Overture no devolvió datos de '{kind}'")
    table = reader.read_all()
    table = table.select([c for c in columns if c in table.column_names])
    path.parent.mkdir(parents=True, exist_ok=True)
    pq.write_table(table, path)
    log(f"  {table.num_rows} filas de '{kind}'")
    return table


# Decimales (m) con que se guardan los anillos de los polígonos en los JSON del mundo.
RING_DECIMALS = 1


def polygon_rings(poly, decimals: int = RING_DECIMALS) -> list[list[float]]:
    """Anillos como listas planas [x, z, x, z, …] sin el punto de cierre."""
    rings = [poly.exterior, *poly.interiors]
    out = []
    for ring in rings:
        c = np.asarray(ring.coords)[:-1]
        out.append(np.round(c, decimals).ravel().tolist())
    return out


def polygon_parts(geoms: np.ndarray) -> np.ndarray:
    """Polígonos sueltos, desarmando multipolígonos y colecciones (también anidados)."""
    parts = shapely.get_parts(geoms)
    # 4-7 = colecciones (multipunto, multilínea, multipolígono, geometrycollection).
    while np.isin(shapely.get_type_id(parts), (4, 5, 6, 7)).any():
        parts = shapely.get_parts(parts)
    return parts[shapely.get_type_id(parts) == 3]  # 3 = Polygon




@dataclass
class Heightmap:
    data: np.ndarray  # (rows=z, cols=x)
    xmin: float
    zmin: float
    spacing: float

    def sample(self, x, z) -> np.ndarray:
        c = (np.asarray(x) - self.xmin) / self.spacing
        r = (np.asarray(z) - self.zmin) / self.spacing
        return ndimage.map_coordinates(self.data, [np.atleast_1d(r), np.atleast_1d(c)], order=1, mode="nearest")

    def drawn(self, x, z) -> np.ndarray:
        """El suelo como lo dibuja el juego (dos triángulos por celda, `Heightmap.relief`). En una ladera se
        aparta hasta más de un metro de `sample`: lo que se apoya va con este."""
        c = np.clip((np.asarray(x, float) - self.xmin) / self.spacing, 0, self.data.shape[1] - 1.001)
        r = np.clip((np.asarray(z, float) - self.zmin) / self.spacing, 0, self.data.shape[0] - 1.001)
        c0, r0 = c.astype(int), r.astype(int)
        tx, tz = c - c0, r - r0
        h00, h10, h01, h11 = (self.data[r0 + j, c0 + i] for j, i in ((0, 0), (0, 1), (1, 0), (1, 1)))
        return np.where(tx + tz <= 1, h00 + tx * (h10 - h00) + tz * (h01 - h00), h11 + (1 - tx) * (h01 - h11) + (1 - tz) * (h10 - h11))


# Cómo se guarda el relieve (heightmap.bin): alturas en 16 bits (paso = rango / 65535, menos de un
# centímetro), diferencias a lo largo de cada fila y gzip. El relieve es suave, así que las
# diferencias son chicas y comprimen muy bien: ~5 MB en vez de 29 MB en float32, que es lo que
# más tardaba en la primera carga (y pasaba los 25 MB por archivo de Cloudflare).
HEIGHTMAP_FORMAT = "u16-rowdelta-gzip"


def encode_heightmap(heights: np.ndarray, span: tuple[float, float] | None = None) -> tuple[bytes, float, float]:
    """Alturas (m) → bytes del formato HEIGHTMAP_FORMAT, escala y desplazamiento. `span`: la altura
    mínima y la máxima, si hace falta compartir la escala con otro relieve."""
    lo, hi = span or (float(heights.min()), float(heights.max()))
    scale = (hi - lo) / 65535 if hi > lo else 1.0
    q = np.round((heights - lo) / scale).astype(np.int32)
    # La diferencia con el anterior de la fila, con vuelta en 16 bits (exacta al sumar de nuevo).
    delta = (np.diff(q, axis=1, prepend=0) & 0xFFFF).astype("<u2")
    return gzip.compress(delta.tobytes(), compresslevel=9, mtime=0), scale, lo


def decode_heightmap(raw: bytes, part: dict) -> np.ndarray:
    """Bytes del formato HEIGHTMAP_FORMAT → alturas (m), (filas = z, columnas = x)."""
    if part["format"] != HEIGHTMAP_FORMAT:
        raise ValueError(f"heightmap en formato {part['format']}: vuelve a correr el paso 'terrain'")
    delta = np.frombuffer(gzip.decompress(raw), dtype="<u2").reshape(part["height"], part["width"])
    q = np.cumsum(delta, axis=1, dtype=np.uint16)
    return (part["offset"] + q.astype(np.float64) * part["scale"]).astype(np.float32)


def read_heightmap(out: Path, part: dict, layer: str | None = None) -> Heightmap:
    """El relieve de `out`. `layer`: con el recorte de `base` (el de antes de `terrain.levels`) o de
    `solid` (con los niveles pero sin hundir `river`), ver `leveled_heightmap`."""
    data = decode_heightmap((out / part["url"]).read_bytes(), part)
    patch = part.get(layer) if layer else None
    if patch:
        window = decode_heightmap((out / patch["url"]).read_bytes(), {**part, **patch})
        r, c = patch["row"], patch["col"]
        data[r : r + patch["height"], c : c + patch["width"]] = window
    return Heightmap(data, part["xmin"], part["zmin"], part["spacing"])


def load_heightmap(ctx: Ctx, layer: str | None = None) -> Heightmap:
    return read_heightmap(ctx.out, ctx.terrain_part()["heightmap"], layer)


def local_polygons_from_rings(items: list[list[list[float]]]) -> np.ndarray:
    polys = []
    for rings in items:
        shell, *holes = [np.asarray(r, dtype=np.float64).reshape(-1, 2) for r in rings]
        if len(shell) >= 3:
            polys.append(shapely.Polygon(shell, [h for h in holes if len(h) >= 3]))
    return shapely.make_valid(np.asarray(polys, dtype=object))


@lru_cache(maxsize=64)
def chunk_building_rings(out: str, i: int, j: int) -> tuple:
    f = Path(out) / "buildings" / f"{i}_{j}.json"
    return tuple(tuple(b[3:]) for b in json.loads(f.read_text())["b"]) if f.exists() else ()
