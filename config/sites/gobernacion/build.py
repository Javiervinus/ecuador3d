#!/usr/bin/env python3
"""El Palacio de la Gobernación del Guayas (hoy también Universidad de las Artes), entre el Malecón y Pichincha (tipo `pavilion`).

  python3 config/sites/gobernacion/build.py      (sin dependencias; escribe config/sites/gobernacion.json)

Planta: la huella 26_29#131 de los datos, un cuadrado de 61,3 m, y la aérea de Esri (solo para medir). Fachadas: dos panorámicas de kaart_2 puestas de
frente sobre su plano (tools/details/fachada.py) y escaladas con esa huella; alturas ±0,4 m. Marco: el centro de la manzana, x hacia el Malecón (este) y
z hacia el Palacio Municipal (sur); y = 0 es el piso del portal. Cada fachada se arma en su propio marco: x a lo largo, z hacia afuera.
"""
import json
import math
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT = ROOT / 'config/sites/gobernacion.json'
FOOT = [(-936.0, 2113.6), (-949.6, 2175.0), (-889.9, 2188.9), (-877.3, 2128.7)]
AT = [round(sum(p[k] for p in FOOT) / 4, 2) for k in (0, 1)]
TURN, FLOOR = 13.05, 2.5
H = 30.65  # medio lado
PORCH, PIER = 3.7, 0.9  # fondo del portal y grueso de sus pilares
STORY, TOP = 5.5, 15.8  # del portal al segundo piso, y el pretil
R, SPRING = 1.1, 3.1  # los arcos: radio y arranque
HALL, ARM, DEEP = 5.35, 5.0, 21.4  # medio ancho del pasaje al Malecón, del brazo que lo cruza, y hasta dónde llega ese brazo
# Cada fachada: dónde empieza el ala, los arcos y las ventanas, y las pilastras entre ellas.
SIDES = {
    'gran': {'from': 11.8, 'bays': [13.4, 16.75, 20.1, 23.45, 28.0], 'pilasters': [15.05, 18.4, 21.8, 25.0], 'quoin': 25.95},
    'balcon': {'from': 9.1, 'bays': [11.0, 14.9, 18.8, 22.9, 28.0], 'pilasters': [12.95, 16.85, 20.85, 24.9], 'quoin': 25.9},
}
TOWER, EDGE = 8.6, 11.8  # las torres del arco grande: su eje y su canto de afuera

LOOKS = {
    'celeste': {'color': '#c2c4cd', 'pattern': 'slabs', 'scale': [0.5, 5.6]},
    'sillar': {'color': '#b1b4be', 'pattern': 'stucco'},
    'blanco': {'color': '#e6e8ec', 'pattern': 'stucco'},
    'fondo': {'color': '#c9ccd4', 'pattern': 'stucco'},
    'cielo': {'color': '#dfe0e2', 'pattern': 'stucco', 'ao': 0.8},
    'piso': {'color': '#8d8f92', 'pattern': 'tiles', 'scale': [0.7, 0.7]},
    'terraza': {'color': '#b4b0a5', 'pattern': 'stucco'},
    'vidrio': {'color': '#3d4650', 'finish': 'vidrio'},
    'vitral': {'color': '#2b3a35', 'finish': 'vidrio'},
    'ventanal': {'color': '#56616b', 'pattern': 'glazing'},
    'marco': {'color': '#cdc6b2'},
    'puerta': {'color': '#4a3a30'},
    'herraje': {'color': '#23262a'},
    'claraboya': {'color': '#55736c', 'finish': 'vidrio'},
    'cubierta': {'color': '#5d7a76', 'finish': 'techoVidrio'},
    'foco': {'color': '#f2efe4', 'glow': {'color': '#ffe3b8', 'intensity': 2.6}},
    'oro': {'color': '#c79a2e'},
    'amarillo': {'color': '#e3b52a'},
    'azul': {'color': '#2b4f8f'},
    'rojo': {'color': '#b1322c'},
    'bandera': {'color': '#8fb9dc'},
    'letrero': {'color': '#ffffff', 'pattern': 'sign'},
    'reja': {'color': '#c3c6ca'},
    'lona': {'color': '#0f7f86'},
    'lonaLima': {'color': '#c9d43a'},
    'lonaCeleste': {'color': '#25b0d6'},
    'lonaFucsia': {'color': '#c22a6c'},
    'telaVerde': {'color': '#4fae97'},
    'telaRoja': {'color': '#a3213a'},
    'telaMorada': {'color': '#54307c'},
    'telaNaranja': {'color': '#c9602f'},
    'telaOscura': {'color': '#2f6f68'},
}
FINISHES = {'vidrio': {'roughness': 0.16, 'metalness': 0.0}, 'techoVidrio': {'roughness': 0.2, 'metalness': 0.0, 'opacity': 0.42}}

window = lambda bars, **k: {'depth': 0.22, 'fill': 'vidrio', 'reveal': 'blanco', 'frame': {'look': 'marco', 'size': [0.07, 0.05], 'bars': bars}, **k}
OPENINGS = {
    'ventana': window([2, 3], surround={'look': 'blanco', 'size': [0.2, 0.09], 'sides': 'lrb'}, lintel={'look': 'blanco', 'size': [0.34, 0.14, 0.24]}),
    'ceja': window([2, 4], surround={'look': 'blanco', 'size': [0.2, 0.09]}, sill={'look': 'blanco', 'size': [0.14, 0.2, 0.3]}, lintel={'look': 'blanco', 'size': [0.5, 0.16, 0.3]}),
    'vitral': {**window([2, 3], surround={'look': 'blanco', 'size': [0.2, 0.09]}), 'fill': 'vitral'},
    'vitralAngosto': {**window([1, 3]), 'fill': 'vitral'},
    'patio': {'depth': 0.14, 'fill': 'ventanal', 'reveal': 'blanco', 'sill': {'look': 'blanco', 'size': [0.12, 0.12, 0.12]}},
    'puerta': {'depth': 0.25, 'fill': 'puerta', 'reveal': 'blanco', 'frame': {'look': 'marco', 'size': [0.09, 0.06], 'bars': [2, 4]}, 'surround': {'look': 'blanco', 'size': [0.24, 0.08], 'sides': 'tlr'}},
    'nicho': {'depth': 0.3, 'fill': 'herraje', 'reveal': 'blanco'},
    'acceso': {'depth': 0.9, 'fill': 'vidrio', 'reveal': 'blanco', 'frame': {'look': 'herraje', 'size': [0.08, 0.06], 'bars': [4, 3]}},
}

box = lambda at, size, look, **k: {'is': 'box', 'at': at, 'size': size, 'look': look, **k}
bar = lambda path, look, **k: {'is': 'bar', 'path': path, 'look': look, **k}
plate = lambda at, outline, look, thick, edge=None, **k: {'is': 'plate', 'at': at, 'outline': outline, 'thickness': thick, 'face': look, 'edge': edge or look, **k}
slab = lambda ring, y, look, **k: {'is': 'slab', 'ring': ring, 'y': y, 'top': look, **k}
turned = lambda at, profile, look, sides, **k: {'is': 'turned', 'at': at, 'profile': profile, 'look': look, 'sides': sides, **k}
rect = lambda x0, y0, x1, y1: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]


def band(x0, x1, y, h, look, out, back=0.0, z=0.0, **k):
    """Una faja pegada a la fachada, con su canto a la vista."""
    return box([(x0 + x1) / 2, y, z + (out - back) / 2], [abs(x1 - x0), h, out + back], look, open=True, **k)


def arcade(x0, x1, arches, z, r=R):
    """El muro del portal: de x0 a x1, con sus arcos abiertos hasta el piso, los sillares de cada pilar y las dovelas."""
    line = [[x0, 0]]
    for x in arches:
        line += [[x - r, 0], [x - r, SPRING], {'arc': [x, SPRING, r, 180, 0]}, [x + r, 0]]
    parts = [plate([0, 0, z], line + [[x1, 0], [x1, STORY], [x0, STORY]], 'celeste', PIER, 'blanco')]
    ends = [x0, *[e for x in arches for e in (x - r, x + r)], x1]
    for a, b in zip(ends[::2], ends[1::2]):
        w, c = b - a, (a + b) / 2
        if w < 0.2:
            continue
        deep = z - PIER / 2
        parts.append(box([c, 0, deep], [w + 0.16, 0.42, PIER + 0.16], 'blanco', open=True))
        for k in range(4):
            parts.append(box([c, 0.48 + 0.6 * k, deep], [w + 0.1, 0.54, PIER + 0.1], 'sillar', open=True))
        parts.append(box([c, SPRING - 0.24, deep], [w + 0.18, 0.36, PIER + 0.2], 'blanco', open=True))
    for x in arches:
        n = 13
        for k in range(n):
            a, b = math.radians(180 * k / n + 1.1), math.radians(180 * (k + 1) / n - 1.1)
            far = 2.05 if k == n // 2 else 1.76 if k % 2 else 1.66
            ring = [[x + far * r / R * math.cos(t), SPRING + far * r / R * math.sin(t)] for t in (a, b)] + [[x + r * math.cos(t), SPRING + r * math.sin(t)] for t in (b, a)]
            parts.append(plate([0, 0, z + 0.07], ring, 'blanco', 0.09))
    return parts


def quoins(x, y0, y1, z, wide=0.95, side=0):
    """Sillares alternados en una esquina: `side` dice hacia dónde crece el largo (0, a los dos lados)."""
    parts, step = [], 0.46
    for k in range(int((y1 - y0) / step)):
        w = wide if k % 2 == 0 else wide * 0.62
        parts.append(box([x + side * w / 2, y0 + step * k + 0.02, z], [w, step - 0.05, 0.16], 'blanco', open=True))
    return parts


def pilaster(x, z):
    """Pilastra de orden gigante con su capitel de hojas."""
    parts = [band(x - 0.5, x + 0.5, STORY + 0.55, 0.45, 'blanco', 0.26, z=z), band(x - 0.38, x + 0.38, STORY + 1.0, 5.75, 'blanco', 0.17, z=z)]
    parts.append(band(x - 0.41, x + 0.41, 12.3, 0.1, 'blanco', 0.22, z=z))
    for k, (w, out) in enumerate(((0.42, 0.24), (0.47, 0.3), (0.54, 0.38))):
        parts.append(band(x - w, x + w, 12.44 + 0.3 * k, 0.27, 'blanco', out, z=z))
    parts.append(band(x - 0.58, x + 0.58, 13.35, 0.14, 'blanco', 0.42, z=z))
    for u in (-0.3, 0, 0.3):  # las hojas
        parts.append(bar([[x + u, 12.4, z + 0.27], [x + u * 1.15, 12.75, z + 0.34], [x + u * 1.35, 12.95, z + 0.48]], 'blanco', flat=[0.17, 0.05], near=True))
    return parts


def pediment(x, z, y=8.98):
    """El frontón de las ventanas del segundo piso, con su cornisa y sus ménsulas."""
    return [
        band(x - 1.08, x + 1.08, y + 0.1, 0.15, 'blanco', 0.34, z=z),
        plate([x, y + 0.25, z + 0.3], [[-1.1, 0], [1.1, 0], [0, 0.62]], 'blanco', 0.3),
        *[bar([[x + s * 1.1, y + 0.29, z + 0.36], [x, y + 0.93, z + 0.36]], 'blanco', flat=[0.12, 0.14]) for s in (-1, 1)],
        *[band(x + s * 0.92 - 0.1, x + s * 0.92 + 0.1, y - 0.5, 0.6, 'blanco', 0.2, z=z, near=True) for s in (-1, 1)],
    ]


def crown(x, z, y=9.25):
    """El frontón curvo de las torres."""
    return [
        band(x - 1.12, x + 1.12, y, 0.16, 'blanco', 0.36, z=z),
        plate([x, y + 0.16, z + 0.3], [[-1.12, 0], [1.12, 0], {'arc': [0, -0.62, 1.28, 29, 151]}], 'blanco', 0.3),
        *[band(x + s * 0.92 - 0.1, x + s * 0.92 + 0.1, y - 0.5, 0.5, 'blanco', 0.2, z=z, near=True) for s in (-1, 1)],
    ]


def cornice(x0, x1, z, y=13.7, near=True, **k):
    """El entablamento que corona las alas, con sus dentículos."""
    parts = [band(x0, x1, y, 0.42, 'blanco', 0.12, z=z), band(x0, x1, y + 0.68, 0.16, 'blanco', 0.4, z=z), band(x0, x1, y + 0.84, 0.28, 'blanco', 0.86, z=z), band(x0, x1, y + 1.12, 0.12, 'blanco', 0.98, z=z)]
    n = max(1, round((x1 - x0) / 0.5))
    parts.append({**band(x0 + 0.12, x0 + 0.36, y + 0.46, 0.2, 'blanco', 0.34, z=z, near=near), 'repeat': {'count': n, 'step': [round((x1 - x0) / n, 4), 0, 0]}})
    return parts


def lantern(x, z):
    """El farol de hierro que cuelga de su ménsula, sobre los pilares."""
    return [
        bar([[x, 4.75, z], [x, 5.15, z + 0.35], [x, 5.1, z + 0.75], [x, 4.85, z + 0.8]], 'herraje', r=0.03, sides=5, near=True),
        turned([x, 4.22, z + 0.8], [[0.05, 0], [0.16, 0.12], [0.2, 0.5], [0.07, 0.62], [0, 0.64]], 'foco', 8, near=True),
    ]


def wings(kind):
    """Las dos alas de una fachada: el portal, las pilastras, los frontones y la cornisa."""
    s = SIDES[kind]
    parts = []
    for side in (-1, 1):
        parts += arcade(*sorted((side * s['from'], side * (H - 0.02))), sorted(side * x for x in s['bays']), 0)  # 2 cm antes de la esquina: ahí no se pisan los dos muros
        for x in s['pilasters']:
            parts += pilaster(side * x, 0)
        for x in s['bays']:
            parts += pediment(side * x, 0)
        parts += quoins(side * s['quoin'], STORY + 0.6, 13.6, 0.0)
        parts += quoins(side * H, STORY + 0.6, 13.6, 0.0, side=-side)
        parts += cornice(*sorted((side * s['from'], side * (H + 0.9))), 0)
        for k in (0, 2):
            x = (s['bays'][k] + s['bays'][k + 1]) / 2
            parts += lantern(side * x, 0.08)
    return parts


def great():
    """El centro que da al Malecón: dos torres, el arco grande con su bóveda de casetones y las columnas de la entrada."""
    out, back = 0.6, -6.2
    spring, inner, outer = 10.0, 2.7, 4.1  # el arco grande
    parts = []
    for s in (-1, 1):
        x0, x1 = sorted((s * HALL, s * EDGE))
        parts += arcade(x0, x1, [s * TOWER], out)
        parts.append({'is': 'mass', 'ring': [{'rect': [x0, back, x1, out], 'on': ['', '', 'frente', '']}], 'y': [STORY, 17.4], 'wall': 'celeste', 'bottom': 'cielo',
                      'facades': [{'on': 'frente', 'rows': [{'style': 'ventana', 'y': 0.7, 'h': 2.4, 'w': 1.4, 'at': [s * TOWER - x0]}, {'style': 'ceja', 'y': 5.1, 'h': 3.1, 'w': 1.5, 'at': [s * TOWER - x0]}]}],
                      'bands': [{'look': 'blanco', 'size': [0, 0.55, 0.14]}, {'look': 'blanco', 'size': [9.9, 0.4, 0.14]}, {'look': 'blanco', 'size': [10.5, 0.24, 0.42]}, {'look': 'blanco', 'size': [10.74, 0.4, 0.95]}]})
        parts.append({'is': 'mass', 'ring': [{'rect': [x0 + 0.35, back + 0.35, x1 - 0.35, out - 0.35], 'on': ['ojos', '', 'ojos', '']}], 'y': [17.4, 21.3], 'wall': 'blanco', 'top': 'terraza', 'parapet': {'drop': 0.5, 'thickness': 0.3},
                      'facades': [{'on': 'ojos', 'rows': [{'style': 'nicho', 'y': 0.55, 'h': 1.2, 'w': 0.52, 'gap': 0.5, 'count': 5, 'margin': 0.45}]}],
                      'bands': [{'look': 'blanco', 'size': [0, 0.3, 0.2]}, {'look': 'blanco', 'size': [2.05, 0.25, 0.25]}, {'look': 'blanco', 'size': [2.5, 0.45, 0.85]}]})
        parts += crown(s * TOWER, out, 8.95)
        for x, side in ((HALL, 1), (EDGE, -1)):
            parts += quoins(s * x, STORY + 0.6, 15.4, out, side=s * side)
        # El costado de la torre que sale del ala, y la pared del pasaje de entrada.
        parts.append(box([s * (EDGE - 0.15), 0, -0.05], [0.3, STORY, 0.9], 'celeste', open=True))
        parts.append(box([s * (HALL + 0.2), 0, (out + back) / 2], [0.4, STORY, out - back], 'fondo', open=True))
        # Las columnas: la de afuera y la de adentro, con el dintel que cargan.
        for z, r in ((0.2, 0.6), (-5.5, 0.52)):
            parts.append(box([s * 3.45, 0, z], [r * 3, 0.32, r * 3], 'blanco'))
            parts.append(turned([s * 3.45, 0, z], [[r * 1.42, 0.3], [r * 1.42, 0.42], [r * 1.3, 0.48], [r * 1.32, 0.55], [r * 1.05, 0.66], [r, 0.8], [r * 0.98, 3.0], [r * 0.84, 7.3], [r * 0.98, 7.36], [r * 0.98, 7.5], [r * 0.86, 7.55]], 'blanco', 20, solid=True))
            parts.append(turned([s * 3.45, 7.55, z], [[r * 0.86, 0], [r * 1.05, 0.35], [r * 1.0, 0.4], [r * 1.25, 0.8], [r * 1.2, 0.86], [r * 1.5, 1.2]], 'blanco', 12))
            parts.append(box([s * 3.45, 8.75, z], [r * 2.9, 0.18, r * 2.9], 'blanco', open=True))
            for k in range(8):  # las hojas del capitel
                a = math.radians(45 * k + 22.5)
                c, d = math.cos(a), math.sin(a)
                parts.append(bar([[s * 3.45 + c * r * 0.95, 7.8, z + d * r * 0.95], [s * 3.45 + c * r * 1.25, 8.25, z + d * r * 1.25], [s * 3.45 + c * r * 1.55, 8.4, z + d * r * 1.55]], 'blanco', flat=[0.24, 0.05], near=True))
        parts.append(box([s * (inner + HALL) / 2, 8.93, (out + back) / 2], [HALL - inner, 0.8, out - back], 'blanco', open=True))
        parts.append(box([s * (inner + HALL) / 2, spring - 0.27, (out + 0.1 + back) / 2], [HALL - inner + 0.2, 0.27, out - back + 0.3], 'blanco', open=True))
        # La reja entre las columnas de adentro, con su hoja abierta: a pie se pasa, en carro no.
        run = HALL - 0.7
        n = round(run / 0.14)
        parts.append({**bar([[s * 0.7, 0.06, -5.5], [s * 0.7, 2.75, -5.5]], 'reja', r=0.013, sides=4, near=True), 'repeat': {'count': n, 'step': [round(s * run / n, 4), 0, 0]}})
        parts.append({**bar([[s * 0.7, 0.06, -5.62], [s * 0.7, 2.75, -5.62]], 'reja', r=0.013, sides=4, near=True), 'repeat': {'count': 6, 'step': [0, 0, -0.13]}})
        for y in (0.12, 1.05, 2.45):
            parts.append(bar([[s * 0.7, y, -5.5], [s * HALL, y, -5.5]], 'reja', flat=[0.05, 0.03]))
            parts.append(bar([[s * 0.7, y, -5.5], [s * 0.7, y, -6.3]], 'reja', flat=[0.03, 0.05]))
        parts.append(bar([[s * 0.7, 0, -5.5], [s * 0.7, 2.8, -5.5]], 'reja', r=0.04, sides=6))
    # El dintel con el nombre, el arco con su arquivolta y la bóveda.
    parts.append(box([0, 8.6, -0.75], [2 * inner, 0.95, 0.5], 'blanco', open=True))
    parts.append(box([0, 9.55, -0.72], [2 * inner, 0.18, 0.7], 'blanco', open=True))
    arch = [[-HALL, spring], [-inner, spring], {'arc': [0, spring, inner, 180, 0]}, [HALL, spring], [HALL, 17.4], [-HALL, 17.4]]
    for z, turn in ((out - 0.35, 0), (back + 0.0, 180)):
        parts.append(plate([0, 0, z], arch, 'celeste', 0.5, 'blanco', turn=turn))
        parts.append(plate([0, 0, z + (0.14 if not turn else -0.14)], [[-outer, spring], {'arc': [0, spring, outer, 180, 0]}, [inner, spring], {'arc': [0, spring, inner, 0, 180]}], 'blanco', 0.14, turn=turn))
    for k in range(27):  # las flores de la arquivolta
        a = math.radians(4 + 172 * k / 26)
        parts.append(turned([(inner + outer) / 2 * math.cos(a), spring + (inner + outer) / 2 * math.sin(a) - 0.13, out - 0.2], [[0, 0], [0.15, 0.13], [0, 0.26]], 'fondo', 6, near=True))
    parts.append({'is': 'roof', 'rect': [-inner - 0.05, back, inner + 0.05, out - 0.4], 'y': spring, 'rise': inner + 0.05, 'thickness': 0.05, 'along': 'z', 'kind': 'vault', 'segments': 14, 'top': 'fondo', 'side': 'blanco', 'bottom': 'fondo'})
    rib = lambda a, z: [(inner - 0.04) * math.cos(math.radians(a)), spring + (inner - 0.04) * math.sin(math.radians(a)), z]
    for k in range(6):
        z = back + 0.25 + (out - 0.9 - back) * k / 5
        parts.append(bar([rib(180 * j / 14, z) for j in range(15)], 'blanco', flat=[0.24, 0.12]))
    for a in range(18, 180, 18):
        parts.append(bar([rib(a, back + 0.1), rib(a, out - 0.5)], 'blanco', flat=[0.22, 0.12]))
    # El ático sobre el arco.
    parts.append({'is': 'mass', 'ring': [{'rect': [-HALL, back, HALL, out - 0.4]}], 'y': [15.4, 20.6], 'wall': 'blanco', 'top': 'terraza', 'bottom': 'fondo', 'parapet': {'drop': 0.6, 'thickness': 0.3},
                  'bands': [{'look': 'blanco', 'size': [0.5, 0.2, 0.12]}, {'look': 'blanco', 'size': [1.2, 0.25, 0.2]}, {'look': 'blanco', 'size': [2.6, 0.2, 0.12]}, {'look': 'blanco', 'size': [3.3, 0.22, 0.3]}, {'look': 'blanco', 'size': [3.52, 0.4, 0.8]}]})
    parts.append({**box([-HALL + 0.2, 15.95, out - 0.25], [0.2, 0.42, 0.3], 'fondo', open=True, near=True), 'repeat': {'count': 28, 'step': [0.385, 0, 0]}})
    # El escudo, sobre la clave.
    z = out - 0.1
    parts.append(turned([0, 13.75, z], [[0, 0], [0.5, 0.3], [0.62, 0.8], [0.45, 1.25], [0, 1.45]], 'oro', 12))
    parts.append(plate([0, 13.95, z + 0.62], [[-0.34, 0.25], [0, 0], [0.34, 0.25], [0.36, 0.95], [-0.36, 0.95]], 'bandera', 0.06))
    for s in (-1, 1):
        for k, look in enumerate(('amarillo', 'azul', 'rojo')):
            parts.append(bar([[s * (0.42 + 0.17 * k), 14.85 - 0.12 * k, z + 0.3], [s * (0.62 + 0.2 * k), 14.2, z + 0.36], [s * (0.36 + 0.18 * k), 13.65 - 0.1 * k, z + 0.3]], look, flat=[0.2, 0.1]))
        parts.append(bar([[s * 0.06, 15.15, z + 0.3], [s * 0.45, 15.55, z + 0.3], [s * 0.85, 15.45, z + 0.2]], 'herraje', flat=[0.28, 0.08]))
    return parts


def balcony():
    """El centro que da a la calle de al lado: el balcón con su balaustrada, los vitrales y la ventana de medio punto."""
    out = 0.6
    parts = []
    for s in (-1, 1):
        parts += arcade(*sorted((s * 5.0, s * 9.1)), [s * 6.95], out, 1.2)
        parts.append(box([s * 8.95, 0, -0.1], [0.3, STORY, 0.6], 'celeste', open=True))
        parts += pediment(s * 6.95, out, 9.1)
        parts.append(band(s * 5.05 - 0.2, s * 5.05 + 0.2, STORY + 0.5, 3.9, 'blanco', 0.18, z=out))
    # La planta baja del centro: la puerta grande y las dos chicas, en un muro liso.
    parts.append({'is': 'mass', 'ring': [{'rect': [-5.0, -PORCH, 5.0, out], 'on': ['', '', 'frente', '']}], 'y': [0, STORY], 'wall': 'fondo',
                  'facades': [{'on': 'frente', 'rows': [{'style': 'acceso', 'y': 0.02, 'h': 4.3, 'w': 3.4, 'at': [5.0]}, {'style': 'acceso', 'y': 0.02, 'h': 3.2, 'w': 1.15, 'at': [1.55, 8.45]}]}]})
    center = 9.1
    parts.append({'is': 'mass', 'ring': [{'rect': [-9.1, -9.2, 9.1, out], 'on': ['', '', 'frente', '']}], 'y': [STORY, 16.6], 'wall': 'celeste', 'top': 'terraza', 'bottom': 'cielo', 'parapet': {'drop': 0.6, 'thickness': 0.35},
                  'facades': [{'on': 'frente', 'rows': [
                      {'style': 'vitral', 'y': 0.7, 'h': 2.85, 'w': 1.4, 'at': [center - 6.95, center + 6.95]},
                      {'style': 'vitral', 'y': 0.4, 'h': 3.15, 'w': 1.5, 'at': [center - 3.15, center + 3.15]}, {'style': 'vitralAngosto', 'y': 0.4, 'h': 3.15, 'w': 0.72, 'at': [center - 1.45, center + 1.45]},
                      {'style': 'vitral', 'y': 5.15, 'h': 2.8, 'w': 1.35, 'at': [center - 6.95, center + 6.95]}, {'style': 'vitralAngosto', 'y': 5.1, 'h': 2.1, 'w': 1.2, 'at': [center - 3.35, center + 3.35]}]}],
                  'bands': [{'look': 'blanco', 'size': [0, 0.5, 0.12]}, {'look': 'blanco', 'size': [8.7, 0.4, 0.12]}, {'look': 'blanco', 'size': [9.35, 0.18, 0.42]}, {'look': 'blanco', 'size': [9.53, 0.4, 0.95]}, {'look': 'blanco', 'size': [10.7, 0.4, 0.2]}]})
    parts.append({**box([-8.9, 14.62, out + 0.17], [0.24, 0.2, 0.34], 'blanco', open=True, near=True), 'repeat': {'count': 37, 'step': [0.4944, 0, 0]}})
    for x in (-4.1, -2.2, -0.85, 0.85, 2.2, 4.1):
        parts.append(band(x - 0.16, x + 0.16, STORY + 0.45, 3.35, 'blanco', 0.14, z=out))
    parts.append(band(-4.7, 4.7, 9.4, 0.55, 'blanco', 0.2, z=out))
    parts.append(band(-4.8, 4.8, 9.95, 0.16, 'blanco', 0.34, z=out))
    parts.append(band(-4.8, 4.8, 14.0, 0.2, 'blanco', 0.16, z=out))
    for s in (-1, 1):
        parts.append(band(s * 4.55 - 0.2, s * 4.55 + 0.2, 10.1, 3.9, 'blanco', 0.12, z=out))
    # La ventana de medio punto y su arquivolta, que tapa la punta de las de al lado.
    half = lambda r, y: [[r, y], {'arc': [0, y, r, 0, 180]}]
    parts.append(plate([0, 0, out + 0.1], half(2.0, 10.6), 'vitral', 0.05))
    parts.append(plate([0, 0, out + 0.22], [[2.65, 10.35], [2.65, 10.6], {'arc': [0, 10.6, 2.65, 0, 180]}, [-2.65, 10.35], [-2.0, 10.35], [-2.0, 10.6], {'arc': [0, 10.6, 2.0, 180, 0]}, [2.0, 10.35]], 'blanco', 0.22))
    for a in (30, 60, 90, 120, 150):
        c, d = math.cos(math.radians(a)), math.sin(math.radians(a))
        parts.append(bar([[0.55 * c, 10.6 + 0.55 * d, out + 0.13], [2.0 * c, 10.6 + 2.0 * d, out + 0.13]], 'marco', flat=[0.07, 0.06], near=True))
    parts.append(bar([[0.55 * math.cos(math.radians(a)), 10.6 + 0.55 * math.sin(math.radians(a)), out + 0.13] for a in range(0, 181, 20)], 'marco', flat=[0.07, 0.06], near=True))
    parts.append(box([0, 12.75, out + 0.25], [0.6, 1.1, 0.5], 'blanco', open=True))
    # El balcón, con sus ménsulas y sus balaústres.
    parts.append(box([0, 5.5, out + 0.65], [10.0, 0.34, 1.3], 'blanco', floor=True))
    for x in (-4.2, -2.4, 2.4, 4.2):
        parts.append(box([x, 4.85, out + 0.45], [0.35, 0.65, 0.9], 'blanco', open=True))
    y, z = 5.84, out + 1.15
    for path in ([[-4.85, y, z], [4.85, y, z]], [[-4.85, y, out + 0.1], [-4.85, y, z]], [[4.85, y, z], [4.85, y, out + 0.1]]):
        parts.append({'is': 'rail', 'path': path, 'height': 0.95, 'post': {'every': 0.3, 'size': [0.13, 0.13], 'look': 'blanco'}, 'lines': {'at': [0.06], 'r': 0.07, 'look': 'blanco'}, 'cap': {'r': 0.09, 'look': 'blanco'}})
    for x in (-4.85, -2.4, 2.4, 4.85):
        parts.append(box([x, y, z], [0.36, 1.05, 0.3], 'blanco', open=True))
    # El escudo y su asta.
    parts.append(turned([0, 9.55, out + 0.3], [[0, 0], [0.42, 0.25], [0.5, 0.7], [0, 1.15]], 'oro', 12))
    parts.append(plate([0, 9.7, out + 0.82], [[-0.26, 0.2], [0, 0], [0.26, 0.2], [0.28, 0.72], [-0.28, 0.72]], 'bandera', 0.05))
    parts.append(bar([[0.35, 6.2, out + 0.95], [0.35, 13.6, out + 2.1]], 'herraje', r=0.04, sides=6))
    return parts


def malecon():
    """Lo que solo lleva la fachada del Malecón: el nombre en el dintel y las dos banderas del ala norte, la del Ecuador y la de Guayaquil."""
    parts = [{'is': 'letters', 'text': 'UNIVERSIDAD DE LAS ARTES', 'font': 'serif', 'height': 0.3, 'depth': 0.04, 'at': [0, 8.93, -0.5], 'flush': True, 'spacing': 0.08, 'face': 'sillar', 'side': 'sillar', 'near': True}]
    # Las lonas de la universidad delante de las dos columnas, y las telas de colores que cuelgan del dintel.
    for s in (-1, 1):
        x, z = s * 3.55, 0.92
        parts.append(box([x, 1.15, z], [1.6, 6.0, 0.04], 'lona', open=True))
        for k, (u, y0, h, look) in enumerate(((-0.62, 4.1, 2.6, 'lonaLima'), (-0.49, 3.2, 2.9, 'lonaFucsia'), (-0.36, 4.5, 2.5, 'lonaCeleste'), (0.36, 4.9, 2.0, 'lonaFucsia'), (0.49, 3.6, 2.3, 'lonaLima'), (0.62, 4.6, 1.9, 'lonaCeleste'))):
            parts.append(box([x + u, y0, z + 0.02], [0.12, h, 0.03], look, open=True, near=True))
        parts.append({'is': 'group', 'at': [x + 0.12, 4.75, z + 0.03], 'tilt': [90, 0], 'parts': [{'is': 'sign', 'text': 'Universidad de las Artes', 'at': [0, 0, 0], 'size': [4.2, 0.42], 'background': '#0f7f86', 'color': '#ffffff', 'weight': 500, 'fill': 0.7, 'depth': 0}]})
    for k, look in enumerate(('telaVerde', 'telaRoja', 'telaMorada', 'telaNaranja', 'telaOscura')):
        x, z, low = -2.0 + 1.0 * k, -2.2 - 0.35 * (k % 2), [4.7, 3.9, 4.4, 3.8, 4.8][k]
        parts.append(plate([x, 0, z], [[-0.5, 8.9], [-0.42, 6.6], [0, low], [0.42, 6.6], [0.5, 8.9]], look, 0.03, turn=[8, -10, 12, -6, 9][k]))
        parts.append(bar([[x - 0.55, 8.9, z], [x + 0.55, 8.9, z]], 'herraje', r=0.02, sides=4, near=True))
    for x, cloth in ((16.5, ('amarillo', 'azul', 'rojo')), (23.3, ('bandera', 'blanco', 'bandera'))):
        parts.append(bar([[x, 6.2, 0.1], [x + 0.5, 9.6, 2.6]], 'blanco', r=0.04, sides=6))
        for k, look in enumerate(cloth):
            w = [2, 1, 1][k] if cloth[0] == 'amarillo' else 1.33
            t = [0, 2, 3][k] if cloth[0] == 'amarillo' else 1.33 * k
            a, b = 0.05 + t * 0.125, 0.05 + (t + w) * 0.125
            top = lambda u: [x + 0.5 - 0.44 * u, 9.55 - 3.0 * u, 2.55 - 2.2 * u]
            p, q = top(a), top(b)
            parts.append({'is': 'sail', 'corners': [p, q, [q[0] - 0.15, q[1] - 2.1, q[2] + 0.1], [p[0] - 0.15, p[1] - 2.3, p[2] + 0.1]], 'sag': [0.0, 0.12], 'grid': [2, 3], 'look': look, 'under': look})
    return parts


def quarters():
    """Los cuatro cuerpos de las esquinas: el muro de atrás del portal y los dos pisos de encima, con sus ventanas a la calle y al patio."""
    parts = []
    for sx in (-1, 1):
        for sz in (-1, 1):
            x0, x1 = sorted((sx * ARM, sx * H))
            z0, z1 = sorted((sz * HALL, sz * H))
            big, small = SIDES['gran']['bays'], SIDES['balcon']['bays']
            # Metros desde la izquierda de cada lado, visto de afuera.
            spot = {'n': lambda x, z: x1 - x, 's': lambda x, z: x - x0, 'e': lambda x, z: z1 - z, 'o': lambda x, z: z - z0}
            street = {'e' if sx > 0 else 'o': [sz * v for v in big], 's' if sz > 0 else 'n': [sx * v for v in small]}
            court = {'o' if sx > 0 else 'e': [sz * v for v in (7.6, 10.8, 14.0, 17.2, 20.2)], 'n' if sz > 0 else 's': [sx * v for v in (7.4, 11.0, 14.6, 18.2, 21.8)]}
            at = lambda side, vs: sorted(round(spot[side](v, v), 3) for v in vs)
            names = ['n', 'e', 's', 'o']
            upper = [{'on': side, 'rows': [{'style': 'ventana', 'y': 0.68, 'h': 2.5, 'w': 1.35, 'at': at(side, vs)}, {'style': 'ceja', 'y': 4.7, 'h': 2.75, 'w': 1.35, 'at': at(side, vs)}]} for side, vs in street.items()]
            upper += [{'on': side, 'rows': [{'style': 'patio', 'y': 0.9, 'h': 2.4, 'w': 1.5, 'at': at(side, vs)}, {'style': 'patio', 'y': 4.9, 'h': 2.4, 'w': 1.5, 'at': at(side, vs)}]} for side, vs in court.items()]
            parts.append({'is': 'mass', 'ring': [{'rect': [x0, z0, x1, z1], 'on': names}], 'y': [STORY, TOP], 'wall': 'celeste', 'top': 'terraza', 'bottom': 'cielo', 'parapet': {'drop': 0.9, 'thickness': 0.35}, 'facades': upper,
                          'bands': [{'look': 'blanco', 'size': [0, 0.2, 0.1]}, {'look': 'blanco', 'size': [0.2, 0.3, 0.2]}, {'look': 'blanco', 'size': [0.5, 0.08, 0.28]}, {'look': 'blanco', 'size': [9.95, 0.35, 0.08]}]})
            # Abajo, el muro que cierra el portal por adentro.
            back = H - PORCH - PIER
            xa, xb = sorted((sx * ARM, sx * back))
            za, zb = sorted((sz * HALL, sz * back))
            spot = {'n': lambda x, z: xb - x, 's': lambda x, z: x - xa, 'e': lambda x, z: zb - z, 'o': lambda x, z: z - za}
            low = [{'on': side, 'rows': [{'style': 'puerta', 'y': 0.02, 'h': 3.7, 'w': 1.7, 'at': at(side, [v for v in vs if abs(v) < back - 1.2])}]} for side, vs in street.items()]
            low += [{'on': side, 'rows': [{'style': 'puerta', 'y': 0.02, 'h': 3.2, 'w': 1.8, 'at': at(side, vs)}]} for side, vs in court.items()]
            parts.append({'is': 'mass', 'ring': [{'rect': [xa, za, xb, zb], 'on': names}], 'y': [-0.3, STORY], 'wall': 'fondo', 'facades': [{**f, 'rows': [{**r, 'y': 0.32} for r in f['rows']]} for f in low], 'bands': [{'look': 'blanco', 'size': [0.3, 0.3, 0.05]}]})
    return parts


def court():
    """El pasaje que cruza la manzana de calle a calle y su brazo: el piso, los techos de vidrio con sus cerchas y las claraboyas de la terraza."""
    parts = [slab([{'rect': [-H - 1.05, -H - 0.65, H + 1.05, H + 0.65]}], [-0.5, 0], 'piso', side='sillar')]
    edge = H - 5.2
    parts.append({'is': 'roof', 'rect': [-edge, -HALL, edge, HALL], 'y': 13.4, 'rise': 1.5, 'thickness': 0.06, 'along': 'x', 'kind': 'gable', 'top': 'cubierta', 'side': 'marco', 'bottom': 'cubierta'})
    for s in (-1, 1):
        parts.append({'is': 'roof', 'rect': [-ARM, *sorted((s * HALL, s * DEEP))][:1] + [min(s * HALL, s * DEEP), ARM, max(s * HALL, s * DEEP)], 'y': 13.4, 'rise': 1.5, 'thickness': 0.06, 'along': 'z', 'kind': 'gable', 'top': 'cubierta', 'side': 'marco', 'bottom': 'cubierta'})
    for k in range(9):
        x = -edge + 1.2 + (2 * edge - 2.4) * k / 8
        parts.append(bar([[x, 13.35, -HALL], [x, 14.8, 0], [x, 13.35, HALL]], 'blanco', flat=[0.12, 0.16]))
        parts.append(bar([[x, 13.3, -HALL], [x, 13.3, HALL]], 'blanco', flat=[0.08, 0.1]))
    for s in (-1, 1):
        for k in range(4):
            z = s * (8.0 + 4.2 * k)
            parts.append(bar([[-ARM, 13.35, z], [0, 14.8, z], [ARM, 13.35, z]], 'blanco', flat=[0.12, 0.16]))
    for x, z, r in ((12.5, -16.5, 6.0), (13.0, 19.5, 5.6), (-18.0, -17.0, 7.8), (-18.0, 19.5, 7.8)):
        parts.append(turned([x, TOP - 0.92, z], [[r, 0], [r, 0.35], [0.2, 2.3], [0, 2.3]], 'claraboya', 4, flat=True, turn=45, solid=True))
    # Las lámparas del portal y del pasaje.
    for a in (13.1, 19.9, 27.0):
        for s in (-1, 1):
            for t in (-1, 1):
                for x, z in ((t * (H - 2.7), s * a), (s * (a - 0.6), t * (H - 2.7))):
                    parts.append(turned([round(x, 3), 4.35, round(z, 3)], [[0, 0], [0.2, 0.1], [0.24, 0.34], [0.1, 0.5], [0.02, 0.52], [0.02, 1.25]], 'foco', 8, near=True))
    return parts


def physics():
    """Los pilares del portal, en el marco del edificio."""
    solids = []
    def put(turn, x, z, hx, hz, top=STORY):
        c, d = {0: (1, 0), 90: (0, 1), 180: (-1, 0), -90: (0, -1)}[turn]
        # x a lo largo gira a (c, d); z hacia afuera, a (-d, c).
        px, pz = x * c - z * d, x * d + z * c
        solids.append({'box': [px, pz, *((hx, hz) if turn in (0, 180) else (hz, hx)), 0], 'y': [0, top]})
    for turn, kind in ((0, 'balcon'), (180, 'balcon'), (-90, 'gran'), (90, 'gran')):
        s = SIDES[kind]
        for side in (-1, 1):
            rows = [(s['from'], H, s['bays'], R, H)]
            rows.append((HALL, EDGE, [TOWER], R, H + 0.6) if kind == 'gran' else (5.0, 9.1, [6.95], 1.2, H + 0.6))
            for x0, x1, arches, r, z in rows:
                ends = [x0, *[e for x in arches for e in (x - r, x + r)], x1]
                for a, b in zip(ends[::2], ends[1::2]):
                    if b - a > 0.2:
                        put(turn, side * (a + b) / 2, z - PIER / 2, (b - a) / 2, PIER / 2)
            if kind == 'gran':
                put(turn, side * (HALL + 0.2), H - 2.6, 0.2, 3.6)
                put(turn, side * (0.7 + HALL) / 2, H - 5.5, (HALL - 0.7) / 2, 0.15, 2.8)
                put(turn, side * 0.75, H - 5.95, 0.12, 0.45, 2.8)
    return solids


sides = [('norte', 180, 'balcon'), ('sur', 0, 'balcon'), ('este', -90, 'gran'), ('oeste', 90, 'gran')]
place = lambda turn: {0: [0, 0, H], 180: [0, 0, -H], -90: [H, 0, 0], 90: [-H, 0, 0]}[turn]
ring = lambda pad: [[AT[0] + x * math.cos(math.radians(TURN)) - z * math.sin(math.radians(TURN)), AT[1] + x * math.sin(math.radians(TURN)) + z * math.cos(math.radians(TURN))] for x, z in ((-H - pad, -H - pad), (H + pad, -H - pad), (H + pad, H + pad), (-H - pad, H + pad))]
lamps = []
for s in (-1, 1):
    for t in (-1, 1):
        for a in (13.0, 24.0):
            for x, z in ((t * (H - 2.7), s * a), (s * a, t * (H - 2.7))):
                c, d = math.cos(math.radians(TURN)), math.sin(math.radians(TURN))
                lamps.append({'x': AT[0] + x * c - z * d, 'z': AT[1] + x * d + z * c, 'lift': 0, 'h': 4.4, 'out': 0, 'power': 0.35, 'led': False})
file = {
    'name': 'Palacio de la Gobernación del Guayas',
    'generated': 'config/sites/gobernacion/build.py',
    'sources': [
        'Fachadas del Malecón y de Aguirre: panorámicas de kaart_2 en Mapillary, 883624442731095 (2023-04-13) y 932712957856146 (2023-04-12), CC BY-SA 4.0, con sus difuminados. Alturas ±0,4 m',
        'Esquina de Pichincha y Aguirre: fotos de Hylu en Mapillary, 918364427563315 y 969222009535813 (2026-09-05), CC BY-SA 4.0',
        'Planta y terraza: huella de los datos (OpenStreetMap) y aérea de Esri World Imagery, solo para medir',
        'Entrada del Malecón (reja, lonas y telas): 219651724035504 de kaart_2 (2023-04-13), CC BY-SA 4.0',
        'Supuesto: los lados de Pichincha y del Palacio Municipal repiten los del frente (la aérea muestra el mismo cuerpo central), y el interior del pasaje',
    ],
    'origin': AT,
    'clear': [ring(-0.4)],
    'near': 170,
    'wall': 0.3,
    'finishes': FINISHES,
    'looks': LOOKS,
    'openings': OPENINGS,
    'modules': {'gran': wings('gran') + great(), 'balcon': wings('balcon') + balcony(), 'malecon': malecon()},
    'buildings': [
        {'id': 'cuerpo', 'base': FLOOR, 'at': AT, 'turn': TURN, 'parts': quarters() + court(), 'solids': physics()},
        {'id': 'fachadas', 'candidate': 'Los lados sur y oeste repiten los del norte y el este: de ellos solo hay fotos de esquina', 'base': FLOOR, 'at': AT, 'turn': TURN,
         'parts': [{'is': 'use', 'module': kind, 'at': place(turn), 'turn': turn} for _, turn, kind in sides] + [{'is': 'use', 'module': 'malecon', 'at': place(-90), 'turn': -90}]},
    ],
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
    elif key == 'modules':
        rows.append('"modules": {\n' + ',\n'.join(f'  "{k}": [\n    ' + ',\n    '.join(map(one, v)) + ']' for k, v in value.items()) + '}')
    elif key in ('looks', 'openings'):
        rows.append(f'"{key}": {{\n  ' + ',\n  '.join(f'"{k}": {one(v)}' for k, v in value.items()) + '}')
    else:
        rows.append(f'"{key}": {one(value)}')
OUT.write_text('{\n' + ',\n'.join(rows) + '\n}\n')
json.loads(OUT.read_text())
print(OUT.name, {b['id']: len(b['parts']) for b in file['buildings']}, {k: len(v) for k, v in file['modules'].items()}, OUT.stat().st_size // 1024, 'kB', 'origen', AT)
