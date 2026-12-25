# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.1"]
# ///
"""Colinas de la Alborada: un pasaje de cemento sin salida, de pared a pared, con el talud de tierra al fondo.

Escribe config/districts/colinas/{ground,structures,plants}.json. Las plantas salen de la foto aérea de Esri (solo para
medir) y los altos, materiales y colores son estimados mirando Street View (junio de 2022, y noviembre de 2024 la calle del oeste; la tierra, los árboles y lo
que está a medio hacer pueden haber cambiado). La imagen de la gruta es genérica: una figura propia, sin nombre. No se
ve en ninguna foto la espalda de la casa a medio construir ni lo que hay sobre el talud: ahí todo es supuesto.
Las casas van con config/districts/colinas/map.json y config/districts/colinas/fronts.json.

  uv run pipeline/plans/plan_colinas.py [public/world]
"""

from __future__ import annotations

import gzip
import json
import math
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
WORLD = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "public/world"

info = json.loads((WORLD / "manifest.json").read_text())["heightmap"]
delta = np.frombuffer(gzip.decompress((WORLD / "heightmap.bin").read_bytes()), dtype="<u2").reshape(info["height"], info["width"])
grid = np.cumsum(delta, axis=1, dtype=np.uint32).astype(np.uint16) * info["scale"] + info["offset"]


def ground(x: float, z: float) -> float:
    c, r = (x - info["xmin"]) / info["spacing"], (z - info["zmin"]) / info["spacing"]
    i, j = int(c), int(r)
    u, v = c - i, r - j
    g = grid[j : j + 2, i : i + 2].astype(float)
    return float(g[0, 0] * (1 - u) * (1 - v) + g[0, 1] * u * (1 - v) + g[1, 0] * (1 - u) * v + g[1, 1] * u * v)


blocks: list[dict] = []


class Site:
    """Un grupo de cajas. `turn` 0 mira al norte y 180 al sur (`s` de izquierda a derecha vista por detrás), 90 al este."""

    def __init__(self, name: str, x: float, z: float, turn: int = 0) -> None:
        self.x, self.z, self.floor = x, z, ground(x, z)
        self.data: dict = {"id": name, "at": [x, z], "turn": turn, "boxes": [], "tiles": []}
        blocks.append(self.data)

    def box(self, s0: float, s1: float, y0: float, y1: float, t0: float, t1: float, look: str) -> None:
        self.data["boxes"].append({"box": [round(v, 3) for v in (s0, s1, y0, y1, t0, t1)], "look": look})

    def world(self, x0: float, x1: float, y0: float, y1: float, z0: float, z1: float, look: str) -> None:
        """Una caja con su planta y sus alturas en el mapa (solo con `turn` 0)."""
        self.box(x0 - self.x, x1 - self.x, y0 - self.floor, y1 - self.floor, z0 - self.z, z1 - self.z, look)


def noise(k: float) -> float:
    return abs(math.sin(k * 12.9898) * 43758.5453) % 1


# ---------------------------------------------------------------- el talud
FOOT, TOP = -4579.3, -4583.7
levels = []
RIM = [(-5082.5, 0.2, 0.9), (-5078.4, 0.0, 2.7), (-5073.6, 0.0, 3.1), (-5068.4, 0.0, 3.0), (-5064.2, 0.0, 1.6)]
foot = [((FOOT + (0.9 if k in (0, 4) else 0.0), z), up) for k, (z, up, _) in enumerate(RIM)]
top = [((TOP, z), up) for z, _, up in RIM]
outline = foot + top[::-1]
levels.append({
    "id": "talud-pasaje",
    "kind": "slope",
    "polygon": [[round(x, 2), round(z, 2)] for (x, z), _ in outline],
    # Arriba, sobre el suelo de su propio pie: el corte es parejo aunque el relieve siga subiendo.
    "height": [[round(ground(x if x > TOP else FOOT, z) + up, 2) for (x, z), up in outline]],
    "surface": "soil",
    "rugged": 0.32,
    "wall": "concreteWall",
})


def crest(z: float) -> float:
    return float(np.interp(z, [r[0] for r in RIM], [ground(FOOT, r[0]) + r[2] for r in RIM]))


# El muro de bloque de los patios de arriba.
wall = Site("talud-muro", TOP - 0.05, -5072.0)
for z0, z1 in ((-5078.4, -5075.3), (-5075.3, -5072.2), (-5072.2, -5069.1), (-5069.1, -5066.0)):
    y = (crest(z0) + crest(z1)) / 2
    wall.world(TOP - 0.16, TOP, y - 0.9, y + 1.35, z0, z1, "bareBlock")
    wall.world(TOP - 0.2, TOP + 0.04, y + 1.35, y + 1.43, z0, z1, "wornConcrete")

# ---------------------------------------------------------------- la gruta y su jardinera
GROTTO = (-4579.35, -5072.6)
grotto = Site("gruta", *GROTTO, 90)
STONES = ["slateBrown", "slateDark", "slateLight", "wornConcrete"]
WIDE, SPRING, RISE = 0.72, 1.35, 0.72  # medio ancho del nicho, arranque del arco y su alto
n = 0
for side in (-1, 1):
    y = 0.0
    while y < SPRING - 0.02:
        high = min(0.2 + 0.07 * noise(n + 1), SPRING - y)
        wide = 0.34 + 0.1 * noise(n + 2)
        s0, s1 = sorted((side * WIDE, side * (WIDE + wide)))
        grotto.box(s0, s1, max(y, 0), y + high - 0.012, -0.08 - 0.08 * noise(n + 3), 0.75, STONES[int(noise(n) * 4)])
        y += high
        n += 1
STEPS = 11
for k in range(STEPS):
    a = math.pi * (k + 0.5) / STEPS
    s, y = (WIDE + 0.15) * math.cos(a), SPRING + (RISE + 0.12) * math.sin(a)
    half = 0.15 + 0.03 * noise(k + 40)
    grotto.box(s - half, s + half, y - half * 0.95, y + half * 0.95, -0.08 - 0.08 * noise(k + 50), 0.75, STONES[int(noise(k + 60) * 4)])
grotto.box(-WIDE - 0.1, WIDE + 0.1, 0, SPRING + RISE, 0.5, 0.8, "slateDark")
grotto.box(-WIDE, WIDE, 0, 0.5, 0.02, 0.6, "slateBrown")
grotto.box(-0.27, 0.27, 0.5, 0.62, 0.12, 0.5, "whiteStone")
# Una imagen cualquiera: un manto claro que se angosta, los hombros y la cabeza.
for y0, y1, half, look in ((0.62, 0.86, 0.15, "whiteStone"), (0.86, 1.1, 0.13, "whiteStone"), (1.1, 1.26, 0.16, "benchSky"), (1.26, 1.34, 0.1, "benchSky"), (1.34, 1.52, 0.07, "paleStone")):
    grotto.box(-half, half, y0, y1, 0.31 - half * 0.7, 0.31 + half * 0.7, look)
planter = Site("jardinera", -4578.75, -5070.4)
planter.box(-0.42, 0.42, 0, 0.55, -1.05, 1.05, "chalkConcrete")
planter.box(-0.32, 0.32, 0.55, 0.58, -0.95, 0.95, "soil")

# ---------------------------------------------------------------- el cerramiento gris con su portón
CLOSE = (-4578.9, -4567.5)
Z = -5068.4
GATE = (-4574.2, -4570.9)
close = Site("cerramiento", -4573.0, Z)
cuts = [CLOSE[0], -4576.6, GATE[0], GATE[1], -4569.2, CLOSE[1]]
for a, b in zip(cuts, cuts[1:], strict=False):
    y = max(ground(a, Z), ground(b, Z))
    low = min(ground(a, Z), ground(b, Z)) - 0.5
    if (a, b) == GATE:
        close.world(a, b, low, y + 2.3, Z + 0.06, Z + 0.1, "bayWhite")
        for k in range(1, 5):
            close.world(a, b, y + 0.46 * k - 0.012, y + 0.46 * k + 0.012, Z + 0.045, Z + 0.06, "greyPost")
        close.world(a - 0.12, b + 0.12, y + 2.3, y + 2.62, Z - 0.03, Z + 0.17, "greyWall")
    else:
        close.world(a, b, low, y + 2.62, Z, Z + 0.16, "greyWall")
for x in (CLOSE[0], -4576.6, GATE[0], GATE[1], CLOSE[1]):
    y = ground(x, Z)
    close.world(x - 0.13, x + 0.13, y - 0.5, y + 2.72, Z - 0.05, Z + 0.2, "greyWall")

# ---------------------------------------------------------------- la casa a medio construir: dos pisos de bloque sobre la planta baja
W, E, N, S = -4567.4, -4558.3, -5069.4, -5051.0
BASE = 25.72  # la losa sobre la planta baja: el alto de config/districts/colinas/map.json
FLOOR = 2.8
shell = Site("obra", (W + E) / 2, N + 2)
POSTS = [E - 0.12, -4560.7, -4564.0, -4565.5, W + 0.12]
BOARDS = ["plankGrey", "plankBrown", "plankGrey", "plankDark"]
for f in range(3):
    y = BASE + f * FLOOR
    out = 0.35 if f == 2 else 0.12
    shell.world(W - out, E + out, y - 0.1, y + 0.1, N - out, S + 0.1, "concrete")
for f in range(2):
    y = BASE + f * FLOOR + 0.1
    top_y = y + FLOOR - 0.2
    # Adentro está oscuro.
    shell.world(W + 0.4, E - 0.4, y, top_y, N + 0.9, S - 0.5, "darkInside")
    for x in POSTS:
        shell.world(x - 0.12, x + 0.12, y, top_y, N, N + 0.24, "wornConcrete")
    for x in (W, E - 0.24):
        for z in (N + 6.1, N + 12.2, S - 0.24):
            shell.world(x, x + 0.24, y, top_y, z, z + 0.24, "wornConcrete")
    # El paño de bloque entre los dos vanos, con su respiradero.
    shell.world(-4565.5, -4564.0, y, top_y - 0.45, N + 0.03, N + 0.18, "bareBlock")
    shell.world(-4565.5, -4564.95, top_y - 0.45, top_y - 0.2, N + 0.03, N + 0.18, "bareBlock")
    shell.world(-4564.5, -4564.0, top_y - 0.45, top_y - 0.2, N + 0.03, N + 0.18, "bareBlock")
    shell.world(-4565.5, -4564.0, top_y - 0.2, top_y, N + 0.03, N + 0.18, "bareBlock")
    # Los costados y la espalda, cerrados con bloque; un vano por piso hacia el fondo del pasaje.
    for x in (W + 0.03, E - 0.18):
        shell.world(x, x + 0.15, y, top_y, N + 3.2, S, "bareBlock")
        shell.world(x, x + 0.15, y, y + 0.95, N + 0.24, N + 3.2, "bareBlock")
    shell.world(W, E, y, top_y, S - 0.16, S, "bareBlock")
    if f:
        for a, b in ((W + 0.24, -4565.5), (-4564.0, E - 0.24)):
            shell.world(a, b, y, y + 0.95, N + 0.04, N + 0.19, "bareBlock")
    else:
        # Los tablones: hiladas desparejas, una sobre otra; arriba queda la franja abierta.
        for a, b, rows in ((W + 0.1, -4565.3, 9), (-4564.2, E - 0.9, 9), (E - 0.95, E - 0.05, 12)):
            for r in range(rows):
                k = r + a
                y0 = y - 0.12 + r * 0.2
                shell.world(a - 0.1 + 0.22 * noise(k), b + 0.1 - 0.35 * noise(k + 5), y0 + 0.006, y0 + 0.19, N - 0.07 - 0.03 * noise(k + 9), N - 0.03, BOARDS[int(noise(k + 3) * 4)])
        for x in (-4562.4, -4559.4):
            shell.world(x, x + 0.09, y - 0.1, y + 1.95, N - 0.14, N - 0.1, "plankBrown")
# La planta baja: el portón crema de cuadros, el tablero de medidores y un paño de cemento pintado.
def door(site: Site, x0: float, x1: float, z: float, tall: float, panes: tuple[int, int], looks: tuple[str, str]) -> None:
    """Un portón de plancha en cuadros, de cara al norte y apoyado en la cuesta."""
    low, high = sorted((ground(x0, z), ground(x1, z)))
    site.world(x0, x1, low - 0.3, high + tall, z - 0.05, z, looks[0])
    cols, rows = panes
    for k in range(cols + 1):
        x = x0 + (x1 - x0) * k / cols
        site.world(x - 0.022, x + 0.022, low - 0.3, high + tall, z - 0.08, z - 0.05, looks[1])
    for k in range(rows + 1):
        h = high + tall * k / rows
        site.world(x0, x1, h - 0.022, h + 0.022, z - 0.08, z - 0.05, looks[1])


FACE = N - 0.17
door(shell, -4566.0, -4563.1, FACE, 2.25, (6, 4), ("gateCream", "gateCreamEdge"))
for x in (-4566.12, -4562.98):
    shell.world(x - 0.1, x + 0.1, ground(x, FACE) - 0.3, BASE - 0.1, FACE - 0.1, FACE, "wornConcrete")
y = ground(-4559.6, FACE) + 0.85
shell.world(-4560.15, -4559.0, y, y + 1.4, FACE - 0.12, FACE, "greyPost")
for r in range(3):
    for k in range(3):
        shell.world(-4560.08 + 0.36 * k, -4559.8 + 0.36 * k, y + 0.12 + 0.43 * r, y + 0.4 + 0.43 * r, FACE - 0.15, FACE - 0.12, "boxDark")
y = ground(-4561.3, FACE)
shell.world(-4561.55, -4561.2, y - 0.3, y + 1.9, FACE - 0.02, FACE, "greyWall")

# El lado este de la calle del oeste: portón celeste oxidado, tres calados y los vanos tapados de ladrillo (noviembre de 2024).
west = Site("calle-oeste", -4599.0, -5067.0, 270)


def pane(z0: float, z1: float, y0: float, y1: float, out: float, look: str) -> None:
    """Una pieza pegada a los muros de esa calle, entre dos puntos de ella y a `y` m de la vereda."""
    foot_y = ground(-4599.6, (z0 + z1) / 2) - west.floor + 0.15
    west.box(west.z - z1, west.z - z0, foot_y + y0, foot_y + y1, -0.17 - out, -0.16, look)


W0, W1 = -5072.0, -5068.3
pane(W0, W1, 0.02, 2.35, 0.05, "gateBlue")
for k in range(7):
    z = W0 + (W1 - W0) * k / 6
    pane(z - 0.025, z + 0.025, 0.02, 2.35, 0.08, "greyPost")
for k in range(5):
    pane(W0, W1, 0.02 + 0.57 * k, 0.07 + 0.57 * k, 0.08, "greyPost")
pane(W0, W1, 0.0, 0.3, 0.06, "rustBrown")
pane(-5067.9, -5066.95, 0.02, 2.15, 0.05, "gateBlue")
pane(-5067.9, -5066.95, 0.0, 0.25, 0.06, "rustBrown")
for z in (-5072.15, -5068.1, -5066.75):
    pane(z - 0.13, z + 0.13, 0.0, 2.6, 0.1, "wornConcrete")
for z in (-5065.9, -5064.95, -5064.0):
    pane(z - 0.2, z + 0.2, 0.75, 2.0, 0.015, "boxDark")
    for k in range(5):
        pane(z - 0.2, z + 0.2, 0.75 + 0.3 * k, 0.8 + 0.3 * k, 0.04, "wornConcrete")
for z, w, h in ((-5075.0, 0.28, 0.95), (-5074.2, 0.3, 1.05), (-5073.4, 0.28, 1.0)):
    pane(z - w, z + w, 0.75, 0.75 + h, 0.012, "oldBrick")
pane(-5078.0, -5077.4, 0.6, 1.5, 0.012, "wornConcrete")

top_y = BASE + 2 * FLOOR + 0.1
shell.world(-4561.8, E + 0.3, top_y + 0.22, top_y + 0.27, N - 0.2, N + 3.0, "roofBrick")
for x in (-4561.6, E):
    shell.world(x - 0.05, x + 0.05, top_y, top_y + 0.22, N, N + 0.1, "wornConcrete")

# El poste de cemento frente a la obra, con su escalerilla de hierro. Su luz es supuesta: en la foto no se ve la punta.
pole = Site("poste", -4560.9, N - 0.62)
for k in range(5):
    half = 0.17 - 0.018 * k
    pole.box(-half, half, 1.8 * k, 1.8 * (k + 1), -half, half, "concrete")
for x in (0.2, 0.46):
    pole.box(x - 0.03, x + 0.03, 0, 4.4, 0.0, 0.05, "darkMetal")
for k in range(9):
    pole.box(0.2, 0.46, 0.35 + 0.46 * k, 0.39 + 0.46 * k, 0.0, 0.05, "darkMetal")

# ---------------------------------------------------------------- los portones de los solares
# El de plancha con lanzas, bajo un dintel de hormigón.
lot = Site("solar-sur", -4538.2, -5069.8)
for x in (-4539.2, -4537.18):
    lot.world(x - 0.12, x + 0.12, ground(x, lot.z) - 0.5, ground(x, lot.z) + 3.9, lot.z, lot.z + 0.24, "wornConcrete")
y = ground(-4538.2, lot.z)
lot.world(-4539.4, -4537.0, y + 3.7, y + 4.05, lot.z - 0.05, lot.z + 0.3, "wornConcrete")
lot.world(-4539.08, -4537.3, y - 0.4, y + 1.75, lot.z + 0.1, lot.z + 0.14, "greyPost")
for k in range(11):
    x = -4539.0 + k * 0.165
    lot.world(x - 0.012, x + 0.012, y + 1.75, y + 2.5, lot.z + 0.105, lot.z + 0.13, "darkMetal")
lot.world(-4539.08, -4537.3, y + 2.3, y + 2.34, lot.z + 0.1, lot.z + 0.135, "darkMetal")

north = Site("solar-norte", -4544.0, -5076.0)
for a, b in ((-4546.1, -4544.1), (-4544.1, -4542.2)):
    y = max(ground(a, north.z), ground(b, north.z))
    north.world(a, b, y - 1.0, y + 1.75, north.z, north.z + 0.15, "bareBlock")
for k in range(3):
    a = -4542.15 + k * 0.97
    y = ground(a + 0.5, north.z)
    north.world(a, a + 0.94, y - 0.5, ground(-4540.7, north.z) + 2.6, north.z + 0.02, north.z + 0.06, "greyPost")
    north.world(a - 0.025, a + 0.025, y - 0.5, ground(-4540.7, north.z) + 2.63, north.z - 0.01, north.z + 0.05, "slateBrown")

# El portón de barrotes negros de la casa salmón, bajo su marquesina.
gate = Site("porton-negro", -4547.6, -5075.62)
y = ground(-4547.6, gate.z)
gate.world(-4548.85, -4546.35, y - 0.4, y + 2.85, gate.z - 0.25, gate.z - 0.06, "boxDark")
for k in range(15):
    x = -4548.8 + k * 0.17
    gate.world(x - 0.014, x + 0.014, y, y + 2.85, gate.z - 0.04, gate.z, "darkMetal")
for h in (0.05, 0.95, 1.9, 2.8):
    gate.world(-4548.85, -4546.35, y + h - 0.02, y + h + 0.02, gate.z - 0.03, gate.z + 0.01, "darkMetal")
gate.world(-4549.05, -4546.15, y + 2.95, y + 3.1, gate.z - 0.25, gate.z + 0.7, "wornConcrete")



# ---------------------------------------------------------------- los zócalos que siguen la cuesta
def skirt(name: str, a: tuple[float, float], b: tuple[float, float], tall: float, look: str, gaps: tuple[tuple[float, float], ...] = ()) -> None:
    """Una franja pintada sobre el muro de `a` a `b` (de izquierda a derecha visto desde la calle), menos lo que abren las puertas (`gaps`, en m desde `a`)."""
    long = math.hypot(b[0] - a[0], b[1] - a[1])
    c, s = (b[0] - a[0]) / long, (b[1] - a[1]) / long
    # Una cara mira hacia donde baja `t`: con el muro recorrido al revés queda hacia la calle.
    site = Site(name, b[0], b[1], round(math.degrees(math.atan2(-s, -c))) % 360)
    edges = sorted({0.0, long, *(v for gap in gaps for v in gap), *(k * 2.5 for k in range(1, int(long / 2.5) + 1) if long - k * 2.5 > 0.3)})
    out = (-s, c)
    for u0, u1 in zip(edges, edges[1:], strict=False):
        if any(g0 - 0.01 <= u0 and u1 <= g1 + 0.01 for g0, g1 in gaps):
            continue
        y0, y1 = (ground(a[0] + c * u + out[0] * 0.3, a[1] + s * u + out[1] * 0.3) - site.floor for u in (u0, u1))
        v0, v1 = long - u0, long - u1
        site.data["tiles"].append({"ring": [[round(v1, 2), round(y1 - 0.4, 2)], [round(v0, 2), round(y0 - 0.4, 2)], [round(v0, 2), round(y0 + tall, 2)], [round(v1, 2), round(y1 + tall, 2)]], "t": -0.18, "look": look})


# Cada franja sale 0,18 m del muro: en la esquina que comparte con otra se alarga eso mismo, para que se junten.
skirt("zocalo-crema-este", (-4564.3, -5074.42), (-4564.3, -5097.0), 0.72, "mustardPaint")
skirt("zocalo-crema-sur", (-4577.8, -5074.6), (-4564.3, -5074.6), 0.62, "mustardPaint", ((11.6, 13.5),))
skirt("zocalo-salmon-sur", (-4560.38, -5075.9), (-4546.2, -5075.9), 0.95, "terracottaPaint", ((7.28, 8.28), (11.48, 14.18)))
skirt("zocalo-salmon-oeste", (-4560.2, -5083.0), (-4560.2, -5075.72), 0.95, "terracottaPaint", ((3.8, 5.0),))

# El escalón de cemento en la esquina de la casa crema.
step = Site("escalon", -4565.5, -5074.15)
step.box(-0.85, 0.85, 0, 0.14, -0.3, 0.32, "concrete")

# ---------------------------------------------------------------- el suelo: el pasaje chico y las canaletas
AXIS = [(-4579.0, -5071.3), (-4552.0, -5072.8), (-4486.7, -5071.4)]


def along(line: list[tuple[float, float]], step_m: float = 3.0) -> list[list[float]]:
    out = []
    for (ax, az), (bx, bz) in zip(line, line[1:], strict=False):
        n = max(1, math.ceil(math.hypot(bx - ax, bz - az) / step_m))
        out += [[round(ax + (bx - ax) * k / n, 2), round(az + (bz - az) * k / n, 2)] for k in range(n)]
    return [*out, list(line[-1])]


tracks = [
    {"id": "pasaje-norte", "width": 3.9, "look": "laneConcrete", "line": along([(-4562.25, -5074.6), (-4562.0, -5100.0), (-4561.6, -5109.0)])},
    {"id": "canaleta", "width": 0.42, "look": "gutter", "line": along(AXIS)},
    {"id": "canaleta-norte", "width": 0.36, "look": "gutter", "line": along([(-4562.25, -5073.0), (-4562.0, -5100.0), (-4561.6, -5109.0)])},
]

YARD = [[-4584.0, -5085.0], [-4567.5, -5085.0], [-4567.5, -5063.0], [-4584.0, -5063.0]]
zone = {"heading": 0, "inland": True, "levels": levels, "bridges": [], "rails": [], "clear": [], "lampless": [YARD]}
structures = {
    "note": "Lo escribe pipeline/plans/plan_colinas.py: ahí está de dónde sale cada medida y qué es supuesto.",
    "bridges": {},
    "rails": [],
    "openings": [],
    "roofs": [],
    "runs": [],
    "spots": [{"what": "streetArm", "at": [-4560.9, round(N - 0.62, 2)], "turn": 270}],
    "blocks": [{k: v for k, v in b.items() if v or k != "tiles"} for b in blocks],
    "tracks": tracks,
    "cars": [[-4573.6, -5073.25, 180, 90]],
}


def plant(x: float, z: float, wide: float, tall: float, k: int) -> list[float]:
    """Una planta: x, z, giro, ancho y alto (dm)."""
    return [round(x, 2), round(z, 2), (k * 137) % 360, round(wide * 10), round(tall * 10)]


scrub = [(-4581.0 - 2.2 * noise(k), -5081.0 + 15.5 * noise(k + 70), k) for k in range(13)]
plants = {
    "note": "Lo escribe pipeline/plans/plan_colinas.py. Dónde está cada copa, de la foto aérea; la especie, supuesta.",
    "plants": {
        "neem": [plant(-4583.0, -5066.9, 3.8, 4.4, 1), plant(-4583.0, -5077.9, 3.4, 4.1, 2), plant(-4580.6, -5088.5, 5.0, 5.4, 3), plant(-4580.4, -5096.0, 5.4, 5.8, 5)],
        "matorral": [plant(x, z, 1.0 + noise(k + 3), 0.7 + 0.7 * noise(k + 8), k) for x, z, k in scrub if abs(z - GROTTO[1]) > 1.5],
        "seto": [plant(-4578.75, -5070.9, 0.6, 1.15, 4), plant(-4578.75, -5070.0, 0.6, 1.2, 6)],
        "almendro_joven": [plant(-4544.6, -5076.9, 2.6, 4.2, 7), plant(-4538.1, -5066.5, 2.0, 3.6, 8)],
    },
}


def write(path: str, data: dict) -> None:
    rows = []
    for key, value in data.items():
        if isinstance(value, list) and value and isinstance(value[0], dict):
            rows.append(f"  {json.dumps(key)}: [\n" + ",\n".join(f"    {json.dumps(v, ensure_ascii=False)}" for v in value) + "\n  ]")
        elif key == "plants":
            rows.append('  "plants": {\n' + ",\n".join(f"    {json.dumps(n)}: {json.dumps(v)}" for n, v in value.items()) + "\n  }")
        else:
            rows.append(f"  {json.dumps(key)}: {json.dumps(value, ensure_ascii=False)}")
    (ROOT / path).write_text("{\n" + ",\n".join(rows) + "\n}\n")
    print(path, (ROOT / path).stat().st_size, "bytes")


write("config/districts/colinas/ground.json", zone)
write("config/districts/colinas/structures.json", structures)
write("config/districts/colinas/plants.json", plants)
