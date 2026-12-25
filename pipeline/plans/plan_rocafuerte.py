#!/usr/bin/env python3
"""Plaza Rocafuerte, frente a San Francisco: config/sites/plaza-rocafuerte.json y config/grounds/plants/plaza-rocafuerte.json.

    python3 pipeline/plans/plan_rocafuerte.py

El piso, los bolardos y la taza de la pileta son de la iglesia (config/monuments.json → iglesiaSanFrancisco). Aquí van los
maceteros con sus árboles, las bancas, los faroles LED, la cerámica de la pileta y el monumento. Se dibuja en el marco
de la iglesia (x hacia adentro de la nave, z a la derecha de quien entra) y sale en metros del mundo.
"""
import json
import math
import random
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ORIGIN = (-1029.14, 1885.76)
X = (-0.9526349, -0.3041162)
Z = (0.3041162, -0.9526349)
HEADING = math.degrees(math.atan2(X[1], X[0]))
seed = random.Random("plaza rocafuerte")
world = lambda x, z: [round(ORIGIN[0] + x * X[0] + z * Z[0], 2), round(ORIGIN[1] + x * X[1] + z * Z[1], 2)]

FOUNTAIN = (-27.5, 8.8)
# Una veintena de maceteros (KCH/El Universo, 2025-12-23), sin tapar la fachada desde la pileta.
POTS = [(x, z) for z in (-10, -17.5, -25, -32.5, -40) for x in (-9, -19, -29)] + [(-8.5, 13.5), (-8.5, 21), (-17, 21), (-33.5, -2.5), (-9, -46.5)]
BENCHES = [(x, z, 90) for z in (-13.75, -21.25, -28.75, -36.25) for x in (-9, -19, -29)] + [(-12.7, 21, 0), (-8.5, 17.2, 90), (-16.6, 5, 90), (-16.6, 12.5, 90)]
LAMPS = [(-14, -13.7), (-24, -13.7), (-14, -28.7), (-24, -28.7), (-14, -43), (-24, -43), (-13, 15.5), (-35.5, 17)]
HEDGE = (-36.6, -44, -8)

pot = [
    {"is": "box", "at": [0, 0.15, 0], "size": [1.62, 0.08, 1.62], "look": "luz", "open": True},
    {"is": "box", "at": [0, 0.21, 0], "size": [1.8, 0.46, 1.8], "look": "concreto"},
    {"is": "box", "at": [0, 0.67, 0], "size": [1.56, 0.015, 1.56], "look": "tierra", "open": True},
]
bench = [
    {"is": "box", "at": [0, 0.55, 0], "size": [2.3, 0.06, 0.68], "look": "metal", "open": True},
    {"is": "box", "at": [0, 0.52, 0], "size": [2.1, 0.02, 0.1], "look": "luz", "near": True, "open": True},
    *[{"is": "box", "at": [s * 0.85, 0.12, 0], "size": [0.07, 0.43, 0.56], "look": "metalOscuro", "open": True} for s in (-1, 1)],
]
lamp = [
    {"is": "turned", "at": [0, 0.13, 0], "profile": [[0.13, 0], [0.13, 0.05], [0.065, 0.09], [0.05, 4.3]], "sides": 10, "look": "metalOscuro", "solid": True},
    {"is": "box", "at": [0.28, 4.4, 0], "size": [0.8, 0.07, 0.24], "look": "metalOscuro", "open": True},
    {"is": "box", "at": [0.36, 4.385, 0], "size": [0.56, 0.015, 0.18], "look": "luz", "open": True},
]
B = lambda y, h, w, look, **k: {"is": "box", "at": [0, round(y, 3), 0], "size": [w, h, w], "look": look, **k}
slope = lambda y0, y1, w0, w1, look: {"is": "turned", "at": [0, y0, 0], "profile": [[round(w0 / math.sqrt(2), 3), 0], [round(w1 / math.sqrt(2), 3), round(y1 - y0, 3)]], "sides": 4, "flat": True, "turn": 45, "look": look, "open": True}
# Toro corrido alrededor del pedestal, a cuatro lados.
torus = lambda y, w, r, look: {"is": "bar", "path": [[-w / 2 - r * 0.7, y, w / 2], [w / 2 + r * 0.7, y, w / 2]], "r": r, "sides": 10, "look": look, "open": True, "repeat": {"count": 4, "around": [0, 0], "turn": 90}}
crowd = [(-0.42, 0.62), (-0.24, 0.7), (-0.06, 0.52), (0.1, 0.46), (0.25, 0.66), (0.41, 0.58)]
monument = [
    B(0.1, 0.55, 4.1, "negro"), slope(0.65, 0.82, 4.1, 3.5, "negro"), slope(0.82, 1.02, 3.3, 3.05, "granito"),
    torus(1.12, 2.86, 0.13, "granitoClaro"), slope(1.02, 1.3, 2.95, 2.6, "granito"), slope(1.3, 1.46, 2.72, 2.4, "granito"),
    torus(1.56, 2.2, 0.12, "granitoClaro"), B(1.46, 0.24, 2.2, "granito"), B(1.7, 1.75, 1.96, "granito"),
    B(3.45, 0.1, 2.0, "piedra"),
    *[{"is": "box", "at": [round(-0.98 + 0.14 * k, 3) if side % 2 == 0 else (1.04 if side == 1 else -1.04), 3.38, (1.04 if side == 0 else -1.04) if side % 2 == 0 else round(-0.98 + 0.14 * k, 3)], "size": [0.08, 0.1, 0.08], "look": "piedra", "near": True, "open": True} for side in range(4) for k in range(15)],
    slope(3.55, 3.7, 2.05, 2.5, "piedra"), B(3.7, 0.17, 2.6, "piedra"), slope(3.87, 4.02, 2.5, 1.75, "piedra"), B(4.02, 0.16, 1.66, "piedra"), B(4.18, 0.1, 1.25, "bronce"),
    *[{"is": "letters", "text": t, "font": "serif", "height": 0.135, "depth": 0.012, "at": [0.984, y, 0], "turn": -90, "flush": True, "spacing": 0.26, "face": "letra", "side": "letra", "near": True, "open": True} for t, y in (("A", 3.0), ("VICENTE", 2.67), ("ROCAFUERTE", 2.34))],
    {"is": "box", "at": [0, 2.02, 1.0], "size": [1.18, 1.2, 0.07], "look": "bronce", "open": True},
    {"is": "box", "at": [0, 1.98, 1.03], "size": [1.26, 0.07, 0.13], "look": "bronce", "open": True},
    *[{"is": "turned", "at": [x, 2.06, 1.045], "profile": [[0.1, 0], [0.08, round(h * 0.5, 2)], [0.095, round(h * 0.78, 2)], [0.05, round(h * 0.86, 2)], [0.062, round(h * 0.94, 2)], [0.01, h]], "sides": 7, "look": "bronce", "near": True, "open": True} for x, h in ((x, round(h + 0.32, 2)) for x, h in crowd)],
    {"is": "figure", "file": "rocafuerte", "at": [0, 4.28, 0], "turn": 0, "scale": 1.6, "look": "bronce", "open": True},
]
ceramic = [
    {"is": "turned", "at": [0, 0.15, 0], "profile": [[7.63, 0], [7.63, 0.5]], "sides": 56, "look": "ceramica", "open": True},
    {"is": "turned", "at": [0, 0.15, 0], "profile": [[7.67, 0.48], [7.67, 0.57], [7.1, 0.57], [7.1, 0.42]], "sides": 56, "look": "ceramicaClara", "open": True},
]
place = lambda name, x, z, turn, parts, **k: {"id": name, "at": world(x, z), "turn": round(HEADING + turn, 2), "base": "ground", "parts": parts, **k}
use = lambda module: [{"is": "use", "module": module, "at": [0, 0, 0]}]
hx, h0, h1 = HEDGE
strips = 6
span = (h1 - h0) / strips
trough = [{"is": "box", "at": [0, 0.13, 0], "size": [span - 0.5, 0.47, 0.95], "look": "concreto"}, {"is": "box", "at": [0, 0.6, 0], "size": [span - 0.7, 0.015, 0.75], "look": "tierra", "open": True}]
buildings = [
    place("monumento", *FOUNTAIN, 180 - 35, monument, candidate="La foto es de 2013: no hay una libre después de la obra de 2025.", flood=1, solids=[]),
    place("pileta", *FOUNTAIN, 0, ceramic, candidate="La cerámica es nueva (2025); su dibujo y su color no constan."),
    *[place(f"macetero-{k + 1}", x, z, 0, use("macetero")) for k, (x, z) in enumerate(POTS)],
    *[place(f"banca-{k + 1}", x, z, turn, use("banca"), solids=[{"box": [0, 0, 1.15, 0.34, 0], "y": [0, 0.61], "floor": True}]) for k, (x, z, turn) in enumerate(BENCHES)],
    *[place(f"farol-{k + 1}", x, z, 90 if z < 0 else 180, use("farol")) for k, (x, z) in enumerate(LAMPS)],
    *[place(f"seto-{k + 1}", hx, h0 + (k + 0.5) * span, 90, use("jardinera")) for k in range(strips)],
]
glow = {"color": "#fff0d2", "intensity": 1.6}
site = {
    "name": "Plaza Rocafuerte: maceteros, bancas, faroles, pileta y monumento a Vicente Rocafuerte",
    "sources": [
        "Obra de 2025 (maceteros con árboles, bancas metálicas planas, luz LED, pileta con cerámica nueva): KCH FM, 2025-12-23, que cita a El Universo; Expreso, 2025-05-13.",
        "Pedestal y estatua: foto de Freddy eduardo (Commons, CC BY-SA 3.0, 2013).",
        "Contorno: OpenStreetMap, vía 35038265.",
    ],
    "origin": world(*FOUNTAIN), "near": 60, "wall": 0.3,
    "finishes": {"metal": {"roughness": 0.4, "metalness": 0.6}, "bronce": {"roughness": 0.45, "metalness": 0.5}, "pulido": {"roughness": 0.35, "metalness": 0}},
    "looks": {
        "concreto": {"color": "#8b8a86", "pattern": "stucco"}, "tierra": {"color": "#3a2e24", "pattern": "soil"}, "metal": {"color": "#8d9193", "finish": "metal"},
        "metalOscuro": {"color": "#3a3d3f", "finish": "metal"}, "luz": {"color": "#d9d2c2", "glow": glow},
        "negro": {"color": "#2b2a2a", "finish": "pulido"}, "granito": {"color": "#7a463a", "finish": "pulido"}, "granitoClaro": {"color": "#8b6a62", "finish": "pulido"},
        "piedra": {"color": "#544d49"}, "bronce": {"color": "#39403e", "finish": "bronce"}, "letra": {"color": "#1e2020"},
        "ceramica": {"color": "#2f6f98", "pattern": "tiles", "finish": "pulido"}, "ceramicaClara": {"color": "#dfe4e2", "finish": "pulido"},
    },
    "modules": {"macetero": pot, "banca": bench, "farol": lamp, "jardinera": trough},
    "buildings": buildings,
    "lights": [{"x": world(x, z)[0], "z": world(x, z)[1], "lift": 0.15, "h": 4.3, "out": 0, "power": 0.8, "led": True} for x, z in LAMPS],
}
rows = lambda items: "[\n" + ",\n".join("    " + json.dumps(i, ensure_ascii=False) for i in items) + "\n  ]"
table = lambda d: "{\n" + ",\n".join(f'    "{k}": {json.dumps(v, ensure_ascii=False)}' for k, v in d.items()) + "\n  }"
many = {"sources": rows, "buildings": rows, "lights": rows, "looks": table, "modules": table}
(ROOT / "config/sites/plaza-rocafuerte.json").write_text("{\n" + ",\n".join(f'  "{k}": {many.get(k, lambda v: json.dumps(v, ensure_ascii=False))(v)}' for k, v in site.items()) + "\n}\n")

# Cada planta: x, z, giro, ancho y alto (dm) y a cuánto del suelo va (cm).
plants: dict[str, list] = {"neem": [], "mani": [], "duranta": []}
for x, z in POTS:
    a, b = world(x, z)
    plants["neem"].append([a, b, seed.randrange(360), round(seed.uniform(55, 72)), round(seed.uniform(66, 88)), 74])
    plants["mani"].append([a, b, seed.randrange(360), 13, 0, 64])
for k in range(strips):
    n = int((span - 0.8) / 1.0)
    for i in range(n):
        a, b = world(hx, h0 + k * span + span / 2 + (i - (n - 1) / 2) * 1.0)
        plants["duranta"].append([a, b, seed.randrange(360), round(seed.uniform(11, 13)), 0, 58])
(ROOT / "config/grounds/plants/plaza-rocafuerte.json").write_text('{\n  "plants": {\n' + ",\n".join(f'    "{k}": {json.dumps(v)}' for k, v in plants.items()) + "\n  }\n}\n")
print(len(POTS), "maceteros |", len(BENCHES), "bancas |", len(LAMPS), "faroles |", sum(map(len, plants.values())), "plantas")
