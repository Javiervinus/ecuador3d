#!/usr/bin/env python3
"""Puente peatonal del arco, en el Malecón del Salado (tipo `pavilion`).

  python3 config/sites/puente-arco-salado/build.py      (sin dependencias; escribe config/sites/puente-arco-salado.json)

Cruza las dos calzadas del Puente 5 de Junio por arriba, de terraza a terraza: un tubo grande con su arco, y a un costado el tablero de
madera sobre ménsulas amarillas. Medidas: tres panorámicas de Mapillary a la vez (posición y giro de cada cámara por mínimos cuadrados),
±5 %; dónde va, por la aérea y el puente peatonal n.º 587 de los datos, que reemplaza. Marco: x hacia el norte, cruzando la calle; z hacia
el este, por la calle; las alturas son las del mundo (la calzada queda a 3,5).
"""
import json
import math
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT = ROOT / 'config/sites/puente-arco-salado.json'
AT, TURN = (-2850.7, 1259.6), -71.4
RAD = math.radians(TURN)
world = lambda x, z: [round(AT[0] + x * math.cos(RAD) - z * math.sin(RAD), 2), round(AT[1] + x * math.sin(RAD) + z * math.cos(RAD), 2)]

SOUTH, NORTH, AXIS = -18.0, 20.5, 2.1  # los dos nudos y el eje del tubo grande
MID, HALF = (SOUTH + NORTH) / 2, (NORTH - SOUTH) / 2
TUBE, ARCH, LEG = 0.55, 0.3, 0.27  # radios
RISE, LEAN = 9.3, 1.5  # lo que sube el arco sobre el tubo y lo que se inclina hacia el este
WEST, EAST = -5.1, 0.8  # los bordes del tablero
ENDS, TERRACE = (-27.0, 27.4), 8.2  # donde se apoya en las terrazas, y su piso
FEET = {1: (1.6, 1.6, 1.75), -1: (2.2, 2.2, 2.35)}  # hacia dónde van las patas: el alto del terreno de los datos bajo cada una [la de la calle, la del fondo, la del este]
# La explanada de cada lado: el borde de la vereda del puente, su piso, dónde empieza a bajar y dónde llega al terreno.
FLOOR, SHORE = 3.2, -5.4
EDGE, BEND, END = {1: 13.5, -1: -13.2}, {1: 6.0, -1: 4.0}, {1: 20.5, -1: 16.5}
BOLLARDS = {1: (14.3, 15.8, 17.3, 20.1), -1: (-14.7, -17.7, -19.2)}
CROWN = 9.35  # el piso del tablero en el medio
HANGERS = [MID + 4.75 * k for k in range(-3, 4)]

LOOKS = {
    'tubo': {'color': '#a5a6a2', 'finish': 'galvanizado'},
    'acero': {'color': '#c3c5c3', 'finish': 'galvanizado'},
    'cable': {'color': '#b4b7b7'},
    'amarillo': {'color': '#cf981f'},
    'tabla': {'color': '#77706a', 'pattern': 'tiles', 'scale': [2.67, 0.2]},
    'tablaBajo': {'color': '#38322d'},
    'columna': {'color': '#a29f98', 'pattern': 'stucco'},
    'cuello': {'color': '#1d1d1e'},
    'zapata': {'color': '#9b9790', 'pattern': 'stucco'},
    'reflector': {'color': '#26282a'},
    'lente': {'color': '#cfd6d8', 'glow': {'color': '#fff1d6', 'intensity': 1.2}},
    'ocre': {'color': '#b9832a'},
    'cabeza': {'color': '#4c4e4d'},
    'foco': {'color': '#e8eef0', 'glow': {'color': '#ffe9d6', 'intensity': 2.6}},
    'reja': {'color': '#8d8e8a'},
    'grada': {'color': '#6f6b66', 'pattern': 'stucco'},
    'ladrillo': {'color': '#8c6257', 'pattern': 'pavers'},
    'canto': {'color': '#8f8a82', 'pattern': 'stucco'},
    'pasamano': {'color': '#4a3a31'},
    'bolardo': {'color': '#2b2b2c'},
}

r3 = lambda v: round(v, 3)
tube_y = lambda x: 8.35 + 0.55 * (1 - ((x - MID) / HALF) ** 2)
deck_y = lambda x: CROWN - (CROWN - TERRACE) * ((x - 0.2) / 27.2) ** 2
box = lambda at, size, look, **k: {'is': 'box', 'at': [r3(v) for v in at], 'size': [r3(v) for v in size], 'look': look, **k}
bar = lambda path, look, **k: {'is': 'bar', 'path': [[r3(v) for v in p] for p in path], 'look': look, **k}


def arch(x):
    """El arco: un pedazo de círculo entre los dos nudos; su alto sobre la cuerda y su inclinación."""
    half = HALF - 0.7
    radius = (half ** 2 + RISE ** 2) / (2 * RISE)
    up = max(0, math.sqrt(max(0, radius ** 2 - (x - MID) ** 2)) - (radius - RISE))
    return [x, 8.75 + up, AXIS + LEAN * up / RISE]


def deck():
    """El tablero en tramos rectos que siguen su curva: tablas arriba, viguetas amarillas y ménsulas desde el tubo."""
    parts, n = [], 18
    xs = [ENDS[0] + (ENDS[1] - ENDS[0]) * k / n for k in range(n + 1)]
    for a, b in zip(xs, xs[1:]):
        g = (deck_y(b) - deck_y(a)) / (b - a)
        y = deck_y(a) - a * g
        parts.append({'is': 'slab', 'ring': [{'rect': [r3(a), WEST, r3(b), EAST]}], 'y': [round(y - 0.09, 4), round(y, 4)], 'slope': [round(g, 5), 0], 'top': 'tabla', 'side': 'tablaBajo', 'bottom': 'tablaBajo'})
    line = xs[::2]
    for k in range(6):
        z = WEST + 0.06 + (EAST - WEST - 0.12) * k / 5
        edge = k in (0, 5)
        parts.append(bar([[x, deck_y(x) - (0.2 if edge else 0.19), z] for x in line], 'amarillo', flat=[0.1, 0.3 if edge else 0.2]))
    # Las ménsulas: vigas en I que nacen del tubo y se afinan hacia el borde.
    for x in [SOUTH, *HANGERS, NORTH]:
        top, out = deck_y(x) - 0.33, WEST + 0.25
        parts.append({'is': 'plate', 'at': [r3(x + 0.02), 0, 0], 'turn': 90, 'outline': [[out, r3(top - 0.24)], [AXIS - 0.4, r3(top - 0.56)], [AXIS - 0.4, r3(top)], [out, r3(top)]], 'thickness': 0.04, 'face': 'amarillo', 'edge': 'amarillo'})
        parts.append(bar([[x, top - 0.01, out], [x, top - 0.01, AXIS - 0.4]], 'amarillo', flat=[0.24, 0.035]))
        parts.append(bar([[x, top - 0.24, out], [x, top - 0.56, AXIS - 0.4]], 'amarillo', flat=[0.24, 0.035]))
        parts.append(box([x, top - 0.6, AXIS - 0.52], [0.34, 0.64, 0.05], 'tubo', open=True))
    # Barandas de tubo y cables, a los dos lados.
    for z in (WEST + 0.05, EAST - 0.05):
        path = [[r3(x), r3(deck_y(x)), r3(z)] for x in line]
        parts.append({'is': 'rail', 'path': path if z < 0 else path[::-1], 'height': 1.1, 'post': {'every': 2.6, 'size': [0.05, 0.05], 'look': 'acero'}, 'lines': {'at': [0.16, 0.31, 0.46, 0.61, 0.76, 0.91], 'r': 0.011, 'look': 'cable'}, 'cap': {'r': 0.034, 'look': 'acero'}})
    return parts


def ground(s, z):
    """El suelo de las explanadas: a nivel junto al agua y bajando con la calle hasta el terreno, 20 m al este."""
    return FLOOR - 0.065 * max(0, z - BEND[s])


def plaza(s):
    """La explanada entre la vereda del puente y la terraza: tablas junto al agua y ladrillo hacia el este. En los datos ahí el suelo queda 1,5 m más abajo."""
    parts, solids = [], []
    near, far, bend, end = EDGE[s], 27.7 * s, BEND[s], END[s]
    corner = far if s > 0 else -21.0  # al este, la terraza sur sale hasta aquí
    def floor(x0, z0, x1, z1, look, k=0.0):
        """Lo que baja se dibuja de una pieza y se pisa en franjas de medio metro."""
        parts.append({'is': 'slab', 'ring': [{'rect': [r3(min(x0, x1)), z0, r3(max(x0, x1)), z1]}], 'y': [r3(FLOOR - k * bend - 0.45), r3(FLOOR - k * bend)], 'slope': [0, k], 'top': look, 'side': 'canto', 'bottom': 'tablaBajo', **({'open': True} if k else {})})
        n = round((z1 - z0) / 0.5) if k else 0
        for q in range(n):
            z = z0 + (z1 - z0) * (q + 0.5) / n
            solids.append({'box': [r3((x0 + x1) / 2), r3(z), r3(abs(x1 - x0) / 2), r3((z1 - z0) / n / 2), 0], 'y': [r3(ground(s, z) - 0.45), r3(ground(s, z))], 'floor': True})
    floor(near, SHORE, far, 0.5, 'tabla')
    floor(near, 0.5, far, bend, 'ladrillo')
    floor(near, bend, corner, end, 'ladrillo', -0.065)
    path = [[r3(near + 0.1 * s), FLOOR, SHORE + 0.08], [r3(far - 0.2 * s), FLOOR, SHORE + 0.08]]
    parts.append({'is': 'rail', 'path': path if s < 0 else path[::-1], 'height': 1.0, 'post': {'every': 2.2, 'size': [0.045, 0.045], 'look': 'acero'}, 'lines': {'at': [0.15, 0.3, 0.45, 0.6, 0.75], 'r': 0.01, 'look': 'cable'}, 'cap': {'r': 0.03, 'look': 'pasamano'}})
    # Los bolardos negros de la entrada: pasa la gente, no el carro.
    for x in BOLLARDS[s]:
        parts.append({'is': 'turned', 'at': [x, r3(ground(s, end - 0.7) - 0.05), end - 0.7], 'profile': [[0.1, 0], [0.1, 0.74], [0.075, 0.8], [0, 0.81]], 'sides': 10, 'look': 'bolardo', 'solid': True})
    return parts, solids


def frame():
    """El tubo, el arco, los tirantes y las patas."""
    parts = []
    xs = [SOUTH - 1.5 + (NORTH - SOUTH + 3.0) * k / 14 for k in range(15)]
    parts.append(bar([[x, tube_y(x), AXIS] for x in xs], 'tubo', r=TUBE, sides=16))
    for x, turn in ((xs[0], 90), (xs[-1], -90)):  # las tapas
        parts.append({'is': 'plate', 'at': [r3(x), r3(tube_y(x)), AXIS], 'turn': turn, 'outline': [{'arc': [0, 0, TUBE + 0.02, 0, 360]}], 'thickness': 0.05, 'face': 'tubo', 'edge': 'tubo'})
    half = HALF - 0.7
    parts.append(bar([arch(MID - half * math.cos(math.pi * k / 26)) for k in range(27)], 'tubo', r=ARCH, sides=12))
    for x in HANGERS:
        top = arch(x)
        parts.append(bar([[x, tube_y(x) + TUBE - 0.05, AXIS], [x, top[1] - ARCH + 0.05, top[2]]], 'acero', r=0.032, sides=6))
        parts.append(bar([[x - 0.05, tube_y(x - 0.05), AXIS], [x + 0.05, tube_y(x + 0.05), AXIS]], 'tubo', r=TUBE + 0.035, sides=16))  # el anillo donde nace
        # El reflector, en su brazo hacia el este.
        y = tube_y(x)
        parts.append(bar([[x, y + 0.1, AXIS + TUBE - 0.02], [x, y + 0.2, AXIS + TUBE + 0.35]], 'tubo', r=0.05, sides=6, near=True))
        parts.append({'is': 'group', 'at': [r3(x), r3(y + 0.22), AXIS + TUBE + 0.42], 'tilt': [0, -35], 'parts': [box([0, 0, 0], [0.42, 0.24, 0.3], 'reflector', open=True), box([0, 0.24, 0], [0.34, 0.015, 0.22], 'lente', open=True)]})
    for x, s in ((SOUTH, -1), (NORTH, 1)):
        node = [x, tube_y(x) - 0.1, AXIS]
        for dx, dz, y in ((-3.3, -2.9, FEET[s][0]), (4.3, -0.8, FEET[s][1]), (-1.9, 5.3, FEET[s][2])):
            foot = [x + dx * s, y, AXIS + dz]
            up = (ground(s, foot[2]) - y) / (node[1] - y)  # la pata termina donde su línea toca la explanada
            foot = [foot[k] + (node[k] - foot[k]) * up for k in range(3)]
            y = foot[1]
            parts.append(bar([[foot[0] - (node[0] - foot[0]) * 0.06, y - 0.5, foot[2] - (node[2] - foot[2]) * 0.06], node], 'tubo', r=LEG, sides=12, solid=True))
            parts.append({'is': 'turned', 'at': [r3(foot[0]), r3(y - 0.6), r3(foot[2])], 'profile': [[0.62, 0], [0.62, 0.78], [0.56, 0.84], [0, 0.84]], 'sides': 16, 'look': 'zapata', 'solid': True})
        # Las dos columnas que reciben la punta del tablero: de concreto, con un cuello negro y un tubo delgado hasta la viga.
        for z in (WEST + 0.9, EAST - 0.9):
            at, low, top = x + 4.4 * s, FLOOR - 0.3, deck_y(x + 4.4 * s) - 0.33
            parts.append({'is': 'turned', 'at': [r3(at), r3(low), r3(z)], 'profile': [[0.29, 0], [0.29, r3(top - 1.9 - low)], [0, r3(top - 1.9 - low)]], 'sides': 14, 'look': 'columna', 'solid': True})
            parts.append({'is': 'turned', 'at': [r3(at), r3(top - 2.25), r3(z)], 'profile': [[0.3, 0], [0.305, 0], [0.305, 0.36], [0, 0.36]], 'sides': 14, 'look': 'cuello'})
            parts.append(bar([[at, top - 1.9, z], [at, top, z]], 'columna', r=0.1, sides=8))
        # Y una suelta junto al agua, con el mismo cuello en la punta.
        parts.append({'is': 'turned', 'at': [r3(x - 2.2 * s), FLOOR - 0.3, WEST + 0.6], 'profile': [[0.28, 0], [0.28, r3(5.5 - FLOOR + 0.3)]], 'sides': 14, 'look': 'columna', 'solid': True})
        parts.append({'is': 'turned', 'at': [r3(x - 2.2 * s), 5.5, WEST + 0.6], 'profile': [[0.285, 0], [0.285, 0.34], [0, 0.34]], 'sides': 14, 'look': 'cuello'})
        parts.append(bar([[x + 4.4 * s, deck_y(x + 4.4 * s) - 0.45, WEST + 0.3], [x + 4.4 * s, deck_y(x + 4.4 * s) - 0.45, EAST - 0.3]], 'amarillo', flat=[0.2, 0.24]))
    return parts


def stair(top, foot, wide, steps):
    """La escalera amarilla que baja de la terraza hacia el este, con su descanso arriba y baranda a los dos lados."""
    dx, dz = foot[0] - top[0], foot[2] - top[2]
    run = math.hypot(dx, dz)
    nx, nz = -dz / run * wide / 2, dx / run * wide / 2
    parts = [{'is': 'stairs', 'from': foot, 'to': top, 'width': wide, 'steps': steps, 'tread': {'look': 'grada', 'thickness': 0.05, 'nosing': 0.02}, 'stringer': {'look': 'amarillo', 'size': [0.08, 0.36]}}]
    for s in (1, -1):
        path = [[r3(p[0] + nx * s), p[1], r3(p[2] + nz * s)] for p in (top, foot)]
        parts.append({'is': 'rail', 'path': path if s > 0 else path[::-1], 'height': 1.05, 'post': {'every': 1.8, 'size': [0.05, 0.05], 'look': 'acero'}, 'lines': {'at': [0.2, 0.4, 0.6, 0.8], 'r': 0.012, 'look': 'cable'}, 'cap': {'r': 0.032, 'look': 'acero'}})
    return parts


def fence(x, z0, z1, y0, y1):
    """La reja de tubos sueltos entre la vereda y el pie de la terraza."""
    n = round((z1 - z0) / 0.17)
    step = [0, round((y1 - y0) / n, 5), round((z1 - z0) / n, 5)]
    parts = [{'is': 'bar', 'path': [[x, y0 - 0.1, r3(z0 + lead * step[2])], [x, r3(y0 + high), r3(z0 + lead * step[2])]], 'look': 'reja', 'r': 0.036, 'near': True, 'repeat': {'count': (n - lead) // 3 + 1, 'step': [v * 3 for v in step]}} for lead, high in ((0, 1.86), (1, 1.93), (2, 1.9))]
    for up in (0.35, 1.45):
        parts.append(bar([[x + 0.05, y0 + up, z0], [x + 0.05, y1 + up, z1]], 'reja', flat=[0.05, 0.05]))
    return parts, {'box': [x, r3((z0 + z1) / 2), 0.15, r3((z1 - z0) / 2), 0], 'y': [r3(min(y0, y1) - 0.3), r3(max(y0, y1) + 1.9)]}


def landing():
    """El descanso de la escalera norte: sale de la terraza y se apoya en dos columnas."""
    x0, x1, z0, z1 = 22.6, 27.4, 11.0, 16.0
    rail = lambda *p: {'is': 'rail', 'path': [[x, TERRACE, z] for x, z in p], 'height': 1.05, 'post': {'every': 1.8, 'size': [0.05, 0.05], 'look': 'acero'}, 'lines': {'at': [0.2, 0.4, 0.6, 0.8], 'r': 0.012, 'look': 'cable'}, 'cap': {'r': 0.032, 'look': 'acero'}}
    parts = [{'is': 'slab', 'ring': [{'rect': [x0, z0, x1, z1]}], 'y': [TERRACE - 0.12, TERRACE], 'top': 'grada', 'side': 'amarillo', 'bottom': 'tablaBajo'}]
    for z in (z0 + 0.08, z1 - 0.08):
        parts.append(bar([[x0, TERRACE - 0.3, z], [x1, TERRACE - 0.3, z]], 'amarillo', flat=[0.12, 0.36]))
    parts.append(bar([[x0 + 0.08, TERRACE - 0.3, z0], [x0 + 0.08, TERRACE - 0.3, z1]], 'amarillo', flat=[0.12, 0.36]))
    for k in range(1, 5):
        parts.append(bar([[x0 + 0.1, TERRACE - 0.22, z0 + k], [x1, TERRACE - 0.22, z0 + k]], 'amarillo', flat=[0.08, 0.2]))
    for z in (z0 + 0.35, z1 - 0.35):
        parts.append({'is': 'turned', 'at': [x0 + 0.5, 1.2, z], 'profile': [[0.2, 0], [0.2, TERRACE - 1.68]], 'sides': 12, 'look': 'columna', 'solid': True})
    return parts + [rail((x1, z0), (x0, z0), (x0, z1)), rail((25.6, z1), (x1, z1))]


def lamp(x, z, y, arm):
    """El poste de luz ocre del Puente 5 de Junio: la luminaria y su brazo, donde los datos ponen la luz (a 11 m y 1,65 del pie), y más abajo el brazo de los pendones."""
    dx, dz = round(math.cos(arm), 4), round(math.sin(arm), 4)
    out = lambda d, h: [r3(x + dx * d), r3(y + h), r3(z + dz * d)]
    turn = round(math.degrees(arm), 2)
    return [
        {'is': 'turned', 'at': [x, r3(y - 0.1), z], 'profile': [[0.17, 0], [0.17, 0.95], [0.125, 1.02], [0.075, 10.6], [0, 10.62]], 'sides': 10, 'look': 'ocre', 'solid': True},
        bar([out(0, 10.35), out(0.35, 10.85), out(0.8, 11.05), out(1.3, 11.1)], 'ocre', r=0.045, sides=6),
        {'is': 'group', 'at': out(1.62, 11.02), 'turn': turn, 'tilt': [8, 0], 'parts': [box([0, 0, 0], [0.78, 0.15, 0.3], 'cabeza', open=True), box([0.06, -0.03, 0], [0.5, 0.035, 0.22], 'foco', open=True)]},
        bar([out(-0.05, 8.3), out(0.85, 8.3)], 'ocre', r=0.028, sides=6),
        bar([out(-0.05, 6.4), out(0.85, 6.4)], 'ocre', r=0.028, sides=6),
    ]


# Los postes de los datos sobre el puente (bridges.json → lamps): x, z del mundo, alto del tablero y hacia dónde va su brazo.
LAMPS = [tuple(p) for p in json.loads((ROOT / 'config/sites/puente-arco-salado/lamps.json').read_text())]
# El de la punta norte caía bajo el tablero del arco: va 4,6 m antes, como en la foto.
MOVED = {(-2849.46, 1248.19): world(11.2, -7.1)}
spot = lambda x, z: MOVED.get((x, z), [x, z])
local = lambda x, z: ((x - AT[0]) * math.cos(RAD) + (z - AT[1]) * math.sin(RAD), -(x - AT[0]) * math.sin(RAD) + (z - AT[1]) * math.cos(RAD))
plazas = [plaza(1), plaza(-1)]
fences = [fence(18.6, -4.5, 6.0, FLOOR, FLOOR), fence(18.6, 6.0, 19.0, FLOOR, ground(1, 19.0)), fence(-16.2, -4.5, 4.0, FLOOR, FLOOR), fence(-16.2, 4.0, 14.0, FLOOR, ground(-1, 14.0))]
file = {
    'name': 'Puente peatonal del arco, Malecón del Salado',
    'generated': 'config/sites/puente-arco-salado/build.py',
    'sources': [
        'Forma, color y medidas: panorámicas de kaart_2 en Mapillary, 2023-04-12 y 2023-04-15, CC BY-SA 4.0 (764427101998240, 546802920948474, 1446068749481657, 133345769646769, 923522978922345), con sus difuminados. Medidas ±5 %',
        'Dónde va y su largo: puente peatonal 587 de los datos (OpenStreetMap) y aérea de Esri World Imagery (solo para medir)',
        'Estimado: el alto de las patas bajo la vereda, los tornillos y las luces',
    ],
    'origin': list(AT),
    'replaces': [[-2852.73, 1256.34]],
    'posts': [[x, z, *MOVED.get((x, z), [])] for x, z, *_ in LAMPS],
    'clear': [[world(*q) for q in ((13.4, -6), (28, -6), (28, 21), (13.4, 21))], [world(*q) for q in ((-13.1, -6), (-28, -6), (-28, 5), (-21, 5), (-21, 17), (-13.1, 17))], [world(*q) for q in ((-3, -3), (0.5, -3), (0.5, 0.5), (-3, 0.5))]],
    'near': 260,
    'wall': 0.3,
    'finishes': {'galvanizado': {'roughness': 0.42, 'metalness': 0.55}},
    'looks': LOOKS,
    'buildings': [
        {'id': 'arco', 'base': 0, 'at': list(AT), 'turn': TURN, 'parts': frame()},
        {'id': 'explanadas', 'candidate': 'el alto del suelo, ±0,5 m', 'base': 0, 'at': list(AT), 'turn': TURN, 'parts': plazas[0][0] + plazas[1][0], 'solids': plazas[0][1] + plazas[1][1]},
        {'id': 'tablero', 'base': 0, 'at': list(AT), 'turn': TURN, 'parts': deck()},
        # La terraza norte la arma config/grounds/structures/malecon-salado.json; esto es para que la gente del muelle, que ahora pasa por debajo, dé la vuelta.
        {'id': 'terraza-norte', 'base': 0, 'at': list(AT), 'turn': TURN, 'parts': [], 'solids': [{'box': [35.7, 6.75, 8.2, 12.2, 0], 'y': [0, 3.1]}, {'box': [69.5, 7, 25.5, 7.4, 0], 'y': [0, 3.1]}, {'box': [36.6, 6.85, 6.4, 9.6, 0], 'y': [3.1, 7.4]}, {'box': [67.5, 7, 24.5, 4.8, 0], 'y': [3.1, 7.4]}]},
        {'id': 'postes', 'base': 0, 'at': list(AT), 'turn': TURN, 'parts': [p for x, z, y, arm in LAMPS for p in lamp(*map(r3, local(*spot(x, z))), y, arm - RAD)]},
        {'id': 'rejas', 'base': 0, 'at': list(AT), 'turn': TURN, 'parts': [p for f in fences for p in f[0]], 'solids': [f[1] for f in fences]},
        {'id': 'escalera-norte', 'candidate': 'el descanso y sus columnas', 'base': 0, 'at': list(AT), 'turn': TURN, 'parts': landing() + stair([24.1, TERRACE, 16.0], [21.7, 2.27, 25.6], 3.0, 33)},
        {'id': 'escalera-sur', 'base': 0, 'at': list(AT), 'turn': TURN, 'parts': stair([-22.6, TERRACE, 15.0], [-22.6, 2.9, 24.0], 3.0, 30)},
    ],
    'lights': [],
}


def tidy(v):
    if isinstance(v, float):
        v = round(v, 5)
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
