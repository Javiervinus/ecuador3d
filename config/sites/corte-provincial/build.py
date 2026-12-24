#!/usr/bin/env python3
"""La Corte Provincial de Justicia del Guayas, en la 9 de Octubre con la Av. Quito: el cuerpo blanco sobre pilares con su relieve de hormigón encima y la torre de vidrio (tipo `pavilion`).

  python3 config/sites/corte-provincial/build.py      (sin dependencias; escribe config/sites/corte-provincial.json)

Alzados: dos panorámicas de kaart_2 ajustadas a la vez contra las esquinas de los dos cuerpos (error de 1 a 5 px sobre 1600; la torre mide 42 m
en las dos). Largo de este a oeste: aérea de Esri World Imagery, solo para medir. Marco: x hacia el Parque Centenario, z hacia el sur; y = 0 es la vereda.
"""
import json
import math
import pathlib
import random

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT = ROOT / 'config/sites/corte-provincial.json'
AT, TURN, FLOOR = (-1805.0, 1605.0), 18.0, 4.1
LOW = (-34.06, 9.07, 16.0, 27.0)  # el cuerpo blanco: x0, z0, x1, z1
OPEN, SILL, FLOAT, TOP = 18.1, 3.4, 6.8, 11.1  # hasta dónde llega el portal, y las alturas de sus dos pisos
CROWN = (-31.3, 11.7, 13.6, 26.6, 15.0)  # el relieve de hormigón de la terraza
SCREEN = (-37.3, 27.1, -33.5, 32.6, 12.0)  # el cuerpo de lamas entre los dos
TOWER = (-38.3, 32.6, 27.0, 55.3)
BASE, BAND, GLASS, BELT, CAP = 6.06, 7.2, 8.6, (37.5, 38.5), 42.0
STOREY, FIRST = 3.51, 11.35  # cada cuánto va un quiebrasol, y el primero
DOOR = (42.2, 47.6, 4.16)

LOOKS = {
    'blanco': {'color': '#d3d6d8', 'pattern': 'slabs', 'scale': [0.7, 0.75]},
    'piedra': {'color': '#cfcabd', 'pattern': 'blocks', 'scale': [2.0, 0.8], 'tone': 0.3},
    'cielo': {'color': '#6e7274', 'pattern': 'stucco', 'ao': 0.8},
    'vidrio': {'color': '#2a5054', 'finish': 'vidrio', 'glow': {'color': '#ffe9c4', 'intensity': 0.16}},
    'marco': {'color': '#c2b79f'},
    'aluminio': {'color': '#b5babc'},
    'quiebrasol': {'color': '#24302f'},
    'verdeClaro': {'color': '#a3b8b2', 'pattern': 'slabs', 'scale': [0.35, 0.6]},
    'claro': {'color': '#bfc6c5', 'pattern': 'stucco'},
    'relieve': {'color': '#8b7656', 'pattern': 'stucco'},
    'relieveHondo': {'color': '#6f5c42', 'pattern': 'stucco'},
    'hueco': {'color': '#35312c'},
    'metal': {'color': '#a8abad', 'finish': 'metal'},
    'lama': {'color': '#a6a8aa'},
    'sombra': {'color': '#2c2f31', 'pattern': 'stucco'},
    'pilar': {'color': '#5e6467', 'pattern': 'stucco'},
    'terraza': {'color': '#9b9a94', 'pattern': 'stucco'},
    'cesped': {'color': '#47662c', 'pattern': 'soil'},
    'reja': {'color': '#4b5257'},
    'azul': {'color': '#273266', 'pattern': 'tiles', 'scale': [4, 4]},
    'celeste': {'color': '#5d86a0', 'pattern': 'tiles', 'scale': [4, 4]},
    'ocre': {'color': '#8d6040', 'pattern': 'tiles', 'scale': [4, 4]},
    'cafe': {'color': '#453a31', 'pattern': 'tiles', 'scale': [4, 4]},
    'arena': {'color': '#96825a', 'pattern': 'tiles', 'scale': [4, 4]},
    'pardo': {'color': '#5f5346', 'pattern': 'tiles', 'scale': [4, 4]},
    'teja': {'color': '#96583f', 'pattern': 'tiles', 'scale': [4, 4]},
    'linea': {'color': '#24211e'},
    'cruz': {'color': '#bfc1bf'},
    'letras': {'color': '#aeb3b6'},
    'piso': {'color': '#8d8a84', 'pattern': 'slabs', 'scale': [0.8, 0.8]},
    'aire': {'color': '#c2c4c3', 'pattern': 'bars'},
    'foco': {'color': '#f2efe4', 'glow': {'color': '#fff1d8', 'intensity': 2.2}},
}
FINISHES = {'vidrio': {'roughness': 0.12, 'metalness': 0.0}, 'metal': {'roughness': 0.38, 'metalness': 0.75}}
OPENINGS = {
    'cinta': {'depth': 0.16, 'fill': 'vidrio', 'reveal': 'marco', 'frame': {'look': 'marco', 'size': [0.055, 0.05], 'bars': [1, 2]}},
    'puerta': {'depth': 0.25, 'fill': 'vidrio', 'reveal': 'sombra', 'frame': {'look': 'aluminio', 'size': [0.08, 0.05], 'bars': [2, 1]}},
}

box = lambda at, size, look, **k: {'is': 'box', 'at': at, 'size': size, 'look': look, 'open': True, **k}
bar = lambda path, look, **k: {'is': 'bar', 'path': path, 'look': look, **k}
slab = lambda ring, y, top, **k: {'is': 'slab', 'ring': ring, 'y': y, 'top': top, **k}
rect = lambda x0, z0, x1, z1: [{'rect': [x0, z0, x1, z1]}]
mass = lambda x0, z0, x1, z1, y0, y1, wall, **k: {'is': 'mass', 'ring': [{'rect': [x0, z0, x1, z1], 'on': ['n', 'e', 's', 'o']}], 'y': [y0, y1], 'wall': wall, **k}
rnd = random.Random('corte')


def belt(ring, y, h, out, look, sides='nesw', **k):
    """Una pieza corrida que da la vuelta a un cuerpo: un quiebrasol, una franja o un travesaño."""
    x0, z0, x1, z1 = ring
    w, d, cx, cz = x1 - x0 + 2 * out, z1 - z0 + 2 * out, (x0 + x1) / 2, (z0 + z1) / 2
    all_ = {'n': box([cx, y, z0 - out / 2], [w, h, out], look, **k), 's': box([cx, y, z1 + out / 2], [w, h, out], look, **k), 'w': box([x0 - out / 2, y, cz], [out, h, d], look, **k), 'e': box([x1 + out / 2, y, cz], [out, h, d], look, **k)}
    return [all_[s] for s in sides]


def low():
    """El cuerpo blanco: dos franjas con su ventana corrida, el portal de columnas metálicas y el relieve de la terraza."""
    x0, z0, x1, z1 = LOW
    strip = lambda margin, n: {'style': 'cinta', 'y': 1.5, 'h': 1.84, 'count': n, 'gap': 0.06, 'margin': margin}
    parts = [
        mass(x0, z0, x1, z1, FLOAT, TOP, 'blanco', top='terraza', bottom='cielo', facades=[{'on': 'n', 'rows': [strip([2.6, 2.6], 22)]}, {'on': 'o', 'rows': [strip([4.35, 0.2], 7)]}, {'on': 'e', 'rows': [strip([0.3, 4.4], 7)]}]),
        mass(x0 + 0.15, OPEN, x1 - 0.15, z1, SILL, FLOAT, 'piedra', bottom='cielo', facades=[{'on': k, 'rows': [{'style': 'cinta', 'y': 1.1, 'h': 2.1, 'count': n, 'gap': 0.06, 'margin': 0.12}]} for k, n in (('n', 23), ('o', 4), ('e', 4))]),
        mass(x0 + 1.2, OPEN + 0.6, x1 - 1.2, z1, -0.2, SILL, 'pilar', facades=[{'on': 'n', 'rows': [{'style': 'puerta', 'y': 0.25, 'h': 2.7, 'w': 3.4, 'count': 10, 'margin': 1.4}]}, {'on': 'o', 'rows': [{'style': 'puerta', 'y': 0.25, 'h': 2.7, 'w': 2.6, 'count': 2, 'margin': 0.8}]}]),
        slab(rect(x0 + 0.2, z0 + 0.6, x1, z1), [-0.3, 0.16], 'piso', side='piedra'),
    ]
    for k in range(6):
        x = -32.8 + 9.3 * k
        parts += [bar([[x, 0.9, 13.15], [x, FLOAT, 13.15]], 'metal', r=0.62, sides=18, solid=True), box([x, 0.1, 13.15], [2.0, 0.85, 2.0], 'piedra', open=False)]
        parts.append(box([x + 4.2, FLOAT - 0.07, 15.6], [1.4, 0.06, 0.2], 'foco', near=True))
    # El relieve de hormigón, con su jardín adentro.
    a, b, c, d, top = CROWN
    parts.append(mass(a, b, c, d, TOP, top, 'relieve', top='cesped', parapet={'drop': 0.7, 'thickness': 0.4}))
    faces = [(lambda u, y, t: [a + u, y, b - t], 0, c - a), (lambda u, y, t: [a - t, y, b + u], 90, d - b), (lambda u, y, t: [c + t, y, b + u], 90, d - b)]
    for put, turn, long in faces:
        for k in range(int(long / 1.35)):
            u, y = 0.8 + 1.35 * k + rnd.uniform(0, 0.4), TOP + rnd.uniform(0.7, 3.1)
            size, lean = rnd.uniform(0.7, 2.3), rnd.choice((0, 0, 90, 45, -45, 62, -30))
            if u + size / 2 > long:
                continue
            h = abs(math.sin(math.radians(lean))) * size / 2
            y = min(max(y, TOP + 0.3 + h), top - 0.25 - h)
            path = [put(u - s * math.cos(math.radians(lean)) * size / 2, y - s * math.sin(math.radians(lean)) * size / 2, 0.02) for s in (-1, 1)]
            parts.append(bar(path, rnd.choice(('relieveHondo', 'relieve')), r=0.09, sides=4, near=True))
        for k in range(max(2, int(long / 9))):  # los hexágonos oscuros
            u, y, r = long * (k + 0.5) / max(2, int(long / 9)) + rnd.uniform(-1.5, 1.5), TOP + rnd.uniform(1.6, 2.6), rnd.uniform(0.55, 0.85)
            p = put(u, 0, 0.09)
            parts.append({'is': 'plate', 'at': [p[0], 0, p[2]] if turn == 0 else [p[0], 0, p[2]], 'turn': 180 if turn == 0 else (90 if p[0] < 0 else -90), 'outline': [[round(r * math.cos(math.radians(60 * j)), 3), round(y + r * math.sin(math.radians(60 * j)), 3)] for j in range(6)], 'thickness': 0.08, 'face': 'hueco', 'edge': 'relieveHondo'})
    # La baranda de la terraza y sus macetas.
    y = TOP
    parts.append({'is': 'rail', 'path': [[x0 + 0.4, y, z1 - 0.4], [x0 + 0.4, y, z0 + 0.4], [x1 - 0.4, y, z0 + 0.4], [x1 - 0.4, y, z1 - 0.4]], 'height': 0.95, 'post': {'every': 2.3, 'size': [0.05, 0.05], 'look': 'marco'}, 'lines': {'at': [0.5], 'r': 0.02, 'look': 'marco'}, 'cap': {'r': 0.03, 'look': 'marco'}})
    for text, z, y, h in (('CORTE PROVINCIAL', 11.3, 8.92, 0.27), ('DEL GUAYAS', 11.3, 8.45, 0.27)):
        parts.append({'is': 'letters', 'text': text, 'font': 'bold', 'height': h, 'depth': 0.08, 'at': [x0, y, z], 'turn': 90, 'flush': True, 'spacing': 0.12, 'face': 'letras', 'side': 'sombra'})
    return parts


def screen():
    """El cuerpo de lamas, la base de la torre con las suyas y el cerco de la calle."""
    x0, z0, x1, z1, top = SCREEN
    parts = [mass(x0 + 0.35, z0 + 0.3, x1, z1 + 0.5, SILL, top - 0.4, 'sombra', bottom='cielo')]
    n = int((top - 3.3) / 0.3)
    parts += [box([x0, 3.3, (z0 + z1) / 2], [0.1, 0.13, z1 - z0], 'lama', repeat={'count': n, 'step': [0, 0.3, 0]}), box([(x0 + x1) / 2, 3.3, z0], [x1 - x0, 0.13, 0.1], 'lama', repeat={'count': n, 'step': [0, 0.3, 0]})]
    parts += [box([x0 + 0.12, 3.3, z0 + 0.12 + 1.8 * k], [0.08, top - 3.3, 0.08], 'pilar', near=True) for k in range(4)]
    a, b, c, d = TOWER
    n = int((BASE - 1.3) / 0.3)
    for u, v in ((b, DOOR[0]), (DOOR[1], d)):
        parts += [box([a + 0.1, 1.25, (u + v) / 2], [0.1, 0.13, v - u], 'lama', repeat={'count': n + 1, 'step': [0, 0.3, 0]}), box([a + 0.3, 0, (u + v) / 2], [0.5, 1.15, v - u], 'piedra', open=False)]
    m = sum(DOOR[:2]) / 2
    parts += [box([a + 0.1, DOOR[2] + 0.1, m], [0.1, 0.13, DOOR[1] - DOOR[0]], 'lama', repeat={'count': 6, 'step': [0, 0.3, 0]}), box([a + 0.55, 0, m], [0.1, DOOR[2], DOOR[1] - DOOR[0]], 'hueco')]
    fence = lambda *p: {'is': 'rail', 'path': [list(q) for q in p], 'height': 1.5, 'post': {'every': 0.36, 'size': [0.03, 0.03], 'look': 'reja'}, 'lines': {'at': [0.2, 1.2], 'r': 0.02, 'look': 'reja'}, 'cap': {'r': 0.018, 'look': 'reja'}}
    parts += [box([-35.8, 0, 12.9], [0.35, 0.95, 9.9], 'piedra', open=False), box([-9.8, 0, 7.9], [52.2, 0.95, 0.35], 'piedra', open=False), box([16.2, 0, 13.0], [0.35, 0.95, 10.4], 'piedra', open=False)]
    parts += [fence([-35.8, 0.95, 17.8], [-35.8, 0.95, 7.9], [16.2, 0.95, 7.9], [16.2, 0.95, 18.2]), fence([-35.8, 0.1, 18.0], [-35.8, 0.1, 27.0]), fence([a, 0.1, DOOR[0]], [a, 0.1, DOOR[1]])]
    parts.append(slab(rect(-35.6, 8.1, 16.0, 11.4), [-0.3, 0.55], 'cesped', side='piedra'))
    return parts


def mosaic():
    """El mosaico del lado del parque: la rueda de brazos arriba, la multitud y, abajo, el agua con sus cruces. Lleva sus colores y sus masas, no el dibujo del artista; x = 0 es su eje e y = 0 su pie."""
    r, parts = random.Random('mosaico'), []
    put = lambda out, outline, look, **k: parts.append({'is': 'plate', 'at': [0, 0, out], 'outline': [[round(a, 3), round(min(max(b, 0.05), 31.5), 3)] for a, b in outline], 'thickness': 0, 'face': look, 'edge': look, **k})
    oval = lambda a, b, rx, ry, n=12: [[a + rx * math.cos(2 * math.pi * k / n), b + ry * math.sin(2 * math.pi * k / n)] for k in range(n)]

    def person(a, foot, h, w, look, face, out):
        lean = r.uniform(-0.12, 0.12) * w
        body = lambda e: [[a - w * 0.42 - e, foot - e], [a + w * 0.42 + e, foot - e], [a + w * 0.5 + e, foot + h * 0.5], [a + w * 0.4 + lean + e, foot + h * 0.8 + e], [a + w * 0.14 + lean, foot + h * 0.86 + e], [a - w * 0.14 + lean, foot + h * 0.86 + e], [a - w * 0.42 + lean - e, foot + h * 0.78 + e], [a - w * 0.5 - e, foot + h * 0.45]]
        put(out, body(0.07), 'linea')
        put(out + 0.01, body(0), look)
        put(out + 0.01, oval(a + lean, foot + h * 0.92, w * 0.24 + 0.06, h * 0.085 + 0.06), 'linea')
        put(out + 0.02, oval(a + lean, foot + h * 0.92, w * 0.24, h * 0.085), face)
        put(out + 0.02, [[a - w * 0.1, foot + h * 0.12], [a + w * 0.2, foot + h * 0.16], [a + w * 0.24, foot + h * 0.62], [a - w * 0.02, foot + h * 0.7]], r.choice(('cafe', 'pardo', 'ocre', 'arena')), near=True)

    # La multitud, de atrás hacia adelante: tres filas que bajan.
    for k, (foot, h, n, w) in enumerate(((15.6, 6.6, 5, 1.6), (11.4, 6.8, 5, 1.7), (7.4, 6.6, 5, 1.55))):
        for j in range(n):
            a = -2.35 + 4.5 * j / (n - 1) + r.uniform(-0.15, 0.15)
            person(a, foot + r.uniform(-0.5, 0.5), h * r.uniform(0.92, 1.06), w, r.choice(('cafe', 'cafe', 'pardo', 'pardo', 'ocre')), r.choice(('ocre', 'arena', 'pardo')), 0.02 + 0.03 * k)
    # La orilla y las figuras chicas del agua.
    put(0.12, [[-3.1, 6.7], [-1.2, 6.1], [0.6, 6.6], [2.7, 6.9], [2.9, 7.5], [1.0, 7.4], [-0.8, 7.0], [-3.1, 7.6]], 'pardo')
    for k in range(9):
        a, b, s = -2.6 + 5.0 * (k % 3) / 2 + r.uniform(-0.3, 0.3), 0.7 + 1.85 * (k // 3) + r.uniform(-0.2, 0.2), r.choice((-1, 1))
        limb = [[-0.8, 0.1], [-0.3, 0.55], [0.35, 0.5], [0.85, 1.1], [0.95, 0.85], [0.5, 0.1], [0.0, 0.05], [-0.6, -0.25]]
        put(0.02, [[a + s * q[0], b + q[1]] for q in limb][::-s], r.choice(('cafe', 'ocre', 'arena', 'azul')))
        put(0.03, oval(a - s * 0.55, b + 0.62, 0.26, 0.3, 8), r.choice(('ocre', 'arena')))
    # La rueda de brazos, en gajos.
    tones = ('teja', 'ocre', 'teja', 'arena', 'cafe', 'ocre', 'teja', 'pardo')
    at = lambda d, rx, ry: [0.1 + rx * math.cos(math.radians(d)), 27.0 + ry * math.sin(math.radians(d))]
    put(0.03, oval(0.1, 27.0, 2.5, 3.75, 24), 'linea')
    for k, look in enumerate(tones):
        a = [45 * k + 11.25 * j for j in range(5)]
        put(0.05, [at(d, 2.4, 3.65) for d in a] + [at(d, 1.05, 1.6) for d in a[::-1]], look)
    put(0.04, oval(0.1, 27.0, 1.08, 1.65, 20), 'celeste')
    put(0.06, [[1.2, 28.7], [2.0, 30.2], [2.9, 30.7], [2.7, 31.3], [1.6, 30.9], [0.4, 29.2]], 'arena')
    put(0.06, [[-0.5, 21.9], [0.6, 21.9], [0.8, 23.9], [-0.6, 23.9]], 'pardo')
    # Las cruces blancas.
    for a, b, s in ((1.9, 21.6, 1.0), (-2.7, 14.2, 0.8), (2.2, 13.3, 0.7), (2.3, 8.3, 0.9), (-2.5, 4.9, 0.55), (-0.9, 5.3, 0.5), (0.6, 4.6, 0.5), (2.3, 5.4, 0.6), (-0.2, 1.3, 0.5)):
        put(0.14, [[a + s * q[0], b + s * q[1]] for q in ((-0.14, -0.95), (0.14, -0.95), (0.14, 0.15), (0.52, 0.15), (0.52, 0.45), (0.14, 0.45), (0.14, 0.9), (-0.14, 0.9), (-0.14, 0.45), (-0.52, 0.45), (-0.52, 0.15), (-0.14, 0.15))], 'cruz')
    return parts


def tower():
    """La torre: la base oscura con sus pilares, la franja verde agua, el vidrio con un quiebrasol por piso y el mosaico del lado del parque."""
    a, b, c, d = TOWER
    ring = (a + 0.2, b + 0.2, c - 0.2, d - 0.2)
    parts = [
        mass(a + 0.7, b + 0.6, c - 0.6, d - 0.4, -0.2, BASE, 'sombra'),
        mass(a + 2.4, b + 2.2, c - 2.2, d - 1.6, BASE, BAND, 'sombra'),
        mass(a, b, c, d, BAND, GLASS, 'verdeClaro', bottom='cielo'),
        mass(*ring, GLASS, CAP - 0.35, 'vidrio'),
        mass(a - 0.1, b - 0.1, c + 0.1, d + 0.1, CAP - 0.35, CAP, 'verdeClaro', top='terraza'),
    ]
    for z in (35.2, 40.7, 49.7, 54.0):
        parts.append(box([a + 1.0, BASE, z], [1.2, BAND - BASE, 1.2], 'pilar'))
    parts += [box([a + 6.5 + 8.4 * k, BASE, b + 1.0], [1.2, BAND - BASE, 1.2], 'pilar') for k in range(7)]
    parts += belt(ring, BELT[0], BELT[1] - BELT[0], 0.35, 'claro')
    for k in range(8):
        parts += belt(ring, FIRST + STOREY * k, 0.12, 0.38, 'quiebrasol')
    # Los travesaños y montantes claros.
    levels = [FIRST + STOREY * k - STOREY * f for k in range(8) for f in (0.3, 0.66)] + [40.1]
    for y in levels:
        parts += belt(ring, y, 0.06, 0.04, 'marco', near=True)
    for x0, z0, dx, dz, n in ((ring[0], ring[1] - 0.02, 2.47, 0, 27), (ring[0] - 0.02, ring[1], 0, 2.23, 11), (ring[2] + 0.02, ring[1], 0, 2.23, 11), (ring[0], ring[3] + 0.02, 2.47, 0, 27)):
        parts.append(box([x0, GLASS, z0], [0.07, CAP - 0.4 - GLASS, 0.07], 'marco', near=True, repeat={'count': n, 'step': [dx, 0, dz]}))
    # El mosaico, sobre su losa celeste con el canto azul.
    x, u, v = c - 0.2, 48.6, 55.0
    parts += [box([x + 0.5, 5.0, (u + v) / 2], [1.0, 31.6, v - u], 'celeste'), box([x + 0.45, 5.0, u - 0.2], [1.3, 31.9, 0.4], 'azul')]
    parts.append({'is': 'group', 'at': [x + 1.0, 5.0, (u + v) / 2], 'turn': -90, 'parts': mosaic()})
    # Los equipos y las antenas de la azotea.
    parts += [box([-30.0 + 9.5 * k, CAP, 44.0], [4.2, 2.0, 3.4], 'aire', near=True) for k in range(5)]
    return parts


t = math.radians(TURN)
world = lambda x, z: [AT[0] + x * math.cos(t) - z * math.sin(t), AT[1] + x * math.sin(t) + z * math.cos(t)]
ring = lambda x0, z0, x1, z1: [world(x, z) for x, z in ((x0, z0), (x1, z0), (x1, z1), (x0, z1))]
lamps = []
for x in (-28.6, -11.6, 5.4):
    a, b = world(x, 14.5)
    lamps.append({'x': a, 'z': b, 'lift': 0, 'h': 6.6, 'out': 0, 'power': 0.45, 'led': True})
parts = low() + screen() + tower()
file = {
    'name': 'Corte Provincial de Justicia del Guayas',
    'generated': 'config/sites/corte-provincial/build.py',
    'sources': [
        'Cuerpo blanco, lamas, torre y cerco: panorámicas de kaart_2 en Mapillary, 148719694833036, 950298599514620 y 238291052076891 (2023-04-12), CC BY-SA 4.0. Alturas ±0,5 m',
        'Lado del Parque Centenario: jose_ecu en Mapillary, 312169776921244 (2017-07-21), CC BY-SA 4.0',
        'Largo de los dos cuerpos: aérea de Esri World Imagery, solo para medir',
        'Supuesto: la fachada sur de la torre repite la norte; el relieve y el mosaico llevan sus colores y sus masas, no el dibujo de sus autores',
    ],
    'origin': list(AT),
    'clear': [ring(-42, 5, 30, 56.4), ring(-47.2, 5, -42, 24.4), ring(-47.2, 28.4, -42, 56.4)],  # y su vereda de la Av. Quito, que en la foto no tiene árboles
    'near': 200,
    'wall': 0.3,
    'finishes': FINISHES,
    'looks': LOOKS,
    'openings': OPENINGS,
    'buildings': [{'id': 'corte', 'base': FLOOR, 'at': list(AT), 'turn': TURN, 'parts': parts}],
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
print(OUT.name, len(parts), 'piezas', OUT.stat().st_size // 1024, 'kB')
