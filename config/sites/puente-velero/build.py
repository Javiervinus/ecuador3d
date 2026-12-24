#!/usr/bin/env python3
"""Los dos mástiles, las arcadas y los tirantes del Puente del Velero (tipo `pavilion`).

  python3 config/sites/puente-velero/build.py      (sin dependencias; escribe config/sites/puente-velero.json)

El puente (sus dos calzadas) es el de los datos; esto va encima. En planta: aérea de Esri (solo para medir), pasada al eje del puente de los datos.
Alturas: dos fotos de carro de kaart_2 a la vez, por mínimos cuadrados, ±6 %. Marco: x por el puente hacia el oeste desde el mástil este, z hacia
el norte desde el eje del parterre; y desde la calzada (3,8 en el mundo).
"""
import json
import math
import pathlib
import random

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT = ROOT / 'config/sites/puente-velero.json'
PLANTS = ROOT / 'config/grounds/plants/puente-velero.json'
AT, TURN, DECK, BED = (-3193.4, 1549.3), 203.2, 3.8, -4.0  # BED: el fondo del estero ahí, en el mapa
RAD = math.radians(TURN)
world = lambda x, z: (round(AT[0] + x * math.cos(RAD) - z * math.sin(RAD), 2), round(AT[1] + x * math.sin(RAD) + z * math.cos(RAD), 2))
local = lambda x, z: ((x - AT[0]) * math.cos(RAD) + (z - AT[1]) * math.sin(RAD), -(x - AT[0]) * math.sin(RAD) + (z - AT[1]) * math.cos(RAD))
# Los ejes de las dos calzadas en los datos (bridges.json, 123 y 124), donde el puente va parejo.
NORTH = [(-3165.7, 1555.7), (-3174.4, 1551.2), (-3183.9, 1546.7), (-3194.7, 1541.7), (-3201.0, 1538.8), (-3210.0, 1534.9), (-3219.0, 1531.0), (-3227.9, 1527.1), (-3232.5, 1525.4), (-3241.9, 1522.6)]
SOUTH = [(-3171.2, 1566.1), (-3179.3, 1562.5), (-3189.0, 1558.2), (-3199.8, 1553.5), (-3206.1, 1550.8), (-3215.1, 1547.0), (-3224.1, 1543.2), (-3233.0, 1539.5), (-3236.6, 1538.2), (-3245.8, 1535.4)]
EDGE = 5.7  # del eje de una calzada a la cara de afuera de su barrera
MASTS = (0.0, 30.0)
WHITE, LOOPS, TIP, LAMPS = 10.4, 26.2, 38.2, 6.1  # el mástil: hasta dónde es claro, los lazos, la punta y sus reflectores
BAY, COLUMNS = 3.3, 12
SIDES = {1: (NORTH, -3.0), -1: (SOUTH, 5.5)}  # la primera columna de cada arcada, al este
SOFFIT, BEAM, FIN, DEPTH = 3.7, 0.75, 0.8, 0.62  # la viga: su panza, su alto, los dientes de encima y su grueso
BEAK = 4.2  # el pico de la punta este: cuánto sale de la viga

LOOKS = {
    'claro': {'color': '#c2c3b9', 'pattern': 'stucco'},
    'oscuro': {'color': '#77726a', 'pattern': 'stucco'},
    'collar': {'color': '#4b4945'},
    'gris': {'color': '#7f868d', 'pattern': 'stucco'},
    'filo': {'color': '#5d6368'},
    'muro': {'color': '#b5b2aa', 'pattern': 'stucco'},
    'tierra': {'color': '#4a3d2e', 'pattern': 'stucco'},
    'baldosa': {'color': '#c9c5bb', 'pattern': 'tiles'},
    'rayaGranate': {'color': '#8f5b50', 'pattern': 'tiles'},
    'rayaCrema': {'color': '#c7ab78', 'pattern': 'tiles'},
    'rayaGris': {'color': '#8b8d8f', 'pattern': 'tiles'},
    'granate': {'color': '#6d3a34'},
    'collarin': {'color': '#b9bcbb'},
    'cable': {'color': '#5a5d60'},
    'reflector': {'color': '#cdd0d0'},
    'lente': {'color': '#e4e8e8', 'glow': {'color': '#fff0dc', 'intensity': 1.6}},
}

r3 = lambda v: round(v, 3)
box = lambda at, size, look, **k: {'is': 'box', 'at': [r3(v) for v in at], 'size': [r3(v) for v in size], 'look': look, **k}
bar = lambda path, look, **k: {'is': 'bar', 'path': [[r3(v) for v in p] for p in path], 'look': look, **k}


def edge(s, x):
    """Dónde queda la cara de afuera de la barrera del lado `s` a la altura x, y hacia dónde va ahí el puente (grados)."""
    line = sorted(local(*p) for p in SIDES[s][0])
    for (x0, z0), (x1, z1) in zip(line, line[1:]):
        if x <= x1 or (x1, z1) == line[-1]:
            g = (z1 - z0) / (x1 - x0)
            return z0 + g * (x - x0) + s * EDGE * math.hypot(1, g), math.degrees(math.atan(g))


def between(x):
    """Las caras de adentro de las dos barreras del parterre, a la altura x."""
    return [edge(s, x)[0] - s * 2 * EDGE for s in (-1, 1)]


# El parterre, de barrera a barrera: tierra con matas, y tapas de concreto al pie de los mástiles y en las puntas.
SOIL, CAP = 0.66, 0.86
BEDS = [(-15.5, -1.1), (1.1, 28.9), (31.1, 47.0)]
CAPS = [(-23.0, -15.5), (-1.1, 1.1), (28.9, 31.1), (47.0, 52.0)]


def median():
    parts = []
    for spans, look, y in ((BEDS, 'tierra', SOIL), (CAPS, 'muro', CAP)):
        for a, b in spans:
            n = max(1, round((b - a) / 5))
            xs = [a + (b - a) * k / n for k in range(n + 1)]
            ring = [[r3(x), r3(between(x)[0] - 0.05)] for x in xs] + [[r3(x), r3(between(x)[1] + 0.05)] for x in reversed(xs)]
            parts.append({'is': 'slab', 'ring': ring, 'y': [-1.3, y], 'top': look, 'side': 'muro', 'bottom': 'muro'})
    return parts


def mast(x):
    """El mástil: claro y liso abajo, oscuro y con collares donde nacen los tirantes, y la punta delgada."""
    radius = lambda y: 0.53 - 0.19 * y / LOOPS if y < LOOPS else 0.34 - 0.2 * (y - LOOPS) / (TIP - LOOPS)
    parts = [{'is': 'turned', 'at': [x, -0.4, 0], 'profile': [[0.53, 0], [r3(radius(WHITE)), WHITE + 0.4]], 'sides': 18, 'look': 'claro', 'solid': True}]
    parts.append({'is': 'turned', 'at': [x, WHITE, 0], 'profile': [[r3(radius(WHITE) - 0.03), 0], [r3(radius(LOOPS)), r3(LOOPS - WHITE)], [r3(radius(TIP)), r3(TIP - WHITE)], [0, r3(TIP - WHITE + 0.05)]], 'sides': 14, 'look': 'oscuro'})
    for k in range(RINGS):
        y = ring(k)
        r = radius(y)
        parts.append({'is': 'turned', 'at': [x, r3(y - 0.07), 0], 'profile': [[r3(r - 0.02), 0], [r3(r + 0.05), 0], [r3(r + 0.05), 0.14], [r3(r - 0.02), 0.14]], 'sides': 12, 'look': 'collar', 'near': True})
    parts.append(bar([[x, TIP, 0], [x, TIP + 1.6, 0]], 'collar', r=0.02, sides=5))
    for turn in (0, 90, 180, 270):  # los cuatro reflectores
        parts.append({'is': 'group', 'at': [x, LAMPS, 0], 'turn': turn, 'parts': [
            bar([[0.45, 0, 0], [0.95, 0.05, 0]], 'collar', r=0.03, sides=5, near=True),
            box([0.98, 0.08, 0], [0.34, 0.26, 0.42], 'reflector', open=True), box([0.98, 0.34, 0], [0.26, 0.02, 0.34], 'lente', open=True)]})
    return parts


RINGS = 27
ring = lambda k: WHITE + 0.5 + (LOOPS - WHITE - 0.6) * k / (RINGS - 1)  # los collares, de abajo hacia arriba


def arcade(s):
    """Una arcada: columnas sobre la barrera, la viga, los dientes de encima, el pico hacia el este y los puntales de las puntas."""
    parts, first = [], SIDES[s][1]
    xs = [first + BAY * k for k in range(COLUMNS)]
    mid = lambda x: edge(s, x)[0] - s * 0.33  # el eje de la arcada: por dentro asoma de la barrera
    across = lambda x: edge(s, x)[1] + 90
    def cut(x, outline, thick, look='gris', **k):
        """Una placa atravesada, con su perfil en (hacia afuera, alto)."""
        z, a = mid(x), math.radians(edge(s, x)[1])
        return {'is': 'plate', 'at': [r3(x + thick / 2 * math.cos(a)), 0, r3(z + thick / 2 * math.sin(a))], 'turn': r3(across(x)), 'outline': [[r3(u * s), r3(y)] for u, y in outline], 'thickness': thick, 'face': look, 'edge': look, **k}
    inner, outer = -DEPTH / 2, DEPTH / 2
    top = SOFFIT + BEAM
    for x in xs:
        parts.append(cut(x, [[inner, -0.6], [outer - 0.06, -0.6], [outer + 0.1, SOFFIT + 0.02], [inner, SOFFIT + 0.02]], 0.46, solid=True))
    line = [*xs, xs[-1] + 1.9]
    parts.append(bar([[x, SOFFIT + BEAM / 2, mid(x)] for x in line], 'gris', flat=[DEPTH, BEAM]))
    # Los dientes: dos por vano, altos del lado de la calle y bajando hacia el agua, con su filo.
    fins = [first + BAY / 2 * k for k in range(1, 2 * COLUMNS)]
    for x in fins:
        parts.append(cut(x, [[inner, top - 0.02], [outer + 0.75, top - 0.02], [outer + 0.75, top + 0.34], [inner, top + FIN]], 0.14))
        z = mid(x)
        a = math.radians(across(x))
        at = lambda u, y: [x + u * s * math.cos(a), y, z + u * s * math.sin(a)]
        parts.append(bar([at(inner - 0.02, top + 0.05), at(inner - 0.02, top + FIN + 0.03), at(outer + 0.75, top + 0.38)], 'filo', r=0.022, sides=4, near=True))
    # Los reflectores entre los dientes.
    for k, x in enumerate(fins):
        for d in ((0.55, 1.05) if k % 5 else (0.8,)):
            wide = 0.34 if k % 5 else 0.8
            parts.append(box([x + d, top + 0.12, mid(x + d) - s * 0.1], [wide, 0.24, 0.3], 'reflector', open=True, near=True))
    # La punta este: la viga sale 1,9 m, sube hasta el alto de los dientes, y de ahí nace el pico, que se abre hacia el agua y se afina.
    end = first - 1.9
    a, full = edge(s, first)[1], top + FIN
    parts.append({'is': 'plate', 'at': [r3(first), 0, r3(mid(first) + DEPTH / 2)], 'turn': r3(a), 'outline': [[-1.9, SOFFIT], [0.1, SOFFIT], [0.1, r3(full)], [-1.9, r3(full)]], 'thickness': DEPTH, 'face': 'gris', 'edge': 'gris'})
    parts.append(box([first - 0.8, SOFFIT + 0.35, mid(first - 0.8) - s * DEPTH / 2], [0.62, 0.8, 0.05], 'filo', open=True))
    way = math.radians(180 - 40 * s)
    tip = lambda u, side: [end + u * math.cos(way) - side * math.sin(way), mid(end) + u * math.sin(way) + side * math.cos(way)]
    at = tip(-0.25, 0.25)
    rise = [[0, SOFFIT], [2.6, SOFFIT + 0.6], [2.6, SOFFIT + 0.72], [3.3, SOFFIT + 0.88], [3.3, SOFFIT + 0.98], [BEAK, SOFFIT + 1.1], [BEAK, full - 0.12], [0, full]]
    parts.append({'is': 'plate', 'at': [r3(at[0]), 0, r3(at[1])], 'turn': r3(math.degrees(way)), 'outline': [[r3(u), r3(y)] for u, y in rise], 'thickness': 0.5, 'face': 'gris', 'edge': 'gris'})
    # Los puntales: bajan inclinados desde la punta de la viga hasta el pie de la última columna de cada lado.
    for x, d in ((xs[0], -1), (xs[-1], 1)):
        reach = 1.9
        parts.append({'is': 'plate', 'at': [r3(x), 0, r3(mid(x) + 0.25)], 'turn': r3(edge(s, x)[1]), 'outline': [[d * u, y] for u, y in ([0.15, 0.3], [0.62, 0.3], [reach, SOFFIT - 0.45], [reach, SOFFIT + 0.05], [reach - 0.75, SOFFIT + 0.05])][::d], 'thickness': 0.5, 'face': 'gris', 'edge': 'gris'})
    # De dónde salen los tirantes: del pico, del bloque de la punta y de cada diente.
    heads = [(*tip(u, 0), full - 0.1 * u / BEAK) for u in (BEAK - 0.15, 2.7, 1.3)] + [(end + 0.9, mid(end), full)] + [(x, mid(x) - s * 0.2, full) for x in fins]
    return parts, [(x, y, z) for x, z, y in heads]


# Los balcones de media luna, hacia el agua: de dónde a dónde van por el puente, y hasta dónde llega la vereda y la punta (m desde el eje del parterre).
BALCONIES = {1: (-7.7, 30.0), -1: (0.6, 39.0)}
WALK, BELLY = 16.3, 20.8


def balcony(s):
    """El piso de la vereda en ese tramo y el balcón, a rayas claras y granates, con su baranda. Devuelve también su física y dónde la vereda va sin borde."""
    x0, x1 = BALCONIES[s]
    half, mid = (x1 - x0) / 2, (x0 + x1) / 2
    sag = BELLY - WALK
    radius = (half ** 2 + sag ** 2) / (2 * sag)
    out = lambda x: BELLY - radius + math.sqrt(max(0, radius ** 2 - (x - mid) ** 2))
    near = lambda x: abs(edge(s, x)[0]) + 0.02
    level, n = 0.03, 24
    xs = [x0 + (x1 - x0) * k / n for k in range(n + 1)]
    ring = [[r3(x), r3(s * out(x))] for x in xs] + [[r3(x), r3(s * near(x))] for x in xs[::-6]]
    parts = [{'is': 'slab', 'ring': ring, 'y': [-0.45, level], 'top': 'baldosa', 'side': 'muro', 'bottom': 'muro'}]
    # Las rayas, abiertas en abanico desde la vereda.
    for k in range(1, 20):
        a = x0 + (x1 - x0) * (k + 0.1) / 20
        fan = lambda x, z: x + (x - mid) * 0.1 * (z - near(x)) / (BELLY - 12)
        far = lambda x: out(min(x1, max(x0, fan(x, out(x))))) - 0.25
        wide = 0.95 if k % 4 else 0.6
        quad = [[a, near(a) + 0.05], [a + wide, near(a + wide) + 0.05], [fan(a + wide, far(a + wide)), far(a + wide)], [fan(a, far(a)), far(a)]]
        parts.append({'is': 'slab', 'ring': [[r3(x), r3(s * z)] for x, z in quad], 'y': [0, level + 0.012], 'top': ('rayaCrema', 'rayaGranate', 'rayaGranate', 'rayaGris')[k % 4], 'open': True})
    # La baranda granate, por el arco y por las dos puntas hasta la vereda.
    line = [[x0 + 0.12, 15.1], *([x, out(x) - 0.15] for x in [x0 + 0.12, *xs[1:-1], x1 - 0.12]), [x1 - 0.12, 15.1]]
    post, solids, left = 2.3, [], 0
    for (ax, az), (bx, bz) in zip(line, line[1:]):
        run = math.hypot(bx - ax, bz - az)
        solids.append({'box': [r3((ax + bx) / 2), r3(s * (az + bz) / 2), r3(run / 2), 0.15, r3(math.degrees(math.atan2(s * (bz - az), bx - ax)))], 'y': [-0.3, 1.1]})
        while left < run:
            x, z = ax + (bx - ax) * left / run, s * (az + (bz - az) * left / run)
            parts.append({'is': 'turned', 'at': [r3(x), 0, r3(z)], 'profile': [[0.085, 0], [0.085, 0.9]], 'sides': 6, 'look': 'granate'})
            parts.append({'is': 'turned', 'at': [r3(x), 0.86, r3(z)], 'profile': [[0.095, 0], [0.095, 0.2], [0, 0.2]], 'sides': 6, 'look': 'collarin'})
            left += post
        left -= run
    for up, r in ((0.98, 0.055), (0.64, 0.035), (0.34, 0.035)):
        parts.append(bar([[x, up, s * z] for x, z in line], 'granate', r=r, sides=6))
    hole = [world(x, s * z) for x, z in ((x0, 8.6), (x1, 8.6), (x1, 17.5), (x0, 17.5))]
    return parts, solids, hole


def stays(heads):
    """Cada collar de un mástil tira de un diente: el más alto, del más cercano a su mástil hacia afuera; el más bajo, del otro extremo. De ahí el alabeo de las dos velas."""
    parts = []
    for m, order in ((MASTS[0], heads), (MASTS[1], heads[::-1])):
        for k, (x, y, z) in enumerate(order):
            up = ring((RINGS - 1) * (1 - k / (len(order) - 1)))
            parts.append(bar([[x, y, z], [m, up, math.copysign(0.35, z)]], 'cable', r=0.02, sides=3))
    return parts


sides = {s: arcade(s) for s in (1, -1)}
balconies = {s: balcony(s) for s in (1, -1)}
file = {
    'name': 'Mástiles y arcadas del Puente del Velero',
    'generated': 'config/sites/puente-velero/build.py',
    'sources': [
        'Forma, color y alturas: fotos de kaart_2 en Mapillary, 2023-04-12, CC BY-SA 4.0 (786618499494309, 753920026087888, 186423634272512, 917296072749583, 1301332753749497), con sus difuminados. Alturas ±6 %',
        'Planta: aérea de Esri World Imagery (solo para medir) y las dos calzadas de los datos (OpenStreetMap)',
        'Estimado: qué collar tira de qué diente en el medio de cada vela, y el grueso de los tirantes (más gruesos que los de verdad, para que se vean)',
    ],
    'origin': list(AT),
    'opens': [balconies[s][2] for s in (1, -1)],
    'near': 170,
    'wall': 0.3,
    'finishes': {},
    'looks': LOOKS,
    'buildings': [
        {'id': 'mastil-este', 'base': DECK, 'at': list(AT), 'turn': TURN, 'parts': mast(MASTS[0])},
        {'id': 'mastil-oeste', 'base': DECK, 'at': list(AT), 'turn': TURN, 'parts': mast(MASTS[1])},
        {'id': 'parterre', 'base': DECK, 'at': list(AT), 'turn': TURN, 'parts': median()},
        {'id': 'arcada-norte', 'base': DECK, 'at': list(AT), 'turn': TURN, 'parts': sides[1][0]},
        {'id': 'arcada-sur', 'base': DECK, 'at': list(AT), 'turn': TURN, 'parts': sides[-1][0]},
        *({'id': f'balcon-{name}', 'base': DECK, 'at': list(AT), 'turn': TURN, 'parts': balconies[s][0], 'solids': balconies[s][1]} for s, name in ((1, 'norte'), (-1, 'sur'))),
        {'id': 'vela-norte', 'base': DECK, 'at': list(AT), 'turn': TURN, 'parts': stays(sides[1][1])},
        {'id': 'vela-sur', 'base': DECK, 'at': list(AT), 'turn': TURN, 'parts': stays(sides[-1][1])},
    ],
    'lights': [],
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

# Las matas del parterre: tupidas, de hoja chica y con alguna rama que se escapa (fotos A y B). Su alto se da sobre el fondo del estero.
rnd, plants = random.Random('velero'), {}
LIFT = round(100 * (DECK + SOIL - BED))

for a, b in BEDS:
    x = a + 0.5
    while x < b - 0.4:
        lo, hi = between(x)
        kind, wide = rnd.choices([('ixora', 11), ('matorral', 11), ('croto', 9)], [5, 3, 1.4])[0]
        px, pz = world(x, (lo + hi) / 2 + rnd.uniform(-0.2, 0.2) * (hi - lo - 0.6))
        plants.setdefault(kind, []).append([px, pz, rnd.randrange(360), wide + rnd.randrange(4), rnd.randrange(7, 12) if kind != 'croto' else 0, LIFT])
        x += rnd.uniform(0.62, 0.95)
PLANTS.write_text('{"note": "Lo escribe config/sites/puente-velero/build.py. De la foto: el largo del macizo y su alto (±0,2 m); estimado: la especie.", "plants": {\n' + ',\n'.join(f'  "{k}": {one(v)}' for k, v in sorted(plants.items())) + '\n}}\n')
json.loads(PLANTS.read_text())
