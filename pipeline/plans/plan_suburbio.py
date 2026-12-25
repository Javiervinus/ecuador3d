# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.1"]
# ///
"""El Suburbio, barrio Abel Gilbert: el mercado municipal, la avenida entre sus dos cruces y el parque de la esquina.

Escribe config/grounds/{zones,structures,plants}/suburbio.json y config/avenues/suburbio-verge.json. Las medidas en planta
salen de la foto aérea de Esri (solo para medir); las formas, de fotos de Mapillary (kaart_2, 12 abr 2023, CC BY-SA 4.0:
190792306697021, 1931487390522156, 229296703023475, 740629511094706, 786538762642601, 189020853961805, 682867546931532,
772037677727205, 749758056634607, 784846056230976, 901170794274666 y 3453080088342300). Del mercado solo hay foto aérea:
su planta, sus dos naves, el color del techo y los toldos de la calle son de ella; sus fachadas y lo que se vende, supuesto.
El parterre va donde lo deja config/map/suburbio.json: sin ese cambio en el mapa, sus árboles y postes caen en la calzada.

La calle del mercado: estimado (Street View, octubre de 2024; solo mirado).

  uv run pipeline/plans/plan_suburbio.py [public/world]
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
RAISE = json.loads((ROOT / "config/pavement.json").read_text())["raise"]["height"]

manifest = json.loads((WORLD / "manifest.json").read_text())
info = manifest["heightmap"]
delta = np.frombuffer(gzip.decompress((WORLD / "heightmap.bin").read_bytes()), dtype="<u2").reshape(info["height"], info["width"])
grid = np.cumsum(delta, axis=1, dtype=np.uint32).astype(np.uint16) * info["scale"] + info["offset"]


class Frame:
    """Un marco en planta: `s` hacia `turn` (grados, 0 = este, 90 = sur) y `t` a 90° más."""

    def __init__(self, at: tuple[float, float], turn: float) -> None:
        self.at, self.turn = at, turn
        a = math.radians(turn)
        self.c, self.s = math.cos(a), math.sin(a)

    def __call__(self, s: float, t: float) -> list[float]:
        return [round(self.at[0] + self.c * s - self.s * t, 2), round(self.at[1] + self.s * s + self.c * t, 2)]

    def box(self, s0: float, s1: float, t0: float, t1: float) -> list[list[float]]:
        return [self(s0, t0), self(s1, t0), self(s1, t1), self(s0, t1)]


def ground(x: float, z: float) -> float:
    c, r = (x - info["xmin"]) / info["spacing"], (z - info["zmin"]) / info["spacing"]
    i, j = int(c), int(r)
    u, v = c - i, r - j
    g = grid[j : j + 2, i : i + 2].astype(float)
    return float(g[0, 0] * (1 - u) * (1 - v) + g[0, 1] * u * (1 - v) + g[1, 0] * (1 - u) * v + g[1, 1] * u * v)


AVENUE = Frame((-6855.0, 4320.0), -44.2)  # `s` al noreste, `t` al sureste
MARKET = Frame((-6978.8, 4252.3), 47.1)  # `s` al sureste (hacia la calle), `t` al suroeste

# ---------------------------------------------------------------- el mercado
END = (-46.0, 44.5)  # puntas del techo
EAVE, RISE = 4.6, 0.24  # supuesto: alto del alero y pendiente
OVER = 0.35
sheds = []
for name, t0, t1 in (("a", -8.2, 0.8), ("b", 0.8, 7.5)):
    wide = t1 - t0 - 2 * OVER
    side = "left" if name == "a" else "right"
    bay = 4.96
    holes = [
        {"on": side, "at": 0, "wide": 0.34, "y": [0, EAVE], "count": 19, "every": bay, "look": "marketBand"},
        {"on": side, "at": 0, "wide": 3.7, "y": [0.95, 3.0], "count": 9, "every": 2 * bay, "look": "boxDark", "frame": "marketBand"},
        {"on": side, "at": 0, "wide": 3.7, "y": [0.05, 3.0], "count": 8 if name == "a" else 2, "every": 2 * bay if name == "a" else 12 * bay, "look": "greyPost", "frame": "marketBand", "grid": [1, 9]},
        {"on": side, "at": 0, "wide": 87.5, "y": [3.4, 4.25], "look": "boxDark", "grid": [70, 3]},
    ]
    # Las cortinas cerradas van en los vanos que quedan entre los abiertos.
    if name == "b":
        holes[1] |= {"count": 6, "every": 3 * bay}
    ends = [
        {"on": on, "at": 0, "wide": 3.6 if name == "a" else 2.8, "y": [0, 3.3], "look": "boxDark", "frame": "marketBand"}
        for on in ("start", "end")
    ] + [{"on": on, "at": 0, "wide": wide - 1.4, "y": [3.65, 4.5], "look": "boxDark", "frame": "marketBand", "grid": [12 if name == "a" else 9, 3]} for on in ("start", "end")]
    sheds.append({
        "id": f"mercado-{name}",
        "at": MARKET((END[0] + END[1]) / 2, (t0 + t1) / 2),
        "turn": MARKET.turn,
        "size": [round(END[1] - END[0] - 2 * OVER, 2), round(wide, 2)],
        "eave": EAVE,
        "ridge": round(EAVE + RISE * wide / 2, 2),
        "over": OVER,
        "base": {"height": 0.9, "look": "marketBand"},
        "looks": {"wall": "marketWall", "roof": "marketBlue", "edge": "marketBlueEdge", "dark": "boxDark"},
        "holes": holes + ends,
    })

# Los toldos de zinc pegados a la nave del lado de la calle: dónde van, de la foto aérea.
LEAN = [(-43.0, -27.6), (-11.6, 8.0), (16.0, 35.0)]
roofs, blocks = [], []
heaps = ["fruitGreen", "fruitYellow", "fruitRed", "fruitOrange", "fruitGreen", "fruitYellow"]
for k, (s0, s1) in enumerate(LEAN):
    x, z = MARKET((s0 + s1) / 2, -9.5)
    roofs.append({"id": f"mercado-toldo-{k}", "style": "marketLean", "polygon": MARKET.box(s0, s1, -11.0, -8.0), "base": round(ground(x, z) + RAISE, 2), "height": 2.65})
    boxes = []
    n = int((s1 - s0) // 3.1)
    for i in range(n):
        a = -((s1 - s0) / 2) + (i + 0.5) * (s1 - s0) / n
        if (i * 7 + k * 3) % 5 == 4:
            continue  # un puesto cerrado
        boxes.append({"box": [round(a - 1.2, 2), round(a + 1.2, 2), 0, 0.78, -0.75, 0.35], "look": "crateWood"})
        for c in range(4):
            b = a - 0.9 + c * 0.6
            boxes.append({"box": [round(b - 0.27, 2), round(b + 0.27, 2), 0.78, 0.92 + 0.05 * ((i + c) % 3), -0.7, 0.3], "look": heaps[(i * 5 + c * 2 + k) % len(heaps)]})
    blocks.append({"id": f"mercado-puestos-{k}", "at": MARKET((s0 + s1) / 2, -9.4), "turn": MARKET.turn, "boxes": boxes})
# El paraguas rojo de la entrada y la canal entre las dos naves.
x, z = MARKET(46.6, 0.8)
roofs.append({"id": "mercado-paraguas", "style": "redUmbrella", "polygon": MARKET.box(45.4, 47.8, -0.4, 2.0), "base": round(ground(x, z) + RAISE, 2), "height": 2.1})
blocks.append({"id": "mercado-canal", "at": MARKET(-0.75, 0.8), "turn": MARKET.turn, "boxes": [{"box": [-44.9, 44.9, 0, 4.42, -0.3, 0.3], "look": "marketWall"}, {"box": [-45.2, 45.2, 4.42, 4.5, -0.45, 0.45], "look": "darkMetal"}]})

# ---------------------------------------------------------------- la avenida
# El parterre arbolado y sus postes negros; las distancias entre árboles, de la foto aérea.
MEDIAN = -3.8
POSTS = [(-108, MEDIAN), (-85, MEDIAN), (-62, MEDIAN), (-24, MEDIAN), (0, MEDIAN), (26, MEDIAN), (138, -0.8)]
TREES = [(-104, MEDIAN), (-98, MEDIAN), (-92, MEDIAN), (-79, MEDIAN), (-72, MEDIAN), (-66.5, MEDIAN), (-19, MEDIAN), (-13, MEDIAN), (-7, MEDIAN), (6.5, MEDIAN), (13, MEDIAN), (20, MEDIAN), (148, -0.4), (152, -0.4)]
spots = [{"what": "gull", "at": AVENUE(s, t), "turn": round(AVENUE.turn + 90, 1)} for s, t in POSTS]
rails = [
    {"id": "parada-baranda-no", "type": "station-mesh", "line": [AVENUE(62, -3.5), AVENUE(81, -3.5)]},
    {"id": "parada-baranda-se", "type": "station-mesh", "line": [AVENUE(62, -1.1), AVENUE(81, -1.1)]},
]

# ---------------------------------------------------------------- el parque
GATE = (113.2, 117.4)
FENCE = {"no": 10.1, "se": 29.9, "so": 48.3, "ne": 200.0}
rails += [
    {"id": "parque-reja-1", "type": "park-stone", "line": [AVENUE(GATE[0], FENCE["no"]), AVENUE(FENCE["so"] + 1.2, FENCE["no"]), AVENUE(FENCE["so"], FENCE["no"] + 1.2), AVENUE(FENCE["so"], FENCE["se"]), AVENUE(150.6, FENCE["se"] + 1.6)]},
    {"id": "parque-reja-2", "type": "park-stone", "line": [AVENUE(GATE[1], FENCE["no"]), AVENUE(158, FENCE["no"] + 0.4), AVENUE(FENCE["ne"], FENCE["no"] + 1.2)]},
]
tracks = []
STRIP = 3.0


def paint(name: str, look: str, s0: float, s1: float, t0: float, t1: float) -> None:
    """Un piso pintado en tiras, para que siga al relieve."""
    rows, cuts = max(1, round((t1 - t0) / 5)), max(1, math.ceil((s1 - s0) / STRIP))
    for r in range(rows):
        t = t0 + (t1 - t0) * (r + 0.5) / rows
        tracks.append({"id": f"{name}-{r}", "width": round((t1 - t0) / rows + 0.02, 2), "look": look, "line": [AVENUE(s0 + (s1 - s0) * k / cuts, t) for k in range(cuts + 1)]})


COURTS = [(82.2, 111.6), (119.6, 150.0)]
for k, (s0, s1) in enumerate(COURTS):
    paint(f"cancha-{k}", "courtBlue", s0, s1, 11.8, 29.2)
paint("piso-entrada", "plazaRed", 111.7, 119.5, 10.9, 29.4)
paint("piso-este", "plazaRed", 150.1, 157.4, 11.6, 30.6)
paint("piso-esquina", "plazaRed", 49.6, 63.0, 11.4, 23.5)
paint("sendero", "plazaRed", 63.1, 82.0, 19.4, 24.0)

# ---------------------------------------------------------------- la calle del mercado
# Estimado (Street View, octubre de 2024; solo mirado); las plantas, de la foto aérea. `s` al noreste desde la avenida, `t` al
# sureste desde el eje: el bordillo sureste cae en 1.9 y el noroeste en -5.2.
STREET = Frame((-6887.6, 4236.4), -45.0)


def street_line(*points: tuple[float, float]) -> list[list[float]]:
    return [STREET(s, t) for s, t in points]


def street_base(s: float, t: float) -> float:
    return round(ground(*STREET(s, t)) + RAISE, 2)


def street_blocks(name: str, s: float, t: float, boxes: list[tuple]) -> None:
    """Cajas (de s0 a s1, de y0 a y1 sobre la vereda, de t0 a t1, material) alrededor de un punto de la calle."""
    blocks.append({"id": name, "at": STREET(s, t), "turn": STREET.turn, "boxes": [
        {"box": [round(v, 3) for v in (s0 - s, s1 - s, y0 + RAISE if y0 else 0, y1 + RAISE, t0 - t, t1 - t)], "look": look} for s0, s1, y0, y1, t0, t1, look in boxes
    ]})


rails += [
    # Vereda sureste: la cerca de la casa baja, que dobla la esquina, y el portón del solar de al lado.
    {"id": "calle-cerca-beige", "type": "garden-wall-white-bars", "line": street_line((-67.4, 12.6), (-67.4, 3.0), (-52.3, 3.0))},
    {"id": "calle-porton", "type": "white-gate", "line": street_line((-51.9, 3.0), (-49.1, 3.0))},
    {"id": "calle-cerca-corta", "type": "garden-wall-white-bars", "line": street_line((-48.8, 3.0), (-48.8, 4.1))},
    # Vereda noroeste: el jardín, el cerramiento de barrotes y el muro coral con su reja.
    {"id": "calle-jardin", "type": "garden-fence-dark", "line": street_line((-36.3, -9.2), (-36.3, -7.9), (-27.7, -7.9))},
    {"id": "calle-barrotes", "type": "porch-cage", "line": street_line((-27.5, -7.6), (-27.5, -6.6), (-22.8, -6.6), (-22.8, -7.4))},
    {"id": "calle-muro-coral", "type": "yard-wall-bars", "line": street_line((-4.6, -7.9), (1.5, -7.9))},
]
fences = [{"style": "porchMesh", "line": street_line((-22.6, -9.0), (-22.6, -6.2), (-17.1, -6.2), (-17.1, -9.0))}]
roofs += [
    # Suben hacia la casa y hacia la calle: el lado largo va primero, y el techo sube a su derecha.
    {"id": "calle-cubierta-oxidada", "style": "rustLean", "polygon": street_line((-16.9, -5.95), (-22.8, -5.95), (-22.8, -9.15), (-16.9, -9.15)), "base": street_base(-20, -7), "height": 1.86},
    {"id": "calle-cubierta-alta", "style": "streetLean", "polygon": street_line((-16.8, -9.7), (-10.4, -9.7), (-10.4, -6.6), (-16.8, -6.6)), "base": street_base(-14, -8), "height": 5.62},
]
street_blocks("calle-porton-plancha", -50.5, 3.0, [(-51.9, -49.1, 0.08, 0.56, 2.97, 3.03, "oxideRed")] + [(-52.0, -48.7, 0, 2.2, 6.4, 6.46, "whiteSheet")])
street_blocks("calle-barrotes-losa", -25.1, -7.1, [(-27.7, -22.7, 2.42, 2.54, -7.7, -6.3, "darkMetal")])
street_blocks("calle-muro-alto", -6.8, -7.9, [
    (-8.0, -4.7, 0, 2.05, -7.98, -7.82, "coralWall"), (-9.2, -9.0, 0, 2.1, -8.0, -7.8, "coralWall"), (-9.0, -8.0, 0, 2.0, -7.93, -7.87, "greyPost"), (-9.0, -8.0, 2.0, 2.1, -8.0, -7.8, "coralWall"),
])
# Las franjas del poste de cemento, una funda de ocho caras. Va donde el juego pone ese poste.
POLE, FLAT = 0.175, 0.0725
for half in (0, 45):
    blocks.append({"id": f"calle-poste-{half}", "at": STREET(-43.11, -5.59), "turn": STREET.turn + half, "boxes": [
        {"box": [-w, w, round(y0 + RAISE, 2) if y0 else 0, round(y1 + RAISE, 2), -d, d], "look": look}
        for w, d in ((POLE, FLAT), (FLAT, POLE)) for y0, y1, look in ((0, 0.65, "curbGreen"), (0.65, 1.65, "curbRed"), (1.65, 2.15, "whiteSheet"))
    ]})
# La escalera: huellas sueltas entre dos zancas rectas y un pasamanos corrido a cada lado. Lo inclinado va en trocitos que se pisan.
STEPS, RUN, STEP_UP = 11, 0.27, 0.24


def sloped(t: float, drop: tuple[float, float], width: float) -> list[tuple]:
    """Una pieza que sube con la escalera: de `drop[0]` a `drop[1]` m sobre la línea de las huellas."""
    n = STEPS * 4
    return [(round(-15.6 + RUN * STEPS * k / n, 3), round(-15.6 + RUN * STEPS * (k + 1) / n + 0.02, 3), max(0.02, STEP_UP * STEPS * k / n + drop[0]), STEP_UP * STEPS * (k + 1) / n + drop[1], t, t + width, "black") for k in range(n)]


street_blocks("calle-escalera", -14.0, -7.6, [
    (-15.6 + RUN * k, -15.3 + RUN * k, STEP_UP * (k + 1) - 0.05, STEP_UP * (k + 1), -8.1, -7.25, "black") for k in range(STEPS)
] + [box for t in (-8.15, -7.25) for box in sloped(t, (-0.06, 0.06), 0.05)] + [box for t in (-8.14, -7.24) for box in sloped(t, (0.88, 0.9), 0.035)] + [
    (-15.5 + RUN * k, -15.47 + RUN * k, STEP_UP * (k + 0.5), STEP_UP * (k + 0.5) + 0.88, t, t + 0.03, "black") for k in range(0, STEPS, 2) for t in (-8.14, -7.24)
] + [(-12.65, -11.3, 2.58, 2.68, -8.4, -7.2, "black"), (-12.65, -11.3, 3.55, 3.6, -7.24, -7.2, "black"), *((s, s + 0.03, 2.68, 3.55, -7.24, -7.2, "black") for s in (-12.6, -12.2, -11.75, -11.33))])
street_blocks("calle-carreta", -17.4, 3.4, [
    (-18.5, -16.3, 0.62, 0.7, 2.9, 3.8, "greyPost"), (-18.6, -16.2, 0.95, 1.03, 2.72, 2.95, "flagBlue"), (-18.6, -17.6, 0.7, 0.95, 3.1, 3.7, "boxDark"),
    *((s, s + 0.04, 0.3, 2.0, t, t + 0.04, "darkMetal") for s in (-18.5, -16.34) for t in (2.92, 3.76)),
    (-18.8, -16.0, 2.0, 2.05, 2.6, 4.0, "slatGrey"), (-18.8, -18.77, 1.55, 2.0, 2.7, 3.9, "redCanvas"), (-17.0, -16.0, 1.6, 2.0, 2.6, 2.63, "redCanvas"),
    *((s, s + 0.56, 0.04, 0.6, t, t + 0.05, "boxDark") for s in (-18.0, -17.2) for t in (2.88, 3.78)),
])

# Lo que queda de la pintura roja y verde del bordillo: dónde empieza cada resto, su largo y su color.
EDGE = Frame((-6887.6, 4236.4), -43.13)  # sigue a la calle, que se abre un poco hacia la avenida
for side, t, face, marks in (
    ("se", 2.7, -1, [(-1.4, 0.7, "r"), (-2.5, 0.8, "r"), (-3.4, 0.7, "g"), (-4.4, 0.9, "g"), (-5.6, 0.9, "r"), (-6.7, 0.9, "g"), (-8.1, 1.1, "g"), (-9.4, 0.7, "r"), (-10.9, 0.9, "g")]),
    ("no", -3.85, 1, [(-1.9, 1.3, "r"), (-4.3, 1.6, "r"), (-6.4, 1.0, "g"), (-8.8, 1.7, "r"), (-15.9, 0.8, "r"), (-17.2, 0.6, "r"), (-23.5, 0.9, "g"), (-27.1, 1.0, "r"), (-41.0, 0.9, "r"), (-42.6, 1.4, "g")]),
):
    for k, (s, long, tint) in enumerate(marks):
        lo, hi = sorted((t + face * 0.006, t - face * 0.16))
        blocks.append({"id": f"calle-bordillo-{side}-{k}", "at": EDGE(s, t), "turn": EDGE.turn, "boxes": [
            {"box": [round(-long / 2, 2), round(long / 2, 2), 0, round(RAISE + 0.012, 3), round(lo - t, 3), round(hi - t, 3)], "look": "curbRed" if tint == "r" else "curbGreen"}
        ]})

# En las fotos, la acera noroeste entre los dos cruces no tiene postes ni cables: los de la avenida van por la otra.
BARE = AVENUE.box(-36.0, 37.0, -17.0, -10.5)
zone = {
    "heading": round(math.radians(AVENUE.turn), 4),
    "inland": True,
    "levels": [],
    "bridges": [],
    "rails": [],
    # El mercado de los datos es una caja de dos pisos, y en el parque dos pisos pasaban por casas.
    "clear": [MARKET.box(END[0] - 0.4, END[1] + 0.4, -8.4, 8.0), AVENUE.box(48.0, 81.0, 11.0, 30.0), AVENUE.box(152.0, 200.0, 11.0, 32.0)],
    "wireless": [MARKET.box(END[0] - 1, END[1] + 1, -11.4, 8.4), BARE],
    # Los postes de los datos que caen en la calzada: los del parterre son los de aquí.
    "lampless": [AVENUE.box(-119.0, 158.0, -7.6, 7.6), BARE],
    "poleless": [BARE],
}
structures = {
    "note": "Lo escribe pipeline/plans/plan_suburbio.py: ahí está de dónde sale cada medida y qué es supuesto (las fachadas del mercado y lo que se vende).",
    "bridges": {},
    "rails": rails,
    "openings": [],
    "roofs": roofs,
    "runs": [],
    "spots": spots,
    "sheds": sheds,
    "blocks": blocks,
    "tracks": tracks,
    "fences": fences,
}


def tree(s: float, t: float, wide: float, tall: float, k: int, frame: Frame = AVENUE) -> list[float]:
    """Una planta: x, z, giro, ancho y alto (dm)."""
    return [*frame(s, t), (k * 137) % 360, round(wide * 10), round(tall * 10)]


plants = {
    "note": "Lo escribe pipeline/plans/plan_suburbio.py. De la foto aérea y las de la calle: la araucaria, los del parterre y los grandes del parque; su especie, supuesta, menos la araucaria.",
    "plants": {
        "araucaria": [tree(-31.6, -21.0, 4.4, 15.0, 1)],
        "almendro_joven": [tree(s, t, 3.6 + 1.4 * ((k * 5) % 4) / 3, 4.2 + 0.8 * ((k * 3) % 4) / 3, k) for k, (s, t) in enumerate(TREES)],
        "ficus": [tree(69.5, 15.2, 13.0, 9.5, 3), tree(78.0, 14.6, 10.5, 8.6, 7), tree(157.5, 12.6, 9.0, 7.6, 2), tree(170.0, 18.0, 7.6, 6.6, 9), tree(184.5, 16.4, 8.6, 7.4, 5)],
        # El jardín y las matas del portón de la calle del mercado; su especie, supuesta.
        "matorral": [tree(s, t, w, h, k, STREET) for k, (s, t, w, h) in enumerate([(-35.0, -8.9, 1.5, 1.7), (-33.2, -9.3, 1.9, 2.2), (-31.2, -8.8, 1.6, 1.9), (-29.4, -9.2, 1.7, 2.1), (-51.2, 4.4, 1.3, 1.5), (-50.0, 4.9, 1.4, 1.7)])],
        "hoja_ancha": [tree(s, t, w, h, k + 2, STREET) for k, (s, t, w, h) in enumerate([(-34.2, -8.6, 1.1, 1.0), (-30.2, -8.5, 1.1, 1.1), (-18.0, -6.8, 0.8, 1.0)])],
        "almendro": [tree(53.5, 27.4, 5.4, 6.2, 4), tree(66.0, 27.8, 6.0, 6.6, 11)],
    },
}

verge = {
    "source": "Bordillo amarillo del parterre: fotos de Mapillary, kaart_2, 2023-04-12, CC BY-SA 4.0 (786538762642601, 189020853961805, 740629511094706). Lo escribe pipeline/plans/plan_suburbio.py.",
    "paint": [
        {"photos": photos, "ring": [round(v, 1) for p in AVENUE.box(*box) for v in p]}
        for photos, box in (("786538762642601, 189020853961805", (-119.0, 39.0, -6.0, -1.6)), ("740629511094706, 901170794274666", (44.0, 158.0, -6.0, 2.9)))
    ],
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


write("config/grounds/zones/suburbio.json", zone)
write("config/grounds/structures/suburbio.json", structures)
write("config/grounds/plants/suburbio.json", plants)
write("config/avenues/suburbio-verge.json", verge)
