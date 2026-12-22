"""Lo que comparten los scripts de fachadas con foto: la zona y sus parámetros, el marco y el
modelo de cámara de una panorámica.

Una zona vive en config/facades/<zona>/:
  spec.json     lo que escribe la persona: el marco (una calle de config/streets/), los corredores
                donde se buscan panorámicas y, en "settings", lo que cambie de defaults.json
  review.json   lo que decidió quien miró cada fachada (review.py)
  relief.json   qué partes de cada fachada salen o se hunden (relief.py)
Lo bajado y lo intermedio van al caché (pipeline/.cache/facades/<zona>/, fuera de git) y lo que lee
el juego, a public/facades/<zona>/ (pack.py), con su propia licencia.
"""
import json
import sys
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'street'))
from streetlib import REPO, Street, cache_dir, game_buildings, merged, user_agent  # noqa: E402, F401


def agent() -> str:
    """El programa y su versión del userAgent del proyecto, sin el contacto entre paréntesis: a
    Mapillary no se le manda ningún dato personal."""
    return user_agent().split(' (')[0]


class Zone:
    """Una zona de fachadas con foto: su spec, sus parámetros, su marco y sus carpetas."""

    def __init__(self, name: str):
        self.name = name
        self.folder = REPO / 'config' / 'facades' / name
        path = self.folder / 'spec.json'
        if not path.exists():
            raise SystemExit(f'Falta {path.relative_to(REPO)} (ver references/facades.md)')
        self.spec = json.loads(path.read_text())
        self.cfg = merged(json.loads((HERE / 'defaults.json').read_text()), self.spec.get('settings', {}))
        self.street = Street(self.spec['frame'])
        self.frame = self.street.frame()
        self.cache = cache_dir('facades', name)

    def path(self, *parts: str) -> Path:
        """Un archivo del caché de la zona (crea su carpeta)."""
        p = self.cache.joinpath(*parts)
        p.parent.mkdir(parents=True, exist_ok=True)
        return p

    def read(self, *parts: str):
        p = self.cache.joinpath(*parts)
        if not p.exists():
            raise SystemExit(f'Falta {p.relative_to(REPO)}: correr antes el script que lo escribe (references/facades.md)')
        return json.loads(p.read_text())

    def write(self, data, *parts: str) -> Path:
        p = self.path(*parts)
        p.write_text(json.dumps(data, ensure_ascii=False, indent=1))
        return p

    def own(self, name: str) -> dict:
        """Un archivo escrito a mano de la zona (config/facades/<zona>/<name>.json), o vacío."""
        p = self.folder / f'{name}.json'
        return json.loads(p.read_text()) if p.exists() else {}

    def approved(self) -> list:
        """Las fachadas que van al juego: [(fachada, sus medidas)]. La losa del inventario manda."""
        review, inventory = self.own('review'), self.own('inventory')
        textures = {t['id']: t for t in self.read('textures.json')}
        return [(f, {**t, 'base': inventory.get(f['id'], {}).get('base', t.get('base'))}) for f in self.read('facades.json')
                if review.get(f['id'], {}).get('ok') and not (t := textures[f['id']])['fail']]

    def in_corridor(self, x: float, z: float) -> str | None:
        """El corredor del spec que contiene el punto (marco de la calle), o None."""
        for c in self.spec['corridors']:
            if c['x'][0] <= x <= c['x'][1] and c['z'][0] <= z <= c['z'][1]:
                return c['name']
        return None

    def enu_from_street(self) -> np.ndarray:
        """Matriz (este, norte, arriba) ← (x, z, arriba) del marco de la calle."""
        c, s = self.frame._c, self.frame._s
        # Mundo: x al este, z al sur; el giro es el de Frame.from_street.
        return np.array([[c, s, 0.0], [s, -c, 0.0], [0.0, 0.0, 1.0]])


@dataclass
class Fit:
    """De las alturas de la foto a las del juego: la foto se usa desde `photo` (m sobre la vereda),
    que va a la altura `bottom`, y se estira `scale` para que el techo dé el alto del edificio."""

    photo: float
    bottom: float
    scale: float

    def game(self, y: float) -> float:
        return self.bottom + (y - self.photo) * self.scale


def fits(zone: Zone, relief: dict) -> tuple:
    """({edificio: alto}, {edificio: losa del portal}, {fachada: Fit}). Un edificio con dos fachadas
    tiene un solo alto (el promedio) y una sola losa: así los pisos coinciden en la esquina."""
    chosen = zone.approved()
    default = json.loads((REPO / 'config' / 'game.json').read_text())['buildings']['facade']['portales']['height']
    tops, portals, out = {}, {}, {}
    for f, _ in chosen:
        tops.setdefault(f['building'], []).append(f['top'])
        if 'portal' in relief.get(f['id'], {}):
            portals.setdefault(f['building'], set()).add(relief[f['id']]['portal'])
    for b, own in portals.items():
        if len(own) > 1:
            raise SystemExit(f'El edificio {b} tiene dos losas distintas en relief.json: {sorted(own)}')
    portals = {b: own.pop() for b, own in portals.items()}
    heights = {b: float(np.mean(v)) for b, v in tops.items()}
    for f, t in chosen:
        portal = portals.get(f['building'])
        photo = default if portal is None else portal if t['base'] is None else t['base']
        bottom = default if portal is None else portal
        out[f['id']] = Fit(photo, bottom, (heights[f['building']] - bottom) / (f['top'] - photo))
    return heights, portals, out


def pano_uv(rays: np.ndarray, width: int, height: int) -> tuple:
    """Píxel (centro del primero = 0) de una panorámica equirrectangular para rayos en el marco de
    la cámara (x derecha, y abajo, z adelante), que es el de OpenSfM y el de COLMAP."""
    lon = np.arctan2(rays[..., 0], rays[..., 2])
    lat = np.arctan2(rays[..., 1], np.hypot(rays[..., 0], rays[..., 2]))
    return ((lon / (2 * np.pi) + 0.5) * width - 0.5).astype(np.float32), ((lat / np.pi + 0.5) * height - 0.5).astype(np.float32)


class Cameras:
    """Las panorámicas ya ubicadas (cameras.json) y sus fotos, que se leen cuando hacen falta."""

    def __init__(self, zone: Zone):
        data = zone.read('cameras.json')
        self.zone = zone
        self.height = data['cameraHeight']
        self.ids = list(data['cameras'])
        self.center = np.array([data['cameras'][i]['center'] for i in self.ids])
        self.rotation = np.array([data['cameras'][i]['rotation'] for i in self.ids])
        self._photo = lru_cache(zone.cfg['photosInMemory'])(self._read)
        self._small = lru_cache(zone.cfg['photosInMemory'] * 2)(self._shrink)

    def _read(self, n: int) -> np.ndarray:
        return cv2.imread(str(self.zone.cache / 'panos' / f'{self.ids[n]}.jpg'))

    def _shrink(self, n: int, width: int) -> np.ndarray:
        photo = self._photo(n)
        return photo if width >= photo.shape[1] else cv2.resize(photo, (width, width // 2), interpolation=cv2.INTER_AREA)

    def ground(self, near: np.ndarray) -> float:
        """Nivel de la calzada junto a esas cámaras (y del marco de la calle)."""
        return float(np.median(self.center[near, 1]) - self.height)

    def view(self, n: int, points: np.ndarray, ppm: float, distance: float) -> np.ndarray:
        """Lo que la panorámica `n` ve en cada punto (alto × ancho × 3, marco de la calle), para una
        imagen de `ppm` píxeles por metro a `distance` m: si la foto tiene bastante más, se achica
        antes, para que el muestreo no se salte píxeles (`photoDetail` deja de sobra para lo alto de
        la fachada, que la foto ve más de refilón)."""
        step = self.zone.cfg['photoStep']
        photo = self._small(n, int(np.ceil(2 * np.pi * distance * ppm * self.zone.cfg['photoDetail'] / step)) * step)
        u, v = pano_uv((points - self.center[n]) @ self.rotation[n].T, photo.shape[1], photo.shape[0])
        return cv2.remap(photo, u, v, cv2.INTER_CUBIC, borderMode=cv2.BORDER_WRAP)


@dataclass
class Wall:
    """El plano de una fachada: a lo largo de un tramo recto de huella (de `a`, `length` m en la
    dirección `u`, hacia la calle `n`), corrido `offset` m hacia la calle en su centro y girado
    (`slope`, tangente), sobre el nivel `ground`. (s, y, d) = a lo largo, arriba, hacia la calle."""

    a: np.ndarray
    u: np.ndarray
    n: np.ndarray
    length: float
    ground: float
    offset: float = 0.0
    slope: float = 0.0

    def points(self, s: np.ndarray, y: np.ndarray, d: float | np.ndarray = 0.0) -> np.ndarray:
        """Puntos 3D (marco de la calle) de la fachada."""
        out = self.offset + (s - self.length / 2) * self.slope + d
        plan = self.a + s[..., None] * self.u + np.asarray(out)[..., None] * self.n
        return np.stack([plan[..., 0], y + self.ground, plan[..., 1]], -1)

    def local(self, p: np.ndarray) -> np.ndarray:
        """(s, y, d) de puntos 3D: d es la distancia al plano de la fachada."""
        q = p[:, [0, 2]] - self.a
        s = q @ self.u
        return np.column_stack([s, p[:, 1] - self.ground, q @ self.n - self.offset - (s - self.length / 2) * self.slope])

    def grid(self, s0: float, s1: float, y0: float, y1: float, ppm: float) -> tuple:
        """Centros de los píxeles de una imagen de frente de [s0, s1] × [y0, y1] (arriba, la fila 0)."""
        w, h = round((s1 - s0) * ppm), round((y1 - y0) * ppm)
        return np.meshgrid(s0 + (np.arange(w) + 0.5) / ppm, y1 - (np.arange(h) + 0.5) / ppm)

