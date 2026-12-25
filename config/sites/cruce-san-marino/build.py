#!/usr/bin/env python3
"""El cruce peatonal frente a San Marino: la isla con su franja pintada, el macetero amarillo, la caseta del mural y las pilas pintadas del viaducto (tipo `pavilion`).

  python3 config/sites/cruce-san-marino/build.py      (sin dependencias; escribe config/sites/cruce-san-marino.json y config/grounds/plants/cruce-san-marino.json)

Fotos: Blackberry_ en Mapillary, 5 sep 2026. La isla y su bordillo son los de las calles del juego, que calzan con la aérea (±0,5 m).
Marco: metros del mundo desde (-2910, -500), x al este y z al sur; y = 0 es el suelo ahí (5,54 m) y todo sigue su pendiente.
"""
import json
import math
import pathlib
import random

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT, PLANTS = ROOT / 'config/sites/cruce-san-marino.json', ROOT / 'config/grounds/plants/cruce-san-marino.json'
AT, LEVEL, SLOPE = (-2910.0, -500.0), 5.54, (0.0049, -0.0219)
TOP = 0.19  # la isla sobre el suelo: un par de dedos más que la vereda del juego
# El borde de la isla, a 30 cm de la calzada: la punta, la esquina, el lado de la avenida y el de la vía de giro.
TIP, CORNER, BEND, FAR = (-0.95, -10.2), (6.9, -5.0), (6.9, -2.9), (-6.3, 14.4)
SLIP = [(-0.95, -10.2), (-1.05, -4.8), (-1.95, -1.3), (-3.2, 1.5), (-5.9, 5.3), (-9.6, 8.3)]
# Las pilas del juego en este tramo (centro y radio 0,65), de a pares: norte y sur del tablero.
PIERS = [((-8.27, -0.89), (-13.37, 4.41)), ((11.46, 26.86), (16.24, 21.2)), ((-27.55, -20.23), (-32.85, -14.98))]

LOOKS = {
    'adoquin': {'color': '#75706a', 'pattern': 'pavers', 'scale': [0.78, 0.44]},
    'cemento': {'color': '#a19b91', 'pattern': 'stucco'},
    'amarillo': {'color': '#b98e2a'},
    'negro': {'color': '#34332f'},
    'pAzul': {'color': '#4a5a7d', 'pattern': 'stucco'},
    'pVerde': {'color': '#4f7062', 'pattern': 'stucco'},
    'pOcre': {'color': '#8e7a5c', 'pattern': 'stucco'},
    'pCrema': {'color': '#ab9b7c', 'pattern': 'stucco'},
    'pRojo': {'color': '#7b4f47', 'pattern': 'stucco'},
    'pBlanco': {'color': '#aaa69d', 'pattern': 'stucco'},
    'macetero': {'color': '#c29f30'},
    'macetero2': {'color': '#3a5788'},
    'trazo': {'color': '#ece3bd'},
    'letra': {'color': '#5a3a1c'},
    'tierra': {'color': '#4d3b2b', 'pattern': 'soil'},
    'noche': {'color': '#23262f'},
    'nieve': {'color': '#d9dcda'},
    'monte': {'color': '#467689'},
    'loma': {'color': '#6a8455'},
    'pila': {'color': '#2f3f63', 'pattern': 'stucco'},
    'sol': {'color': '#c4843c'},
    'claro': {'color': '#d5cfa9'},
    'casa': {'color': '#b59545'},
    'casa2': {'color': '#5f8056'},
    'teja': {'color': '#a34a34'},
    'graffiti': {'color': '#e0b21c'},
}

ground = lambda x, z: SLOPE[0] * x + SLOPE[1] * z
parts = []


def slab(ring, y0, y1, look, **k):
    """Una losa que sigue el suelo; el contorno, en cualquier sentido."""
    area = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:] + ring[:1]))
    parts.append({'is': 'slab', 'ring': [list(p) for p in (ring if area > 0 else ring[::-1])], 'y': [y0, y1], 'slope': list(SLOPE), 'top': look, **k})


def plate(at, normal, outline, look, thick=0.03, **k):
    """Una figura plana pintada en una pared: `at` es el pie de su eje y `normal` hacia dónde mira."""
    parts.append({'is': 'plate', 'at': at, 'turn': math.degrees(math.atan2(-normal[0], normal[1])), 'outline': outline, 'thickness': thick, 'face': look, 'edge': look, 'open': True, 'near': True, **k})


# 1. La isla: adoquín de seis lados, hasta pasar el viaducto.
slab([TIP, CORNER, BEND, FAR, *SLIP[:0:-1]], -0.5, TOP, 'adoquin', side='cemento', floor=True)

# 2. La franja pintada: cuatro hileras de retazos cortados al sesgo, a lo largo del borde de la avenida.
ROWS = [(0.0, 0.6), (0.6, 1.35), (1.35, 2.15), (2.15, 2.8)]  # de afuera hacia adentro
LONGS = [(3.2, 5.0), (2.4, 4.4), (1.3, 2.8), (1.0, 2.0)]  # los de afuera son más largos
PAINTS = ['pAzul', 'pVerde', 'pOcre', 'pCrema', 'pRojo', 'pBlanco']


def strip(a, b, start, end, seed, wide=1.0):
    """Los retazos por el borde de `a` a `b`, entre `start` y `end` metros."""
    rnd, long = random.Random(seed), math.dist(a, b)
    d = ((b[0] - a[0]) / long, (b[1] - a[1]) / long)
    n = (-d[1], d[0])  # hacia adentro: el borde va con la isla a su derecha
    wave = lambda s, v: v + (0.2 * math.sin(s * 0.62 + v * 1.7) if 0.1 < v < 2.7 else 0)
    spot = lambda s, v: (round(a[0] + d[0] * s + n[0] * (0.45 + v * wide), 2), round(a[1] + d[1] * s + n[1] * (0.45 + v * wide), 2))
    above = []
    for row, ((v0, v1), (short, most)) in enumerate(zip(ROWS, LONGS)):
        s, lean, colour, here = start, 0.0, None, []
        while s < end - 0.3:
            t = min(end, s + rnd.uniform(short, most))
            if end - t < short * 0.6:
                t = end
            next_ = 0.0 if t == end else rnd.uniform(-0.75, 0.75)
            busy = {colour} | {c for x0, x1, c in above if x0 < t and x1 > s}
            colour = rnd.choice([c for c in PAINTS if c not in busy] or [c for c in PAINTS if c != colour])
            here.append((s, t, colour))
            lo, hi = s + lean, t + next_
            slab([spot(s, wave(s, v0)), spot(t, wave(t, v0)), spot(hi, wave(hi, v1)), spot(lo, wave(lo, v1))], TOP - 0.05, TOP + 0.015, colour, open=True)
            s, lean = t, next_
        above = here


strip(TIP, CORNER, 3.6, 7.2, 5, wide=0.6)
strip(BEND, FAR, 0.0, 21.0, 11)

# 3. El bordillo de la vía de giro, amarillo y negro.
long, segments = 0.0, []
for a, b in zip(SLIP, SLIP[1:]):
    d = math.dist(a, b)
    n = max(1, round(d / 0.95))
    for k in range(n):
        p, q = [a[i] + (b[i] - a[i]) * k / n for i in (0, 1)], [a[i] + (b[i] - a[i]) * (k + 1) / n for i in (0, 1)]
        segments.append((p, q))
for k, (p, q) in enumerate(segments):
    mid = [(p[i] + q[i]) / 2 for i in (0, 1)]
    parts.append({'is': 'box', 'at': [mid[0], ground(*mid) - 0.1, mid[1]], 'size': [math.dist(p, q) + 0.01, 0.1 + TOP + 0.02, 0.24], 'look': ('amarillo', 'negro')[k % 2], 'turn': math.degrees(math.atan2(q[1] - p[1], q[0] - p[0])), 'open': True})


# 4. Los maceteros: 1,5 m de alto y casi lo mismo de ancho, con su arbolito.
def pot(x, z, look, said=None, face=0.0):
    y = ground(x, z) + TOP
    parts.append({'is': 'turned', 'at': [x, y - 0.1, z], 'profile': [[0.78, 0], [0.78, 1.6], [0.66, 1.6], [0.66, 1.42], [0, 1.42]], 'look': look, 'sides': 20, 'solid': True})
    parts.append({'is': 'turned', 'at': [x, y, z], 'profile': [[0.66, 1.33], [0, 1.33]], 'look': 'tierra', 'sides': 12, 'near': True})
    for k in range(32):  # los trazos claros que lo cubren, en zigzag
        a, row = math.radians(k * 22.5 + (11 if k > 15 else 0)), k // 16
        low, high = (0.1, 0.5) if row == 0 else (1.05, 1.42)
        p, q = (low, high) if k % 2 else (high, low)
        c, s, c2, s2 = math.cos(a), math.sin(a), math.cos(a + 0.36), math.sin(a + 0.36)
        parts.append({'is': 'bar', 'path': [[x + 0.785 * c, y + p, z + 0.785 * s], [x + 0.785 * c2, y + q, z + 0.785 * s2]], 'r': 0.022, 'sides': 4, 'look': 'trazo', 'open': True, 'near': True})
    if said:
        a = math.radians(face)
        parts.append({'is': 'letters', 'text': said, 'font': 'bold', 'height': 0.27, 'depth': 0.02, 'at': [x + 0.8 * math.cos(a), y + 0.78, z + 0.8 * math.sin(a)], 'turn': 0, 'flush': True, 'spacing': 0.02, 'face': 'letra', 'side': 'letra', 'near': True, 'curve': [x, z, 0.8]})
    return y


POTS = [(0.2, -7.5, 'macetero', 'Guayaquil', -98), (-7.0, 9.0, 'macetero2', None, 0)]
heights = [pot(*p) for p in POTS]

# 5. La caseta: el cajón de concreto pegado al viaducto, con un mural de montañas de noche hacia el cruce.
d = (-0.208, 0.978)  # mira casi al norte: en las dos fotos se le ve el mural de frente y una franja del costado oeste
n = (-0.978, -0.208)
HUT = (-0.4, 0.2)
WIDE, DEEP, HIGH = 2.6, 2.4, 2.15
turn = math.degrees(math.atan2(n[1], n[0]))
y = ground(*HUT) + TOP
parts += [{'is': 'box', 'at': [HUT[0], y - 0.2, HUT[1]], 'size': [WIDE, HIGH + 0.2, DEEP], 'look': 'cemento', 'turn': turn, 'solid': True},
          {'is': 'box', 'at': [HUT[0], y + HIGH, HUT[1]], 'size': [WIDE + 0.24, 0.24, DEEP + 0.24], 'look': 'cemento', 'turn': turn}]
north = (-d[0], -d[1])
spot = lambda out, up=0.0, base=HUT, far=DEEP / 2, level=None: [base[0] + out[0] * (far + 0.03 + up), y if level is None else level, base[1] + out[1] * (far + 0.03 + up)]
W = WIDE / 2 - 0.06
plate(spot(north), north, [[-W, 0.05], [W, 0.05], [W, HIGH - 0.02], [-W, HIGH - 0.02]], 'noche')
plate(spot(north, 0.02), north, [[-W, 0.7], [-0.75, 1.35], [-0.35, 1.05], [0.15, 1.82], [0.55, 1.25], [0.85, 1.5], [W, 1.1], [W, 0.6], [-W, 0.6]][::-1], 'monte')
plate(spot(north, 0.04), north, [[-0.12, 1.4], [0.15, 1.82], [0.38, 1.49], [0.22, 1.42], [0.1, 1.5]][::-1], 'nieve')
plate(spot(north, 0.04), north, [[0.7, 1.36], [0.85, 1.5], [1.03, 1.29], [0.88, 1.33]][::-1], 'nieve')
plate(spot(north, 0.05), north, [[-W, 0.05], [W, 0.05], [W, 0.85], [0.5, 0.62], [-0.2, 0.95], [-0.8, 0.7], [-W, 0.95]], 'loma')
plate(spot(north, 0.07), north, [[-W, 0.05], [W, 0.05], [W, 0.36], [0.2, 0.28], [-0.5, 0.42], [-W, 0.3]], 'nieve')
side = n
D = DEEP / 2 - 0.06
plate(spot(side, 0, far=WIDE / 2), side, [[-D, 0.05], [D, 0.05], [D, HIGH - 0.02], [-D, HIGH - 0.02]], 'pila')
for ring in ([[-0.75, 0.35], [-0.35, 0.35], [-0.2, 1.0], [-0.5, 1.75], [-0.8, 1.2]], [[-0.1, 0.4], [0.25, 0.4], [0.3, 1.1], [0.05, 1.7], [-0.15, 1.1]], [[0.4, 0.35], [0.85, 0.5], [0.8, 1.3], [0.55, 1.75], [0.42, 1.0]]):  # letras de grafiti, sin que digan nada
    plate(spot(side, 0.02, far=WIDE / 2), side, ring, 'graffiti')

# 6. La jardinera baja detrás de la caseta.
bed = [(-2.4, 2.7), (-0.3, 2.9), (-3.8, 7.5), (-5.1, 6.4)]
slab(bed, TOP - 0.1, TOP + 0.48, 'tierra', side='cemento')


# 7. Las pilas: una caja pintada alrededor de cada columna, con un sol sobre casas de cerro en sus dos caras anchas.
def pier(x, z, out, seed):
    rnd = random.Random(seed)
    base = ground(x, z)
    t = math.degrees(math.atan2(-out[0], out[1]))
    parts.append({'is': 'box', 'at': [x, base - 0.3, z], 'size': [1.62, 4.1, 1.42], 'look': 'pila', 'turn': t, 'solid': True})
    for sign in (1, -1):
        o = (out[0] * sign, out[1] * sign)
        at = lambda up: [x + o[0] * (0.71 + up), base, z + o[1] * (0.71 + up)]
        round_ = lambda r, cy: [[r * math.cos(math.radians(a)), cy + r * math.sin(math.radians(a))] for a in range(0, 360, 30)]
        plate(at(0.03), o, round_(0.62, 2.95), 'claro')
        plate(at(0.05), o, round_(0.47, 2.95), 'sol')
        left = -0.78
        for k in range(4):
            w, h = rnd.uniform(0.34, 0.44), rnd.uniform(0.95, 1.75)
            right = min(0.78, left + w)
            plate(at(0.06 + 0.01 * (k % 2)), o, [[left, 0.55], [right, 0.55], [right, h], [left, h]], ('casa', 'claro', 'casa2', 'casa')[(k + seed) % 4])
            plate(at(0.08), o, [[left - 0.03, h], [right + 0.03, h], [(left + right) / 2, h + 0.3]], 'teja')
            plate(at(0.08), o, [[left + 0.1, h - 0.42], [left + 0.22, h - 0.42], [left + 0.22, h - 0.2], [left + 0.1, h - 0.2]], 'noche')
            left = right
        plate(at(0.04), o, [[-0.8, 0.0], [0.8, 0.0], [0.8, 0.55], [-0.8, 0.55]], 'casa2')


for k, (a, b) in enumerate(PIERS):
    long = math.dist(a, b)
    across = ((b[0] - a[0]) / long, (b[1] - a[1]) / long)
    along = (-across[1], across[0])
    pier(*a, along, 3 * k + 1)
    pier(*b, along, 3 * k + 2)

world = lambda x, z: [round(AT[0] + x, 2), round(AT[1] + z, 2)]
rnd, plants = random.Random('cruce'), {}
put = lambda kind, x, z, wide, high, over: plants.setdefault(kind, []).append([*world(x, z), rnd.randrange(360), wide, high, round(over * 100)])  # ancho y alto en decímetros; altura sobre el suelo del juego
for x, z, *_ in POTS:
    put('ficus', x, z, 25, 26, TOP + 1.3)
for k in range(16):
    u, v = (k // 2 + 0.5) / 8, 0.28 + 0.44 * (k % 2)
    a, b = [bed[0][i] + (bed[3][i] - bed[0][i]) * u for i in (0, 1)], [bed[1][i] + (bed[2][i] - bed[1][i]) * u for i in (0, 1)]
    put(('sansevieria', 'cordyline', 'hoja_ancha')[k % 3], a[0] + (b[0] - a[0]) * v, a[1] + (b[1] - a[1]) * v, rnd.randrange(8, 11), rnd.randrange(8, 11), TOP + 0.46)

file = {
    'name': 'Cruce de San Marino',
    'generated': 'config/sites/cruce-san-marino/build.py',
    'sources': [
        'Franja pintada, adoquín y caseta: Blackberry_ en Mapillary, 38368451816131804, 1616284166869601, 1517753253489793 y 1418021306938482 (2026-09-05), CC BY-SA 4.0',
        'Macetero, bordillo, jardinera y pilas pintadas: Blackberry_ en Mapillary, 28293374513661924, 1772635437315187 y 1954872128517711 (2026-09-05), CC BY-SA 4.0',
        'La isla: las calles del juego, que calzan con la aérea de Esri World Imagery (±0,5 m)',
        'Supuesto: el sitio exacto del macetero y la caseta, por su tamaño en las fotos (±1,5 m); el dibujo de la franja, copiado a ojo; el mural de la caseta va sin sus personajes. Las pilas están donde las pone el juego, a unos 7 m de las de verdad',
    ],
    'origin': list(AT),
    'near': 90,
    'wall': 0.3,
    'finishes': {},
    'looks': LOOKS,
    'buildings': [{'id': 'cruceSanMarino', 'base': LEVEL, 'at': list(AT), 'turn': 0, 'parts': parts}],
}


def tidy(v):
    if isinstance(v, float):
        v = round(v, 3)
        return int(v) if v == int(v) else v
    if isinstance(v, dict):
        return {k: tidy(x) for k, x in v.items()}
    return [tidy(x) for x in v] if isinstance(v, (list, tuple)) else v


file = tidy(file)
file['buildings'][0]['parts'] = [{**p, 'slope': list(SLOPE)} if 'slope' in p else p for p in file['buildings'][0]['parts']]
one = lambda v: json.dumps(v, ensure_ascii=False, separators=(', ', ': '))
rows = []
for key, value in file.items():
    if key == 'buildings':
        blocks = ['  {' + ', '.join(f'"{k}": {one(v)}' for k, v in b.items() if k != 'parts') + ', "parts": [\n    ' + ',\n    '.join(map(one, b['parts'])) + ']}' for b in value]
        rows.append('"buildings": [\n' + ',\n'.join(blocks) + ']')
    elif key == 'looks':
        rows.append(f'"{key}": {{\n  ' + ',\n  '.join(f'"{k}": {one(v)}' for k, v in value.items()) + '}')
    else:
        rows.append(f'"{key}": {one(value)}')
OUT.write_text('{\n' + ',\n'.join(rows) + '\n}\n')
json.loads(OUT.read_text())
PLANTS.write_text('{"note": "Lo escribe config/sites/cruce-san-marino/build.py. De las fotos: los dos arbolitos de los maceteros y la jardinera; estimado: sus especies.", "plants": {\n' + ',\n'.join(f'  "{k}": {json.dumps(v)}' for k, v in plants.items()) + '}}\n')
json.loads(PLANTS.read_text())
print(OUT.name, len(parts), 'piezas', OUT.stat().st_size // 1024, 'kB;', sum(map(len, plants.values())), 'matas')
