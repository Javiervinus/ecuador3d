#!/usr/bin/env python3
"""La iglesia de Santo Domingo (San Vicente Ferrer) y la casa de su convento, en la Plaza Colón: la portada de dos torres con sus cúpulas rosadas, el atrio en alto con el muro de azulejos y la casa de dos pisos (tipo `pavilion`).

  python3 config/sites/santo-domingo/build.py      (sin dependencias; escribe config/sites/santo-domingo.json y config/grounds/plants/santo-domingo.json)

Medidas: cinco vistas de tres panorámicas de kaart_2 ajustadas a la vez (error de 1 a 10 px sobre 1600) y la aérea de Esri World Imagery para el fondo y la nave.
Marco: x hacia la derecha visto desde la plaza, z hacia la plaza; z = 0 es el muro de la casa e y = 0 su piso. En el juego la plaza sube 1 m cada 10 (en la foto, menos).
"""
import json
import math
import pathlib
import random

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT, PLANTS = ROOT / 'config/sites/santo-domingo.json', ROOT / 'config/grounds/plants/santo-domingo.json'
AT, TURN, FLOOR = (-556.0, 836.0), -68.0, 14.2
P = [-25.0, -18.5, -11.8, -5.2, 0.2, 5.8, 11.3]  # las pilastras de la casa: seis vanos
BAY = [(a + b) / 2 for a, b in zip(P, P[1:])]
DEEP = -16.0
FRIEZE, LEDGE, EAVE, COPING = 4.45, 5.5, 9.42, 11.78  # la casa: el friso, la repisa del segundo piso, el alero y el pretil
CHURCH, HALF, BODY = 22.5, 10.9, -3.6  # el eje de la portada, su medio ancho y su fondo
ATRIUM, LOW, HIGH = 2.95, 10.85, 19.75  # el atrio y las dos cornisas de la portada
GROUND = lambda x, z: -0.46 + 0.0963 * x - 0.05 * z  # el suelo del juego delante de la casa (medido, ±0,1 m)

LOOKS = {
    'marfil': {'color': '#cfc9b9', 'pattern': 'stucco'},
    'blanco': {'color': '#cecdc7', 'pattern': 'stucco'},
    'sillar': {'color': '#cbcac3', 'pattern': 'slabs', 'scale': [2.2, 0.8]},
    'crema': {'color': '#cec9bb', 'pattern': 'stucco'},
    'sombraClara': {'color': '#b9b3a3', 'pattern': 'stucco'},
    'oliva': {'color': '#97947c', 'pattern': 'blocks', 'scale': [2.6, 1.5]},
    'zocalo': {'color': '#757b72', 'pattern': 'stucco'},
    'moho': {'color': '#9a9a90', 'pattern': 'stucco'},
    'cornisa': {'color': '#bfbcb1', 'pattern': 'stucco'},
    'sombra': {'color': '#1d1d1c', 'ao': 0.6},
    'vidrio': {'color': '#3f4446', 'finish': 'vidrio'},
    'cortina': {'color': '#6d6c69', 'finish': 'vidrio'},
    'vitral': {'color': '#5b6063', 'pattern': 'diamonds', 'scale': [2.6, 2.6]},
    'marco': {'color': '#d2d2cd'},
    'puerta': {'color': '#c3bca9', 'pattern': 'tiles', 'scale': [0.7, 0.35]},
    'garaje': {'color': '#5d6a73', 'pattern': 'tiles', 'scale': [0.8, 0.4]},
    'hierro': {'color': '#1f2121'},
    'piedra': {'color': '#9b988f', 'pattern': 'stucco'},
    'habito': {'color': '#96948c'},
    'farol': {'color': '#55554f'},
    'capa': {'color': '#454441'},
    'cupula': {'color': '#b08a7d', 'pattern': 'stucco'},
    'teja': {'color': '#b9786a', 'pattern': 'roofTiles'},
    'terraza': {'color': '#a5a196', 'pattern': 'stucco'},
    'zinc': {'color': '#8b8981', 'pattern': 'corrugated'},
    'azulejo': {'color': '#d4d6d8', 'pattern': 'tiles', 'scale': [2.0, 2.0]},
    'azul': {'color': '#5b7296'},
    'celeste': {'color': '#9fb0c4'},
    'ocre': {'color': '#b39a63'},
    'letra': {'color': '#4a4b55'},
    'cenefa': {'color': '#a3a7a8', 'pattern': 'diamonds', 'scale': [3.0, 3.0]},
    'muro': {'color': '#cfc9ba', 'pattern': 'stucco'},
    'grada': {'color': '#8f8c84', 'pattern': 'slabs', 'scale': [1.4, 1.4]},
    'adoquin': {'color': '#77756f', 'pattern': 'blocks', 'scale': [0.6, 0.6]},
    'atrio': {'color': '#a39e90', 'pattern': 'slabs', 'scale': [1.0, 1.0]},
    'tierra': {'color': '#4b4a2c', 'pattern': 'soil'},
    'agua': {'color': '#4f86a8', 'finish': 'vidrio'},
    'fucsia': {'color': '#b0336c'},
    'amarillo': {'color': '#c9a93f'},
    'foco': {'color': '#efeadc', 'glow': {'color': '#ffe9c6', 'intensity': 2.0}},
}
FINISHES = {'vidrio': {'roughness': 0.16, 'metalness': 0.0}}
OPENINGS = {
    'local': {'depth': 0.7, 'fill': 'sombra', 'reveal': 'marfil'},
    'respiradero': {'depth': 0.14, 'fill': 'sombra', 'frame': {'look': 'moho', 'size': [0.05, 0.04], 'bars': [9, 1]}},
    'puerta': {'depth': 0.45, 'fill': 'vidrio', 'frame': {'look': 'piedra', 'size': [0.09, 0.06], 'bars': [2, 4]}, 'surround': {'look': 'marco', 'size': [0.28, 0.12], 'sides': 'tlr'}},
    'garaje': {'depth': 0.18, 'fill': 'garaje'},
}

box = lambda at, size, look, **k: {'is': 'box', 'at': at, 'size': size, 'look': look, 'open': True, **k}
bar = lambda path, look, **k: {'is': 'bar', 'path': path, 'look': look, **k}
plate = lambda z, outline, look, thick, **k: {'is': 'plate', 'at': [0, 0, z], 'outline': outline, 'thickness': thick, 'face': look, 'edge': look, **k}
turned = lambda at, profile, look, sides, **k: {'is': 'turned', 'at': at, 'profile': profile, 'look': look, 'sides': sides, **k}
group = lambda at, turn, parts, **k: {'is': 'group', 'at': at, 'turn': turn, 'parts': parts, **k}
use = lambda module, at, **k: {'is': 'use', 'module': module, 'at': at, **k}
slab = lambda ring, y, top, **k: {'is': 'slab', 'ring': ring, 'y': y, 'top': top, **k}
rect = lambda x0, y0, x1, y1: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
block = lambda x0, z0, x1, z1, y, wall, **k: {'is': 'mass', 'ring': [{'rect': [x0, z0, x1, z1], 'on': ['n', 'e', 's', 'o']}], 'y': y, 'wall': wall, **k}
span = lambda x0, x1, y0, y1, z, out, look, **k: box([(x0 + x1) / 2, y0, z + out / 2], [abs(x1 - x0), y1 - y0, out], look, **k)
circle = lambda x, y, r, n=20: [[round(x + r * math.cos(2 * math.pi * k / n), 3), round(y + r * math.sin(2 * math.pi * k / n), 3)] for k in range(n)]
hoop = lambda x, y, z, r, w, look, thick, n=20, **k: plate(z, circle(x, y, r, n), look, thick, holes=[circle(x, y, r - w, n)], **k)


def arched(x, w, y0, y1, n=10):
    """Un hueco con arco de medio punto: centro, medio ancho, pie y punta."""
    s = y1 - w
    return [[x - w, y0], *[[round(x - w * math.cos(math.pi * k / n), 3), round(s + w * math.sin(math.pi * k / n), 3)] for k in range(n + 1)], [x + w, y0]]


def gable(half, foot, apex, z, out, look, field):
    """Un frontón: el paño y sus dos cornisas inclinadas."""
    k = 0.32 * math.hypot(half, apex - foot) / half
    return [plate(z + out * 0.45, [[-half, foot], [half, foot], [0, apex - k * 0.5]], field, out * 0.45),
            plate(z + out, [[-half - 0.12, foot], [0, apex], [half + 0.12, foot], [half - 0.7, foot], [0, apex - k], [-half + 0.7, foot]], look, out)]


def window():
    """La ventana doble de la casa: dos arcos en un recuadro blanco, con su antepecho; x = 0 es su eje e y = 0 la repisa."""
    parts = [span(-1.2, 1.2, 0.95, 3.45, 0.0, 0.05, 'cortina'), plate(0.17, rect(-1.3, 0.85, 1.3, 3.68), 'marco', 0.13, holes=[arched(s * 0.56, 0.44, 1.05, 3.35) for s in (-1, 1)])]
    parts += [span(-1.38, 1.38, 3.6, 3.74, 0.0, 0.26, 'marco'), span(-1.34, 1.34, 0.72, 0.9, 0.0, 0.26, 'marco'), span(-1.22, 1.22, 0.0, 0.74, 0.0, 0.15, 'marco'), span(-0.8, 0.8, 0.26, 0.5, 0.15, 0.03, 'blanco', near=True)]
    for s in (-1, 1):
        x = s * 0.56
        parts += [box([x, 1.05, 0.08], [0.05, 2.28, 0.04], 'marco', near=True), *[box([x, y, 0.08], [0.88, 0.05, 0.04], 'marco', near=True) for y in (1.6, 2.25, 2.88)]]
        parts += [bar([[x, 2.9, 0.08], [x + 0.42 * math.cos(math.radians(a)), 2.9 + 0.42 * math.sin(math.radians(a)), 0.08]], 'marco', r=0.02, near=True) for a in (45, 135)]
        parts.append(span(x - 0.42, x + 0.42, 1.05, 2.75, 0.05, 0.012, 'sombra', near=True))
    return parts


def pilaster():
    """La pilastra del segundo piso con su pedestal, su capitel y el farol; y = 0 es la repisa."""
    return [span(-0.4, 0.4, 0, 0.72, 0, 0.22, 'marco'), span(-0.45, 0.45, 0.66, 0.78, 0, 0.28, 'marco'), span(-0.26, 0.26, 0.78, 3.5, 0, 0.16, 'marco'), span(-0.32, 0.32, 3.45, 3.62, 0, 0.22, 'marco'), span(-0.38, 0.38, 3.62, 3.92, 0, 0.3, 'marco'),
            bar([[0, 3.75, 0.2], [0, 3.82, 0.62]], 'hierro', r=0.025, near=True), turned([0, 3.1, 0.62], [[0.09, 0], [0.24, 0.5], [0.27, 0.52], [0.07, 0.72], [0, 0.76]], 'farol', 6, flat=True), turned([0, 3.03, 0.62], [[0, 0], [0.08, 0.02], [0.1, 0.07]], 'foco', 6, near=True)]


def house():
    """La casa del convento: seis vanos entre pilastras, los locales abajo y las ventanas dobles arriba."""
    x0, x1 = P[0], P[-1] + 0.1
    left = lambda x: round(x - x0, 3)
    shops = [BAY[0], BAY[1] - 0.5, BAY[2] + 0.1]
    rows = [{'style': 'local', 'y': 3.6, 'h': 3.05, 'w': 3.1, 'at': [left(x) for x in shops]}, {'style': 'respiradero', 'y': 6.95, 'h': 0.38, 'w': 3.1, 'at': [left(x) for x in shops]},
            {'style': 'puerta', 'y': 3.6, 'h': 3.6, 'w': 2.0, 'at': [left(BAY[3])]}, {'style': 'respiradero', 'y': 7.2, 'h': 0.4, 'w': 2.7, 'at': [left(BAY[4])]}, {'style': 'garaje', 'y': 3.6, 'h': 3.6, 'w': 2.8, 'at': [left(BAY[5] + 0.55)]}]
    parts = [
        block(x0, DEEP, x1, 0, [-3.6, LEDGE], 'marfil', facades=[{'on': 's', 'rows': rows}]),
        block(x0, DEEP, x1, 0, [LEDGE, EAVE + 0.4], 'oliva'),
        block(x0, DEEP, x1, 0.1, [EAVE + 0.4, COPING], 'blanco', top='terraza', parapet={'drop': 1.1, 'thickness': 0.3}),
        # El friso, la repisa y el alero, en fajas que salen cada vez más.
        span(x0, x1, FRIEZE, FRIEZE + 0.2, 0, 0.14, 'marco'), span(x0, x1, FRIEZE + 0.62, FRIEZE + 0.8, 0, 0.26, 'marco'), span(x0 - 0.1, x1, LEDGE - 0.24, LEDGE + 0.02, 0, 0.42, 'marco'),
        span(x0, x1, EAVE, EAVE + 0.3, 0, 0.18, 'marco'), span(x0, x1, EAVE + 0.3, EAVE + 0.52, 0, 0.4, 'marco'), span(x0 - 0.2, x1, EAVE + 0.52, EAVE + 0.72, 0, 0.66, 'marco'), span(x0 - 0.25, x1, EAVE + 0.72, EAVE + 0.94, 0, 0.8, 'cornisa'),
        span(x0, x1, COPING - 0.16, COPING + 0.02, 0.05, 0.22, 'cornisa'),
        {'is': 'roof', 'rect': [-6.4, -10.8, x1 - 0.1, -0.5], 'y': COPING - 0.4, 'rise': 2.3, 'thickness': 0.12, 'along': 'x', 'kind': 'gable', 'top': 'teja', 'side': 'teja', 'bottom': 'sombra'},
    ]
    for k, x in enumerate(P):
        x = min(max(x, x0 + 0.42), x1 - 0.42)
        parts += [use('pilastra', [x, LEDGE, 0]), span(x - 0.45, x + 0.45, EAVE + 0.94, COPING + 0.1, 0.05, 0.28, 'blanco')]
        if k not in (3, 4):
            parts += [span(x - 0.5, x + 0.5, 0.35, 4.1, 0, 0.18, 'blanco'), span(x - 0.58, x + 0.58, 4.1, FRIEZE, 0, 0.27, 'marco'), span(x - 0.5, x + 0.5, FRIEZE, FRIEZE + 0.62, 0, 0.22, 'marco')]
    parts += [use('ventana', [x, LEDGE, 0]) for x in BAY]
    # El zócalo, cortado en las puertas.
    doors = sorted([(x - 1.55, x + 1.55) for x in shops] + [(BAY[3] - 1.3, BAY[3] + 1.3), (BAY[5] - 0.85, BAY[5] + 1.95)])
    for a, b in zip([x0] + [b for _, b in doors], [a for a, _ in doors] + [x1]):
        if b - a > 0.1:
            parts.append(span(a, b, -0.4, 0.36, 0, 0.09, 'zocalo'))
    # La portada de la casa: dos columnas, su entablamento y el frontón.
    half = (P[4] - P[3]) / 2
    porch = [turned([s * half, 0, 0.4], [[0.44, 0], [0.44, 0.34], [0.33, 0.46], [0.29, 3.85], [0.31, 3.9], [0.4, 4.05], [0.45, 4.4], [0.45, 4.45]], 'marco', 14, solid=True) for s in (-1, 1)]
    porch += [span(-half - 0.5, half + 0.5, FRIEZE, FRIEZE + 0.5, 0, 0.82, 'marco'), span(-half - 0.62, half + 0.62, FRIEZE + 0.5, LEDGE + 0.05, 0, 1.0, 'marco'), *gable(half + 0.66, LEDGE + 0.05, LEDGE + 1.62, 0.1, 0.9, 'marco', 'marfil')]
    parts.append(group([BAY[3], 0, 0], 0, porch))
    # El escudo de la orden (la cruz sobre su campo), los carteles y lo que se ve en los locales.
    x = BAY[4]
    parts += [plate(0.05, circle(x, 2.55, 0.74), 'piedra', 0.05), hoop(x, 2.55, 0.1, 0.8, 0.12, 'capa', 0.1), plate(0.09, [[x - 0.42, 3.0], [x - 0.42, 2.45], [x, 1.98], [x + 0.42, 2.45], [x + 0.42, 3.0]], 'marco', 0.04),
              *[bar([[x - s * 0.38, 2.96, 0.11], [x + s * 0.3, 2.2, 0.11]], 'capa', flat=[0.12, 0.03], near=True) for s in (-1, 1)], plate(0.07, [[x - 0.14, 3.34], [x, 3.62], [x + 0.14, 3.34]], 'capa', 0.06, near=True)]
    parts += [span(P[5] + 0.72, P[5] + 1.35, 1.0, 3.5, 0, 0.05, 'moho', near=True), span(P[2] + 0.75, P[2] + 1.45, 2.4, 4.0, 0.02, 0.08, 'fucsia'), span(BAY[3] - 2.05, BAY[3] - 1.5, 1.5, 1.95, 0, 0.04, 'capa', near=True)]
    goods = random.Random('locales')
    for x in shops:
        for k in range(9):
            parts.append(box([x - 1.35 + 0.33 * k, goods.choice((0.0, 0.0, 0.9)), -0.45], [0.3, goods.uniform(0.6, 1.5), 0.25], goods.choice(('fucsia', 'amarillo', 'azul', 'celeste', 'moho', 'blanco', 'garaje')), near=True))
        parts.append(box([x, 2.86, -0.35], [2.6, 0.05, 0.12], 'foco', near=True))
    return parts


def twin(y0, y1, half, gap, look):
    """Dos ventanas angostas de arco con su celosía, bajo un arco ciego."""
    return [span(-gap - half - 0.1, gap + half + 0.1, y0 - 0.1, y1 - 0.2, 0.0, 0.05, look),
            plate(0.18, rect(-gap - half - 0.22, y0 - 0.12, gap + half + 0.22, y1 + 0.12), 'crema', 0.16, holes=[arched(s * gap, half, y0, y1, 8) for s in (-1, 1)]),
            plate(0.24, arched(0, gap + half + 0.42, y0 - 0.3, y1 + 0.95, 14), 'blanco', 0.24, holes=[arched(0, gap + half + 0.22, y0 - 0.12, y1 + 0.75, 14)]), span(-gap - half - 0.5, gap + half + 0.5, y0 - 0.42, y0 - 0.22, 0, 0.32, 'blanco')]


def turret():
    """La linterna de una torre: ocho columnas, el tambor con sus óculos, la cúpula rosada y la cruz de hierro."""
    parts = [turned([0, 0, 0], [[1.6, 0], [1.6, 0.42], [1.42, 0.5], [1.42, 0.78], [0, 0.8]], 'blanco', 20)]
    for k in range(8):
        a = math.pi * (k + 0.5) / 4
        parts.append(turned([1.12 * math.cos(a), 0.78, 1.12 * math.sin(a)], [[0.24, 0], [0.24, 0.14], [0.17, 0.2], [0.15, 3.7], [0.23, 3.86], [0.25, 4.0]], 'blanco', 8))
    parts += [turned([0, 0, 0], [[0, 4.74], [1.3, 4.76], [1.36, 5.08], [1.62, 5.2], [1.64, 5.36], [1.28, 5.46], [1.22, 5.5], [1.22, 6.2], [1.3, 6.26], [1.3, 6.36], [1.2, 6.4]], 'blanco', 20),
              turned([0, 0, 0], [[1.2, 6.4], [1.17, 6.8], [1.02, 7.3], [0.74, 7.75], [0.4, 8.04], [0.15, 8.14]], 'cupula', 20), turned([0, 8.1, 0], [[0.15, 0], [0.18, 0.12], [0.06, 0.26], [0.1, 0.4], [0.03, 0.5], [0.03, 0.8]], 'piedra', 8)]
    for k in range(4):
        parts.append(group([0, 0, 0], 90 * k, [plate(1.24, circle(0, 5.86, 0.27, 12), 'sombra', 0.03), hoop(0, 5.86, 1.28, 0.36, 0.1, 'blanco', 0.1, 12)]))
    parts += [bar([[0, 8.8, 0], [0, 10.2, 0]], 'hierro', flat=[0.07, 0.07]), bar([[-0.48, 9.62, 0], [0.48, 9.62, 0]], 'hierro', flat=[0.07, 0.07]), hoop(0, 9.62, 0.02, 0.27, 0.05, 'hierro', 0.04, 12, near=True)]
    parts += [hoop(x, y, 0.02, 0.11, 0.05, 'hierro', 0.04, 8, near=True) for x, y in ((-0.5, 9.62), (0.5, 9.62), (0, 10.22))]
    return parts


def facade():
    """La portada de la iglesia, con x = 0 en su eje: el cuerpo bajo de sillares, el portal, el cuerpo alto con el rosetón y las torres."""
    H = HALF
    parts = [
        block(-H, BODY, H, 0.1, [-1.6, LOW - 0.3], 'sillar'),
        block(-H + 0.05, BODY, H - 0.05, 0.0, [LOW - 0.3, HIGH - 0.5], 'crema', bands=[{'look': 'blanco', 'size': [1.6, 0.24, 0.26]}, {'look': 'blanco', 'size': [7.45, 0.26, 0.16]}, {'look': 'blanco', 'size': [8.0, 0.25, 0.4]}, {'look': 'cornisa', 'size': [8.25, 0.3, 0.85]}]),
        block(-H - 0.1, BODY, H + 0.1, 0.1, [HIGH - 0.5, HIGH], 'blanco', top='terraza', bands=[{'look': 'cornisa', 'size': [0.0, 0.5, 0.75]}]),
        span(-H - 0.3, H + 0.3, LOW - 0.5, LOW - 0.25, 0.1, 0.4, 'blanco'), span(-H - 0.45, H + 0.45, LOW - 0.25, LOW, 0.1, 0.62, 'cornisa'), span(-H, H, LOW, LOW + 0.5, 0.0, 0.3, 'blanco'),
        span(-H - 0.05, H + 0.05, -0.4, 3.35, 0.1, 0.1, 'sombraClara'), span(-H - 0.05, H + 0.05, 9.05, 9.25, 0.1, 0.12, 'blanco'),
        box([-H + 0.4, HIGH - 0.75, 0.55], [0.18, 0.2, 0.36], 'blanco', near=True, repeat={'count': 46, 'step': [round((2 * H - 0.8) / 45, 4), 0, 0]}),
    ]
    # El cuerpo alto: pilastras, ventanas dobles, guirnaldas y el rosetón en su recuadro.
    for s in (-1, 1):
        for u, w in ((H - 0.45, 0.7), (6.95, 0.5), (4.95, 0.6), (4.05, 0.6)):
            parts += [span(s * u - w / 2, s * u + w / 2, 12.45, 17.75, 0, 0.15, 'crema'), span(s * u - w / 2 - 0.08, s * u + w / 2 + 0.08, 17.75, 18.05, 0, 0.24, 'blanco')]
        parts.append(group([s * 8.75, 0, 0], 0, twin(12.95, 16.2, 0.36, 0.44, 'vitral')))
        parts.append(bar([[s * 8.75 + 1.25 * math.cos(math.pi * k / 8), 17.75 - 0.45 * math.sin(math.pi * k / 8), 0.12] for k in range(9)], 'blanco', r=0.09, sides=6, near=True))
        parts.append(use('linterna', [s * 8.75, HIGH, -1.4]))
        # Abajo, de afuera hacia el centro: la ventana alta de reja con su frontoncito, la puerta del lado y su medallón.
        side = [span(-0.85, 0.85, 4.8, 8.3, 0.1, 0.05, 'cortina'), plate(0.28, arched(0, 0.95, 4.72, 8.62), 'blanco', 0.18, holes=[arched(0, 0.72, 4.92, 8.4)]), span(-1.05, 1.05, 4.5, 4.75, 0.1, 0.34, 'blanco')]
        side += [box([-0.6, 4.92, 0.24], [0.04, 2.8, 0.04], 'marco', near=True, repeat={'count': 6, 'step': [0.24, 0, 0]}), box([0, 5.2, 0.24], [1.44, 0.05, 0.05], 'marco', near=True, repeat={'count': 7, 'step': [0, 0.42, 0]})]
        side += [span(-1.15, 1.15, 8.95, 9.1, 0.1, 0.3, 'blanco'), plate(0.36, [[-1.25, 9.1], [1.25, 9.1], [0, 9.72]], 'blanco', 0.26)]
        parts.append(group([s * 8.85, 0, 0], 0, side))
        door = [span(-0.95, 0.95, ATRIUM, 6.15, 0.1, 0.12, 'blanco'), span(-0.68, 0.68, ATRIUM, 5.85, 0.16, 0.08, 'puerta'), span(-1.05, 1.05, 6.15, 6.35, 0.1, 0.24, 'blanco'), box([0, ATRIUM, 0.25], [0.04, 2.9, 0.03], 'moho', near=True)]
        door += [plate(0.2, circle(0, 8.05, 0.78), 'piedra', 0.1), hoop(0, 8.05, 0.28, 0.9, 0.18, 'moho', 0.18), plate(0.26, circle(0, 8.05, 0.42, 8), 'moho', 0.06), *[plate(0.24, circle(0.9 * math.cos(math.pi * k / 4), 8.05 + 0.9 * math.sin(math.pi * k / 4), 0.2, 8), 'moho', 0.14, near=True) for k in range(8)]]
        parts.append(group([s * 5.87, 0, 0], 0, door))
    parts += [plate(0.05, circle(0, 15.3, 1.2, 24), 'vitral', 0.04), hoop(0, 15.3, 0.2, 1.52, 0.4, 'blanco', 0.2, 28), hoop(0, 15.3, 0.12, 0.34, 0.14, 'blanco', 0.1, 12), plate(0.13, circle(0, 15.3, 0.2, 10), 'sombra', 0.03, near=True)]
    parts += [bar([[0.3 * math.cos(a), 15.3 + 0.3 * math.sin(a), 0.09], [1.15 * math.cos(a), 15.3 + 1.15 * math.sin(a), 0.09]], 'blanco', flat=[0.06, 0.05], near=True) for a in [math.pi * k / 10 for k in range(20)]]
    parts += [span(-2.5, 2.5, 17.2, 17.4, 0, 0.14, 'blanco'), span(-2.3, 2.3, 13.05, 13.2, 0, 0.14, 'blanco')]
    # El frontón y el santo sobre su pedestal.
    parts += gable(4.6, HIGH, 21.55, -0.5, 1.1, 'blanco', 'crema')
    parts.append(plate(0.02, circle(0, 20.35, 0.3, 12), 'piedra', 0.1, near=True))
    parts.append({'is': 'roof', 'rect': [-4.6, BODY, 4.6, -0.6], 'y': HIGH, 'rise': 1.5, 'thickness': 0.1, 'along': 'z', 'kind': 'gable', 'top': 'terraza', 'side': 'blanco', 'bottom': 'sombra'})
    parts += [plate(-0.15, [[-1.6, 20.95], [1.6, 20.95], [0.75, 21.75], [0.62, 22.25], [-0.62, 22.25], [-0.75, 21.75]], 'blanco', 1.0), box([0, 22.25, -0.65], [1.4, 0.18, 1.1], 'moho')]
    parts += [turned([0, 22.43, -0.65], [[0.46, 0], [0.4, 0.5], [0.33, 1.1], [0.36, 1.5], [0.27, 1.78], [0.09, 1.86], [0.08, 1.94], [0.16, 2.0], [0.17, 2.16], [0.1, 2.3], [0, 2.33]], 'habito', 10),
              turned([0, 22.43, -0.7], [[0.52, 0], [0.45, 0.6], [0.4, 1.2], [0.42, 1.55], [0.3, 1.8]], 'capa', 8, sweep=[170, 370]),
              bar([[-0.55, 22.43, -0.45], [-0.55, 24.95, -0.45]], 'capa', r=0.035), bar([[-0.72, 24.7, -0.45], [-0.38, 24.7, -0.45]], 'capa', r=0.03), bar([[-0.3, 23.85, -0.6], [-0.55, 23.6, -0.45]], 'habito', r=0.08, sides=6), bar([[0.3, 23.85, -0.6], [0.5, 23.45, -0.35], [0.2, 23.35, -0.25]], 'habito', r=0.08, sides=6)]
    # El portal: el paño salido con su gran arco, las cuatro columnas y el frontón de abajo.
    w, z = 3.35, 0.9
    parts += [plate(z, rect(-w, 2.0, w, LOW - 0.5), 'blanco', 0.8, holes=[arched(0, 1.75, ATRIUM, 9.25, 16)], solid=True), plate(z + 0.1, arched(0, 2.1, 7.3, 9.6, 16) + arched(0, 1.76, 7.3, 9.26, 16)[::-1], 'crema', 0.1),
              span(-1.75, 1.75, ATRIUM, 9.25, 0.1, 0.06, 'crema'), span(-1.2, 1.2, ATRIUM, 6.4, 0.16, 0.1, 'puerta'), box([0, ATRIUM, 0.28], [0.05, 3.45, 0.04], 'moho', near=True), span(-1.75, 1.75, 6.9, 7.2, 0.1, 0.5, 'blanco'),
              plate(0.24, arched(0, 1.62, 7.2, 9.12, 14), 'vitral', 0.06), hoop(0, 7.95, 0.36, 0.78, 0.14, 'blanco', 0.12, 18), hoop(0, 7.95, 0.36, 0.28, 0.1, 'blanco', 0.12, 10)]
    parts += [hoop(0.52 * math.cos(math.pi * k / 3), 7.95 + 0.52 * math.sin(math.pi * k / 3), 0.35, 0.25, 0.07, 'blanco', 0.1, 10, near=True) for k in range(6)]
    for s in (-1, 1):
        parts += [span(s * 1.8, s * (w + 0.1), 6.9, 7.3, z - 0.1, 0.62, 'blanco'), box([s * 2.55, ATRIUM - 0.3, z + 0.28], [1.6, 1.15, 0.62], 'blanco', open=False)]
        parts += [turned([s * u, ATRIUM + 0.85, z + 0.28], [[0.27, 0], [0.27, 0.14], [0.21, 0.22], [0.18, 2.7], [0.27, 2.98], [0.29, 3.1]], 'blanco', 12, solid=True) for u in (2.15, 2.95)]
        parts.append(span(s * 3.0, s * w, LOW - 0.5, LOW, 0.1, 1.05, 'blanco'))
    parts += [span(-w - 0.15, w + 0.15, LOW - 0.35, LOW + 0.05, 0.1, 1.15, 'cornisa'), *gable(w + 0.2, LOW + 0.05, 12.6, 0.1, 1.05, 'blanco', 'crema')]
    # Los reflectores de la cornisa.
    parts += [box([u, LOW + 0.05, 0.85], [0.32, 0.26, 0.24], 'hierro', near=True, tilt=[0, -30]) for u in (-10.2, -8.0, -6.6, -4.4, 4.4, 6.6, 8.0, 10.2)]
    return parts


def nave():
    """La nave, por la aérea: sale 15° torcida de la portada; su alto, estimado (desde la plaza no se ve)."""
    parts = [block(-7.4, -38, 7.4, 0, [-1, 11.2], 'marfil'), {'is': 'roof', 'rect': [-7.8, -38.2, 7.8, 0], 'y': 11.2, 'rise': 2.4, 'thickness': 0.15, 'along': 'z', 'kind': 'gable', 'top': 'zinc', 'side': 'blanco', 'bottom': 'sombra'}]
    parts += [turned([s * 6.2, 10.6, -36.4], [[2.0, 0], [2.0, 1.6], [2.15, 1.8], [1.95, 1.9], [1.75, 2.9], [1.1, 3.8], [0.3, 4.3], [0.12, 5.2], [0, 5.3]], 'blanco', 16) for s in (-1, 1)]
    return group([CHURCH + 0.9, 0, BODY + 0.9], 15.5, parts)


FLAT, CLIMB = 27.5, 0.14  # hasta dónde va plano el atrio y cuánto sube después, con el cerro del juego
WALL = ((10.3, 3.7), (8.3, 13.4))  # el muro de azulejos: del pie de la casa hacia la plaza


def atrium():
    """El atrio en alto, sus dos escalinatas y el muro de azulejos con el nombre de la ciudad."""
    (ax, az), (bx, bz) = WALL
    parts = [slab([[15.6, 0.1], [FLAT, 0.1], [FLAT, 17.2], [11.7, 17.2], [11.7, bz + 0.1], [bx + 0.1, bz + 0.1], [ax + 0.1, az], [15.6, az]], [-1.3, ATRIUM], 'atrio', side='muro')]
    parts.append(slab([[FLAT, 0.1], [34.6, 0.1], [34.6, 17.2], [FLAT, 17.2]], [ATRIUM - FLAT * CLIMB - 3, ATRIUM - FLAT * CLIMB], 'atrio', side='muro', slope=[CLIMB, 0]))
    high = ATRIUM + (34.4 - FLAT) * CLIMB
    tread = {'look': 'grada', 'thickness': 0.05, 'nosing': 0.02}
    parts.append({'is': 'stairs', 'from': [9.2, 0.2, (0.15 + az) / 2], 'to': [15.6, ATRIUM, (0.15 + az) / 2], 'width': az - 0.2, 'steps': 16, 'tread': tread, 'solid': 'grada'})
    low = GROUND(5.0, 15.4) + 0.08
    parts.append({'is': 'stairs', 'from': [4.9, low, (bz + 17.3) / 2], 'to': [11.7, ATRIUM, (bz + 17.3) / 2], 'width': 17.1 - bz, 'steps': 21, 'tread': tread, 'solid': 'grada'})
    long, turn = math.dist(*WALL), math.degrees(math.atan2(bz - az, bx - ax))
    h, m = long / 2, 1.45
    wall = [span(-h, h, -1.7, 3.3, -0.15, 0.3, 'azulejo', open=False), span(-h - 0.05, h + 0.05, 3.3, 3.58, -0.2, 0.4, 'cenefa', open=False), span(-h, h, -1.7, 0.15, 0.15, 0.03, 'muro')]
    # El letrero en su marco de cintas azules y ocres.
    wall += [plate(0.17, rect(-3.55, m - 0.62, 3.55, m + 0.66), 'azul', 0.03, holes=[rect(-3.42, m - 0.49, 3.42, m + 0.53)]), plate(0.165, rect(-3.75, m - 0.8, 3.75, m + 0.84), 'ocre', 0.02, holes=[rect(-3.6, m - 0.66, 3.6, m + 0.7)]),
             {'is': 'letters', 'text': 'SANTIAGO DE GUAYAQUIL', 'font': 'serif', 'height': 0.31, 'depth': 0.02, 'at': [0, m - 0.13, 0.17], 'flush': True, 'spacing': 0.07, 'face': 'letra', 'side': 'letra'},
             hoop(0, m + 1.12, 0.17, 0.3, 0.07, 'azul', 0.03, 16), plate(0.17, [[round((0.19 if k % 2 == 0 else 0.08) * math.sin(math.pi * k / 5), 3), round(m + 1.12 + (0.19 if k % 2 == 0 else 0.08) * math.cos(math.pi * k / 5), 3)] for k in range(10)][::-1], 'azul', 0.03)]
    for s in (-1, 1):
        wall += [plate(0.17, [[s * 0.4, m + 0.86], [s * 2.0, m + 0.86], [s * 1.8, m + 1.02], [s * 1.2, m + 1.0], [s * 0.75, m + 1.3], [s * 0.5, m + 1.12]][::s], 'celeste', 0.02), hoop(s * 2.35, m + 1.02, 0.17, 0.2, 0.07, 'azul', 0.03, 12), hoop(s * 3.95, m + 0.02, 0.17, 0.26, 0.09, 'celeste', 0.03, 12),
                 plate(0.17, rect(s * 4.55 - 0.3, m - 0.75, s * 4.55 + 0.3, m + 1.15), 'azul', 0.02, holes=[rect(s * 4.55 - 0.23, m - 0.68, s * 4.55 + 0.23, m + 1.08)]), plate(0.17, circle(s * 4.55, m + 0.5, 0.15, 10), 'ocre', 0.02)]
    parts.append(group([(ax + bx) / 2, 0, (az + bz) / 2], turn, wall))
    # Las barandas del atrio, sobre la escalinata del fondo.
    parts.append({'is': 'rail', 'path': [[11.8, ATRIUM, bz + 0.1], [11.8, ATRIUM, bz - 0.4]], 'height': 0.95, 'post': {'every': 0.5, 'size': [0.05, 0.05], 'look': 'hierro'}, 'lines': {'at': [0.5], 'r': 0.02, 'look': 'hierro'}, 'cap': {'r': 0.03, 'look': 'hierro'}})
    parts.append({'is': 'rail', 'path': [[11.8, ATRIUM, 17.1], [FLAT, ATRIUM, 17.1], [34.4, high, 17.1], [34.4, high, 0.3]], 'height': 0.95, 'post': {'every': 1.6, 'size': [0.05, 0.05], 'look': 'hierro'}, 'lines': {'at': [0.12, 0.5], 'r': 0.02, 'look': 'hierro'}, 'cap': {'r': 0.03, 'look': 'hierro'}})
    return parts


POOL, RADIUS, RIM = (0.4, 6.6), 2.7, 0.75  # la pileta: centro, radio y el alto de su borde


def plaza():
    """Delante de la casa: la terraza de los locales con su jardinera, la calzada de adoquín que sube a la iglesia y la pileta."""
    slope, level = [0.0963, -0.05], -0.46
    parts = [slab([[-7.8, 1.5], [15.5, 1.5], [9.7, 3.7], [7.7, 13.3], [5.0, 13.3], [2.0, 11.6], [-2.6, 9.2], [-7.8, 4.7]], [level - 0.5, level + 0.07], 'adoquin', side='muro', slope=slope)]
    parts.append(slab([[P[0], 0], [P[4] + 0.75, 0], [P[4] + 0.75, 1.5], [P[0], 1.5]], [-3.6, 0.0], 'grada', side='muro'))
    parts.append({'is': 'stairs', 'from': [BAY[3], GROUND(BAY[3], 2.9) + 0.07, 2.75], 'to': [BAY[3], 0, 1.5], 'width': 5.9, 'steps': 4, 'tread': {'look': 'grada', 'thickness': 0.05, 'nosing': 0.02}, 'solid': 'grada'})
    # El murete de la terraza con su verja, y la jardinera a sus pies.
    a, b = P[0], P[3] - 0.75
    parts += [box([(a + b) / 2, -3.6, 1.42], [b - a, 3.75, 0.2], 'muro', open=False), box([a + 0.1, -3.6, 0.75], [0.2, 4.6, 1.5], 'muro', open=False), box([(a + b) / 2, 0.92, 1.42], [b - a, 0.14, 0.26], 'muro')]
    n = 7
    parts.append(box([a + 0.15, 0.15, 1.42], [0.3, 0.8, 0.2], 'muro', repeat={'count': n + 1, 'step': [round((b - a - 0.3) / n, 4), 0, 0]}))
    parts.append({'is': 'rail', 'path': [[a, 0.12, 1.42], [b, 0.12, 1.42]], 'height': 0.8, 'post': {'every': 0.14, 'size': [0.03, 0.05], 'look': 'hierro'}, 'lines': {'at': [0.08], 'r': 0.015, 'look': 'hierro'}})
    bed = [[a, 1.52], [b, 1.52], [b, 3.7], [-10.0, 3.3], [-14.0, 2.2], [a, 2.1]]
    parts.append(slab(bed, [level - 0.6, level + 0.24], 'tierra', side='muro', slope=slope))
    # La pileta: el murete redondo, el agua, la verja y sus tres chorros.
    (cx, cz), r = POOL, RADIUS
    parts += [turned([cx, -1.2, cz], [[r, 0], [r, 1.2 + RIM - 0.12], [r + 0.08, 1.2 + RIM - 0.1], [r + 0.08, 1.2 + RIM], [r - 0.22, 1.2 + RIM], [r - 0.22, 1.2 + RIM - 0.4]], 'muro', 28, solid=True), turned([cx, RIM - 0.22, cz], [[r - 0.2, 0], [0, 0.005]], 'agua', 28)]
    path = [[round(cx + (r - 0.07) * math.cos(2 * math.pi * k / 20), 3), RIM, round(cz + (r - 0.07) * math.sin(2 * math.pi * k / 20), 3)] for k in range(21)]
    parts.append({'is': 'rail', 'path': path, 'height': 0.55, 'post': {'every': 0.21, 'size': [0.025, 0.025], 'look': 'hierro'}, 'lines': {'at': [0.42], 'r': 0.015, 'look': 'hierro'}})
    parts += [turned([cx + u, RIM - 0.22, cz + v], [[0.05, 0], [0.09, 0.5], [0.16, 0.62], [0.2, 0.42]], 'celeste', 8, near=True) for u, v in ((-1.1, 0.2), (0.1, -0.5), (1.1, 0.4))]
    return parts


t = math.radians(TURN)
world = lambda x, z: [AT[0] + x * math.cos(t) - z * math.sin(t), AT[1] + x * math.sin(t) + z * math.cos(t)]
ring = lambda x0, z0, x1, z1: [world(x, z) for x, z in ((x0, z0), (x1, z0), (x1, z1), (x0, z1))]
rnd, plants = random.Random('santo domingo'), {}


def put(kind, x, z, wide=10, high=10, y=0.2):
    plants.setdefault(kind, []).append([*(round(v, 2) for v in world(x, z)), rnd.randrange(360), wide, high, round(y * 100)])  # la altura va sobre el suelo del juego


# La jardinera: las ixoras rojas y los setos redondos de la foto. Detrás del muro de azulejos, los tres cipreses podados; en la portada de la casa, el arbolito.
x = P[0] + 0.7
while x < P[3] - 1.2:
    deep = 1.85 if x < -14 else 2.0 + (x + 14) * 0.17
    put(rnd.choice(('ixora', 'ixora', 'ixora', 'seto', 'duranta')), x, deep, rnd.randrange(9, 12), rnd.randrange(8, 11), 0.35)
    if x > -13:
        put(rnd.choice(('ixora', 'croto', 'seto')), x + 0.3, deep + 0.75, 9, 8, 0.35)
    x += rnd.uniform(0.75, 1.0)
for x, z in ((11.4, 5.2), (11.0, 7.6), (10.5, 10.0)):
    put('cipres', x, z, 11, 24, ATRIUM - GROUND(x, z))
put('guayacan', -9.6, 2.9, 24, 32, 0.3)

parts = house() + [group([CHURCH, 0, 0], 0, facade()), nave()] + atrium() + plaza()
lamps = []
for x in P[1:-1]:
    a, b = world(x, 0.62)
    lamps.append({'x': a, 'z': b, 'lift': 0, 'h': round(LEDGE + 3.1 + 0.25 - GROUND(x, 0.6), 2), 'out': 0, 'power': 0.35, 'led': False})
file = {
    'name': 'Iglesia de Santo Domingo y casa del convento, Plaza Colón',
    'generated': 'config/sites/santo-domingo/build.py',
    'sources': [
        'Portada, casa y muro de azulejos: panorámicas de kaart_2 en Mapillary, 207839205305928, 189964923857152 y 6150294911690551 (2023-04-12), CC BY-SA 4.0. Ajuste conjunto; alturas ±0,4 m',
        'Terraza, jardinera y locales: kaart_2 en Mapillary, 1268267453779311 y 3391420297789186 (2023-04-12), CC BY-SA 4.0',
        'Fondo de la casa y nave: aérea de Esri World Imagery, solo para medir (±1 m)',
        'Supuesto: el alto de la nave y sus dos cúpulas de atrás; el atrio por detrás del muro; en el juego la plaza sube más que en la foto, y por eso la terraza queda más alta en la punta izquierda y el atrio sube en la derecha',
    ],
    'origin': list(AT),
    'clear': [ring(P[0], DEEP, P[-1] + 0.3, 1.6), ring(11.0, BODY - 0.3, 34.7, 17.4), [world(x, z) for x, z in ((15.0, -4), (33.5, -1), (43.5, -39), (27.0, -43))], [world(x, z) for x, z in ((-7.8, 1.5), (15, 1.5), (12, 14), (5, 13.3), (-7.8, 4.7))]],
    'near': 150,
    'wall': 0.3,
    'finishes': FINISHES,
    'looks': LOOKS,
    'openings': OPENINGS,
    'modules': {'ventana': window(), 'pilastra': pilaster(), 'linterna': turret()},
    'buildings': [{'id': 'santoDomingo', 'base': FLOOR, 'at': list(AT), 'turn': TURN, 'parts': parts}],
    'lights': lamps,
}


def tidy(v):
    if isinstance(v, float):
        v = round(v, 3)
        return int(v) if v == int(v) else v
    if isinstance(v, dict):
        return {k: tidy(x) for k, x in v.items()}
    return [tidy(x) for x in v] if isinstance(v, (list, tuple)) else v


slopes = [p['slope'] for p in parts if 'slope' in p]
file = tidy(file)
for p, s in zip([p for p in file['buildings'][0]['parts'] if 'slope' in p], slopes):
    p['slope'] = s
one = lambda v: json.dumps(v, ensure_ascii=False, separators=(', ', ': '))
rows = []
for key, value in file.items():
    if key == 'buildings':
        blocks = ['  {' + ', '.join(f'"{k}": {one(v)}' for k, v in b.items() if k != 'parts') + ', "parts": [\n    ' + ',\n    '.join(map(one, b['parts'])) + ']}' for b in value]
        rows.append('"buildings": [\n' + ',\n'.join(blocks) + ']')
    elif key in ('looks', 'openings', 'modules'):
        rows.append(f'"{key}": {{\n  ' + ',\n  '.join(f'"{k}": {one(v)}' for k, v in value.items()) + '}')
    else:
        rows.append(f'"{key}": {one(value)}')
OUT.write_text('{\n' + ',\n'.join(rows) + '\n}\n')
json.loads(OUT.read_text())
PLANTS.write_text('{"note": "Lo escribe config/sites/santo-domingo/build.py. De las fotos: la jardinera de ixoras, los tres cipreses y el arbolito (±1 m); estimado: las especies de relleno.", "plants": {\n' + ',\n'.join(f'  "{k}": {json.dumps(v)}' for k, v in sorted(plants.items())) + '\n}}\n')
json.loads(PLANTS.read_text())
print(OUT.name, len(parts), 'piezas', OUT.stat().st_size // 1024, 'kB;', sum(map(len, plants.values())), 'matas')
