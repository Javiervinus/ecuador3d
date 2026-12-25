#!/usr/bin/env python3
"""El Mercado Central: la cuadra entera con sus torres de franjas, los ventanales de reja, las balaustradas, los cuatro portones y los techos de teja (tipo `pavilion`).

  python3 config/sites/mercado-central/build.py      (sin dependencias; escribe config/sites/mercado-central.json y config/grounds/plants/mercado-central.json)

Medidas: cuatro panorámicas de kaart_2 ajustadas a la vez para el lado norte (que manda también en el sur), dos fotos de 2016 para el lado este y la aérea de Esri World
Imagery para el ritmo de los lados largos y los techos. Marco: x hacia el este por la Clemente Ballén, z hacia el sur; y = 0 es la vereda.
"""
import json
import math
import pathlib
import random

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT, PLANTS = ROOT / 'config/sites/mercado-central.json', ROOT / 'config/grounds/plants/mercado-central.json'
AT, TURN, FLOOR = (-1704.5, 2079.85), 8.45, 3.72
W, L = 32.35, 43.7  # media cuadra por la Clemente Ballén y por la Lorenzo de Garaycoa
SUNK, PROUD = 0.12, 0.42  # cuánto se hunden los paños y cuánto salen las torres
BASE, SILL, FOOT, HEAD, WALL, RAIL = 1.25, 2.8, 3.1, 5.1, 5.72, 6.48  # zócalo, repisa, pie y cabeza de las ventanas, muro y balaustrada
STRIPE, STRIPES = 0.4, 2.07  # las ocho franjas y dónde empieza la primera
POST, PILASTER, TOWER, CORNER = 7.25, 8.0, 9.0, 9.5
GATE, FRAME, OPEN, LINTEL = 2.25, 3.05, 6.8, 7.5  # medio portón, medio marco, el alto del vano y el de su muro
AISLE, SPRING, RISE = 3.15, 7.4, 1.2  # media nave, el arranque de la bóveda y su flecha
EAVE, SLOPE = 6.2, 0.26

# Cada mitad de fachada, desde el portón: torres (desde, hasta, alto) y paños (hombro, ventana, …). Lo de los lados largos, ±0,4 m.
SHORT = {'towers': [(5.5, 7.5, TOWER), (15.7, 17.7, PILASTER)], 'end': 29.6, 'pairs': [((8.0, 11.2), (11.8, 15.2))], 'panels': [((18.2, 20.55), (26.6, 29.1))]}
LONG = {'towers': [(5.4, 8.0, TOWER), (17.3, 21.2, PILASTER), (30.75, 33.0, PILASTER)], 'end': 41.45, 'pairs': [],
        'panels': [((8.5, 10.45), (14.85, 16.8)), ((21.7, 23.65), (28.3, 30.25)), ((33.5, 35.45), (39.05, 41.0))]}
SMALL = (3.15, 4.9)  # la ventana junto al portón
ROLLERS = ((21.05, 23.05), (23.35, 25.3), (26.05, 28.4))  # las cortinas metálicas de la esquina noroeste

LOOKS = {
    'crema': {'color': '#cdc5ac', 'pattern': 'stucco'},
    'claro': {'color': '#c5beab', 'pattern': 'stucco'},
    'moldura': {'color': '#bdb7a5', 'pattern': 'stucco'},
    'cafe': {'color': '#745c45', 'pattern': 'stucco'},
    'tierra': {'color': '#876a50', 'pattern': 'stucco'},
    'blanca': {'color': '#c8c5bd', 'pattern': 'stucco'},
    'relieve': {'color': '#cbc9c4', 'pattern': 'rubble', 'scale': [9, 8]},
    'zocalo': {'color': '#45413c', 'pattern': 'stucco'},
    'junta': {'color': '#a79d80'},
    'sombra': {'color': '#1b1b1a', 'ao': 0.6},
    'hierro': {'color': '#1c1e1d'},
    'remate': {'color': '#c9c6ba'},
    'cortina': {'color': '#8d908f', 'pattern': 'shutter'},
    'letra': {'color': '#d2d5d4', 'finish': 'metal'},
    'teja': {'color': '#b87d67', 'pattern': 'roofTiles'},
    'zinc': {'color': '#9a9c9a', 'pattern': 'corrugated'},
    'terraza': {'color': '#c9c5ba', 'pattern': 'stucco'},
    'madera': {'color': '#4b3d30', 'ao': 0.45},
    'nave': {'color': '#968c74', 'pattern': 'stucco', 'ao': 0.4},
    'columna': {'color': '#cbbf9d', 'ao': 0.55},
    'piso': {'color': '#8d8579', 'pattern': 'tiles', 'ao': 0.55},
    'mesa': {'color': '#b9bcb8', 'pattern': 'tiles', 'ao': 0.75},
    'jaba': {'color': '#7d6240', 'ao': 0.75},
    'verdura': {'color': '#5f7d38', 'ao': 0.8},
    'naranja': {'color': '#c97f36', 'ao': 0.8},
    'tomate': {'color': '#a8432f', 'ao': 0.8},
    'guineo': {'color': '#c9ab3f', 'ao': 0.8},
    'bordillo': {'color': '#8a867c', 'pattern': 'stucco'},
    'tierraHumeda': {'color': '#4b4a2c', 'pattern': 'soil'},
    'vino': {'color': '#6d2a2a'},
    'oro': {'color': '#c39a45'},
    'campo': {'color': '#d3d5d3'},
    'rojo': {'color': '#a93434'},
    'laurel': {'color': '#3d4a3f'},
    'amarillo': {'color': '#c9a02c'},
    'plata': {'color': '#9fa5aa'},
    'foco': {'color': '#f1efe6', 'glow': {'color': '#fff3dd', 'intensity': 2.0}},
}
FINISHES = {'metal': {'roughness': 0.4, 'metalness': 0.7}}
OPENINGS = {
    'ventana': {'depth': 0.4, 'fill': 'sombra'},
    'puesto': {'depth': 0.9, 'fill': 'sombra', 'reveal': 'nave'},
    'cortina': {'depth': 0.14, 'fill': 'cortina'},
}

box = lambda at, size, look, **k: {'is': 'box', 'at': at, 'size': size, 'look': look, 'open': True, **k}
bar = lambda path, look, **k: {'is': 'bar', 'path': path, 'look': look, **k}
rect = lambda x0, z0, x1, z1: [{'rect': [x0, z0, x1, z1], 'on': ['n', 'e', 's', 'o']}]
slab = lambda x0, z0, x1, z1, y, top, **k: {'is': 'slab', 'ring': [{'rect': [x0, z0, x1, z1]}], 'y': y, 'top': top, **k}
mass = lambda x0, z0, x1, z1, y0, y1, wall, **k: {'is': 'mass', 'ring': rect(x0, z0, x1, z1), 'y': [y0, y1], 'wall': wall, **k}
plate = lambda at, outline, thickness, look, **k: {'is': 'plate', 'at': at, 'outline': outline, 'thickness': thickness, 'face': look, 'edge': look, **k}
span = lambda u0, u1, y0, y1, z0, z1, look, **k: box([(u0 + u1) / 2, y0, (z0 + z1) / 2], [u1 - u0, y1 - y0, z1 - z0], look, **k)
BOLLARD = {'is': 'turned', 'at': [0, 0, 0], 'profile': [[0.085, -0.3], [0.085, 0.8], [0.095, 0.82], [0.095, 0.9], [0.06, 0.96], [0, 0.98]], 'sides': 10, 'look': 'amarillo'}
BANDS = [{'on': 's', 'look': 'blanca' if k % 2 == 0 else 'cafe', 'size': [0.4 + STRIPES + STRIPE * k + 0.012, STRIPE - 0.024, 0.03]} for k in range(8)]

# --- Una fachada, en su propio marco: u hacia la derecha visto de afuera, z hacia la calle y z = 0 en el muro ---


def crown(u0, u1, y, z0, z1, look='crema'):
    """El remate de una torre o de un poste: la moldura clara y la tapa apenas curva."""
    w, m, rise = u1 - u0, (u0 + u1) / 2, min(0.16, 0.1 + 0.02 * (u1 - u0))
    arc = [[round(m + w / 2 * t, 3), round(y + 0.2 + rise * (1 - t * t), 3)] for t in (1, 0.6, 0, -0.6, -1)]
    return [span(u0 - 0.05, u1 + 0.05, y, y + 0.09, z0, z1 + 0.05, 'moldura'), plate([0, 0, z1], [[u0, y + 0.09], [u1, y + 0.09], *arc], z1 - z0, look)]


def post(u0, u1, z=0.08):
    """Un hombro o un poste delgado: sube de la repisa a su remate, con su anillo y sus tres rayas."""
    m = (u0 + u1) / 2
    return [span(u0, u1, FOOT, POST - 0.3, -0.32, z, 'crema'), *crown(u0, u1, POST - 0.3, -0.32, z),
            {'is': 'wire', 'at': [m, POST - 0.52, z + 0.005], 'motif': 'anillo', 'r': 0.011, 'look': 'junta', 'near': True}]


def tower(u0, u1, top):
    """Una torre del muro: el fuste con sus ocho franjas, las juntas y el remate."""
    joints = max(2, round((top - 0.5 - 5.5) / 0.42))
    return [mass(u0, PROUD - 1.2, u1, PROUD, -0.4, top - 0.35, 'crema', bands=BANDS), *crown(u0, u1, top - 0.35, PROUD - 1.2, PROUD),
            span(u0 - 0.08, u1 + 0.08, -0.4, BASE, PROUD - 0.6, PROUD + 0.12, 'zocalo'),
            box([(u0 + u1) / 2, 5.68, PROUD], [u1 - u0, 0.014, 0.012], 'junta', near=True, repeat={'count': joints, 'step': [0, 0.42, 0]}),
            box([(u0 + u1) / 2, top - 0.62, PROUD + 0.08], [0.5, 0.09, 0.16], 'hierro', near=True)]


def balustrade(u0, u1):
    """Un tramo de balaustrada, calada como la de la foto: entre parantes, una cruz colgada del pasamanos y la siguiente parada en el pie."""
    n = max(1, round((u1 - u0) / 0.57))
    step, low, high = (u1 - u0) / n, WALL + 0.08, RAIL - 0.09
    w, tall = step / 2 - 0.085, high - low
    big = [(-w, 0), (w, 0), (w, 0.07), (w - 0.05, 0.07), (w - 0.05, 0.21), (w, 0.21), (w, 0.38), (-w, 0.38), (-w, 0.21), (0.05 - w, 0.21), (0.05 - w, 0.07), (-w, 0.07)]
    small = lambda a, b: [(a, 0.49), (b, 0.49), (b, tall - 0.01), (a, tall - 0.01)]
    holes = [[[round(u0 + step * (i + 0.5) + x, 3), round(low + y if i % 2 == 0 else high - y, 3)] for x, y in hole] for i in range(n) for hole in (big, small(-w, -0.05), small(0.05, w))]
    rim = [[u0, WALL], [u1, WALL], [u1, RAIL - 0.05], [u0, RAIL - 0.05]]
    return [plate([0, 0, -0.05], rim, 0, 'claro', holes=holes), plate([0, 0, -0.053], rim, 0.12, 'claro', holes=holes, near=True),  # de lejos basta la cara
            span(u0, u1, RAIL - 0.09, RAIL, -0.22, 0.02, 'moldura'), span(u0, u1, WALL - 0.02, WALL + 0.08, -0.22, 0.02, 'moldura')]


def grille(u0, u1):
    """La reja de una ventana: barrotes, tres platinas y las dos hileras de remates claros; adentro, un par de lámparas."""
    w, z = u1 - u0, -SUNK - 0.05
    n = max(2, round(w / 0.135))
    s = w / n
    out = [{'is': 'rail', 'path': [[u0, FOOT, z], [u1, FOOT, z]], 'height': HEAD - FOOT, 'post': {'every': round(s, 4), 'size': [0.02, 0.02], 'look': 'hierro'}, 'lines': {'at': [0.05, 0.32, 1.72], 'r': 0.014, 'look': 'hierro'}, 'near': True, 'open': True}]
    for y, first in ((HEAD - 0.62, 1), (HEAD - 0.98, 2)):
        count = (n - first) // 2 + 1 if first + 2 * ((n - first) // 2) < n else (n - first) // 2
        out.append(bar([[round(u0 + s * first, 3), y, z], [round(u0 + s * first, 3), y + 0.15, z]], 'remate', r=0.019, near=True, repeat={'count': count, 'step': [round(2 * s, 4), 0, 0]}))
    out += [box([round(u0 + w * t, 3), FOOT + y, -SUNK - 0.36], [0.26, 0.035, 0.03], 'foco') for t, y in ((0.28, 1.25), (0.7, 0.9))]
    return out


def panels(a, b):
    """Entre dos ventanas: los postes, y en medio los dos relieves de esquinas mordidas en sus recuadros."""
    parts = post(a + 0.06, a + 0.5) + post(b - 0.5, b - 0.06)
    u0, u1, m = a + 0.5, b - 0.5, (a + b) / 2
    parts.append(span(m - 0.15, m + 0.15, FOOT, HEAD, -SUNK, 0, 'crema'))
    for c in ((u0 + m - 0.15) / 2, (u1 + m + 0.15) / 2):
        w, h, k = (m - 0.15 - u0) / 2 - 0.13, (HEAD - FOOT) / 2 - 0.1, 0.14
        y = (HEAD + FOOT) / 2
        shape = lambda e: [[round(c + x, 3), round(y + v, 3)] for x, v in ((-w - e + k, -h - e), (w + e - k, -h - e), (w + e - k, -h - e + k), (w + e, -h - e + k), (w + e, h + e - k), (w + e - k, h + e - k), (w + e - k, h + e), (-w - e + k, h + e), (-w - e + k, h + e - k), (-w - e, h + e - k), (-w - e, -h - e + k), (-w - e + k, -h - e + k))]
        parts += [plate([0, 0, -SUNK + 0.03], shape(0.035), 0.03, 'claro'), plate([0, 0, -SUNK + 0.06], shape(0), 0.03, 'relieve')]
    return parts


def half(spec, rollers=False):
    """La mitad de una fachada, del marco del portón a la torre de la esquina."""
    end, parts = spec['end'], []
    edges = [FRAME] + [u for a, b, _ in spec['towers'] for u in (a, b)] + [end]
    for i in range(0, len(edges), 2):  # los paños entre torres
        a, b = edges[i], edges[i + 1]
        cut = ROLLERS[0][0] - 0.06 if rollers and i == len(edges) - 2 else b
        parts += [span(a, b, SILL, FOOT, -SUNK, 0.08, 'crema'), span(a, b, HEAD, WALL, -SUNK, 0, 'crema'), span(a, b, WALL - 0.13, WALL, 0, 0.1, 'moldura'),
                  span(a, cut, BASE, SILL, -SUNK, 0, 'crema' if i == 0 else 'tierra'), span(a, cut, -0.4, BASE, -SUNK, 0.13, 'zocalo')]
        if cut < b:  # entre las cortinas metálicas quedan los machones
            for u0, u1 in ((ROLLERS[0][1] + 0.02, ROLLERS[1][0] - 0.02), (ROLLERS[1][1] + 0.02, ROLLERS[2][0] - 0.02), (ROLLERS[2][1] + 0.02, b)):
                parts += [span(u0, u1, BASE, SILL, -SUNK, 0, 'tierra'), span(u0, u1, -0.4, BASE, -SUNK, 0.05, 'zocalo')]
    for a, b, top in spec['towers']:
        parts += tower(a, b, top) + post(a - 0.45, a, 0.2) + post(b, b + 0.45, 0.2)
    parts += post(end - 0.45, end, 0.2)
    parts += grille(*SMALL) + balustrade(FRAME, spec['towers'][0][0] - 0.45)
    for (a0, a1), (b0, b1) in spec['pairs']:
        m = (a1 + b0) / 2
        parts += grille(a0, a1) + grille(b0, b1) + post(m - 0.22, m + 0.22) + balustrade(a0 - 0.05, m - 0.22) + balustrade(m + 0.22, b1 + 0.05)
    for k, ((a0, a1), (b0, b1)) in enumerate(spec['panels']):
        parts += grille(a0, a1) + grille(b0, b1)
        parts += panels(a1, b0) if not rollers else post(a1 + 0.06, a1 + 0.5) + post(b0 - 0.5, b0 - 0.06) + [span(a1 + 0.5, b0 - 0.5, FOOT, HEAD, -SUNK, -0.03, 'crema')]
        parts += balustrade(a0 - 0.05, a1 + 0.06) + balustrade(a1 + 0.5, b0 - 0.5) + balustrade(b0 - 0.06, b1 + 0.05)
    # La jardinera: bordillo, tierra y su reja baja de arcos.
    a, b = spec['towers'][0][1 if spec is LONG else 0] + 0.15, (ROLLERS[0][0] - 0.4 if rollers else end - 0.2)
    parts += [slab(a, 0, b, 1.75, [-0.4, 0.2], 'tierraHumeda', side='bordillo'), span(a, b, -0.4, 0.26, 1.61, 1.79, 'bordillo')]
    n = round((b - a - 0.2) / 2.4)
    fence = {'is': 'rail', 'path': [[a + 0.1, 0.26, 0.6], [a + 0.1, 0.26, 1.7], [b - 0.1, 0.26, 1.7], [b - 0.1, 0.26, 0.6]], 'height': 0.5, 'post': {'every': round((b - a - 0.2) / n, 4), 'size': [0.07, 0.07], 'look': 'hierro'}, 'lines': {'at': [0.08, 0.36], 'r': 0.012, 'look': 'hierro'}}
    m = round((b - a - 0.2) / 0.44)
    parts += [fence, {'is': 'wire', 'at': [round(a + 0.1 + (b - a - 0.2) / m / 2, 3), 0.26, 1.7], 'motif': 'arco', 'r': 0.009, 'look': 'hierro', 'near': True, 'repeat': {'count': m, 'step': [round((b - a - 0.2) / m, 4), 0, 0]}}]
    return parts


def gate(text):
    """El portón: el marco de muro con su cornisa y su copete, el nombre de la calle, la celosía fija, las dos hojas abiertas y los faroles."""
    parts = []
    for s in (-1, 1):
        a, b = sorted((s * GATE, s * FRAME))
        c, d = sorted((s * GATE, s * (AISLE + 0.12)))
        parts += [span(a, b, -0.4, OPEN, -0.1, 0.45, 'crema', open=False), span(c, d, -0.4, SPRING, -0.65, -0.1, 'crema', open=False),
                  span(a - (0.06 if s < 0 else 0), b + (0.06 if s > 0 else 0), -0.4, BASE, 0.0, 0.52, 'zocalo'), span(*sorted((s * GATE, s * (GATE + 0.16))), 0, OPEN, 0.45, 0.5, 'claro')]
        # La hoja abierta hacia la vereda, con su plancha al pie.
        hinge, tip = [s * (GATE + 0.02), 0.08, 0.5], [s * (GATE + 0.32), 0.08, 2.62]
        leaf = {'is': 'rail', 'path': [hinge, tip], 'height': 4.2, 'post': {'every': 2.2, 'size': [0.07, 0.07], 'look': 'hierro'}, 'lines': {'at': [0.04, 0.9, 1.05, 2.5, 2.65, 4.05], 'r': 0.02, 'look': 'hierro'}, 'cap': {'r': 0.028, 'look': 'hierro'}}
        parts += [leaf, {**leaf, 'height': 4.45, 'post': {'every': 0.135, 'size': [0.02, 0.02], 'look': 'hierro'}, 'lines': {'at': [], 'r': 0.01, 'look': 'hierro'}, 'near': True, 'open': True}]
        parts[-1].pop('cap')
        parts.append(bar([[hinge[0], 0.52, hinge[2]], [tip[0], 0.52, tip[2]]], 'hierro', flat=[0.03, 0.78]))
        # El farol en su ménsula.
        u = s * (GATE + 0.42)
        parts += [bar([[u, 5.55, 0.45], [u, 5.75, 0.75], [u, 5.62, 1.0]], 'hierro', r=0.022, near=True), bar([[u, 5.05, 0.45], [u, 5.55, 0.8]], 'hierro', r=0.016, near=True),
                  {'is': 'turned', 'at': [u, 5.05, 1.0], 'profile': [[0.09, 0], [0.17, 0.36], [0.2, 0.38], [0.06, 0.52], [0, 0.58]], 'sides': 6, 'flat': True, 'look': 'hierro'},
                  {'is': 'turned', 'at': [u, 5.09, 1.0], 'profile': [[0.105, 0], [0.175, 0.29]], 'sides': 6, 'flat': True, 'look': 'foco'}]
    parts += [span(-FRAME, FRAME, OPEN, LINTEL, -0.65, 0.45, 'crema'), span(-GATE - 0.16, GATE + 0.16, OPEN, OPEN + 0.14, 0.45, 0.5, 'claro'), span(-FRAME - 0.14, FRAME + 0.14, LINTEL, LINTEL + 0.17, -0.65, 0.6, 'moldura')]
    y = LINTEL + 0.17
    right = [[FRAME, y], [FRAME, y + 0.14], [1.3, y + 0.24], [1.04, y + 0.34], [0.86, y + 0.52], [0.8, y + 0.74], [0.9, y + 0.76], [0.9, y + 0.88], [0.6, y + 0.97], [0.3, y + 1.01]]
    parts.append(plate([0, 0, 0.35], right + [[-u, v] for u, v in reversed(right)], 0.45, 'crema', holes=[[{'arc': [0, y + 0.5, 0.31, 0, 345]}]]))
    if text:
        parts.append({'is': 'letters', 'text': text, 'font': 'bold', 'height': 0.34, 'depth': 0.05, 'at': [0, 7.02, 0.46], 'flush': True, 'spacing': 0.2, 'face': 'letra', 'side': 'letra'})
    # La celosía de arriba: el marco, su partición y los barrotes.
    parts += [span(-GATE, GATE, 5.0, 5.07, -0.03, 0.03, 'hierro'), span(-0.03, 0.03, 5.07, OPEN, -0.03, 0.03, 'hierro'), span(-GATE, GATE, 5.72, 5.76, -0.02, 0.02, 'hierro')]
    parts.append({'is': 'rail', 'path': [[-GATE, 5.05, 0], [GATE, 5.05, 0]], 'height': OPEN - 5.05, 'post': {'every': 0.136, 'size': [0.022, 0.022], 'look': 'hierro'}, 'lines': {'at': [0.25, 1.5], 'r': 0.014, 'look': 'hierro'}, 'open': True})
    # Los bolardos que cierran el paso a los carros (los hay iguales en la vereda del norte; aquí, supuestos).
    parts += [{**BOLLARD, 'at': [u, 0, 0.95]} for u in (-1.12, 0, 1.12)]
    return parts


def shield():
    """El escudo de la ciudad en las torres: la cadena, el campo claro con la torre, el león y la bandera, en bulto simple."""
    def shape(w, h):
        return [[w / 2, h / 2], [-w / 2, h / 2], {'arc': [0, round(-h / 2 + w / 2, 3), w / 2, 180, 360]}]
    parts = [plate([0, 0, 0.06], shape(1.32, 1.56), 0.06, 'vino'), plate([0, 0, 0.1], shape(1.24, 1.48), 0.04, 'oro', holes=[shape(0.98, 1.22)]), plate([0, 0, 0.085], shape(0.98, 1.22), 0.02, 'campo')]
    # Los eslabones: cuadritos vino sobre el dorado.
    spots = [[t, 0.675] for t in (-0.45, -0.27, -0.09, 0.09, 0.27, 0.45)] + [[s * 0.555, y] for s in (-1, 1) for y in (0.5, 0.32, 0.14, -0.04)]
    spots += [[0.555 * math.cos(math.radians(a)), -0.12 + 0.555 * math.sin(math.radians(a))] for a in range(195, 346, 19)]
    parts += [box([round(u, 3), round(v - 0.035, 3), 0.1], [0.07, 0.07, 0.03], 'vino', near=True) for u, v in spots]
    parts += [plate([0, 0, 0.13], [[-0.36, -0.38], [-0.06, -0.38], [-0.09, 0.02], [-0.05, 0.05], [-0.05, 0.14], [-0.12, 0.14], [-0.12, 0.1], [-0.18, 0.1], [-0.18, 0.14], [-0.24, 0.14], [-0.24, 0.1], [-0.3, 0.1], [-0.3, 0.14], [-0.37, 0.14], [-0.37, 0.05], [-0.33, 0.02]], 0.05, 'oro')]
    parts += [plate([0, 0, 0.13], [[0.04, -0.4], [0.14, -0.4], [0.16, -0.22], [0.24, -0.24], [0.28, -0.4], [0.4, -0.4], [0.38, -0.12], [0.34, 0.04], [0.42, 0.16], [0.36, 0.34], [0.22, 0.4], [0.1, 0.33], [0.1, 0.22], [0.16, 0.16], [0.04, 0.1], [0.02, 0.02], [0.13, 0.02], [0.12, -0.12]], 0.05, 'oro')]
    parts += [bar([[-0.01, -0.36, 0.12], [-0.01, 0.52, 0.12]], 'vino', r=0.014), plate([0, 0, 0.125], [[-0.02, 0.2], [-0.02, 0.48], [-0.36, 0.38], [-0.36, 0.2]], 0.02, 'rojo')]
    return parts


def corner():
    """La torre de esquina, ochavada, con el escudo redondo y sus laureles (en el marco del edificio, para la esquina sureste)."""
    x0, z0, x1, z1, c = SHORT['end'], LONG['end'], W + PROUD, L + PROUD, 1.25
    ring = lambda e=0.0: [[x0, z0], [x1 + e, z0, 'o'], [x1 + e, round(z1 - c + e * 0.414, 3), 'o'], [round(x1 - c + e * 0.414, 3), z1 + e, 'o'], [x0, z1 + e]]
    top = CORNER - 0.35
    bands = [{**b, 'on': 'o'} for b in BANDS]
    parts = [{'is': 'mass', 'ring': ring(), 'y': [-0.4, top], 'wall': 'crema', 'bands': bands}, {'is': 'mass', 'ring': ring(0.12), 'y': [-0.4, BASE], 'wall': 'zocalo', 'top': 'zocalo', 'open': True},
             {'is': 'mass', 'ring': ring(0.05), 'y': [top, top + 0.09], 'wall': 'moldura', 'bottom': 'moldura', 'open': True}, {'is': 'mass', 'ring': ring(-0.02), 'y': [top + 0.09, top + 0.24], 'wall': 'crema', 'top': 'crema', 'open': True},
             {'is': 'mass', 'ring': ring(-0.35), 'y': [top + 0.24, top + 0.35], 'wall': 'crema', 'top': 'crema', 'batter': 0.2, 'open': True}]
    disc = lambda r, n=360: [{'arc': [0, 0, r, 0, n - 12]}]
    wreath = [{'arc': [0, 0, 0.84, -235, 55]}, {'arc': [0, 0, 0.62, 55, -235]}]
    parts.append({'is': 'group', 'at': [x1 - c / 2, 7.75, z1 - c / 2], 'turn': -45, 'parts': [
        plate([0, 0, 0.07], wreath, 0.07, 'laurel'), plate([0, 0, 0.12], disc(0.6), 0.12, 'campo'), plate([0, 0, 0.14], disc(0.5), 0.03, 'plata'), plate([0, 0, 0.16], [[-0.3, -0.2], [0.3, -0.2], [0, 0.26]], 0.02, 'campo')]})
    return parts


# --- El edificio ---


def quarter(sx, sz):
    """Un cuarto de la cuadra: los muros con sus ventanas hacia las dos calles, los puestos hacia las naves y el techo de teja."""
    x0, x1 = sorted((sx * AISLE, sx * (W - SUNK)))
    z0, z1 = sorted((sz * AISLE, sz * (L - SUNK)))
    cut = 0.9  # la punta va recortada, por dentro de la torre ochavada; si queda a la izquierda, los huecos se cuentan desde el corte
    north, east = sz < 0, sx > 0
    street = {'n' if north else 's': (SHORT, lambda u: (x1 - sx * u if north else sx * u - x0) - (cut if north == east else 0)), 'e' if east else 'o': (LONG, lambda u: (z1 - sz * u if east else sz * u - z0) - (cut if north != east else 0))}
    facades = []
    for face, (spec, left) in street.items():
        windows = [SMALL] + [w for pair in spec['pairs'] + spec['panels'] for w in pair]
        rows = [{'style': 'ventana', 'y': FOOT + 0.4, 'h': HEAD - FOOT, 'w': round(b - a, 3), 'at': [round(left((a + b) / 2), 3)]} for a, b in windows]
        if face == 'n' and sx < 0:
            rows += [{'style': 'cortina', 'y': 0.42, 'h': SILL - 0.05, 'w': round(b - a, 3), 'at': [round(left((a + b) / 2), 3)]} for a, b in ROLLERS]
        facades.append({'on': face, 'rows': rows})
    # El muro de la calle, en escuadra y de 1,2 m; adentro, el macizo de los puestos, que va en sombra.
    X, Z, D = W - SUNK, L - SUNK, 1.2
    faces = list(street)
    wall = [[sx * u, sz * v, *tag] for u, v, *tag in ((AISLE, Z, faces[0]), (X - cut, Z), (X, Z - cut, faces[1]), (X, AISLE), (X - D, AISLE), (X - D, Z - D), (AISLE, Z - D))]
    parts = [{'is': 'mass', 'ring': wall, 'y': [-0.4, WALL], 'wall': 'crema', 'top': 'terraza', 'facades': facades[:]}]
    facades.clear()
    x0, x1 = sorted((sx * AISLE, sx * (X - D)))
    z0, z1 = sorted((sz * AISLE, sz * (Z - D)))
    bays = {'s' if sz < 0 else 'n': (6, x1 - x0), 'o' if sx > 0 else 'e': (8, z1 - z0)}
    for face, (count, long) in bays.items():
        # Se cuentan desde la izquierda visto de afuera; el primero, a 4,6 m del cruce.
        near = [round(1.45 + 3.0 / 2 + 4.35 * k, 3) for k in range(count)]
        cross_left = {'s': sx > 0, 'n': sx < 0, 'o': sz > 0, 'e': sz < 0}[face]
        facades.append({'on': face, 'rows': [{'style': 'puesto', 'y': 0.5, 'h': 2.75, 'w': 3.0, 'at': near if cross_left else [round(long - c, 3) for c in near]}]})
    parts.append(mass(x0, z0, x1, z1, -0.4, WALL, 'nave', top='terraza', facades=facades))
    # El techo: cuatro aguas, y encima el segundo, que deja una rendija oscura. Los retiros de cada lado, de la aérea.
    far_x, far_z = sx * 31.0, sz * {(1, -1): 41.5, (-1, -1): 38.6, (1, 1): 41.2, (-1, 1): 42.2}[sx, sz]
    a, c = sorted((sx * (AISLE + 0.1), far_x))
    b, d = sorted((sz * (AISLE + 0.1), far_z))
    run = (c - a) / 2
    roof = lambda box4, y, rise, hip: {'is': 'roof', 'rect': [round(v, 3) for v in box4], 'y': round(y, 3), 'rise': round(rise, 3), 'thickness': 0.14, 'along': 'z', 'kind': 'gable', 'hip': [round(hip, 3)] * 2, 'top': 'teja', 'side': 'zinc', 'bottom': 'madera'}
    mx, mz = (a + c) / 2, (b + d) / 2
    hx, hz = 6.5, (d - b) / 2 - run + 6.5
    y = EAVE + SLOPE * (run - hx)
    parts += [roof((a, b, c, d), EAVE, SLOPE * run, run), mass(mx - hx + 0.5, mz - hz + 0.5, mx + hx - 0.5, mz + hz - 0.5, y - 0.2, y + 0.45, 'sombra', open=True), roof((mx - hx, mz - hz, mx + hx, mz + hz), y + 0.5, SLOPE * hx, hx)]
    return parts


def naves():
    """Las dos naves en cruz: piso, muros altos, bóvedas de teja, la linterna del medio, las columnas, las lámparas y los mesones."""
    g = 0.35
    parts = [slab(-AISLE, -L - g, AISLE, L + g, [-0.4, 0.08], 'piso', side='bordillo'), slab(-W - g, -AISLE, -AISLE, AISLE, [-0.4, 0.08], 'piso', side='bordillo'), slab(AISLE, -AISLE, W + g, AISLE, [-0.4, 0.08], 'piso', side='bordillo')]
    C, vault = 4.0, {'is': 'roof', 'y': SPRING, 'rise': RISE, 'thickness': 0.12, 'kind': 'vault', 'segments': 10, 'top': 'teja', 'side': 'zinc', 'bottom': 'madera'}
    e = AISLE + 0.12
    for s in (-1, 1):
        z0, z1 = sorted((s * C, s * (L - 0.1)))
        x0, x1 = sorted((s * C, s * (W - 0.1)))
        parts += [{**vault, 'rect': [-e, z0, e, z1], 'along': 'z'}, {**vault, 'rect': [x0, -e, x1, e], 'along': 'x'}]
        for t in (-1, 1):
            side = sorted((t * AISLE, t * (AISLE + 0.12)))
            parts += [span(*side, WALL - 0.02, SPRING, *sorted((s * AISLE, s * (L - 0.1))), 'nave'), span(*sorted((s * AISLE, s * (W - 0.1))), WALL - 0.02, SPRING, *side, 'nave')]
        # El tímpano de cada bóveda, detrás del copete.
        cap = [[-e, SPRING - 0.02], [e, SPRING - 0.02]] + [[round(e * math.cos(math.radians(a)), 3), round(SPRING + (RISE - 0.05) * math.sin(math.radians(a)), 3)] for a in range(0, 181, 20)]
        parts += [plate([0, 0, s * (L - 0.25)], cap, 0.1, 'nave', turn=0 if s > 0 else 180), plate([s * (W - 0.25), 0, 0], cap, 0.1, 'nave', turn=-90 if s > 0 else 90)]
    # La linterna del cruce: tres cuerpos escalonados.
    parts.append(slab(-C, -C, C, C, [8.3, 8.45], 'zinc', bottom='madera', open=True))
    for s in (-1, 1):
        parts += [span(-C, C, SPRING - 0.1, 8.4, *sorted((s * C, s * (C - 0.12))), 'nave'), span(*sorted((s * C, s * (C - 0.12))), SPRING - 0.1, 8.4, -C, C, 'nave')]
    hip = lambda r, y, rise: {'is': 'roof', 'rect': [-r, -r, r, r], 'y': y, 'rise': rise, 'thickness': 0.12, 'along': 'z', 'kind': 'gable', 'hip': [r - 0.02, r - 0.02], 'top': 'teja', 'side': 'zinc', 'bottom': 'madera'}
    parts += [hip(4.2, 8.45, 1.1), mass(-2.9, -2.9, 2.9, 2.9, 8.6, 9.5, 'sombra', open=True), hip(3.15, 9.5, 0.82), mass(-1.7, -1.7, 1.7, 1.7, 9.6, 10.4, 'sombra', open=True), hip(1.95, 10.4, 0.6)]
    # Columnas a los lados de las naves, y las lámparas en fila.
    column = {'is': 'turned', 'profile': [[0.26, 0], [0.26, 0.3], [0.21, 0.36], [0.21, 5.3], [0.3, 5.6], [0.3, 5.8]], 'sides': 12, 'look': 'columna', 'solid': True}
    for t in (-1, 1):
        for s in (-1, 1):
            parts += [{**column, 'at': [t * 2.75, 0.08, s * 3.925], 'repeat': {'count': 9, 'step': [0, 0, s * 4.35]}}, {**column, 'at': [s * 8.275, 0.08, t * 2.75], 'repeat': {'count': 6, 'step': [s * 4.35, 0, 0]}}]
    parts += [box([0, 6.5, -39.0], [0.12, 0.06, 1.4], 'foco', repeat={'count': 14, 'step': [0, 0, 6]}), box([-28.0, 6.5, 0], [1.4, 0.06, 0.12], 'foco', repeat={'count': 4, 'step': [6, 0, 0]}), box([10.0, 6.5, 0], [1.4, 0.06, 0.12], 'foco', repeat={'count': 4, 'step': [6, 0, 0]})]
    # Los mesones: uno en cada puesto, con sus jabas.
    for s in (-1, 1):
        for turn, x, z, count, step in ((90 * s, -s * (AISLE + 0.42), 0, 8, 'z'), (0 if s < 0 else 180, 0, s * (AISLE + 0.42), 6, 'x')):
            for t in (-1, 1):
                first = 4.6 + 1.5
                at = [x, 0.08, t * first] if step == 'z' else [t * first, 0.08, z]
                parts.append({'is': 'use', 'module': 'meson', 'at': at, 'turn': -turn if step == 'z' else turn, 'repeat': {'count': count, 'step': [0, 0, t * 4.35] if step == 'z' else [t * 4.35, 0, 0]}})
    return parts


STALL = [box([0, 0, 0], [2.6, 0.86, 0.7], 'mesa')] + [box([0, 0.86, 0.02], [2.5, 0.12, 0.56], 'jaba', near=True)] + [
    box([-1.05 + 0.42 * k, 0.95, 0.02], [0.32, 0.09, 0.5], look, near=True) for k, look in enumerate(('verdura', 'naranja', 'tomate', 'verdura', 'guineo', 'naranja'))]

t = math.radians(TURN)
world = lambda x, z: [AT[0] + x * math.cos(t) - z * math.sin(t), AT[1] + x * math.sin(t) + z * math.cos(t)]
ring = lambda x0, z0, x1, z1: [world(x, z) for x, z in ((x0, z0), (x1, z0), (x1, z1), (x0, z1))]
rnd, plants = random.Random('mercado central'), {}


# El tamaño de fábrica de los árboles, ancho y alto en dm: a ellos se les pide en décimas de eso; a las matas, en dm.
TREES = {'manila': (32, 75)}


def put(kind, x, z, wide=10, high=10, y=0.2):
    if kind in TREES:
        wide, high = (round(a * b / 10) for a, b in zip((wide, high), TREES[kind]))
    plants.setdefault(kind, []).append([*(round(v, 2) for v in world(x, z)), rnd.randrange(360), wide, high, round(y * 100)])  # la altura va sobre el suelo del juego


# Las fachadas: dónde va cada una, hacia dónde mira, su portón y sus dos mitades (la de la derecha visto de afuera va sin reflejar).
SIDES = {'n': ([0, 0, -L], 180, 'C. BALLEN', 'corta', 'cortaCortinas'), 's': ([0, 0, L], 0, 'X DE AGOSTO', 'corta', 'corta'), 'e': ([W, 0, 0], -90, 'L. DE GARAICOA', 'larga', 'larga'), 'o': ([-W, 0, 0], 90, '', 'larga', 'larga')}
place = {'n': lambda u, v: (-u, -L - v), 's': lambda u, v: (u, L + v), 'e': lambda u, v: (W + v, -u), 'o': lambda u, v: (-W - v, u)}
parts, lamps, solids = [], [], []  # `mirror` voltea z: con media vuelta encima, voltea x
for key, (at, turn, text, left, right) in SIDES.items():
    spec = SHORT if left == 'corta' else LONG
    a, b, _ = spec['towers'][0]
    shields = [{'is': 'use', 'module': 'escudo', 'at': [s * (a + b) / 2, 7.55, PROUD]} for s in (-1, 1)]
    parts.append({'is': 'group', 'at': at, 'turn': turn, 'parts': [*gate(text), *shields, {'is': 'use', 'module': right, 'at': [0, 0, 0]}, {'is': 'use', 'module': left, 'at': [0, 0, 0], 'turn': 180, 'mirror': True}]})
    for u in (-1.12, 0, 1.12):  # un poco más gordos que el fierro: si no, un carro rápido se los salta entre dos cuadros
        x, z = place[key](u, 0.95)
        solids.append({'box': [x, z, 0.16, 0.16, 0], 'y': [-0.2, 0.98]})
    for s in (-1, 1):
        x, z = world(*place[key](s * (GATE + 0.42), 1.0))
        lamps.append({'x': x, 'z': z, 'lift': 0, 'h': 5.5, 'out': 0, 'power': 0.4, 'led': False})
        # El seto de la jardinera y, delante de cada paño, las palmas de Manila en grupos de tres.
        end = ROLLERS[0][0] - 0.8 if key == 'n' and s > 0 else spec['end'] - 0.7
        u = (b if spec is LONG else a) + 0.7
        while u < end:
            put('seto' if rnd.random() < 0.8 else 'duranta', *place[key](s * u, 0.95 + rnd.uniform(-0.12, 0.12)), rnd.randrange(9, 12), rnd.randrange(8, 12))
            u += rnd.uniform(0.75, 0.95)
        for c in (9.4, 14.9, 19.0, 27.6) if spec is SHORT else (10.0, 15.6, 22.4, 28.6, 34.4, 39.6):
            if c > end or (key == 'n' and s > 0):  # a la derecha del portón norte, solo el seto
                continue
            for k in range(3):
                put('manila', *place[key](s * (c + 0.42 * (k - 1) + rnd.uniform(-0.1, 0.1)), 0.9 + 0.3 * (k % 2) + rnd.uniform(-0.1, 0.1)), rnd.randrange(9, 12), rnd.randrange(9, 13))
for sx in (-1, 1):
    for sz in (-1, 1):
        parts += quarter(sx, sz)
        parts.append({'is': 'use', 'module': 'esquina', 'at': [0, 0, 0], 'turn': 180 if sx < 0 else 0, **({'mirror': True} if sx != sz else {})})
parts += naves()
file = {
    'name': 'Mercado Central de Guayaquil',
    'generated': 'config/sites/mercado-central/build.py',
    'sources': [
        'Fachada norte: panorámicas de kaart_2 en Mapillary, 185636261027706, 650058503567055, 584878796747202 y 654751569812710 (2023-04-12), CC BY-SA 4.0. Ajuste conjunto; alturas ±0,3 m',
        'Fachada sur y esquinas: kaart_2 en Mapillary, 1691362037983939, 1929942304046978, 1596660244135776 y 160360683354556 (2023-04-12), CC BY-SA 4.0. La primera letra del portón se lee a medias: X, el 10 en romanos',
        'Fachada este: kaartcam en Mapillary, 626221211664395 y 148026380668355 (2016-06-12), CC BY-SA 4.0; los colores son los de 2023',
        'Ritmo de los lados largos, retiros y techos: aérea de Esri World Imagery, solo para medir (±0,5 m)',
        'Supuesto: el lado oeste repite el este, con un portón donde llega la bóveda y sin nombre; las naves por dentro son sencillas, por lo que se ve desde los portones; los puestos y sus jabas, estimados; los bolardos de los portones, supuestos',
    ],
    'origin': list(AT),
    # La cuadra y su vereda, sin los arbolitos sueltos de las calles (en las fotos no los hay); quedan fuera las franjas donde los datos traen postes de luz.
    'clear': [ring(-W - 0.6, -L - 0.6, W + 0.6, L + 0.6), ring(-W, -L - 6.5, 27.4, -L), ring(-W, L, -21.5, L + 6.5), ring(-17.5, L, W, L + 6.5),
              ring(W, -L, W + 6.5, -0.2), ring(W, 3.8, W + 6.5, 36.1), ring(-W - 6.5, -9, -W, 23.4), ring(-W - 6.5, 27.4, -W, L), ring(-W - 6.5, -L, -W, -13)],
    'near': 150,
    'wall': 0.3,
    'finishes': FINISHES,
    'looks': LOOKS,
    'openings': OPENINGS,
    'motifs': {'anillo': [[[0, 0.08], [0.08, 0], [0, -0.08], [-0.08, 0], [0, 0.08]], [[-0.05, -0.1], [-0.05, -0.5]], [[0, -0.1], [0, -0.62]], [[0.05, -0.1], [0.05, -0.5]]], 'arco': [[[-0.22, 0], [-0.22, 0.33], [-0.08, 0.48], [0.08, 0.48], [0.22, 0.33]]]},
    'modules': {'corta': half(SHORT), 'cortaCortinas': half(SHORT, True), 'larga': half(LONG), 'esquina': corner(), 'escudo': shield(), 'meson': STALL},
    'buildings': [{'id': 'mercado', 'base': FLOOR, 'at': list(AT), 'turn': TURN, 'parts': parts, 'solids': solids}],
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
PLANTS.write_text('{"note": "Lo escribe config/sites/mercado-central/build.py. De las fotos: el seto y los grupos de palmas; estimado: el sitio exacto de cada una.", "plants": {\n' + ',\n'.join(f'  "{k}": {json.dumps(v)}' for k, v in sorted(plants.items())) + '\n}}\n')
json.loads(PLANTS.read_text())
print(OUT.name, len(parts) + sum(map(len, file['modules'].values())), 'piezas', OUT.stat().st_size // 1024, 'kB;', sum(map(len, plants.values())), 'matas')
