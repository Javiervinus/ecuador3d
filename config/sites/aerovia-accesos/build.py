#!/usr/bin/env python3
"""Accesos y pasarelas de lamas de la estación Parque Centenario de la Aerovía (tipo `pavilion`).

  python3 config/sites/aerovia-accesos/build.py      (sin dependencias; escribe config/sites/aerovia-accesos.json)

La estación va sobre la avenida y se entra por los dos lados: un acceso con su escalera, y del rellano una pasarela con lamas
oscuras de piso a techo que cruza la vereda. Medidas: tres panorámicas de Mapillary a la vez (posición y giro de cada cámara por
mínimos cuadrados, con las esquinas y el borde de abajo de la estación como escala), ±5 %; las huellas del lado oeste son las de
los datos (24_28#187 y #188) y calzan con la foto. El del este va 2,5 m más al norte que en la foto: ahí la calzada de los datos
le pasaría por encima. Cada acceso se arma igual, en su propio marco: x se aleja de la avenida desde la cara de la torre, z va
hacia el sur y las alturas salen de la calzada.
"""
import json
import math
import pathlib
import random
import re

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT = ROOT / 'config/sites/aerovia-accesos.json'
STATION, TURN = (-1842.9, 1561.2), -73.4  # el marco de la estación: x al norte por la avenida, z al este
RAD = math.radians(TURN)
world = lambda x, z: [round(STATION[0] + x * math.cos(RAD) - z * math.sin(RAD), 2), round(STATION[1] + x * math.sin(RAD) + z * math.cos(RAD), 2)]

# Alturas sobre la calzada (m): piso de la pasarela, borde de abajo de las lamas y de la cinta blanca, su borde de arriba, techo.
WALK, DECK, UNDER, BAND, EAVE, ROOF = 0.16, 8.9, 8.3, 10.6, 14.6, 15.2
SLOPE, LOW = 0.533, 5.0  # lo que baja la escalera por metro; el techo de la entrada
RUN = {'este': (12.2, 31.2, 37.2), 'oeste': (5.6, 25.0, 32.0)}  # el rellano, hasta dónde baja el techo y la entrada (m desde la cara de la torre)
FLAT, LAST, END = RUN['oeste']
LAMA = {'every': 0.5, 'size': (0.27, 0.07), 'y': (8.28, 13.8), 'jitter': 0.16}

LOOKS = {
    'lama': {'color': '#3b3633'},
    'acero': {'color': '#6d6a67'},
    'viga': {'color': '#3a3836'},
    'lamina': {'color': '#4a4947', 'pattern': 'corrugated'},
    'blanco': {'color': '#dfe1e0', 'pattern': 'stucco'},
    'gris': {'color': '#5c5a57', 'pattern': 'corrugated', 'scale': [0.5, 0.5]},
    'perforado': {'color': '#a9a8a3', 'pattern': 'tiles', 'scale': [0.6, 0.6]},
    'vidrio': {'color': '#4d6468', 'finish': 'vidrio', 'glow': {'color': '#ffe9c4', 'intensity': 0.22}},
    'vidrioTorre': {'color': '#7f9c9a', 'finish': 'vidrio', 'glow': {'color': '#e8f4ff', 'intensity': 0.2}},
    'marco': {'color': '#c9cdcc'},
    'teja': {'color': '#8c5943'},
    'hueco': {'color': '#2a211d'},
    'concreto': {'color': '#8f8c86', 'pattern': 'stucco'},
    'piso': {'color': '#8d8a83', 'pattern': 'slabs', 'scale': [0.4, 0.4]},
    'grada': {'color': '#9b9893', 'pattern': 'stucco'},
    'interior': {'color': '#b9b7b1', 'pattern': 'stucco'},
    'letrero': {'color': '#ffffff', 'pattern': 'sign'},
    'beige': {'color': '#cdb7a5', 'pattern': 'stucco'},
    'beigeBajo': {'color': '#c0a282', 'pattern': 'stucco'},
    'techo': {'color': '#a9a8a2', 'pattern': 'stucco'},
    'negro': {'color': '#262b2e', 'finish': 'vidrio', 'glow': {'color': '#ffe2b0', 'intensity': 0.06}},
    'marcoNegro': {'color': '#17191a'},
    'rosado': {'color': '#b9735f', 'pattern': 'stucco'},
    'piedra': {'color': '#7a6a59', 'pattern': 'rubble'},
    'naranja': {'color': '#d08a4a', 'pattern': 'stucco'},
    'ocre': {'color': '#a87f3a', 'pattern': 'stucco'},
    'tierra': {'color': '#4a3a2c'},
}

box = lambda at, size, look, **k: {'is': 'box', 'at': at, 'size': size, 'look': look, **k}
bar = lambda path, look, **k: {'is': 'bar', 'path': path, 'look': look, **k}
rect = lambda *r: [{'rect': list(r)}]
band = lambda x: BAND if x <= FLAT else max(WALK, BAND - (x - FLAT) * SLOPE)  # borde de arriba de la cinta
under = lambda x: UNDER if x <= FLAT - 0.4 else max(WALK, UNDER - (x - FLAT + 0.4) * SLOPE)
eave = lambda x: EAVE if x <= FLAT + 0.4 else EAVE + (LOW - EAVE) * min(1, (x - FLAT - 0.4) / (LAST - FLAT - 0.4))


def sheet(z, side, outline, look, thickness=0.12, **k):
    """Una chapa a lo largo de x en `z`, que mira hacia afuera (`side` 1 = sur, −1 = norte)."""
    return {'is': 'plate', 'at': [0, 0, z], 'turn': 0 if side > 0 else 180, 'outline': [[u * side, y] for u, y in outline], 'thickness': thickness, 'face': look, 'edge': look, **k}


def strip(a, b, low, high):
    """El pedazo entre dos alturas que cambian con x, de `a` a `b`."""
    xs = [a, *(x for x in (FLAT - 0.4, FLAT, FLAT + 0.4, LAST, FLAT + (BAND - WALK) / SLOPE) if a + 0.02 < x < b - 0.02), b]
    return [[x, round(low(x), 3)] for x in sorted(xs)] + [[x, round(high(x), 3)] for x in sorted(xs, reverse=True)]


def access(width, reach, tower, seed):
    """Un acceso con su pasarela: `reach` m hasta la estación, y si tiene la torre de vidrio del ascensor en su esquina."""
    global FLAT, LAST, END
    FLAT, LAST, END = RUN[seed]
    foot, slant = FLAT + (DECK - WALK) / SLOPE, FLAT + 0.4  # donde nace la escalera, y donde empieza a bajar el techo
    W, L, rnd, parts = width, reach, random.Random(seed), []
    add = parts.append
    # ---- la pasarela: piso, vigas en celosía, baranda, techo y lamas
    add({'is': 'slab', 'ring': rect(-L, 0, 0, W), 'y': [DECK - 0.2, DECK], 'top': 'piso', 'side': 'viga', 'bottom': 'lamina'})
    add({'is': 'slab', 'ring': rect(-L, -0.02, 0, W + 0.02), 'y': [13.1, 13.25], 'top': 'blanco', 'side': 'marco', 'bottom': 'interior', 'floor': False})
    bays = round(L / 2)
    for z in (0.12, W - 0.12):
        add(box([-L / 2, UNDER + 0.1, z], [L, 0.32, 0.14], 'viga', open=True))
        add(box([-L / 2, 12.85, z], [L, 0.26, 0.12], 'viga', open=True))
        add(bar([[-L, DECK + 1.1, z], [0, DECK + 1.1, z]], 'marco', r=0.03, near=True))
        for k in range(bays):
            a, b = -L + L * k / bays, -L + L * (k + 1) / bays
            add(bar([[a, 12.85, z], [b, DECK, z]] if k % 2 else [[a, DECK, z], [b, 12.85, z]], 'acero', flat=[0.1, 0.1]))
    for k in range(bays + 1):
        x = -L + 0.1 + (L - 0.2) * k / bays
        add(box([x, UNDER + 0.1, W / 2], [0.12, 0.26, W], 'viga', open=True))
        if k < bays:
            pair = [[x, UNDER + 0.2, 0.2], [x + (L - 0.2) / bays, UNDER + 0.2, W - 0.2]]
            add(bar(pair if k % 2 else [[pair[0][0], pair[0][1], W - 0.2], [pair[1][0], pair[1][1], 0.2]], 'acero', flat=[0.08, 0.08], near=True))
    n = int(L / LAMA['every'])
    for z in (-0.04, W + 0.04):
        for k in range(n):
            low, high = (y + rnd.uniform(-1, 1) * LAMA['jitter'] for y in LAMA['y'])
            add(box([round(-L + (k + 0.5) * L / n, 3), round(low, 3), z], [LAMA['size'][0], round(high - low, 3), LAMA['size'][1]], 'lama', open=True))
    # La puerta hacia la estación.
    add(box([-L + 0.03, DECK, W / 2], [0.06, 2.6, W - 0.5], 'vidrio'))
    add(box([-L + 0.05, DECK + 2.6, W / 2], [0.1, 0.16, W - 0.3], 'marco', open=True))
    # ---- el piso de abajo, el rellano y la escalera
    add({'is': 'slab', 'ring': rect(0, 0, END + 0.6, W), 'y': [-0.4, WALK], 'top': 'piso', 'side': 'concreto', 'bottom': 'concreto'})
    add({'is': 'slab', 'ring': rect(0, 0, FLAT, W), 'y': [UNDER + 0.1, DECK], 'top': 'piso', 'side': 'viga', 'bottom': 'interior'})
    add({'is': 'stairs', 'from': [round(foot, 3), WALK, W / 2], 'to': [FLAT, DECK, W / 2], 'width': round(W - 0.3, 2), 'steps': 50, 'tread': {'look': 'grada', 'thickness': 0.05, 'nosing': 0.02}, 'solid': 'interior'})
    for z in (0.32, W - 0.32):
        add(bar([[foot, WALK + 0.95, z], [FLAT, DECK + 0.95, z], [0.4, DECK + 0.95, z]], 'marco', r=0.025, near=True))
    # ---- los dos costados: cinta blanca, paños grises con sus ventanas, y las lamas de color teja por debajo
    start = 2.6 if tower else 0
    for side, z in ((1, W), (-1, 0.0)):
        o = lambda d: z + side * d
        add(sheet(o(0.16), side, strip(0, FLAT + (BAND - WALK) / SLOPE - 0.4, under, band), 'blanco', 0.3))
        add(sheet(o(0.0), side, strip(0, END - 1.6, band, eave), 'vidrio', 0.06))
        x = 0.9
        while x < END - 2:  # entre paño y paño, una ventana de piso a techo
            b = min(x + 1.35, END - 1.6)
            add(sheet(o(0.09), side, strip(round(x, 3), round(b, 3), band, eave), 'gris', 0.1))
            c = round(b + 0.52, 3)
            if b < END - 2.5:
                mid = (band(c) + eave(c)) / 2
                for y in ((band(c) * 2 + eave(c)) / 3 if eave(c) - band(c) > 3.4 else mid, eave(c) - 0.55):
                    add(box([c, round(y, 3), o(0.03)], [1.04, 0.05, 0.05], 'marco', open=True, near=True))
            x = b + 1.05
        # Por debajo de la cinta, todo oscuro; delante, las lamas acostadas entre sus parantes.
        add(sheet(o(-0.02), side, strip(0, FLAT + 14.8, lambda x: WALK, under), 'hueco', 0.1))
        top = 4.2
        length = FLAT - 0.4 if tower else 10.6 if side > 0 else 7.4
        y = top
        while y < UNDER - 0.05:
            to = min(length, FLAT - 0.4 + (UNDER - y - 0.12) / SLOPE)
            add(box([round((start * (side > 0) + to) / 2, 3), round(y, 3), o(0.07)], [round(to - start * (side > 0), 3), 0.1, 0.12], 'teja', open=True))
            y += 0.19
        for x in (v for v in (0.05, 1.75, 3.5, 5.25, 7.0, 8.75, 10.5, 11.75) if start * (side > 0) - 0.01 <= v <= length):
            add(box([x, top, o(0.08)], [0.07, round(under(x) - top, 3), 0.16], 'teja', open=True))
        if tower:
            continue
        for x in (0.17, 5.2, 10.4):
            add(box([x, WALK, o(0.08)], [0.34, top - WALK, 0.3], 'blanco', open=True))
        add(box([5.2, WALK, o(0.05)], [10.4, 1.95, 0.12], 'perforado', open=True))
        add(box([5.2, 2.1, o(0.08)], [10.4, 0.07, 0.07], 'marco', open=True))
        for a in (0.34, 5.37):
            add(box([a + 0.12, 2.15, o(0.08)], [0.06, top - 2.15, 0.06], 'marco', near=True, open=True, repeat={'count': 26, 'step': [0.182, 0, 0]}))
    # ---- la cara que da a la avenida, bajo la pasarela
    add(box([0.05, WALK, W / 2], [0.1, UNDER - WALK, W], 'hueco', open=True))
    y = 4.2
    while y < UNDER - 0.05:
        add(box([-0.06, round(y, 3), W / 2], [0.12, 0.1, W], 'teja', open=True))
        y += 0.19
    for k in range(4):
        add(box([-0.08, 4.2, round(0.04 + (W - 0.08) * k / 3, 3)], [0.16, UNDER - 4.2, 0.07], 'teja', open=True))
    if tower:
        add(box([-0.04, WALK, W / 2], [0.1, 0.8, W], 'concreto', open=True))
        add(box([-0.02, 0.95, W / 2], [0.06, 2.25, W - 0.3], 'vidrioTorre', open=True))
        add(box([-0.04, 3.2, W / 2], [0.1, 1.0, W], 'blanco', open=True))
    else:
        add(box([-0.04, WALK, W / 2], [0.1, 1.95, W], 'concreto', open=True))
        add(box([-0.06, 2.15, 0.45], [0.06, 2.05, 0.06], 'marco', near=True, open=True, repeat={'count': 15, 'step': [0, 0, round((W - 0.9) / 14, 4)]}))
        for z in (0.17, W - 0.17):
            add(box([-0.06, WALK, z], [0.2, 4.04, 0.34], 'blanco', open=True))
    # ---- el techo blanco: plano, baja con la escalera y vuelve a ser plano en la entrada, donde se apoya en dos patas curvas
    wide = W + 2.4 if tower else W + 0.4
    add({'is': 'slab', 'ring': rect(-0.45, -0.4, slant, W + 0.4), 'y': [EAVE, ROOF], 'top': 'blanco', 'side': 'blanco', 'bottom': 'interior', 'floor': False})
    if tower:
        add({'is': 'slab', 'ring': rect(-0.45, W + 0.4, 3.0, wide), 'y': [EAVE, ROOF], 'top': 'blanco', 'side': 'blanco', 'bottom': 'interior', 'floor': False})
    fall = (LOW - EAVE) / (LAST - slant)
    add({'is': 'slab', 'ring': rect(slant, -0.4, LAST, W + 0.4), 'y': [round(EAVE - slant * fall, 4), round(ROOF - slant * fall, 4)], 'slope': [round(fall, 5), 0], 'top': 'blanco', 'side': 'blanco', 'bottom': 'interior', 'open': True})
    add({'is': 'slab', 'ring': rect(LAST, -0.4, END + 0.8, W + 0.4), 'y': [LOW, LOW + 0.6], 'top': 'blanco', 'side': 'blanco', 'bottom': 'interior', 'floor': False})
    for z in (-0.2, W + 0.2):
        add(bar([[END + 0.6, LOW + 0.3, z], [END + 0.35, 3.9, z], [END - 0.1, 2.6, z], [END - 0.75, 1.3, z], [END - 1.5, WALK, z]], 'blanco', flat=[0.34, 0.34], solid=True))
    # Bolardos en la entrada, como los de alrededor: pasa la gente y no un carro.
    for k in (1, 2):
        add({'is': 'turned', 'at': [END - 2.0, WALK, round(W * k / 3, 3)], 'profile': [[0.085, 0], [0.085, 0.86], [0.06, 0.92], [0, 0.93]], 'sides': 10, 'look': 'lama', 'solid': True})
    # ---- la torre del ascensor
    if tower:
        c = W + 1.05
        add(box([1.3, WALK, c], [2.6, 0.8, 2.1], 'concreto', open=True))
        add(box([1.3, 0.95, c], [2.5, EAVE - 0.95, 2.0], 'vidrioTorre', open=True))
        for k in range(14):
            add(box([1.3, round(0.95 + 1.02 * k, 3), c], [2.62, 0.07, 2.12], 'marco', open=True))
        for x in (0.04, 2.56):
            for z in (W + 0.04, W + 2.06):
                add(box([x, 0.95, z], [0.1, EAVE - 0.95, 0.1], 'marco', open=True))
    # ---- lo que ataja
    wall = lambda x0, x1, z, y0, y1: {'box': [round((x0 + x1) / 2, 3), z, round((x1 - x0) / 2, 3), 0.15, 0], 'y': [y0, y1]}
    solids = [wall(-L, 0, z, UNDER, 13.1) for z in (0.02, W - 0.02)] + [wall(0, END - 1.8, z, -0.4, ROOF) for z in (0.0, W)]
    solids.append({'box': [0.05, W / 2, 0.15, W / 2, 0], 'y': [-0.4, UNDER]})
    if tower:
        solids.append({'box': [1.3, W + 1.05, 1.3, 1.05, 0], 'y': [-0.4, ROOF]})
    return parts, solids


def plaza():
    """El edificio de la plaza comercial detrás del acceso del este, en el marco de la estación: beige sobre columnas, con su frente
    de vidrio negro al sur y el portal rosado. Reemplaza al bloque de los datos (24_28#181), que ocupaba el sitio del acceso."""
    X0, X1, Z0, Z1, TOP = -12.5, 6.0, 15.0, 78.0, 28.0
    parts = [
        {'is': 'mass', 'ring': rect(X0, Z0, X1, Z1), 'y': [4.8, TOP], 'wall': 'beige', 'top': 'techo', 'bottom': 'interior', 'parapet': {'drop': 0.9, 'thickness': 0.25}},
        {'is': 'mass', 'ring': rect(X0 + 3.2, Z0 + 3.2, X1 - 0.3, Z1 - 0.3), 'y': [0, 4.8], 'wall': 'beige'},
        {'is': 'mass', 'ring': rect(X0 + 0.2, 34, X0 + 3.2, Z1 - 0.3), 'y': [0, 4.8], 'wall': 'beige'},
    ]
    add = parts.append
    for at in [[X0 + 0.45 + 3.55 * k, Z0 + 0.45] for k in range(6)] + [[X0 + 0.45, Z0 + 0.45 + 3.6 * k] for k in range(1, 6)]:
        at = [round(v, 2) for v in at]
        add(box([at[0], 0, at[1]], [0.86, 1.9, 0.86], 'beigeBajo'))
        add(box([at[0], 1.9, at[1]], [0.84, 2.9, 0.84], 'beige'))
    # La franja de ventanas del primer piso sobre la avenida.
    add(box([-4.0, 6.4, Z0], [13.8, 1.25, 0.1], 'negro', open=True))
    add(box([-10.9, 6.4, Z0], [0.08, 1.25, 0.16], 'marcoNegro', open=True, repeat={'count': 9, 'step': [1.725, 0, 0]}))
    for y in (6.36, 7.65):
        add(box([-4.0, y, Z0], [13.9, 0.06, 0.2], 'beige', open=True))
    # El frente de vidrio negro: un paño entero, con sus parantes cada 3,4 m y una línea por piso; en cada paño, una ventana.
    for z0, z1 in ((20.5, 58.0), (72.4, 77.6)):
        n = round((z1 - z0) / 3.4)
        step = (z1 - z0) / n
        mid = (z0 + z1) / 2
        add(box([X0, 8.0, mid], [0.16, 17.0, z1 - z0], 'negro', open=True))
        add(box([X0 - 0.02, 8.0, z0], [0.24, 17.0, 0.3], 'marcoNegro', open=True, repeat={'count': n + 1, 'step': [0, 0, round(step, 4)]}))
        for k in range(6):
            add(box([X0 - 0.02, round(8.0 + 3.36 * k, 2), mid], [0.2, 0.12, z1 - z0], 'marcoNegro', open=True))
            if k == 5:
                continue
            for y, h in ((8.9 + 3.36 * k, 0.07), (10.2 + 3.36 * k, 0.07)):
                add(box([X0 - 0.03, round(y, 2), round(z0 + step / 2, 3)], [0.2, h, 1.2], 'marcoNegro', open=True, near=True, repeat={'count': n, 'step': [0, 0, round(step, 4)]}))
    # El portal rosado.
    for z in (59.6, 70.8):
        add(box([X0 - 0.7, 0, z], [1.5, 28.6, 2.6], 'rosado'))
    add(box([X0 - 0.7, 26.2, 65.2], [1.5, 2.4, 13.8], 'rosado', open=True))
    add(box([X0 - 0.1, 0, 65.2], [0.3, 26.2, 8.6], 'beige', open=True))
    add(box([X0 - 0.2, 6.5, 65.2], [0.3, 17.0, 4.6], 'piedra', open=True))
    # El fondo, que ninguna foto muestra: ventanas corridas por piso.
    for k in range(6):
        add(box([X1, round(6.4 + 3.4 * k, 2), 46.5], [0.1, 1.2, 60.0], 'negro', open=True))
    # Hacia el norte, el muro bajo de dos colores que sigue por la vereda.
    for at, size in (([10.3, 0, 15.1], [8.4, 1, 0.25]), ([14.4, 0, 46.5], [0.25, 1, 62.8])):
        for y, h, look in ((0, 1.7, 'naranja'), (1.7, 0.9, 'beige')):
            add(box([at[0], y, at[2]], [size[0], h, size[2]], look))
    return parts


east, solids_e = access(3.3, 7.15, True, 'este')
west, solids_w = access(3.5, 7.55, False, 'oeste')
ZE, ZW, NE, NW = 17.5, -18.0, -13.3, -12.4  # la cara de cada torre y su costado norte, en el marco de la estación
POTS = [(round(-20.9 - 1.52 * k, 2), round(0.55 + 0.12 * math.sin(k * 2.1), 2)) for k in range(10)]  # los macetones dorados de la punta de la mediana, frente a la estación


def pots():
    """Los macetones: cilindros altos color ocre, con su boca y la tierra. Las matas van en config/grounds/plants (PLANTS)."""
    side = [[0.58, -0.3], [0.62, 0.05], [0.64, 1.3], [0.66, 1.32], [0.66, 1.42], [0.57, 1.42], [0.57, 1.3]]
    out = []
    for x, z in POTS:
        out.append({'is': 'turned', 'at': [x, 0, z], 'profile': side, 'sides': 18, 'look': 'ocre', 'solid': True})
        out.append({'is': 'turned', 'at': [x, 1.32, z], 'profile': [[0.57, 0], [0, 0.03]], 'sides': 12, 'look': 'tierra'})
    return out


ring = lambda x0, z0, x1, z1: [world(x0, z0), world(x0, z1), world(x1, z1), world(x1, z0)]
lamp = lambda x, z, h, power: {**dict(zip('xz', world(x, z))), 'lift': 0, 'h': h, 'out': 0, 'power': power, 'led': True}
file = {
    'name': 'Accesos de la estación Parque Centenario de la Aerovía',
    'generated': 'config/sites/aerovia-accesos/build.py',
    'sources': [
        'Forma, color y medidas: panorámicas de kaart_2 en Mapillary, 2023-04-12, CC BY-SA 4.0 (928999675080588, 3460445927533932, 961997495120638), con sus difuminados. Medidas ±5 %',
        'Huellas del lado oeste: datos de la ciudad (24_28#187 y #188), que calzan con la foto',
        'Largo de los dos lados y fondo del edificio: aérea de Esri World Imagery (solo para medir)',
        'Estimado: el interior de la escalera, el lado norte de cada acceso y la fachada norte del edificio de la plaza',
    ],
    'origin': list(STATION),
    'clear': [ring(NW - 4.1, -52, NW + 0.9, -17.4), ring(NE - 5.7, 17.2, NE + 0.6, 56), ring(-12.6, 14.8, 14.6, 78.4)],
    'near': 220,
    'wall': 0.3,
    'finishes': {'vidrio': {'roughness': 0.1, 'metalness': 0.3}},
    'looks': LOOKS,
    'buildings': [
        {'id': 'acceso-este', 'base': 4.15, 'at': world(NE, ZE), 'turn': round(TURN + 90, 2), 'parts': east, 'solids': solids_e},
        {'id': 'acceso-oeste', 'base': 4.22, 'at': world(NW, ZW), 'turn': round(TURN - 90, 2), 'mirror': True, 'parts': west, 'solids': solids_w},
        {'id': 'plaza', 'candidate': 'el fondo y el lado norte', 'base': 4.1, 'at': list(STATION), 'turn': TURN, 'parts': plaza()},
        {'id': 'macetones', 'base': 4.33, 'at': list(STATION), 'turn': TURN, 'parts': pots()},
        {'id': 'letrero', 'base': 4.19, 'at': list(STATION), 'turn': TURN, 'parts': [{'is': 'sign', 'text': 'Plaza Centenario', 'at': [-21.86, 16.85, -0.26], 'turn': 90, 'size': [8.6, 0.62], 'background': '#d5d7d4', 'color': '#1c1d1f', 'weight': 700, 'fill': 0.86, 'depth': 0}]},
    ],
    'lights': [lamp(NE - 1.6, ZE + RUN['este'][2] - 4, 4.6, 0.7), lamp(NW - 1.7, ZW - 28, 4.6, 0.7), lamp(NE - 1.6, 14, 8.0, 0.5), lamp(NW - 1.7, -14.5, 8.0, 0.5)],
}


def tidy(v):
    if isinstance(v, float):
        v = round(v, 4)
        return int(v) if v == int(v) else v
    if isinstance(v, dict):
        return {k: tidy(x) for k, x in v.items()}
    return [tidy(x) for x in v] if isinstance(v, (list, tuple)) else v


file = tidy(file)
one = lambda v: json.dumps(v, ensure_ascii=False, separators=(', ', ': '))
rows = []
for key, value in file.items():
    if key == 'buildings':
        blocks = ['  {' + ', '.join(f'"{k}": {one(v)}' for k, v in b.items() if k != 'parts') + ', "parts": [\n    ' + ',\n    '.join(map(one, b['parts'])) + ']}' for b in value]
        rows.append('"buildings": [\n' + ',\n'.join(blocks) + ']')
    elif key == 'looks':
        rows.append('"looks": {\n  ' + ',\n  '.join(f'"{k}": {one(v)}' for k, v in value.items()) + '}')
    else:
        rows.append(f'"{key}": {one(value)}')
OUT.write_text('{\n' + ',\n'.join(rows) + '\n}\n')
json.loads(OUT.read_text())
print(OUT.name, {b['id']: len(b['parts']) for b in file['buildings']}, OUT.stat().st_size // 1024, 'kB')

# Las matas: en los macetones (la foto muestra arbustos sueltos de 1 a 2 m) y al pie de la torre del ascensor.
rnd, plants = random.Random('matas'), {}
for k, (x, z) in enumerate(POTS):
    for kind, wide in (('croto', 13) if k % 3 else ('hoja_ancha', 15), ('duranta', 11)):
        px, pz = world(x + rnd.uniform(-0.16, 0.16), z + rnd.uniform(-0.16, 0.16))
        plants.setdefault(kind, []).append([px, pz, rnd.randrange(360), wide + rnd.randrange(4), 0, 146])
for x, z in [(NE - 0.7 - 1.05 * k, ZE - 0.62) for k in range(6)] + [(NE - 6.0, ZE + 0.4 + 0.95 * k) for k in range(3)]:
    px, pz = world(x, z + rnd.uniform(-0.08, 0.08))
    plants.setdefault(rnd.choice(['hoja_ancha', 'croto', 'duranta']), []).append([px, pz, rnd.randrange(360), 8 + rnd.randrange(3), 0, 14])
PLANTS = ROOT / 'config/grounds/plants/aerovia-accesos.json'
PLANTS.write_text('{"note": "Lo escribe config/sites/aerovia-accesos/build.py. De la foto: dónde van y su tamaño (±0,3 m); estimado: la especie.", "plants": {\n' + ',\n'.join(f'  "{k}": {one(v)}' for k, v in sorted(plants.items())) + '\n}}\n')
json.loads(PLANTS.read_text())
