#!/usr/bin/env python3
"""La Terminal Terrestre de Guayaquil: el muro metálico del extremo, las dos cubiertas voladas de acero, las fachadas de lamas y los andenes (tipo `pavilion`).

  python3 config/sites/terminal-terrestre/build.py      (sin dependencias; escribe config/sites/terminal-terrestre.json)

Planta: aérea de Esri World Imagery, solo para medir. Alzados: tres panorámicas de kaart_2 ajustadas a la vez contra las esquinas del techo
y del muro (error de 2 a 10 px sobre 1600), que dan las alturas con ±0,5 m. Marco: x a lo largo, hacia el este-noreste; z hacia los andenes;
y = 0 es el piso. El suelo de los datos traía ahí un cerro de 5 m que no existe: lo empareja la zona `terminalTerrestre` de config/region.json.
"""
import json
import math
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT = ROOT / 'config/sites/terminal-terrestre.json'
AT, TURN, FLOOR = (-760.0, -3530.0), -21.7, 4.6
MID = 0.5  # el eje del edificio
EAST, WEST, BLOCK = 93.2, -129.2, 8.0  # las caras de los dos muros de los extremos y su grueso
X0, X1 = WEST + BLOCK, EAST - BLOCK
FOOT, HEAD, TALL = 54.4, 45.6, 19.6  # medio ancho del muro abajo y arriba, y su alto
ROOF = (-107.5, 85.6)  # de dónde a dónde van las cubiertas
EAVE, INNER, HIGH, LOW = 51.0, 19.3, 22.4, 21.0  # borde de afuera y de adentro de la cubierta, y sus alturas
STEP = 11.0  # cada cuánto va un nudo del techo
NODES = [80.3 - STEP * k for k in range(18)]
LOUVER = ((11.2, 14.8), (6.2, 8.1))  # las dos franjas de lamas
BAND = (8.1, 11.2)  # la franja lisa del letrero
CORE = 42.0  # el muro de fondo
ARC = (47.5, -157.2)  # el centro de las paradas de bus curvas
# Lo que el suelo se aparta del plano de cada parada, en cada uno de sus 14 tramos (medido en el relieve).
SOIL = (
    (-0.14, -0.12, -0.09, -0.05, -0.02, -0.02, -0.02, -0.05, -0.12, -0.19, -0.21, -0.16, -0.07, 0.03),
    (-0.02, -0.11, -0.19, -0.2, -0.23, -0.16, 0.0, 0.1, 0.06, -0.1, -0.22, -0.26, -0.17, -0.01),
)

LOOKS = {
    'panel': {'color': '#a3a6a9', 'pattern': 'slabs', 'scale': [0.67, 1.15]},
    'banda': {'color': '#a9aeb3', 'pattern': 'slabs', 'scale': [0.65, 0.9]},
    'viga': {'color': '#868d91'},
    'lama': {'color': '#4a4f51'},
    'lamas': {'color': '#7d8386'},
    'acero': {'color': '#31353a', 'pattern': 'corrugated', 'scale': [0.35, 0.35]},
    'canto': {'color': '#454a4e'},
    'puntal': {'color': '#8b9092'},
    'techo': {'color': '#d3d4d2', 'pattern': 'corrugated', 'scale': [0.3, 0.3]},
    'terraza': {'color': '#8f908c', 'pattern': 'stucco'},
    'muro': {'color': '#5c6063', 'pattern': 'stucco'},
    'claro': {'color': '#b4b6b6', 'pattern': 'stucco'},
    'cielo': {'color': '#4a4e51', 'pattern': 'stucco', 'ao': 0.75},
    'columna': {'color': '#a0a4a6', 'pattern': 'stucco'},
    'piso': {'color': '#8d8a84', 'pattern': 'slabs', 'scale': [2.4, 2.0]},
    'azul': {'color': '#5a83ad', 'pattern': 'corrugated', 'scale': [0.3, 0.3]},
    'letras': {'color': '#2467c4'},
    'letrasCanto': {'color': '#184a92'},
    'naranja': {'color': '#d9632f'},
    'amarillo': {'color': '#e2b21f'},
    'vidrio': {'color': '#4a5c66', 'finish': 'vidrio'},
    'negro': {'color': '#2b2f32'},
    'aire': {'color': '#c2c4c3', 'pattern': 'bars'},
    'foco': {'color': '#f2efe4', 'glow': {'color': '#fff1d8', 'intensity': 2.4}},
}
FINISHES = {'vidrio': {'roughness': 0.16, 'metalness': 0.0}}
OPENINGS = {
    'local': {'depth': 0.3, 'fill': 'vidrio', 'reveal': 'muro', 'frame': {'look': 'negro', 'size': [0.07, 0.05], 'bars': [4, 2]}},
    'salon': {'depth': 0.2, 'fill': 'vidrio', 'reveal': 'claro', 'frame': {'look': 'puntal', 'size': [0.08, 0.06], 'bars': [3, 4]}},
    'anden': {'depth': 0.3, 'fill': 'negro', 'reveal': 'muro'},
}

box = lambda at, size, look, **k: {'is': 'box', 'at': at, 'size': size, 'look': look, 'open': True, **k}
bar = lambda path, look, **k: {'is': 'bar', 'path': path, 'look': look, **k}
slab = lambda ring, y, top, **k: {'is': 'slab', 'ring': ring, 'y': y, 'top': top, **k}
rect = lambda x0, z0, x1, z1: [{'rect': [x0, min(z0, z1), x1, max(z0, z1)]}]
mid, length = (X0 + X1) / 2, X1 - X0
# Cuánto se abre la fachada hacia abajo: sigue la inclinación de los muros de los extremos, 1 m más adentro.
lean = lambda y: HEAD + (TALL - y) * (FOOT - HEAD) / TALL - 1.0
solids = []


def leaning(s, y0, y1, look, x0=X0, x1=X1):
    """Un paño inclinado de la fachada del lado `s` (−1 la calle, 1 los andenes)."""
    a, b = MID + s * lean(y0), MID + s * lean(y1)
    return {'is': 'sail', 'corners': [[x0, y0, a], [x1, y0, a], [x1, y1, b], [x0, y1, b]], 'sag': [0, 0], 'grid': [1, 1], 'look': look, 'under': look}


def roof(s):
    """Una cubierta volada: la losa de acero, su canto y los puntales en zigzag que la sostienen desde la viga."""
    a, b = MID + s * EAVE, MID + s * INNER
    tilt = (HIGH - LOW) / (EAVE - INNER) * s
    top = lambda z: HIGH + (z - a) * tilt
    parts = [slab(rect(ROOF[0], a, ROOF[1], b), [top(0) - 0.35, top(0)], 'techo', side='canto', bottom='acero', slope=[0, tilt], floor=False)]
    node, crown = MID + s * 46.0, MID + s * 50.0
    ends = NODES + [NODES[-1] - STEP / 2]
    for k, x in enumerate(NODES):
        if x < ROOF[0]:
            break
        for d in (-1, 1):
            u = x + d * STEP / 2
            if ROOF[0] < u < ROOF[1]:
                parts.append(bar([[x, 15.6, node], [u, top(crown) - 0.35, crown]], 'puntal', r=0.13, sides=6))
        parts.append(bar([[x, 15.6, node], [x, top(MID + s * 41) - 0.35, MID + s * 41]], 'puntal', r=0.09, sides=5, near=True))
        parts.append(box([x, 15.5, node], [0.7, 0.25, 0.7], 'canto', near=True))
    # Las correas del techo, a lo largo.
    parts += [box([(ROOF[0] + ROOF[1]) / 2, top(MID + s * d) - 0.6, MID + s * d], [ROOF[1] - ROOF[0], 0.25, 0.16], 'canto', near=True) for d in (50.0, 46.5, 43.0)]
    return parts


def front(s):
    """Las lamas, la franja del letrero y la viga de una fachada larga."""
    parts = [box([mid, 14.8, MID + s * 46.1], [length, 0.9, 0.7], 'viga'), slab(rect(X0, MID + s * 38, X1, MID + s * 46.2), [15.0, 15.3], 'terraza', side='viga', bottom='cielo', open=True)]
    for lo, hi in LOUVER if s < 0 else LOUVER[:1]:
        parts.append(leaning(s, lo, hi, 'lama'))
        n = round((hi - lo) / 0.4)
        for k in range(n):
            y = lo + (hi - lo) * (k + 0.5) / n
            parts.append(box([mid, y, MID + s * (lean(y) + 0.12)], [length, 0.1, 0.16], 'lamas', **({'near': True} if k % 2 else {})))
        # Los parantes oscuros de adentro, en cada mitad de vano.
        for k in range(int(length // (STEP / 2))):
            x = X1 - 4.9 - k * STEP / 2
            parts.append(bar([[x, lo, MID + s * (lean(lo) + 0.05)], [x, hi, MID + s * (lean(hi) + 0.05)]], 'negro', flat=[0.35, 0.06], near=True))
    face = lean(BAND[1])  # 48.4
    lo = BAND[0] if s < 0 else 8.6
    parts += [box([mid, lo, MID + s * (face - 0.1)], [length, BAND[1] - lo, 0.4], 'banda'), box([mid, BAND[1], MID + s * (face + 0.05)], [length, 0.12, 0.6], 'viga'), box([mid, lo - 0.12, MID + s * (face + 0.3)], [length, 0.12, 1.2], 'viga')]
    return parts


def end(x, turn):
    """El muro de un extremo: un prisma de costados inclinados."""
    out = [{'is': 'plate', 'at': [x, 0, MID], 'turn': turn, 'outline': [[-FOOT, 0], [FOOT, 0], [HEAD, TALL], [-HEAD, TALL]], 'thickness': BLOCK, 'face': 'panel', 'back': 'panel', 'edge': 'panel'}]
    inner = x - BLOCK / 2 if turn < 0 else x + BLOCK / 2
    for lo, hi in ((0, 4), (4, 9), (9, 14), (14, TALL)):  # lo que ataja, por tramos: el costado se cierra hacia arriba
        half = FOOT - (FOOT - HEAD) * lo / TALL
        solids.append({'box': [inner, MID, BLOCK / 2, half, 0], 'y': [lo, hi]})
    return out


def body():
    parts = end(EAST, -90) + end(WEST, 90)
    for s in (-1, 1):
        parts += roof(s) + front(s)
    # El cuerpo: las dos naves, el patio de en medio con su bóveda y el piso de arriba, volado.
    north, south = MID - CORE, MID + 34.0
    shops = {'on': 'f', 'rows': [{'style': 'local', 'y': 0.35, 'h': 3.3, 'w': 4.4, 'at': [round(X1 - x, 2) for x in [NODES[0] - STEP / 2 * k for k in range(37)] if x > 9 or x < -46]}]}
    docks = {'on': 'f', 'rows': [{'style': 'anden', 'y': 0.3, 'h': 2.9, 'w': 3.4, 'at': [round(x - X0, 2) for x in reversed(NODES) if x > -100]}]}
    parts += [
        {'is': 'mass', 'ring': [{'rect': [X0, north, X1, MID - 18.3], 'on': ['f', '', '', '']}], 'y': [-0.4, 20.4], 'wall': 'muro', 'top': 'terraza', 'facades': [shops]},
        {'is': 'mass', 'ring': [{'rect': [X0, MID - 18.3, X1, MID + 19.3]}], 'y': [-0.4, 15.6], 'wall': 'muro', 'top': 'terraza'},
        {'is': 'mass', 'ring': [{'rect': [X0, MID + 19.3, X1, south], 'on': ['', '', 'f', '']}], 'y': [-0.4, 20.4], 'wall': 'muro', 'top': 'terraza', 'facades': [docks]},
        {'is': 'roof', 'rect': [-90.7, -10.9, 81.4, 11.9], 'y': 15.6, 'rise': 4.4, 'thickness': 0.15, 'along': 'x', 'kind': 'vault', 'segments': 12, 'top': 'techo', 'side': 'claro', 'bottom': 'claro', 'open': True},
        # Lo que se ve de abajo del piso volado, en la calle y en los andenes.
        slab(rect(X0, MID - 41.5, X1, MID - 49.9), [5.8, 6.2], 'terraza', side='claro', bottom='cielo', open=True),
        slab(rect(X0, MID + 33.5, X1, MID + 48.6), [8.2, 8.6], 'terraza', side='claro', bottom='cielo', open=True),
        {'is': 'mass', 'ring': rect(X0, MID + 33.5, X1, MID + 44.6), 'y': [8.6, 15.0], 'wall': 'lama'},
        {'is': 'mass', 'ring': rect(X0, MID - 41.5, X1, MID - 44.8), 'y': [6.2, 15.0], 'wall': 'lama'},
        # El alero de los buses y los pisos.
        slab(rect(X0, MID + 47.8, X1, MID + 55.5), [19.0, 19.15], 'canto', side='viga', bottom='acero', slope=[0, -0.22], open=True),
        slab(rect(X0, -57.0, X1, -41.0), [-0.5, 0.08], 'piso', side='piso'),
        slab(rect(X0, 34.0, X1, 52.5), [-0.5, 0.16], 'piso', side='piso'),
    ]
    for k, x in enumerate(NODES):
        if x < X0 + 2:
            continue
        # Las columnas de la calle van echadas hacia afuera; las de los andenes, derechas.
        if not -43 < x < 7:
            parts.append(bar([[x, 0, MID - 53.0], [x, 6.0, MID - 49.4]], 'columna', flat=[0.35, 0.85], solid=False))
            solids.append({'box': [x, MID - 52.4, 0.3, 0.8, 0], 'y': [0, 2.4]})
        parts.append(bar([[x, 0.1, MID + 46.5], [x, 8.3, MID + 46.5]], 'columna', r=0.4, sides=10, solid=True))
        parts.append(bar([[x, 10.4, MID + 48.6], [x, 7.35, MID + 54.0]], 'canto', r=0.07, sides=5, near=True))
        parts.append(box([x + STEP / 2, 0, 55.4], [0.5, 0.16, 5.6], 'amarillo', turn=-28, near=True))
        parts += [box([x, 5.68, MID - 46.0], [2.4, 0.09, 0.3], 'foco'), box([x, 8.08, MID + 40.5], [2.4, 0.09, 0.3], 'foco')]
    # Las ventanas corridas del muro que mira a la avenida y su letrero.
    for z0, z1, y, h, n in ((-40.4, -14.5, 14.35, 0.95, 12), (14.6, 40.4, 14.0, 1.0, 5), (14.6, 40.4, 7.1, 1.1, 5), (-7.0, 7.0, 13.2, 1.0, 4)):
        parts.append(box([EAST + 0.02, y, (z0 + z1) / 2], [0.12, h, z1 - z0], 'vidrio'))
        parts += [box([EAST + 0.05, y, z0 + (z1 - z0) * k / n], [0.12, h, 0.16], 'panel', near=True) for k in range(1, n)]
    # Las dos ventanas del costado que da a los andenes, sobre la cara inclinada.
    side = lambda y: MID + FOOT - (FOOT - HEAD) * y / TALL + 0.04
    for x0, x1, y0, y1 in ((87.2, 91.8, 13.6, 14.7), (86.6, 92.2, 6.8, 8.0)):
        for k in range(3):
            a, b = x0 + (x1 - x0) * k / 3 + 0.05, x0 + (x1 - x0) * (k + 1) / 3 - 0.05
            parts.append({'is': 'sail', 'corners': [[a, y0, side(y0)], [b, y0, side(y0)], [b, y1, side(y1)], [a, y1, side(y1)]], 'sag': [0, 0], 'grid': [1, 1], 'look': 'vidrio', 'under': 'vidrio'})
    parts.append({'is': 'letters', 'text': 'TERMINAL', 'font': 'bold', 'height': 1.35, 'depth': 0.14, 'at': [EAST, 16.1, -40.8], 'turn': -90, 'flush': True, 'spacing': 0.1, 'face': 'naranja', 'side': 'naranja'})
    # El letrero de la calle, de letras sueltas: el salón de la entrada tapa el medio, como en la foto.
    z = MID - lean(BAND[1]) - 0.12
    parts += [{'is': 'letters', 'text': text, 'font': 'bold', 'height': 1.75, 'depth': 0.16, 'at': [x, 8.8, z], 'turn': 180, 'flush': True, 'spacing': gap, 'align': 'left', 'face': 'letras', 'side': 'letrasCanto'}
              for text, x, gap in (('TERMINAL TERRESTRE DE GUAYAQUIL', 50.5, 0.3), ('DR. JAIME ROLDÓS AGUILERA', -24.5, 0.3))]
    # Las rampas de los buses de los datos entran por el muro del oeste: cada una por su boca, y el cuarto que tapa la que sale de los andenes.
    parts += [box([WEST - 0.03, y, z], [0.14, 5.6, 6.6], 'negro') for y, z in ((0.0, -38.9), (1.2, 39.2))]
    parts.append({'is': 'mass', 'ring': rect(X0, MID + 33.5, -101.5, 42.6), 'y': [-0.4, 8.3], 'wall': 'muro'})
    # Las antenas del muro y los equipos de la azotea.
    parts += [bar([[EAST - 4, TALL, z], [EAST - 4, TALL + h, z]], 'puntal', r=0.05, sides=5, near=True) for z, h in ((-43.5, 3.6), (-42.6, 2.8), (-41.0, 4.2), (43.0, 3.6))]
    parts += [box([X1 - 12, 15.6, z], [2.1, 1.5, 1.7], 'aire', near=True, repeat={'count': 16, 'step': [-11.6, 0, 0]}) for z in (-14.6, 15.8)]
    return parts


def hall():
    """El salón de la entrada principal: vidrio entre costados claros y una cubierta que sube hacia la calle."""
    x0, x1, z0, z1 = -39.0, 3.0, -69.0, -48.0
    parts = [{'is': 'mass', 'ring': [{'rect': [x0, z0, x1, z1], 'on': ['f', 'c', '', 'c']}], 'y': [-0.3, 7.6], 'wall': 'claro', 'facades': [
        {'on': 'f', 'rows': [{'style': 'salon', 'y': 0.4, 'h': 6.6, 'w': 4.6, 'count': 8, 'margin': 0.9}]}, {'on': 'c', 'rows': [{'style': 'salon', 'y': 3.4, 'h': 3.4, 'w': 5.2, 'at': [6, 13.5]}]}]}]
    parts += [slab(rect(-41.5, -73.0, 5.5, -48.6), [5.0, 5.4], 'techo', side='canto', bottom='claro', slope=[0, -0.045], floor=False)]
    parts += [bar([[x, 0, -71.4], [x, 8.2, -69.4]], 'columna', flat=[0.3, 0.5], solid=True) for x in (-39.5, -28.8, -18.0, -7.2, 3.5)]
    return parts


def canopies():
    """Los aleros de las entradas de los lados y los pasos cubiertos que llegan a ellas: dos faldones que bajan hacia el canal de en medio."""
    parts = []
    for x0, x1, a, b, along in ((33.0, 63.0, -61.0, -50.0, 'x'), (-102.0, -72.0, -61.5, -50.0, 'x'), (46.5, 54.0, -78.5, -61.0, 'z'), (-92.0, -84.5, -80.5, -61.5, 'z')):
        cx, cz = (x0 + x1) / 2, (a + b) / 2
        if along == 'x':
            for p, q, g in ((a, cz, -0.13), (cz, b, 0.13)):
                parts.append(slab(rect(x0, p, x1, q), [4.3 - g * cz, 4.55 - g * cz], 'techo', side='canto', bottom='acero', slope=[0, g], open=True))
            posts = [(x0 + (x1 - x0) * (k + 0.5) / 4, cz) for k in range(4)]
        else:
            for p, q, g in ((x0, cx, -0.13), (cx, x1, 0.13)):
                parts.append(slab(rect(p, a, q, b), [3.9 - g * cx, 4.1 - g * cx], 'techo', side='canto', bottom='acero', slope=[g, 0], open=True))
            posts = [(cx, a + (b - a) * (k + 0.5) / 3) for k in range(3)]
        for x, z in posts:
            parts.append(bar([[x, 0, z], [x, 4.3 if along == 'x' else 3.9, z]], 'viga', r=0.2, sides=8, solid=True))
    return parts


def stops():
    """Las paradas curvas de los buses urbanos: dos cubiertas en arco sobre pilares de hormigón echados. Siguen el suelo, que baja 1 m hacia el oeste: un plano ajustado al relieve bajo cada una."""
    parts, (cx, cz) = [], ARC
    for r0, r1, a0, a1, n, (c, gx, gz), soil in ((52.0, 59.2, 64, 196, 22, (1.49, -0.002, 0.0132), SOIL[0]), (73.8, 81.0, 60, 197, 28, (1.39, -0.0037, 0.013), SOIL[1])):
        r = (r0 + r1) / 2
        parts.append(slab([{'arc': [cx, cz, r1, a0, a1, n]}, {'arc': [cx, cz, r0, a1, a0, n]}], [c + 4.2, c + 4.45], 'azul', side='canto', bottom='acero', slope=[gx, gz], open=True))
        # El piso, por tramos cortos: lo que se pisa es plano en cada uno.
        cut = [a0 + (a1 - a0) * j / 14 for j in range(15)]
        parts += [slab([{'arc': [cx, cz, r1 - 0.6, u, v, 2]}, {'arc': [cx, cz, r0 + 0.6, v, u, 2]}], [c + d - 0.5, c + d + 0.18], 'piso', side='amarillo', slope=[gx, gz]) for u, v, d in zip(cut, cut[1:], soil)]
        k = 0
        a = a0 + 4
        while a < a1 - 2:
            t = math.radians(a)
            p = lambda q, y: [cx + q * math.cos(t), y + c + gx * (cx + q * math.cos(t)) + gz * (cz + q * math.sin(t)), cz + q * math.sin(t)]
            parts.append(bar([p(r - 0.98, -0.35), p(r + 0.5, 4.1)], 'columna', flat=[0.4, 0.95], solid=False))
            solids.append({'circle': [*(p(r - 0.7, 0)[i] for i in (0, 2)), 0.45], 'y': [-1, 2.4]})
            parts.append(bar([p(r0 + 0.3, 4.13), p(r1 - 0.3, 4.13)], 'canto', flat=[0.2, 0.3], near=True))
            a += math.degrees(9.0 / r)
            k += 1
    return parts


t = math.radians(TURN)
world = lambda x, z: [AT[0] + x * math.cos(t) - z * math.sin(t), AT[1] + x * math.sin(t) + z * math.cos(t)]
lamps = []
for x in NODES[::2]:
    if x > X0 + 2:
        for z, h, p in ((MID - 47.0, 5.5, 0.4), (MID + 41.0, 7.9, 0.5)):
            a, b = world(x, z)
            lamps.append({'x': a, 'z': b, 'lift': 0, 'h': h, 'out': 0, 'power': p, 'led': True})
for r, step in ((55.6, 22), (77.4, 16)):
    for a in range(72, 194, step):
        x, z = world(ARC[0] + r * math.cos(math.radians(a)), ARC[1] + r * math.sin(math.radians(a)))
        lamps.append({'x': x, 'z': z, 'lift': 0, 'h': 4.2, 'out': 0, 'power': 0.35, 'led': True})

parts = body() + hall() + canopies() + stops()
fan = [(ARC[0] + 84 * math.cos(math.radians(a)), ARC[1] + 84 * math.sin(math.radians(a))) for a in range(50, 211, 10)]
file = {
    'name': 'Terminal Terrestre de Guayaquil',
    'generated': 'config/sites/terminal-terrestre/build.py',
    'sources': [
        'Muro de la avenida, calle, andenes y letrero: panorámicas de kaart_2 en Mapillary, 957790752022274, 462753496037220, 6219904278077469, 1030361494877874 y 1347361429154259 (2023-04-13), CC BY-SA 4.0. Alturas ±0,5 m',
        'Planta: aérea de Esri World Imagery, solo para medir, y las paradas curvas de los datos (OpenStreetMap)',
        'Supuesto: el muro del extremo oeste repite el de la avenida; las puertas de los andenes; los locales de la planta baja',
    ],
    'origin': list(AT),
    'clear': [[world(x, z) for x, z in ((-131, -82), (92.5, -82), (92.5, 60), (-131, 60))], [world(x, z) for x, z in fan]],
    'near': 260,
    'wall': 0.3,
    'finishes': FINISHES,
    'looks': LOOKS,
    'openings': OPENINGS,
    'buildings': [{'id': 'terminal', 'candidate': 'El extremo oeste no sale de cerca en ninguna foto: repite el muro de la avenida', 'base': FLOOR, 'at': list(AT), 'turn': TURN, 'parts': parts, 'solids': solids}],
    'lights': lamps,
}


def tidy(v):
    if isinstance(v, float):
        v = round(v, 3)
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
    elif key in ('looks', 'openings'):
        rows.append(f'"{key}": {{\n  ' + ',\n  '.join(f'"{k}": {one(v)}' for k, v in value.items()) + '}')
    else:
        rows.append(f'"{key}": {one(value)}')
OUT.write_text('{\n' + ',\n'.join(rows) + '\n}\n')
json.loads(OUT.read_text())
print(OUT.name, len(parts), 'piezas', len(solids), 'cajas', OUT.stat().st_size // 1024, 'kB')
