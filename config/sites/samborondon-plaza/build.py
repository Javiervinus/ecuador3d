#!/usr/bin/env python3
"""Samborondón Plaza, km 1,7 de la avenida (tipo `quarter`).

  python3 config/sites/samborondon-plaza/build.py      (sin dependencias; escribe config/sites/samborondon-plaza.json, y su
                                                        vereda: config/grounds/zones/ y config/grounds/plants/samborondon-plaza.json)

Todo se mide sobre dos frentes que se cruzan en la esquina sureste: `east` (el de la avenida, hacia el norte) y
`south` (el del parqueo, hacia el oeste), en metros desde ese cruce. Las medidas salen de una foto de frente
(Mapillary 3400260546914138, 44,7 m, 15,7 px por grado) y el alto coincide con el de los datos (21,4 m).
"""
import json
import math
import pathlib
import random
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'pipeline'))
from relief import ground  # noqa: E402

OUT = ROOT / 'config/sites/samborondon-plaza.json'
BASE = 5.85
RAISE = json.loads((ROOT / 'config/pavement.json').read_text())['raise']['height']
SO, V, NE, NO = (944.0, -4073.0), (973.0, -4086.0), (976.0, -4144.0), (924.0, -4119.0)

# Pisos: la planta baja y cinco corridas de vidrio, cada una sobre su franja.
PB, SILL, STEP, GLASS, TOP = 3.2, 4.9, 3.1, 1.75, 21.4
BAND = STEP - GLASS
LOW, MID = SILL + STEP + GLASS, SILL + 3 * STEP + GLASS  # hasta dónde llega cada macizo: 9,75 y 15,95
glassy = lambda k: SILL + STEP * k
band = lambda k: glassy(k) - BAND  # la franja al pie de la corrida k

# A lo largo del frente de la avenida: radio de la esquina, ondas de los balcones, portal y cuerpo del norte.
R_SE, R_NE = 7.0, 4.0
WAVES = [6.5, 13.0, 19.5, 26.0]
PORTAL, RECESS, WINDOW, DEEP = (31.0, 42.6), 47.3, (48.4, 51.2), 5.0
PORTAL_S = (13.0, 22.5)
# El lado norte: el cuerpo oscuro dobla la esquina y desde aquí vuelven las franjas blancas, con ondas en el cuarto piso.
NORTH, WAVES_N = 16.0, [17.0, 23.5, 30.0, 36.5, 43.0]


def unit(a, b):
    d = math.dist(a, b)
    return ((b[0] - a[0]) / d, (b[1] - a[1]) / d)


def front(origin, d, n):
    return lambda s, o=0.0: [origin[0] + d[0] * s + n[0] * o, origin[1] + d[1] * s + n[1] * o]


dE, dS = unit(V, NE), unit(V, SO)
east = front(V, dE, (-dE[1], dE[0]))
south = front(V, dS, (dS[1], -dS[0]))
dN = unit(NE, NO)
north = front(NE, dN, (-dN[1], dN[0]))
LE, LS = math.dist(V, NE), math.dist(V, SO)


def fillet(a, b, r):
    """Largo de cada tangente y comba del arco de una esquina entre dos rumbos."""
    turn = math.acos(max(-1, min(1, a[0] * b[0] + a[1] * b[1])))
    return r * math.tan(turn / 2), math.tan(turn / 4), turn


T1, B1, A1 = fillet((-dS[0], -dS[1]), dE, R_SE)
T2, B2, _ = fillet(dE, dN, R_NE)


def arc_length(r, turn, step=1.3):
    n = max(4, math.ceil(turn * r / step))
    return 2 * r * math.sin(turn / n / 2) * n


ARC = arc_length(R_SE, A1)
END = LE - T2

COLORS = {
    'blanco': '#cfccc4', 'marron': '#5a4847', 'balcon': '#836c63', 'cuerpo': '#4c3f3f', 'columna': '#4a3b39',
    'letra': '#77787a', 'techo': '#8d8b86', 'equipo': '#a9a9a5', 'lamas': '#5a4a48', 'totem': '#c9cbcc', 'panel': '#3a3d42', 'baranda': '#9fc0c8', 'bolardo': '#1f2022',
}
WARM = {'color': '#ffe9c8', 'intensity': 0.7}
FINISHES = {
    'glass': {'roughness': 0.1, 'metalness': 0.35},
    'rails': {'roughness': 0.3, 'metalness': 0.6, 'cutout': True},
    'railGlass': {'roughness': 0.05, 'metalness': 0.1, 'opacity': 0.35},
}
GLASSES = {
    'azul': {'color': '#2f7fb4', 'tone': 0.75, 'finish': 'glass', 'share': 0.16, 'glow': WARM, 'ao': [1, 0.8]},
    'sala': {'color': '#2c3a40', 'tone': 0.6, 'finish': 'glass', 'share': 0.7, 'glow': {'color': '#fff1d6', 'intensity': 1.1}, 'ao': [0.9, 0.6]},
}
OPENINGS = {
    'cinta': {'w': 0, 'h': GLASS, 'sill': 0, 'reveal': 0.12, 'glass': 'azul', 'panes': [1, 1]},
    'honda': {'w': 0, 'h': GLASS, 'sill': 0, 'reveal': 0.7, 'glass': 'azul', 'panes': [2, 1], 'jamb': 'blanco'},
    'suelta': {'w': 0, 'h': GLASS, 'sill': 0, 'reveal': 0.18, 'glass': 'azul', 'panes': [2, 1]},
    'ventanuco': {'w': 0, 'h': 0.6, 'sill': 0.7, 'reveal': 0.15, 'glass': 'azul', 'panes': [1, 1]},
    'local': {'w': 0, 'h': PB - 0.1, 'sill': 0.1, 'reveal': 0.35, 'glass': 'sala', 'panes': [1, 1]},
    'vestibulo': {'w': 0, 'h': 3.0, 'sill': 0.05, 'reveal': 0.15, 'glass': 'sala', 'panes': [2, 1]},
    'portal': {'w': 0, 'h': 2.0, 'sill': 0, 'reveal': 0.15, 'glass': 'azul', 'panes': [1, 1]},
}


def row(y, spans, name, pane=2.5):
    return {'y': y, 'h': STEP, 'spans': [[a, b, max(1, round((b - a) / pane))] for a, b in spans], 'seq': [name]}


def belt(y, h, out, color, at=None, faces='tbe'):
    return {'y': y, 'h': h, 'out': out, 'color': color, 'faces': faces, **({'at': at} if at else {})}


def eave(k, out, color, at, white=True):
    """Franja que vuela, con el cielo raso blanco."""
    y = band(k)
    return [belt(y, BAND, out, color, at), *([belt(y - 0.05, 0.05, out - 0.06, 'blanco', at, 'b')] if white else [])]


def punched(floors):
    """El lado norte del cuerpo oscuro: dos columnas de ventanas chicas y un ventanuco por piso."""
    return [row(glassy(k), [(a, a + w)], name, 9) for k in floors for a, w, name in ((1.4, 1.6, 'suelta'), (4.8, 1.6, 'suelta'), (7.6, 0.6, 'ventanuco'))]


def bands(floors):
    return [row(glassy(k), [(0, LN - NORTH - 0.6)], 'cinta') for k in floors]


# ------------------------------------------------------------------ los macizos

corner = [[*south(T1), B1], east(T1)]
tail = [[*east(END), B2], north(T2), north(NORTH), list(NO)]
LN = math.dist(NE, NO)
run = lambda s: (LS_FROM - T1) + ARC + (s - T1)  # de metros del frente este a metros de la cara corrida que empieza en `LS_FROM` del frente sur

# Abajo: los dos portales son muescas en la planta.
low = {
    'ring': [list(SO), south(PORTAL_S[1]), south(PORTAL_S[1], -DEEP), south(PORTAL_S[0], -DEEP), south(PORTAL_S[0]), *corner,
             east(PORTAL[0]), east(PORTAL[0], -DEEP), east(PORTAL[1], -DEEP), east(PORTAL[1]), *tail],
    'y': [0, LOW], 'color': 'blanco', 'roof': 'techo',
}
LS_FROM = PORTAL_S[0]
length = run(PORTAL[0])
low['faces'] = [
    {'edges': [0], 'add': {'color': 'cuerpo', 'rows': [row(glassy(k), [(1.6, LS - PORTAL_S[1] - 1.6)], 'suelta', 3) for k in (0, 1)]}},
    {'edges': [4, 5, 6], 'smooth': True, 'add': {
        'rows': [row(0, [(0.6, length - 0.9)], 'local', 2.8), *(row(glassy(k), [(0.9, length - 0.9)], 'cinta') for k in (0, 1))],
        'belts': [belt(PB + 0.1, BAND + 0.25, 0.3, 'blanco', [0.0, length])]}},
    *({'edges': [e], 'add': {'color': 'cuerpo', 'rows': [
        row(0, [(0.4, w - 0.4)], 'vestibulo'), *(row(y, [(w * 0.18, w * 0.82)], 'portal') for y in (4.35, 7.55))]}}
      for e, w in ((2, PORTAL_S[1] - PORTAL_S[0]), (8, PORTAL[1] - PORTAL[0]))),
    {'edges': [7]}, {'edges': [9], 'add': {'color': 'cuerpo'}},
    {'edges': [10, 11], 'smooth': True, 'add': {'color': 'cuerpo', 'rows': [
        row(0, [(0.8, WINDOW[1] - PORTAL[1])], 'local', 2.8),
        *(row(glassy(k), [(0.7, RECESS - PORTAL[1])], 'honda', 2.4) for k in (0, 1)),
        *(row(glassy(k), [(WINDOW[0] - PORTAL[1], WINDOW[1] - PORTAL[1])], 'suelta', 3) for k in (0, 1))]}},
    {'edges': [12], 'add': {'color': 'cuerpo', 'rows': punched((0, 1))}},
    {'edges': [13], 'add': {'rows': bands((0, 1))}},
    {'edges': [14], 'add': {'color': 'cuerpo'}},
]

mid = {'ring': [list(SO), south(PORTAL_S[1]), *corner, east(PORTAL[1]), *tail], 'y': [LOW, MID], 'color': 'blanco', 'roof': 'techo', 'soffit': 'blanco'}
LS_FROM = PORTAL_S[1]
length = run(PORTAL[1])
mid['faces'] = [
    {'edges': [0], 'add': {'color': 'cuerpo', 'rows': [row(glassy(k), [(1.6, LS - PORTAL_S[1] - 1.6)], 'suelta', 3) for k in (2, 3)]}},
    {'edges': [1, 2, 3], 'smooth': True, 'add': {'rows': [row(glassy(k), [(0.6, length)], 'cinta') for k in (2, 3)],
                                               'belts': [belt(band(2), BAND, 0.32, 'blanco', [run(PORTAL[0]) - 0.4, length]), belt(band(2), BAND, 0.32, 'blanco', [0, PORTAL_S[1] - PORTAL_S[0] + 0.4])]}},
    {'edges': [4, 5], 'smooth': True, 'add': {'color': 'cuerpo', 'rows': [
        *(row(glassy(k), [(0, RECESS - PORTAL[1])], 'honda', 2.4) for k in (2, 3)),
        *(row(glassy(k), [(WINDOW[0] - PORTAL[1], WINDOW[1] - PORTAL[1])], 'suelta', 3) for k in (2, 3))]}},
    {'edges': [6], 'add': {'color': 'cuerpo', 'rows': punched((2, 3))}},
    {'edges': [7], 'add': {'rows': bands((2, 3))}},
    {'edges': [8], 'add': {'color': 'cuerpo'}},
]

top = {'ring': [list(SO), *corner, *tail], 'y': [MID, TOP], 'color': 'cuerpo', 'roof': 'techo', 'soffit': 'blanco', 'parapet': [0.9, 0.25]}
LS_FROM = LS
top['faces'] = [
    {'edges': [0, 1, 2, 3], 'smooth': True, 'add': {
        'rows': [row(glassy(4), [(1.6, run(RECESS))], 'cinta'), row(glassy(4), [(run(WINDOW[0]), run(WINDOW[1]))], 'suelta', 3)],
        'belts': [*eave(4, 0.95, 'marron', [0.6, run(RECESS + 0.1)]), belt(TOP - 2.35 + 0.02, 2.33, 0.05, 'marron', [0, run(END)], '')]}},
    {'edges': [4], 'add': {'rows': punched((4,))}},
    {'edges': [5], 'add': {'color': 'blanco', 'rows': bands((4,)), 'belts': [belt(TOP - 2.35, 2.35, 0.05, 'marron', None, '')]}},
    {'edges': [6]},
]

# ------------------------------------------------------------------ balcones, voladizos y portal


def wave(a, b, y, sag):
    """Un balcón curvo de `a` a `b`: canto y antepecho marrones, cielo raso blanco."""
    chord = math.dist(a, b)
    d = unit(a, b)
    inside = lambda p: [p[0] + d[1] * 0.35, p[1] - d[0] * 0.35]
    ring = [[*a, 2 * sag / chord], b, inside(b), inside(a)]
    return ({'ring': ring, 'y': y - 0.04, 'h': 0.04, 'color': 'balcon', 'soffit': 'blanco'},
            {'ring': ring, 'y': [y + 0.2], 'slab': 0.2, 'color': 'balcon', 'rail': 'antepecho', 'edges': [0]})


def straight(k):
    return east(WAVES[k]), east(WAVES[k + 1]), 1.15


around = (south(5.6), east(WAVES[0]), 3.05)
side = (south(12.4), south(5.6), 1.1)
back = [(north(a), north(b), 1.15) for a, b in zip(WAVES_N, WAVES_N[1:])]
plates, balconies = [], []
for k, bays in ((0, [straight(0)]), (1, [straight(0)]), (2, [around, straight(0), straight(1)]), (3, [side, around, *(straight(i) for i in range(3)), *back])):
    for a, b, sag in bays:
        p, c = wave(a, b, band(k), sag)
        plates.append(p)
        balconies.append(c)


def canopy(s0, s1, k, out, r=1.3):
    """Voladizo macizo con la punta izquierda redonda."""
    y = band(k)
    plates.append({'ring': [[*east(s0, out - r), math.tan(math.pi / 8)], east(s0 + r, out), east(s1, out), east(s1, -0.2), east(s0, -0.2)], 'y': y, 'h': BAND, 'color': 'marron', 'soffit': 'blanco'})


canopy(PORTAL[0] + 0.2, RECESS + 0.25, 3, 1.5)
canopy(PORTAL[1] + 0.1, RECESS + 0.25, 2, 1.1, 1.0)
canopy(PORTAL[1] + 0.1, RECESS + 0.25, 1, 1.1, 1.0)


def box(f, s0, s1, o0, o1):
    return [f(s0, o1), f(s1, o1), f(s1, o0), f(s0, o0)]


for f, (a, b) in ((east, PORTAL), (south, PORTAL_S)):
    # Las dos pasarelas blancas que cruzan el portal, con la panza marrón curva del vestíbulo detrás.
    for y in (3.35, 6.55):
        plates.append({'ring': box(f, a - 0.05, b + 0.05, -DEEP, -1.9), 'y': y, 'h': 0.85, 'color': 'blanco'})
        w = (b - a) * 0.32
        m = (a + b) / 2
        ends = [f(m - w, -1.95), f(m + w, -1.95)]
        flip = f is south
        ring = [[*(ends[1] if flip else ends[0]), 2 * 0.95 / (2 * w)], ends[0] if flip else ends[1]]
        plates.append({'ring': ring, 'y': y - 0.3, 'h': 0.5, 'color': 'balcon', 'soffit': 'balcon'})
fins = [{'ring': box(east, RECESS - 0.05, RECESS + 0.25, -0.2, 1.05), 'y': y, 'h': GLASS, 'color': 'blanco'} for y in (glassy(2), glassy(3))]
plates += fins

posts = [{'at': [east(33.2, -0.75), east(40.2, -0.75), south(14.8, -0.75), south(20.7, -0.75)], 'y': [-0.6, LOW], 'size': [0.95], 'round': 18, 'color': 'columna'}]

# ------------------------------------------------------------------ la azotea

# Pérgola del lado norte: marco marrón con lamas hacia la avenida, sobre pilares.
P0, P1, Y = 30.0, LE - 5.2, TOP + 1.3
plates += [
    {'ring': [east(P0 + 4, -9.5), east(P0, -2.4), east(P1, -2.4), east(P1, -9.5)], 'y': Y, 'h': 0.8, 'color': 'marron', 'soffit': 'blanco'},
    {'ring': [east(P0 - 1.2, -0.5), east(P0 - 0.9, 0.0), [*east(P1, 0.0), math.tan(math.pi / 8)], east(P1 + 2.4, -2.4), east(P1, -2.4), east(P1, -0.5)], 'y': Y, 'h': 0.8, 'color': 'marron', 'soffit': 'blanco'},
]
n = 30
beams = [{'lines': [[[*east(s, -0.4)[:1], Y + 0.4, east(s, -0.4)[1]], [east(s, -2.5)[0], Y + 0.4, east(s, -2.5)[1]]] for s in (P0 + (P1 - P0) * (k + 0.5) / n for k in range(n))], 'size': [0.16, 0.3], 'color': 'lamas', 'far': True}]
posts.append({'at': [east(s, o) for s in (P0 + 1, 37.5, 44.5, P1 - 0.6) for o in (-1.4, -8.8)], 'y': [TOP - 0.9, Y], 'size': [0.4], 'color': 'marron', 'loose': True})
house = [{'ring': box(east, 15.5, 21.5, -10.5, -4.0), 'y': [TOP - 0.95, TOP + 2.3], 'color': 'cuerpo', 'roof': 'techo', 'ghost': True},
         {'ring': box(east, 26.0, 41.0, -24.0, -14.0), 'y': [TOP - 0.95, TOP + 1.6], 'color': 'equipo', 'roof': 'techo', 'ghost': True}]

# Los dos tótems de la entrada, sin las marcas de los locales.
totems = []
for s in (31.8, 42.4):
    totems.append({'ring': box(east, s - 0.22, s + 0.22, 4.0, 5.7), 'y': [0, 6.6], 'color': 'totem', 'roof': 'totem', 'faces': [{'edges': [e], 'add': {'belts': [belt(y, h, 0.02, 'panel', [0.2, -0.2], '') for y, h in ((3.6, 0.8), (4.7, 0.8), (5.7, 0.55))]}} for e in (1, 3)]})

# ------------------------------------------------------------------ la vereda

# El bordillo de la calzada en el juego (recta medida con heightmap.rise, ±0,2 m) y los bolardos negros a unos dos metros de él, uno cada 3,4 m.
curb = lambda z: 990.1 - (z + 4070) * 0.0595
for z in (-4088 - 3.4 * k for k in range(25)):
    x = curb(z) - 2.15
    y = ground(x, z) + RAISE - BASE
    posts.append({'at': [[x, z]], 'y': [y - 0.2, y + 0.92], 'size': [0.17], 'round': 10, 'color': 'bolardo', 'cap': {'h': 0.05, 'out': 0.012, 'color': 'bolardo'}})

# Detrás de los bolardos, adoquín oscuro; entre él y el edificio, dos cuadros de césped con el paso al portal en el medio.
EDGE, AWAY = 1.95, 1.3
Z0, Z1 = -4098.0, -4162.0
lawn = lambda s0, s1, x: [east(s0, AWAY), *([x, east(s0 + (s1 - s0) * k / 3, 0)[1]] for k in range(4)), *(east(s1 - (s1 - s0) * k / 3, AWAY) for k in range(3))]
LAWNS = [lawn(13.2, 30.2, 985.2), lawn(43.8, 55.0, 986.6)]
steps = [Z0 + (Z1 - Z0) * k / 8 for k in range(9)]
pave = [east(12.2, -0.2), *([curb(z) - EDGE, z] for z in steps), [989.4, Z1], [987.7, Z1], [987.7, -4153.0], [987.7, -4145.5], *(east(55 - 43 * k / 6, -0.2) for k in range(6))]
# Hacia el lote del norte la vereda de los datos se acaba y el adoquín quedaba con un escalón de 8 a 16 cm. En las fotos el piso
# sigue parejo: baja en RUN metros hasta el terreno. En su punta, hasta la vereda del vecino (`walk`: lo que sube ahí, medido con riseIn).
RUN = 1.6
lot = [[989.4, Z1], [987.7, Z1], [987.7, -4153.0], [987.7, -4145.5], east(55, -0.2)]
foot = [[988.2, Z1 - 1.6], [987.7 - RUN, Z1 - 1.4], [987.7 - RUN, -4153.0], None, None]
way = unit(lot[3], lot[4])
slide = lambda t: [round(lot[3][0] + way[0] * t - way[1] * RUN, 3), round(lot[3][1] + way[1] * t + way[0] * RUN, 3)]
foot[3] = slide((way[1] - 1) * RUN / way[0])
foot[4] = slide(math.dist(lot[3], lot[4]))
walk = [0.023, 0, 0, 0, 0]
high = lambda ring, up: [round(ground(x, z) + RAISE + up, 3) for x, z in ring]
zone = {
    'heading': round(math.atan2(dE[1], dE[0]), 4), 'inland': True, 'flush': True,
    'levels': [
        {'id': 'adoquin', 'kind': 'platform', 'polygon': pave, 'holes': LAWNS, 'height': [high(pave, 0.025), *(high(r, 0.025) for r in LAWNS)], 'surface': 'slatePavers', 'wall': 'curbStone'},
        {'id': 'bajada', 'kind': 'ramp', 'polygon': [*lot, *foot[::-1]], 'height': [[*high(lot, 0.025), *(round(ground(*p) + up + 0.01, 3) for p, up in zip(foot[::-1], walk[::-1]))]], 'surface': 'slatePavers', 'wall': 'slatePavers'},
        *({'id': f'cesped-{n}', 'kind': 'garden', 'polygon': r, 'height': [high(r, 0.025)], 'surface': 'grass', 'rim': {'width': 0.12, 'height': 0.04, 'surface': 'curbStone'}} for n, r in zip(('sur', 'norte'), LAWNS)),
    ],
    'bridges': [], 'rails': [],
}
# Seto dorado en curva junto a los tótems, y flores rojas contra el edificio.
seed = random.Random('samborondon plaza')
shrub = lambda p, w: [round(p[0], 1), round(p[1], 1), seed.randrange(360), seed.randrange(w, w + 3), 0]
arc = lambda s, way: [east(s + way * 5.2 * (1 - math.cos(t)), 4.2 + 4.4 * math.sin(t)) for t in (math.pi / 2 * k / 8 for k in range(9))]
plants = {
    'duranta': [shrub(p, 11) for p in (*arc(29.4, -1), *arc(44.6, 1))],
    'ixora': [shrub(east(s, 2.1), 10) for a, b in ((14, 29), (44.6, 54.4)) for s in (a + 0.95 * k for k in range(int((b - a) / 0.95) + 1))],
}

angle = lambda f: math.degrees(math.atan2(f(0, 1)[1] - f(0, 0)[1], f(0, 1)[0] - f(0, 0)[0]))
sign = lambda f, s, w: {'text': 'Samborondón Plaza', 'size': [w, 1.15], 'background': COLORS['blanco'], 'color': COLORS['letra'], 'weight': 500, 'fill': 0.72, 'depth': 0,
                        'at': f(s, 0.33), 'y': band(2) + BAND / 2, 'angle': angle(f), 'glow': {'color': '#ffffff', 'intensity': 0.35},
                        'source': 'Letrero sobre el portal en las fotos de Mapillary (kaart_2, 2023-04-14); el nombre sigue en Overture 2026-12-16 («Samborondón Plaza» y «Edificio Samborondon Plaza», actualizados el 2026-12-07)'}


def tidy(v):
    if isinstance(v, float):
        v = round(v, 3)
        return int(v) if v == int(v) else v
    if isinstance(v, dict):
        return {k: tidy(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [tidy(x) for x in v]
    return v


file = {
    'name': 'Samborondón Plaza',
    'generated': 'config/sites/samborondon-plaza/build.py',
    'sources': [
        'Forma y colores: Mapillary, kaart_2, 2023-04-14, CC BY-SA 4.0 (3400260546914138, 973923163781221, 634497848563261, 896801908056090, 3513325445623618). Los colores no se confirmaron con nada más nuevo',
        'Planta: imagen aérea Esri/Maxar y las mismas fotos; alto: los datos de edificios (21,4 m)',
        'Nombre: Overture 2026-12-16',
        'Lado norte: Mapillary, kaart_2, 2023-04-14 (759206262324533, 1248828245764537)',
        'Estimado: el lado oeste, el fondo de los portales, el portal del parqueo y la azotea detrás de la pérgola',
    ],
    'origin': [960, -4110],
    'clear': [[list(p) for p in (SO, V, NE, NO)]],
    'detail': {'near': 220, 'far': 650},
    'bury': 0.8,
    'under': 0.5,
    'colors': COLORS, 'finishes': FINISHES, 'cutout': 'rails', 'glasses': GLASSES, 'openings': OPENINGS, 'facades': {},
    'rails': {'antepecho': {'kind': 'solid', 'h': BAND - 0.2, 'post': 1, 'size': 0.18, 'color': 'balcon'}},
    'buildings': [{
        'id': 'samborondon-plaza', 'name': 'Samborondón Plaza', 'base': BASE,
        'source': 'Mapillary, kaart_2, 2023-04-14 (ver sources)',
        'masses': [low, mid, top, *house, *totems], 'balconies': balconies, 'plates': plates, 'posts': posts, 'beams': beams,
        'signs': [sign(east, sum(PORTAL) / 2, 9.4), sign(south, sum(PORTAL_S) / 2, 8.2)],
    }],
}

def write(path, what):
    text = json.dumps(tidy(what), ensure_ascii=False, indent=1)
    # Las listas de números, en una línea.
    for _ in range(3):
        text = re.sub(r'\[\s*((?:-?[\d.]+|\[[^\[\]]*\])(?:,\s*(?:-?[\d.]+|\[[^\[\]]*\]))*)\s*\]', lambda m: '[' + re.sub(r'\s*\n\s*', ' ', m.group(1)) + ']', text)
    path.write_text(text + '\n')
    return text


if __name__ == '__main__':
    write(ROOT / 'config/grounds/zones/samborondon-plaza.json', zone)
    write(ROOT / 'config/grounds/plants/samborondon-plaza.json', {'plants': plants})
    text = write(OUT, file)
    print(OUT.name, len(balconies), 'balcones', len(plates), 'losas', f'{len(text) / 1000:.0f} kB')
