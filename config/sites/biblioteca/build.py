#!/usr/bin/env python3
"""La Biblioteca Municipal y, a su espalda, el Museo Municipal: el pórtico de pilares de la 10 de Agosto, las alas de ventanas y los dos cubos con sus murales (tipo `pavilion`).

  python3 config/sites/biblioteca/build.py      (sin dependencias; escribe config/sites/biblioteca.json y config/grounds/plants/biblioteca.json)

Medidas: siete panorámicas de kaart_2 ajustadas a la vez (lado norte, este y esquina sureste; error de 1 a 11 px sobre 1600) y la aérea de Esri World Imagery para el
largo total y los techos. Marco: x hacia el este por la 10 de Agosto, z hacia el sur; z = 0 es el muro de las alas e y = 0 la vereda.
"""
import json
import math
import pathlib
import random

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT, PLANTS = ROOT / 'config/sites/biblioteca.json', ROOT / 'config/grounds/plants/biblioteca.json'
AT, TURN, FLOOR = (-1119.31, 2257.5), 10.9, 2.64
HALF, WING, END = 26.0, 19.5, 49.5  # media fachada, hasta dónde llegan las ventanas de los lados, y el fondo de la cuadra
SUNK = 0.17  # cuánto se hunden las ventanas del frente entre sus machones
LEDGE, WALL, TOP = 1.6, 10.55, 11.3  # el zócalo hundido, el muro y su antepecho
DOOR, GATE = 5.93, 7.35  # medio vano del pórtico y medio marco
OUTER, INNER, BACK = -1.2, -0.72, 4.0  # el marco del pórtico, sus pilares y el fondo
LAND, ROOF, FRAME = 0.72, 9.6, 12.35
CUBE = {'e': (5.0, 26.3, 28.0), 'o': (-26.3, -6.2, 28.0)}  # los cubos del museo: x0, x1 y dónde empiezan
FOOT, PANEL, CROWN = 2.9, 9.65, 10.6  # el pie del mural, su borde de arriba y el del cubo

LOOKS = {
    'crema': {'color': '#cbc4b4', 'pattern': 'stucco'},
    'zocalo': {'color': '#beb6a5', 'pattern': 'stucco'},
    'cielo': {'color': '#c0b59d', 'pattern': 'stucco', 'ao': 0.75},
    'fondo': {'color': '#bfb298', 'pattern': 'stucco', 'ao': 0.8},
    'vidrio': {'color': '#4a5254', 'finish': 'vidrio'},
    'prendido': {'color': '#4a5254', 'finish': 'vidrio', 'glow': {'color': '#ffe6bd', 'intensity': 0.2}},
    'velador': {'color': '#4a5254', 'finish': 'vidrio', 'glow': {'color': '#ffe6bd', 'intensity': 0.05}},
    'marco': {'color': '#c4c5c0'},
    'bloque': {'color': '#b1b2ac', 'pattern': 'bars'},
    'hueco': {'color': '#25282a'},
    'puerta': {'color': '#2b2a28', 'pattern': 'bars'},
    'bronce': {'color': '#8b6d3f', 'finish': 'metal'},
    'reja': {'color': '#1f2321'},
    'grada': {'color': '#aca193', 'pattern': 'slabs', 'scale': [1.4, 1.4]},
    'piso': {'color': '#a79c8e', 'pattern': 'slabs', 'scale': [1.0, 1.0]},
    'acera': {'color': '#77746d', 'pattern': 'slabs', 'scale': [0.8, 0.8]},
    'rampa': {'color': '#8d7d66', 'pattern': 'stucco'},
    'bordillo': {'color': '#8f8b80', 'pattern': 'stucco'},
    'tubo': {'color': '#aeb0ae', 'finish': 'metal'},
    'cesped': {'color': '#47662c', 'pattern': 'soil'},
    'terraza': {'color': '#6b6d6c', 'pattern': 'stucco'},
    'zinc': {'color': '#d6d1c6', 'pattern': 'corrugated'},
    'verdeTecho': {'color': '#8c9443', 'pattern': 'corrugated'},
    'noche': {'color': '#343843', 'pattern': 'tiles', 'scale': [4, 4]},
    'cafe': {'color': '#504c3c', 'pattern': 'tiles', 'scale': [4, 4]},
    'cafeHondo': {'color': '#3a3628', 'pattern': 'tiles', 'scale': [4, 4]},
    'linea': {'color': '#1f1d17'},
    'vino': {'color': '#402c26', 'pattern': 'tiles', 'scale': [4, 4]},
    'verde': {'color': '#7f9288', 'pattern': 'tiles', 'scale': [4, 4]},
    'azul': {'color': '#41586b', 'pattern': 'tiles', 'scale': [4, 4]},
    'claro': {'color': '#a9aaa2', 'pattern': 'tiles', 'scale': [4, 4]},
    'filo': {'color': '#b9b7ac', 'pattern': 'tiles', 'scale': [4, 4]},
    'aire': {'color': '#c2c4c3', 'pattern': 'bars'},
    'amarillo': {'color': '#d9a91f'},
    'azulBandera': {'color': '#24468f'},
    'rojo': {'color': '#b32a2a'},
    'celeste': {'color': '#7fa9cf'},
    'blanco': {'color': '#dfe1df'},
    'foco': {'color': '#f2efe4', 'glow': {'color': '#fff1d8', 'intensity': 2.2}},
}
FINISHES = {'vidrio': {'roughness': 0.14, 'metalness': 0.0}, 'metal': {'roughness': 0.38, 'metalness': 0.75}}
OPENINGS = {
    'alta': {'depth': 0.2, 'fill': 'vidrio', 'frame': {'look': 'marco', 'size': [0.05, 0.05], 'bars': [2, 3]}},
    'chica': {'depth': 0.22, 'fill': 'vidrio', 'frame': {'look': 'marco', 'size': [0.045, 0.04], 'bars': [1, 1]}},
    'altaPrendida': {'depth': 0.2, 'fill': 'prendido', 'frame': {'look': 'marco', 'size': [0.05, 0.05], 'bars': [2, 3]}},
    'chicaPrendida': {'depth': 0.22, 'fill': 'prendido', 'frame': {'look': 'marco', 'size': [0.045, 0.04], 'bars': [1, 1]}},
    'sotano': {'depth': 0.2, 'fill': 'hueco', 'frame': {'look': 'reja', 'size': [0.03, 0.03], 'bars': [4, 1]}},
    'galeria': {'depth': 0.9, 'fill': 'velador', 'frame': {'look': 'marco', 'size': [0.05, 0.05], 'bars': [2, 2]}},
    'puerta': {'depth': 0.5, 'fill': 'hueco', 'frame': {'look': 'marco', 'size': [0.07, 0.05], 'bars': [2, 3]}},
    'porton': {'depth': 0.6, 'fill': 'puerta', 'frame': {'look': 'reja', 'size': [0.08, 0.06], 'bars': [2, 2]}},
}

# De noche está cerrada: quedan prendidas unas pocas salas (ala, piso: ventanas). Supuesto.
LIT = {(1, 0): (8,), (1, 2): (2, 3), (-1, 1): (5, 6, 7)}
LIT_SIDE = {(1, 0): (4, 5), (1, 1): (10,), (-1, 2): (2, 3)}

box = lambda at, size, look, **k: {'is': 'box', 'at': at, 'size': size, 'look': look, 'open': True, **k}
bar = lambda path, look, **k: {'is': 'bar', 'path': path, 'look': look, **k}
rect = lambda x0, z0, x1, z1: [{'rect': [x0, z0, x1, z1], 'on': ['n', 'e', 's', 'o']}]
slab = lambda x0, z0, x1, z1, y, top, **k: {'is': 'slab', 'ring': [{'rect': [x0, z0, x1, z1]}], 'y': y, 'top': top, **k}
mass = lambda x0, z0, x1, z1, y0, y1, wall, **k: {'is': 'mass', 'ring': rect(x0, z0, x1, z1), 'y': [y0, y1], 'wall': wall, **k}


def windows(style, y, h, at, w, lit=()):
    """Una hilera de ventanas, con las que quedan prendidas de noche aparte."""
    rows = [(style, [a for k, a in enumerate(at) if k not in lit]), (style + 'Prendida', [at[k] for k in lit])]
    return [{'style': name, 'y': y - LEDGE, 'h': h, 'w': round(w, 4), 'at': [round(a, 4) for a in some]} for name, some in rows if some]


def wing(s):
    """Un ala de la biblioteca (s = 1 la del este): tres pisos de ventanas altas al frente y de ventanas chicas al costado, sobre el zócalo hundido."""
    a, b = sorted((s * (GATE - 0.05), s * HALF))
    side = 'e' if s > 0 else 'o'
    margin = [4.35, 0.1] if s > 0 else [0.1, 4.35]  # visto desde la calle, el este queda a la izquierda
    wide = (b - a - sum(margin) - 10 * 0.42) / 11
    front = [margin[0] + wide / 2 + k * (wide + 0.42) for k in range(11)]
    rows = [row for k, (y, h) in enumerate(((2.45, 2.13), (5.22, 2.08), (7.77, 2.02))) for row in windows('alta', y, h, front, wide, LIT.get((s, k), ()))]
    flank = [2.0 + 1.31 * k + 0.35 for k in range(13)]
    centers = [round(WING - z if s > 0 else z, 3) for z in flank]  # desde la izquierda, visto de afuera
    parts = [
        mass(a, SUNK, b, WING, LEDGE, WALL, 'crema', top='terraza', bottom='cielo', facades=[{'on': 'n', 'rows': rows}, {'on': side, 'rows': [row for k, y in enumerate((3.45, 5.94, 8.32)) for row in windows('chica', y, 0.7, centers, 0.7, LIT_SIDE.get((s, k), ()))]}]),
        mass(a + 0.12, 0.12, b - 0.12, WING - 0.1, WALL, TOP, 'crema', top='terraza', parapet={'drop': 0.55, 'thickness': 0.3}),
        mass(a + (0.05 if s > 0 else 0.28), 0.28, b - (0.28 if s > 0 else 0.05), WING, -0.4, LEDGE, 'zocalo', facades=[{'on': 'n', 'rows': [{'style': 'sotano', 'y': 1.2, 'h': 0.52, 'w': 0.8, 'count': 11, 'gap': 0.49, 'margin': [m + (0.2 if m > 1 else -0.05) for m in margin]}]}, {'on': side, 'rows': [{'style': 'sotano', 'y': 1.15, 'h': 0.55, 'w': 0.72, 'at': [round(WING - z, 3) if s > 0 else round(z - 0.28, 3) for z in flank]}]}]),
    ]
    # El frente: el paño liso de la esquina, las dos franjas y los machones, a ras; las ventanas van hundidas entre ellos.
    inner, outer = GATE - 0.05, HALF - 4.35
    parts += [
        box([s * (outer + HALF) / 2, LEDGE, SUNK / 2], [HALF - outer, WALL - LEDGE, SUNK], 'crema'),
        box([s * (inner + outer) / 2, LEDGE, SUNK / 2], [outer - inner, 2.4 - LEDGE, SUNK], 'crema'),
        box([s * (inner + outer) / 2, 9.84, SUNK / 2], [outer - inner, WALL - 9.84, SUNK], 'crema'),
    ]
    pitch = (outer - inner - 0.1 + 0.42) / 11
    parts.append(box([s * (outer + 0.21 - pitch), 2.4, SUNK / 2], [0.34, 9.84 - 2.4, SUNK], 'crema', repeat={'count': 10, 'step': [round(-s * pitch, 4), 0, 0]}))
    # Al costado: los bloques de vidrio bajo cada ventana, las repisas corridas y los machones entre ventanas.
    x = s * (HALF + 0.04)
    z0, z1 = flank[0] - 0.62, flank[-1] + 0.62
    for y in (3.45, 5.94, 8.32):
        parts.append(box([x, y - 0.24, flank[0]], [0.05, 0.2, 0.66], 'bloque', near=True, repeat={'count': 13, 'step': [0, 0, 1.31]}))
        parts.append(box([s * (HALF + 0.06), y - 0.44, (z0 + z1) / 2], [0.14, 0.14, z1 - z0], 'crema'))
        if y > 4:
            parts.append(box([s * (HALF + 0.05), y - 1.42 if y < 7 else y - 1.35, (z0 + z1) / 2], [0.12, 0.1, z1 - z0], 'crema'))
    parts.append(box([s * (HALF + 0.03), 3.0, flank[0] - 0.655], [0.07, 6.1, 0.42], 'crema', repeat={'count': 14, 'step': [0, 0, 1.31]}))
    # Los equipos de la azotea.
    parts += [box([s * (11.0 + 5.2 * k), TOP - 0.55, 9.0], [2.2, 1.2, 1.5], 'aire', near=True) for k in range(3)]
    return parts


def portico():
    """El pórtico: el marco de caras inclinadas, los cuatro pilares, la escalinata y el vestíbulo con su galería de vidrio."""
    parts = []
    for s in (-1, 1):
        ring = [[s * GATE, OUTER], [s * 6.45, INNER], [s * DOOR, INNER], [s * DOOR, BACK + 0.3], [s * GATE, BACK + 0.3]]
        parts.append({'is': 'mass', 'ring': ring, 'y': [-0.4, 9.95], 'wall': 'crema'})
        ring = [[s * GATE, OUTER], [s * 6.45, INNER], [s * DOOR, INNER], [s * DOOR, 0.75], [s * GATE, 0.75]]
        parts.append({'is': 'mass', 'ring': ring, 'y': [9.95, FRAME], 'wall': 'crema', 'top': 'crema'})
        for k in (0, 1):
            x = s * (1.24 + 2.48 * k)
            parts += [box([x, LAND - 0.4, INNER + 0.32], [0.55, ROOF - LAND + 0.4, 0.64], 'crema', open=False), box([x, ROOF - 0.42, (BACK - 0.1) / 2], [0.4, 0.42, BACK + 0.1], 'cielo')]
            parts += [box([x, 4.55, INNER - 0.09], [0.12, 0.24, 0.16], 'reja', near=True), box([x, 4.47, INNER - 0.09], [0.08, 0.07, 0.08], 'foco', near=True)]
    # El dintel con su cara inclinada, y el techo del vestíbulo.
    parts.append({'is': 'plate', 'at': [-GATE + 0.01, 0, 0], 'turn': 90, 'outline': [[OUTER, FRAME], [OUTER, FRAME - 0.02], [INNER, 11.05], [INNER, ROOF], [BACK + 0.2, ROOF], [BACK + 0.2, 10.0], [0.75, 10.0], [0.75, FRAME]], 'thickness': 2 * GATE - 0.02, 'face': 'crema', 'edge': 'crema'})
    parts += [box([0, 9.84, INNER - 0.03], [2 * DOOR, 0.07, 0.06], 'zocalo'), box([0, 11.0, INNER - 0.05], [12.9, 0.07, 0.1], 'zocalo')]
    # El cuerpo del fondo: las tres puertas, el letrero y la galería.
    parts.append(mass(-GATE + 0.02, BACK, GATE - 0.02, 17.5, -0.4, TOP - 0.6, 'fondo', top='terraza', facades=[{'on': 'n', 'rows': [
        {'style': 'puerta', 'y': LAND + 0.42, 'h': 4.05, 'w': 1.9, 'at': [GATE - 2.95, GATE, GATE + 2.95]},
        {'style': 'galeria', 'y': 6.72, 'h': 2.95, 'count': 5, 'gap': 0.22, 'margin': 1.5}]}]))
    parts += [box([0, 6.16, BACK - 0.08], [2 * DOOR, 0.14, 0.18], 'crema'), box([0, 5.02, BACK - 0.06], [2 * DOOR, 0.1, 0.12], 'crema')]
    parts.append({'is': 'letters', 'text': 'BIBLIOTECA MUNICIPAL', 'font': 'bold', 'height': 0.44, 'depth': 0.07, 'at': [0, 5.42, BACK - 0.02], 'turn': 180, 'flush': True, 'spacing': 0.12, 'face': 'bronce', 'side': 'bronce'})
    parts += [box([k * 1.48, 4.05, BACK - 0.1], [0.14, 0.3, 0.16], 'reja', near=True) for k in (-3, -1, 1, 3)]
    # El descanso, la escalinata y las dos rampas.
    parts.append(slab(-8.4, -2.5, 8.4, BACK + 0.1, [-0.4, LAND], 'piso', side='grada'))
    parts.append({'is': 'stairs', 'from': [0, 0, -4.0], 'to': [0, LAND, -2.5], 'width': 18.6, 'steps': 5, 'tread': {'look': 'grada', 'thickness': 0.05, 'nosing': 0.02}, 'solid': 'grada'})
    g = LAND / 5.6
    for s in (-1, 1):
        a, b = sorted((s * 8.4, s * 14.0))
        parts.append({'is': 'slab', 'ring': [{'rect': [a, -2.5, b, -1.1]}], 'y': [LAND + g * 8.4 - 0.5, round(LAND + g * 8.4, 4)], 'slope': [round(-s * g, 5), 0], 'top': 'piso', 'side': 'rampa'})
        tube = lambda z: {'is': 'rail', 'path': [[s * 12.5, LAND - g * 4.1, z], [s * 8.4, LAND, z]], 'height': 0.95, 'post': {'every': 1.4, 'size': [0.04, 0.04], 'look': 'tubo'}, 'lines': {'at': [0.5], 'r': 0.02, 'look': 'tubo'}, 'cap': {'r': 0.024, 'look': 'tubo'}}
        parts.append(tube(-2.45))  # el pie de la rampa queda abierto a la vereda
        parts.append({**tube(-2.45), 'path': [[s * 8.4, LAND, -2.45], [s * 7.0, LAND, -2.45]]})
    # Las rejas de los vanos; la del medio, abierta.
    for x0, x1 in ((-5.93, -3.99), (-3.45, -1.51), (-0.97, -0.55), (0.55, 0.97), (1.51, 3.45), (3.99, 5.93)):
        parts += grille(x0, x1, INNER + 0.3)
    return parts


def grille(x0, x1, z):
    """Una hoja de hierro de 1,95 m, con sus dos franjas de dibujo."""
    m, w = (x0 + x1) / 2, x1 - x0
    out = [{'is': 'rail', 'path': [[x0, LAND, z], [x1, LAND, z]], 'height': 1.95, 'post': {'every': 0.13, 'size': [0.022, 0.022], 'look': 'reja'}, 'lines': {'at': [0.06, 0.5, 1.45], 'r': 0.022, 'look': 'reja'}, 'cap': {'r': 0.024, 'look': 'reja'}}]
    n = max(1, round(w / 0.5))
    out += [{'is': 'wire', 'at': [round(x0 + w * (k + 0.5) / n, 3), LAND + y, z - 0.03], 'turn': 180, 'motif': 'aspa', 'scale': round(min(0.42, w / n * 0.5), 3), 'r': 0.02, 'look': 'reja', 'near': True} for k in range(n) for y in (0.08, 1.49)]
    return out


def figure(r, u, h, w):
    """Una silueta de placas: un trapecio que se abre hacia los pies, con sus cortes, un brazo y la cabeza chica. Es una forma nuestra, no el dibujo del mural."""
    lean, notch, side = r.uniform(-0.1, 0.1), r.uniform(0.3, 0.5), r.uniform(0.16, 0.34)
    p = lambda a, y: [round(u + (a + lean * y) * w, 3), round(FOOT + 0.12 + y * h, 3)]
    body = [p(-0.5, 0), p(-0.24, 0), p(r.uniform(-0.12, 0.02), notch), p(r.uniform(0.06, 0.16), notch * 0.8), p(0.26, 0), p(0.5, 0), p(0.36, side + 0.12), p(0.33, 0.55), p(0.27, 0.84), p(-0.27, 0.84), p(-0.34, 0.52), p(-0.42, side)]
    t = r.choice((-1, 1))
    arm = [p(t * 0.25, 0.8), p(t * 0.3, 0.66), p(t * 0.62, r.uniform(0.42, 0.56)), p(t * 0.7, r.uniform(0.6, 0.7))]
    if t > 0:
        arm = arm[::-1]
    fold = [p(-0.1, 0.5), p(0.14, 0.52), p(0.19, 0.78), p(-0.17, 0.78)]
    lines = [[p(-0.27, 0.84), p(0.05, 0.5), p(0.4, 0.06)], [p(0.27, 0.84), p(-0.08, 0.5), p(-0.42, 0.06)], [p(0, 0.92), p(0, 0.5)], [p(-0.32, 0.6), p(0.31, 0.6)]]
    return body, arm, fold, lines, p(0, 0.91), 0.06 * h


def mural(place, long, seed, band=None):
    """El mural de un lado: noche al fondo, cerros vino, nubes verdes, la bandera celeste y blanca y una fila de siluetas de placas. Lleva los colores y las masas del mosaico, no su dibujo."""
    r, parts = random.Random(seed), []
    put = lambda out, outline, look: parts.append({'is': 'plate', **place(out), 'outline': outline, 'thickness': 0, 'face': look, 'edge': look})
    u0, u1, y0, y1 = -long / 2, long / 2, FOOT, PANEL
    high = y1 - y0
    # Los cerros, con su filo claro.
    u = u0 + 0.15
    while u < u1 - 2.4:
        w = min(r.uniform(3.4, 5.6), u1 - 0.15 - u)
        a, b, c = r.uniform(0.22, 0.36), r.uniform(0.46, 0.64), r.uniform(0.26, 0.46)
        shape = lambda e: [[round(u + e, 3), y0 + 0.1 + e], [round(u + w - e, 3), y0 + 0.1 + e], [round(u + w * 0.9 - e, 3), round(y0 + c * high - e, 3)], [round(u + w * 0.62, 3), round(y0 + b * high - e, 3)], [round(u + w * 0.42, 3), round(y0 + (b - 0.14) * high - e, 3)], [round(u + w * 0.2 + e, 3), round(y0 + a * high - e * 0.5, 3)]]
        put(0.03, shape(0), 'filo')
        put(0.05, shape(0.07), 'vino')
        u += w * r.uniform(0.86, 1.05)
    # La bandera de octubre, en franjas quebradas.
    if band:
        a, b = band
        for k, look in enumerate(('azul', 'claro', 'azul', 'claro', 'azul')):
            y = y0 + 0.5 + k * 0.92
            put(0.07, [[a + 0.3 * k, y], [(a + b) / 2, y + 0.55], [b - 0.2 * k, y + 0.05], [b - 0.2 * k, y + 0.85], [(a + b) / 2, y + 1.35], [a + 0.3 * k, y + 0.8]], look)
    # Las nubes.
    u = u0 + 0.6
    while u < u1 - 3.0:
        w, y, t = r.uniform(4.6, 7.6), y1 - r.uniform(0.75, 1.0), r.uniform(0.95, 1.35)
        w = min(w, u1 - 0.3 - u)
        top = [[u, y - t * 0.4], [u + w * 0.1, y + t * 0.35], [u + w * 0.3, y + t * 0.1], [u + w * 0.55, y + t * 0.42], [u + w * 0.8, y + t * 0.05], [u + w, y + t * 0.2]]
        low = [[u + w * 0.93, y - t * 0.45], [u + w * 0.7, y - t * 0.3], [u + w * 0.45, y - t * 0.62], [u + w * 0.22, y - t * 0.25]]
        cloud = [[round(a, 3), round(min(b, y1 - 0.12), 3)] for a, b in (top + low)[::-1]]
        mid = [sum(q[0] for q in cloud) / 10, sum(q[1] for q in cloud) / 10]
        put(0.09, cloud, 'filo')
        put(0.11, [[round(mid[0] + (a - mid[0]) * 0.96, 3), round(mid[1] + (b - mid[1]) * 0.78, 3)] for a, b in cloud], 'verde')
        u += w + r.uniform(0.3, 1.2)
    # Las siluetas, encimadas y de tamaños distintos.
    n = round(long / 2.45)
    for k in range(n):
        u = u0 + 1.3 + (long - 2.6) * k / (n - 1) + r.uniform(-0.25, 0.25)
        lift = 0.06 * (k % 2)
        body, arm, fold, lines, head, rad = figure(r, u, r.uniform(4.7, 6.1), r.uniform(2.3, 3.0))
        fit = lambda pts, e=0.0: [[round(min(max(a, u0 + 0.05), u1 - 0.05), 3), round(min(max(b, y0 + 0.04), y1 - 0.05), 3)] for a, b in pts]
        cx, cy = sum(q[0] for q in body) / 12, sum(q[1] for q in body) / 12
        grow = lambda pts, e: fit([[a + e * (a - cx) / max(math.hypot(a - cx, b - cy), 0.3), b + e * (b - cy) / max(math.hypot(a - cx, b - cy), 0.3)] for a, b in pts])
        put(0.13 + lift, grow(body, 0.09), 'filo')
        put(0.13 + lift, [{'arc': [*head, round(rad + 0.08, 3), 0, 330]}], 'filo')
        put(0.145 + lift, fit(arm), 'cafeHondo')
        put(0.16 + lift, fit(body), 'cafe')
        put(0.16 + lift, [{'arc': [*head, round(rad, 3), 0, 330]}], 'cafe')
        put(0.175 + lift, fit(fold), 'cafeHondo')
        parts.append({'is': 'wire', **place(0.18 + lift), 'lines': [fit(l) for l in lines], 'r': 0.024, 'look': 'linea', 'near': True})
    if band:  # la estrella de la bandera
        a, y = band[1] - 1.6, y0 + 3.4
        put(0.26, [[round(a + (1.05 if k % 2 == 0 else 0.42) * math.sin(math.pi * k / 5), 3), round(y - (1.05 if k % 2 == 0 else 0.42) * math.cos(math.pi * k / 5), 3)] for k in range(10)][::-1], 'claro')
    return parts


def museum():
    """El museo, a la espalda: los dos cubos con sus murales, la entrada de la calle Sucre entre los dos y los techos."""
    parts = []
    for key, s in (('e', 1), ('o', -1)):
        x0, x1, z0 = CUBE[key]
        out = x1 if s > 0 else x0
        inn = x0 if s > 0 else x1
        parts += [
            mass(x0, z0, x1, END, FOOT - 0.05, CROWN, 'crema', top='zinc', bottom='cielo', parapet={'drop': 0.35, 'thickness': 0.3}),
            mass(x0 + 0.25, z0, x1 - 0.25, END - 0.25, -0.4, FOOT, 'zocalo'),
        ]
        # La galería que sigue el mural hasta las ventanas, con su hueco de servicio.
        a, b = sorted((out, out - s * 4.0))
        parts += [
            mass(a, WING - 0.05, b, z0 + 0.1, FOOT - 0.05, CROWN, 'crema', top='terraza', bottom='cielo', parapet={'drop': 0.35, 'thickness': 0.3}),
            mass(a + 0.25, WING - 0.05, b - 0.25, z0 + 0.1, -0.4, FOOT, 'zocalo'),
            box([out + s * 0.02, 1.9, 27.5], [0.6, FOOT - 1.9, 7.6], 'crema'),
            box([out - s * 0.2, 0, 22.3], [0.14, 2.15, 2.4], 'hueco'),
        ]
        # Los murales: el de la calle del costado, el del sur y la vuelta hacia la entrada.
        mid = (WING + END) / 2
        parts.append(box([out + s * 0.06, FOOT, mid], [0.12, PANEL - FOOT, END - WING], 'noche'))
        parts.append(box([(x0 + x1) / 2, FOOT, END + 0.06], [x1 - x0 + 0.24, PANEL - FOOT, 0.12], 'noche'))
        parts.append(box([inn - s * 0.06, FOOT, END - 3.4], [0.12, PANEL - FOOT, 6.8], 'noche'))
        side = lambda o, out=out, s=s: {'at': [round(out + s * (0.12 + o), 3), 0, mid], 'turn': -90 if s > 0 else 90}
        south = lambda o, x0=x0, x1=x1: {'at': [(x0 + x1) / 2, 0, round(END + 0.12 + o, 3)], 'turn': 0}
        turn = lambda o, inn=inn, s=s: {'at': [round(inn - s * (0.12 + o), 3), 0, END - 3.4], 'turn': 90 if s > 0 else -90}
        parts += mural(side, END - WING - 0.3, f'costado {key}', (4.0, 11.5) if s > 0 else (-11.0, -4.0))
        parts += mural(south, x1 - x0 - 0.2, f'sur {key}')
        for k in range(2):  # la vuelta lleva solo unas volutas
            u, y = -1.6 + 3.2 * k, 6.2 - 0.9 * k
            parts.append({'is': 'plate', **turn(0.03), 'outline': [[u - 1.2, y], [u - 0.4, y - 0.5], [u + 1.2, y - 0.2], [u + 1.3, y + 0.35], [u + 0.2, y + 0.1], [u - 0.6, y + 0.7]], 'thickness': 0, 'face': 'filo', 'edge': 'filo'})
            parts.append({'is': 'plate', **turn(0.05), 'outline': [[u - 1.0, y + 0.02], [u - 0.4, y - 0.38], [u + 1.1, y - 0.1], [u + 1.15, y + 0.22], [u + 0.2, y], [u - 0.6, y + 0.52]], 'thickness': 0, 'face': 'azul' if k else 'verde', 'edge': 'verde'})
    a, b = CUBE['o'][1], CUBE['e'][0]
    # El cuerpo del medio con el portón, y su alero.
    parts.append(mass(a - 0.1, 17.5, b + 0.1, 42.5, -0.4, CROWN - 0.4, 'crema', top='zinc', parapet={'drop': 0.3, 'thickness': 0.3}, facades=[{'on': 's', 'rows': [{'style': 'porton', 'y': 0.45, 'h': 4.3, 'w': 3.0, 'count': 1, 'margin': 1.0}]}]))
    parts.append(box([(a + b) / 2, 9.15, 43.6], [b - a, 0.95, 2.3], 'crema'))
    for x in ((a + b) / 2 - 1.85, (a + b) / 2 + 1.85):
        parts.append(box([x, 0, 42.75], [0.5, 4.9, 0.6], 'crema', open=False))
    # Los techos que solo se ven del aire: la cubierta verde del patio este y la terraza baja del oeste.
    parts.append(slab(b, WING - 0.1, 22.4, 28.1, [8.6, 9.0], 'terraza', open=True))
    parts.append({'is': 'roof', 'rect': [b + 1.0, WING + 0.4, 21.8, 27.8], 'y': 9.3, 'rise': 1.7, 'thickness': 0.12, 'along': 'x', 'kind': 'gable', 'hip': [3.6, 3.6], 'top': 'verdeTecho', 'side': 'verdeTecho', 'bottom': 'verdeTecho', 'open': True})
    parts.append(slab(-22.4, WING - 0.1, a, 28.1, [6.0, 6.4], 'terraza', open=True))
    for s in (-1, 1):
        parts.append(box([s * 8.0, CROWN - 0.35, 37.0], [2.4, 1.1, 1.6], 'aire', near=True))
    return parts


def grounds():
    """El jardín con su cerco de hierro, la entrada del sur y las dos astas."""
    parts, W, E_, N, S = [], -29.2, 28.0, -4.0, 52.6
    for x0, z0, x1, z1 in ((W, N, -14.0, 0.3), (14.0, N, E_, 0.3), (W, 0.3, -HALF + 0.3, S), (HALF - 0.3, 0.3, E_, S), (-HALF + 0.3, END - 0.3, -4.2, S), (3.0, END - 0.3, HALF - 0.3, S)):
        parts.append(slab(x0, z0, x1, z1, [-0.4, 0.14], 'cesped', side='bordillo'))
    parts.append(slab(-4.2, 42.4, 3.0, S + 0.6, [-0.4, 0.1], 'acera', side='bordillo'))
    parts += [slab(-6.2, 42.4, -4.2, END - 0.3, [-0.4, 0.14], 'cesped'), slab(3.0, 42.4, 5.0, END - 0.3, [-0.4, 0.14], 'cesped')]
    parts += [slab(-14.0, -4.6, 14.0, 0.3, [-0.4, 0.06], 'acera', side='bordillo')]
    lines = [[(-14.0, -2.4), (-14.0, N), (W, N), (W, S), (-4.2, S)], [(14.0, -2.4), (14.0, N), (E_, N), (E_, S), (3.0, S)]]
    for path in lines:
        for (ax, az), (bx, bz) in zip(path, path[1:]):
            long = math.hypot(bx - ax, bz - az)
            parts.append(box([(ax + bx) / 2, -0.3, (az + bz) / 2], [abs(bx - ax) + 0.24, 0.58, 0.24] if az == bz else [0.24, 0.58, abs(bz - az) + 0.24], 'bordillo'))
            n = max(1, round(long / 1.02))
            turn = 0 if az == bz else 90
            parts.append({'is': 'rail', 'path': [[ax, 0.26, az], [bx, 0.26, bz]], 'height': 1.55, 'post': {'every': round(long / n, 4), 'size': [0.05, 0.05], 'look': 'reja'}, 'lines': {'at': [0.12, 0.72, 1.18], 'r': 0.018, 'look': 'reja'}})
            parts.append({'is': 'rail', 'path': [[ax, 0.26, az], [bx, 0.26, bz]], 'height': 1.62, 'post': {'every': 0.17, 'size': [0.018, 0.018], 'look': 'reja'}, 'lines': {'at': [1.44], 'r': 0.018, 'look': 'reja'}, 'near': True, 'open': True})
            dx, dz = (bx - ax) / n, (bz - az) / n
            parts.append({'is': 'wire', 'at': [round(ax + dx / 2, 3), 1.0, round(az + dz / 2, 3)], 'turn': turn, 'motif': 'aspa', 'scale': 0.44, 'r': 0.032, 'look': 'reja', 'repeat': {'count': n, 'step': [round(dx, 4), 0, round(dz, 4)]}})
    # Las astas del frente, con la bandera caída.
    for x, cloth in ((-17.6, ('celeste', 'blanco', 'celeste')), (16.4, ('amarillo', 'azulBandera', 'rojo'))):
        parts.append(bar([[x, 0.1, -3.2], [x, 10.0, -3.2]], 'tubo', r=0.05, sides=8, solid=True))
        for k, look in enumerate(cloth):
            parts.append({'is': 'sail', 'corners': [[x + 0.04, 9.7 - 0.5 * k, -3.2], [x + 0.62, 8.5 - 0.62 * k, -3.05], [x + 0.62, 7.9 - 0.62 * k, -3.05], [x + 0.04, 9.2 - 0.5 * k, -3.2]], 'sag': [-0.16, 0.0], 'grid': [4, 2], 'look': look, 'under': look})
    return parts


t = math.radians(TURN)
world = lambda x, z: [AT[0] + x * math.cos(t) - z * math.sin(t), AT[1] + x * math.sin(t) + z * math.cos(t)]
ring = lambda x0, z0, x1, z1: [world(x, z) for x, z in ((x0, z0), (x1, z0), (x1, z1), (x0, z1))]
rnd, plants = random.Random('biblioteca'), {}


# El tamaño de fábrica de los árboles, ancho y alto en dm: a ellos se les pide en décimas de eso; a las matas, en dm.
TREES = {'washingtonia': (41, 150), 'manila': (30, 72), 'fenix': (25, 0), 'guayacan': (88, 80)}


def put(kind, x, z, wide=10, high=10, y=0.14):
    if kind in TREES:
        wide, high = (round(a * b / 10) for a, b in zip((wide, high), TREES[kind]))
    plants.setdefault(kind, []).append([*(round(v, 2) for v in world(x, z)), rnd.randrange(360), wide, high, round(y * 100)])  # la altura va sobre el suelo del juego


# De las fotos: las palmas del este (z), las tres del sur y las del noreste. Las matas del jardín, estimadas.
for z in (2.0, 8.2, 27.4, 35.2, 43.0):
    put('washingtonia', 27.0, z, 10, rnd.randrange(10, 13))
for x in (23.6, 14.0, 8.6):
    put('washingtonia', x, 51.3, 10, rnd.randrange(10, 13))
for z in (6.0, 22.0, 33.0, 44.0):
    put('washingtonia', -27.8, z, 10, rnd.randrange(9, 12))
for x in (-23.0, -13.0):
    put('washingtonia', x, 51.3, 10, rnd.randrange(9, 12))
put('washingtonia', -22.4, -2.2, 10, 11)
put('fenix', -18.6, -1.8, 14, 14)
for x, z in ((23.8, -2.2), (21.9, -1.6), (20.7, -2.4), (19.0, -1.8), (15.6, -1.9)):
    put('manila', x, z, 11, rnd.randrange(10, 13))
for x, z in ((-11.4, -0.6), (-9.6, -0.6), (12.0, -0.6), (22.6, -3.1), (-24.6, -3.0), (-25.4, -2.2), (25.4, -2.6)):
    put('cordyline', x, z, 13, 13)
for x in [-28.0 + 1.5 * k for k in range(10)] + [14.8 + 1.5 * k for k in range(9)]:
    put(rnd.choice(['ixora', 'croto', 'hoja_ancha', 'cordyline']), x + rnd.uniform(-0.3, 0.3), -0.5 + rnd.uniform(-0.2, 0.2), 11, 9)
for x in [-25.0 + 2.1 * k for k in range(10)] + [5.0 + 2.1 * k for k in range(10)]:
    put(rnd.choice(['croto', 'hoja_ancha', 'duranta', 'ixora']), x + rnd.uniform(-0.4, 0.4), 50.6 + rnd.uniform(-0.3, 0.4), 11, 9)
put('guayacan', -5.2, 50.2, 6, 7)  # el de flor amarilla de la esquina

parts = portico() + wing(1) + wing(-1) + museum() + grounds()
lamps = []
for x in (-4.4, 0.0, 4.4):
    a, b = world(x, 1.4)
    lamps.append({'x': a, 'z': b, 'lift': LAND, 'h': 8.2, 'out': 0, 'power': 0.5, 'led': True})
file = {
    'name': 'Biblioteca y Museo Municipal de Guayaquil',
    'generated': 'config/sites/biblioteca/build.py',
    'sources': [
        'Pórtico, alas y cerco: panorámicas de kaart_2 en Mapillary, 951873992668898, 928285758388678, 791497872323493 y 1262719514638463 (2023-04-12), CC BY-SA 4.0. Alturas ±0,4 m',
        'Cubos del museo: kaart_2 en Mapillary, 613169810705435, 782244106415849, 267804718913120 (2023-04-12) y 103423742765562 (2023-04-13), CC BY-SA 4.0',
        'Lado oeste: kaartcam en Mapillary, 4155624737802721 (2016-06-12), CC BY-SA 4.0',
        'Largo total y techos: aérea de Esri World Imagery, solo para medir (±0,8 m)',
        'Supuesto: el costado oeste repite el del este; el interior del vestíbulo, por lo que se ve entre los pilares; los murales llevan los colores y las masas del mosaico, no el dibujo de su autor',
    ],
    'origin': list(AT),
    'clear': [ring(-29.5, -5, 28.5, 53), ring(-16, -10.5, 16, -5)],  # y la vereda delante del pórtico, que en la foto no tiene árbol ni poste
    'near': 170,
    'wall': 0.3,
    'finishes': FINISHES,
    'looks': LOOKS,
    'openings': OPENINGS,
    # El dibujo del cerco: un aspa con sus cuatro bolas y dos barras (ancho 2, alto 1).
    'motifs': {'aspa': [[[-0.62, 0.02], [0.62, 1.0]], [[-0.62, 1.0], [0.62, 0.02]], [[-1.0, 0.1], [-0.72, 0.5], [-1.0, 0.92]], [[1.0, 0.1], [0.72, 0.5], [1.0, 0.92]], [[-0.3, 1.0], [0, 0.76], [0.3, 1.0]], [[-0.3, 0.02], [0, 0.26], [0.3, 0.02]]]},
    'buildings': [{'id': 'biblioteca', 'base': FLOOR, 'at': list(AT), 'turn': TURN, 'parts': parts}],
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
    elif key in ('looks', 'openings'):
        rows.append(f'"{key}": {{\n  ' + ',\n  '.join(f'"{k}": {one(v)}' for k, v in value.items()) + '}')
    else:
        rows.append(f'"{key}": {one(value)}')
OUT.write_text('{\n' + ',\n'.join(rows) + '\n}\n')
json.loads(OUT.read_text())
PLANTS.write_text('{"note": "Lo escribe config/sites/biblioteca/build.py. De las fotos: las palmas; estimado: las matas del jardín y las especies.", "plants": {\n' + ',\n'.join(f'  "{k}": {json.dumps(v)}' for k, v in sorted(plants.items())) + '\n}}\n')
json.loads(PLANTS.read_text())
print(OUT.name, len(parts), 'piezas', OUT.stat().st_size // 1024, 'kB;', sum(map(len, plants.values())), 'matas')
