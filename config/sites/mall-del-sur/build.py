#!/usr/bin/env python3
"""El Mall del Sur por la Av. 25 de Julio: la pared curva de ladrillo con sus franjas rosadas, el cine, las dos entradas y el cilindro de la esquina (tipo `pavilion`).

  python3 config/sites/mall-del-sur/build.py      (sin dependencias; escribe config/sites/mall-del-sur.json y config/grounds/plants/mall-del-sur.json)

Medidas: cinco fotos de kaart_2 ajustadas a la vez (error de 1 a 2 px sobre 2048) y la aérea de Esri World Imagery para los techos y el cilindro.
Marco: x hacia el norte por la avenida, z hacia la calzada; z = 0 es la pared de ladrillo e y = 0 el suelo plano de la zona `mallDelSur` (config/region.json).
"""
import json
import math
import pathlib
import random

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT, PLANTS = ROOT / 'config/sites/mall-del-sur.json', ROOT / 'config/grounds/plants/mall-del-sur.json'
AT, TURN, FLOOR = (-2844.74, 5987.64), -98.3, 5.2
SHOP, WALL = 5.1, 17.3  # el alto de los locales y el del muro gris
NORTH, SOUTH = 75.3, -80.0  # hasta dónde llega el ladrillo
RIM = [(-80.0, 5.1), (-79.3, 7.5), (-75.6, 9.0), (-71.3, 10.4), (-63.2, 12.8), (-59.0, 13.6), (-51.9, 15.0), (-43.2, 16.6), (-36.8, 17.6), (-27.2, 18.8), (-20.9, 19.4), (-10.9, 19.9), (-3.5, 20.05),
       (3.5, 20.0), (13.6, 19.4), (19.7, 18.8), (24.0, 18.2), (29.3, 17.3), (35.2, 16.6), (43.1, 15.2), (53.6, 13.0), (61.0, 11.4), (67.3, 9.7), (72.5, 7.6), (75.3, 5.1)]
SEAMS = [(-67.0, -66.0), (-60.0, -59.6), (-50.9, -52.1), (-29.0, -27.2), (-19.1, -20.9), (-12.9, -10.9), (5.1, 3.5), (11.6, 13.6), (21.4, 19.7), (52.1, 51.8), (57.6, 59.4), (67.7, 67.3)]  # las juntas inclinadas: pie y punta
STRIPES = [((-42.4, -37.7), (-43.4, -36.8), 17.55), ((30.4, 35.0), (29.5, 35.2), 17.5)]  # las franjas rosadas: pie, punta y alto
DOORS = {'n': (82.8, 92.2), 's': (-82.0, -90.0)}  # las dos entradas: el lado del ladrillo y el de la pata rosada
CINE = (95.1, 113.4, 20.9)
DRUM, RADIUS = (-107.3, -14.5), 10.6
PANEL = (-96.0, -115.0, -8.0, 25.3)  # el paño alto detrás del cilindro

LOOKS = {
    'ladrillo': {'color': '#bd8f79', 'pattern': 'slabs', 'scale': [2.1, 3.5], 'tone': 0.5},
    'rosado': {'color': '#bf2f55', 'pattern': 'slabs', 'scale': [2.1, 3.5], 'tone': 0.4},
    'junta': {'color': '#4b3a33'},
    'gris': {'color': '#68645f', 'pattern': 'slabs', 'scale': [0.45, 1.0], 'tone': 0.35},
    'tambor': {'color': '#76777a', 'pattern': 'slabs', 'scale': [1.4, 1.6], 'tone': 0.4},
    'cemento': {'color': '#9a958b', 'pattern': 'slabs', 'scale': [0.9, 1.3], 'tone': 0.4},
    'crema': {'color': '#b3a999', 'pattern': 'slabs', 'scale': [1.2, 2.2], 'tone': 0.45},
    'claro': {'color': '#aeada8', 'pattern': 'stucco'},
    'losa': {'color': '#a5a6a2', 'pattern': 'slabs', 'scale': [1.6, 3.0]},
    'cielo': {'color': '#5f6060', 'pattern': 'stucco', 'ao': 0.75},
    'techo': {'color': '#b9b7af', 'pattern': 'corrugated', 'scale': [0.3, 0.3]},
    'techoAzul': {'color': '#8f9ba5', 'pattern': 'corrugated', 'scale': [0.3, 0.3]},
    'azotea': {'color': '#a2968c', 'pattern': 'stucco'},
    'domo': {'color': '#4b4144', 'finish': 'vidrio'},
    'vidrio': {'color': '#39464b', 'finish': 'vidrio', 'glow': {'color': '#ffeccb', 'intensity': 0.14}},
    'vitrina': {'color': '#5a6468', 'finish': 'vidrio', 'glow': {'color': '#fff0d6', 'intensity': 0.55}},
    'curvo': {'color': '#5c6f78', 'finish': 'vidrio', 'glow': {'color': '#eaf3ff', 'intensity': 0.4}},
    'perfil': {'color': '#c3c7c6'},
    'marco': {'color': '#6d7478'},
    'toldo': {'color': '#8e9a9c', 'finish': 'vidrio'},
    'negro': {'color': '#26282a'},
    'azul': {'color': '#23418c'},
    'blanco': {'color': '#dcddda'},
    'rojo': {'color': '#c01f2b'},
    'oro': {'color': '#b98a35'},
    'verde': {'color': '#1f9a78'},
    'piso': {'color': '#9b968d', 'pattern': 'slabs', 'scale': [2.4, 2.0]},
    'aire': {'color': '#c2c4c3', 'pattern': 'bars'},
    'foco': {'color': '#f2efe4', 'glow': {'color': '#fff1d8', 'intensity': 2.2}},
}
BRANDS = {'celeste': '#1f7fb5', 'turquesa': '#3fa3ad', 'amarillo': '#e3aa1c', 'petroleo': '#1f6b6c', 'guinda': '#8c1f2a', 'magenta': '#ab1c62', 'naranja': '#c4572c', 'cafe': '#3a2f28', 'plomo': '#7d8082'}
LOOKS |= {k: {'color': v} for k, v in BRANDS.items()}

box = lambda at, size, look, **k: {'is': 'box', 'at': at, 'size': size, 'look': look, **k}
span = lambda x0, x1, y0, y1, z0, z1, look, **k: box([(x0 + x1) / 2, y0, (z0 + z1) / 2], [abs(x1 - x0), y1 - y0, abs(z1 - z0)], look, **k)
plate = lambda at, outline, thick, face, turn=0, edge=None, **k: {'is': 'plate', 'at': at, 'turn': turn, 'outline': outline, 'thickness': thick, 'face': face, 'edge': edge or face, **k}
mass = lambda ring, y, wall, top='techo', **k: {'is': 'mass', 'ring': ring, 'y': y, 'wall': wall, 'top': top, **k}
rect = lambda x0, z0, x1, z1: [{'rect': [min(x0, x1), min(z0, z1), max(x0, x1), max(z0, z1)]}]
turned = lambda at, profile, look, sides, **k: {'is': 'turned', 'at': at, 'profile': profile, 'look': look, 'sides': sides, **k}
bar = lambda path, r, look, **k: {'is': 'bar', 'path': path, 'r': r, 'sides': 4, 'look': look, **k}
text = lambda t, at, high, look, turn=0, font='bold', depth=0.18, **k: {'is': 'letters', 'text': t, 'font': font, 'height': high, 'depth': depth, 'at': at, 'turn': turn, 'flush': True, 'spacing': 0.1, 'face': look, 'side': look, **k}


def height(x):
    """El alto de la pared de ladrillo en x."""
    for (a, b), (c, d) in zip(RIM, RIM[1:]):
        if a <= x <= c:
            return b + (d - b) * (x - a) / (c - a)
    return SHOP


def front():
    """El muro gris, la pared curva por delante, sus juntas y sus dos franjas."""
    parts = [mass(rect(-82.0, -24, 78.0, -0.45), [SHOP, WALL], 'gris'), plate([0, 0, 0], [[NORTH, SHOP], *[[x, y] for x, y in reversed(RIM[1:-1])], [SOUTH, SHOP]], 0.45, 'ladrillo')]
    # Donde el ladrillo pasa por encima del muro gris, la cubierta que lo respalda baja hacia atrás.
    over = [(x, y) for x, y in RIM if y > WALL and x not in (RIM[0][0], RIM[-1][0])]
    parts.append({'is': 'group', 'at': [0, 0, -0.45], 'parts': [plate([0, 0, 0], [[over[-1][0], WALL], *[[x, y - 0.35] for x, y in reversed(over)], [over[0][0], WALL]], 9.0, 'gris', edge='techo')]})
    for a, b in SEAMS:
        parts.append(bar([[a, SHOP, 0.02], [b, height(b), 0.02]], 0.05, 'junta', open=True))
    for (a, b), (c, d), top in STRIPES:
        parts += [plate([0, 0, 0.1], [[a, SHOP - 0.1], [b, SHOP - 0.1], [d, top], [c, top]], 0.4, 'rosado'), span(c - 0.1, d + 0.1, top, top + 0.16, -0.5, 0.2, 'blanco')]
    # «Mall del Sur»: las dos piezas del emblema y las letras.
    parts += [plate([0, 0, 0.2], [[-6.7, 17.0], [-3.8, 14.8], [-6.2, 12.6], [-5.1, 14.7]], 0.14, 'oro'), plate([0, 0, 0.2], [[-1.7, 17.0], [-3.7, 15.1], [-1.7, 12.3], [-3.0, 14.8]], 0.14, 'verde')]
    parts += [text('MALL', [-4.3, 11.0, 0.05], 1.25, 'blanco', font='serif'), text('DEL', [-3.4, 9.85, 0.05], 0.85, 'blanco', font='serif'), text('SUR', [-4.3, 8.15, 0.05], 1.55, 'blanco', font='serif')]
    return parts


SHOPS = [  # de sur a norte: color del letrero y lo que dice en la foto (solo lo que se lee)
    (-59.5, 'blanco', None), (-51.5, 'negro', 'CALIFORNIA'), (-43.7, 'plomo', None), (-36.3, 'cafe', None), (-28.1, 'celeste', 'CNT'), (-19.9, 'turquesa', 'SOLIDARIO'), (-11.7, 'amarillo', None),
    (-3.0, 'petroleo', 'BANCO BOLIVARIANO'), (5.0, 'turquesa', None), (13.0, 'blanco', 'AUSTRO'), (20.0, 'plomo', None), (27.5, 'naranja', None), (35.1, 'plomo', None), (43.3, 'guinda', 'CLARO'), (50.9, 'guinda', None),
    (58.7, 'magenta', None), (66.6, 'magenta', 'BANCO GUAYAQUIL'), (74.0, None, None)]


def paving():
    """La vereda de adentro, que sigue la de la calle hasta la pared."""
    return [{'is': 'slab', 'ring': [[-90, -2], [-90, 1.6], [116, 1.6], [116, -2]][::-1], 'y': [-0.6, 0.14], 'top': 'piso', 'floor': True},
            {'is': 'slab', 'ring': [[-126.5, 1.6], [-90, 1.6], [-90, -13], [-123.3, -13]][::-1], 'y': [-0.6, 0.14], 'top': 'piso', 'floor': True}]


def shops():
    """Los locales de la planta baja: pilares claros, letreros de color, vitrinas hundidas y los toldos de vidrio colgados de sus tirantes."""
    parts = [mass(rect(-67.5, -24, 76.0, -1.9), [0, SHOP], 'claro', bottom='cielo'), span(-67.5, 76.0, 4.45, SHOP, -1.9, 0.12, 'claro'), mass(rect(-82, -24, -67.5, -0.45), [0, SHOP], 'gris')]
    parts.append(plate([0, 0, 0], [[SOUTH, SHOP], [-67.5, SHOP], [-67.5, 0], [SOUTH, 0]][::-1], 0.45, 'ladrillo'))
    edges = [-67.5, *[x for x, *_ in SHOPS]]
    for x in edges:
        parts.append(span(x - 0.4, x + 0.4, 0, 4.45, -1.9, 0.05, 'claro'))
    for a, (b, look, said) in zip(edges, SHOPS):
        x0, x1, mid = a + 0.4, b - 0.4, (a + b) / 2
        if look is None:
            look = 'magenta'
        parts += [span(x0, x1, 0.35, 3.15, -1.9, -1.72, 'vitrina'), span(x0, x1, 0, 0.35, -1.9, -1.66, 'marco'), span(x0, x1, 3.15, 4.4, -1.9, -0.75, look)]
        n = 3
        for k in range(n + 1):
            x = x0 + (x1 - x0) * k / n
            parts.append(span(x - 0.04, x + 0.04, 0.35, 3.15, -1.72, -1.66, 'perfil', near=True, open=True))
        parts.append(span(mid - 1.05, mid + 1.05, 2.45, 2.55, -1.72, -1.64, 'perfil', near=True, open=True))
        if said:
            parts.append(text(said, [mid, 3.5, -0.75], 0.52 if len(said) < 11 else 0.4, 'negro' if look in ('blanco', 'amarillo') else 'blanco', depth=0.05, near=True))
    # Los toldos: donde los hay en las fotos, con sus tirantes blancos en uve.
    for x0, x1 in ((-57, -46), (-30.5, -16), (-15, 0), (1, 14), (15, 27.5), (44, 58), (59, 74.5)):
        parts += [{'is': 'slab', 'ring': [[x0, 0.12], [x1, 0.12], [x1, 1.9], [x0, 1.9]], 'y': [4.62, 4.68], 'top': 'toldo', 'side': 'perfil', 'bottom': 'toldo', 'open': True}, span(x0, x1, 4.52, 4.74, 1.84, 1.96, 'perfil', open=True)]
        for k in range(round((x1 - x0) / 7.4)):
            x = x0 + 3.7 + 7.4 * k
            parts += [bar([[x - 0.7, 4.74, 1.6], [x, 6.0, 0.05]], 0.035, 'blanco', near=True, open=True), bar([[x + 0.7, 4.74, 1.6], [x, 6.0, 0.05]], 0.035, 'blanco', near=True, open=True)]
    return parts


def mullions(x0, x1, y0, y1, z, nx, ny, look='perfil', r=0.05):
    """El vidrio con su cuadrícula de perfiles."""
    parts = [span(x0, x1, y0, y1, z - 0.2, z, 'vidrio')]
    for k in range(nx + 1):
        x = x0 + (x1 - x0) * k / nx
        parts.append(span(x - r, x + r, y0, y1, z, z + 0.1, look, open=True))
    for k in range(ny + 1):
        y = y0 + (y1 - y0) * k / ny
        parts.append(span(x0, x1, y - r, y + r, z, z + 0.1, look, open=True))
    return parts


def entrance(side, sill, lip, wide):
    """Una entrada: el marco rosado en siete, la vidriera de adentro, la losa que vuela y las puertas."""
    a, b = DOORS[side]
    s = 1 if b > a else -1
    leg = b - s * 2.7
    lo, hi = min(a, leg), max(a, leg)
    parts = [span(leg, b, 0, 16.75, -1.6, 0.7, 'rosado'), span(a, leg, 14.7, 16.75, -1.6, 0.7, 'rosado'), mass(rect(a, -24, b, -1.6), [0, 16.7], 'gris', 'azotea')]
    parts += mullions(lo, hi, lip, 14.7, -1.2, 4, 6) + mullions(lo, hi, 0, 2.7, -1.2, 5, 1, 'marco')
    parts += [span(lo, hi, 2.7, sill, -1.6, -1.15, 'negro'), {'is': 'slab', 'ring': [[a - s * 1.4, -1.2], [b - s * wide, -1.2], [b - s * wide, 3.3], [a - s * 1.4, 3.3]][::s], 'y': [sill, lip], 'top': 'azotea', 'side': 'losa', 'bottom': 'cielo'}]
    parts += [box([lo + (hi - lo) * k / 4, sill - 0.05, 1.4], [0.35, 0.06, 0.35], 'foco', open=True, near=True) for k in (1, 2, 3)]
    return parts


def north():
    """La torre clara, la entrada, el paño de piedra y el cubo del cine."""
    x0, x1, top = CINE
    parts = [plate([0, 0, 0.9], [[NORTH, 0], [82.8, 0], [82.8, 19.25], [77.1, 19.25]], 9.0, 'cemento', solid=True), span(77.6, 81.4, 0.2, 3.0, 0.9, 0.96, 'vitrina'), span(77.4, 81.8, 3.0, 4.2, 0.9, 1.1, 'naranja')]
    parts += entrance('n', 6.35, 7.3, 2.6)
    # El letrero de la entrada.
    parts += [plate([0, 0, -0.9], [[86.0, 6.0], [87.0, 5.05], [86.15, 4.2], [86.5, 5.05]][::-1], 0.08, 'oro'), plate([0, 0, -0.9], [[88.0, 6.0], [87.1, 5.2], [88.0, 4.1], [87.45, 5.05]], 0.08, 'verde')]
    parts += [text('MALL', [87.0, 3.6, -1.15], 0.42, 'blanco', font='serif', depth=0.08), text('DEL', [87.0, 3.25, -1.15], 0.26, 'blanco', font='serif', depth=0.08), text('SUR', [87.0, 2.78, -1.15], 0.42, 'blanco', font='serif', depth=0.08)]
    parts += [mass(rect(92.2, -24, x0, -0.3), [0, 11.0], 'crema', 'azotea'), span(82.8, x0 + 0.5, 16.75, 18.4, -6, -1.6, 'gris')] + mullions(92.2, x0, 11.0, 16.3, -0.9, 3, 4) + [mass(rect(92.2, -24, x0, -1.1), [11.0, 16.75], 'gris', 'azotea')]
    parts += [mass(rect(x0, -30, x1, 0.9), [0, top], 'gris', 'azotea', parapet={'drop': 0.7, 'thickness': 0.3})]
    # El local de la esquina, con su franja blanca y roja.
    parts += [span(98.6, 111.0, 3.35, 4.55, 0.9, 1.15, 'blanco'), span(98.6, 111.0, 2.95, 3.35, 0.9, 1.15, 'rojo'), span(98.6, 111.0, 0.0, 0.7, 0.9, 1.1, 'rojo'), span(98.6, 105.0, 0.7, 2.95, 0.9, 1.05, 'losa'), span(105.0, 111.0, 0.7, 2.95, 0.9, 1.05, 'vitrina'), span(100.8, 104.0, 0.9, 2.5, 1.05, 1.1, 'vitrina')]
    parts += [text('KENTUCKY FRIED CHICKEN', [106.0, 3.72, 1.15], 0.47, 'rojo', font='serif', depth=0.06), span(98.9, 100.3, 3.4, 4.5, 1.15, 1.2, 'rojo')]
    parts += [text('CINEMARK 3D', [104.8, 13.25, 0.9], 1.45, 'rojo', depth=0.35)]
    # El costado de vidrio del cine, con sus aleros blancos.
    parts.append(mass(rect(x1, -19, x1 + 2.6, -1.0), [0, 17.2], 'curvo', 'azotea'))
    for y in (4.6, 9.0, 13.2, 17.0):
        parts.append(span(x1, x1 + 3.2, y, y + 0.35, -19.4, -0.6, 'blanco', open=True))
    for k in range(9):
        parts.append(span(x1 + 2.6, x1 + 2.7, 0, 17.0, -1.0 - 2.25 * k - 0.06, -1.0 - 2.25 * k + 0.06, 'perfil', open=True))
    return parts


def south():
    """La otra entrada, el letrero del supermercado, el paño alto y el cilindro de la esquina."""
    parts = entrance('s', 7.8, 8.7, 4.0)
    parts += [mass(rect(-96.0, -24, -90.0, -0.2), [0, 16.6], 'crema', 'azotea')]
    # El rombo y las letras.
    parts += [plate([-75.5, 0, -0.05], [[0, 11.9], [1.45, 13.6], [0, 15.3], [-1.45, 13.6]], 0.4, 'rojo'), text('MEGA', [-78.6, 13.05, -0.45], 1.25, 'rojo', depth=0.3), text('M', [-75.5, 13.1, -0.05], 1.05, 'blanco', depth=0.12), text('AXI', [-72.9, 13.05, -0.45], 1.25, 'rojo', depth=0.3)]
    x0, x1, z, top = PANEL
    # El paño: su canto baja en curva hacia atrás.
    curve = [[z - 7.5 * math.sin(math.radians(a)), top - 4.4 * (1 - math.cos(math.radians(a)))] for a in range(0, 91, 15)]
    parts.append(plate([x1, 0, 0], [[-24, 0], [z, 0], *curve, [-24, 20.4]], x0 - x1, 'cemento', turn=90, edge='cemento', solid=True))
    parts += [span(-113.0, -101.0, 22.2, 24.5, z, z + 0.25, 'negro'), text('marathon', [-107.3, 22.55, z + 0.25], 1.7, 'blanco', depth=0.2)]
    cx, cz = DRUM
    # De abajo arriba: locales entre pilares, la franja azul, tres pisos de vidrio y el aro.
    R = RADIUS
    profile = [[R - 1.1, 0], [R - 1.1, 3.9]]
    parts += [turned([cx, 0, cz], profile, 'vitrina', 40, solid=True), turned([cx, 0, cz], [[R - 1.1, 3.85], [R + 0.35, 3.85], [R + 0.35, 5.1], [R, 5.1]], 'azul', 40)]
    for y0, y1 in ((5.1, 8.4), (9.3, 12.2), (13.2, 16.3)):
        parts.append(turned([cx, 0, cz], [[R, y0], [R, y1]], 'curvo', 40, solid=True))
    for y0, y1 in ((8.4, 9.3), (12.2, 13.2)):
        parts.append(turned([cx, 0, cz], [[R, y0], [R + 0.12, y0], [R + 0.12, y1], [R, y1]], 'tambor', 40, solid=True))
    parts.append(turned([cx, 0, cz], [[R, 16.3], [R + 0.12, 16.3], [R + 0.12, 21.0], [R - 0.3, 21.0], [R - 0.3, 19.2], [0, 19.2]], 'tambor', 40, solid=True))
    for k in range(20):
        a = math.radians(-60 + 14 * k)
        c, s = math.cos(a), math.sin(a)
        for y0, y1 in ((5.1, 8.4), (9.3, 12.2), (13.2, 16.3)):
            parts.append(bar([[cx + (R + 0.03) * c, y0, cz + (R + 0.03) * s], [cx + (R + 0.03) * c, y1, cz + (R + 0.03) * s]], 0.04, 'marco', open=True))
        if k % 3 == 1:
            parts.append(box([cx + (R - 0.55) * c, 0, cz + (R - 0.55) * s], [1.0, 3.9, 0.9], 'claro', turn=-60 + 14 * k))
    for said, a in (('FYBECA', 72), ('24 HORAS', 122)):
        a = math.radians(a)
        parts.append(text(said, [cx + (R + 0.35) * math.cos(a), 4.12, cz + (R + 0.35) * math.sin(a)], 0.72, 'blanco', depth=0.06, curve=[cx, cz, R + 0.35]))
    # El muro largo de la calle lateral, su basa y su letrero.
    parts += [mass([[-122.0, -16], [-112.3, -52], [-88, -52], [-88, -16]], [0, 22.0], 'gris', 'azotea'), mass([[-123.2, -12.5], [-113.2, -52], [-110, -52], [-115.5, -12.5]], [0, 6.0], 'gris', 'azotea')]
    u = 0.36  # el centro del letrero, a lo largo del muro
    parts.append(text('ETAFASHION', [-122.0 + 9.7 * u, 17.6, -16 - 36 * u], 2.0, 'blanco', turn=math.degrees(math.atan2(36, -9.7)), depth=0.3))
    # Las tres astas blancas de la esquina.
    for x in (-90.4, -92.6, -94.8):
        parts.append(turned([x, 0, 3.0], [[0.2, 0], [0.17, 6], [0.07, 13.2], [0, 13.3]], 'blanco', 10, solid=True))
    return parts


def halls():
    """Lo de atrás, que solo se ve desde el aire: las naves, la galería, el domo y los equipos."""
    parts = [mass([[-88, -24], [-20, -24], [-20, -95], [-94.5, -117.4], [-105.0, -80], [-112.3, -52], [-88, -52]], [0, 14.5], 'gris'), mass([[-20, -24], [68, -24], [68, -36], [56, -61.7], [37, -61.6], [12.6, -52], [-20, -52]], [0, 15.5], 'gris')]
    parts += [mass([[68, -24], [113, -30], [125, -31], [127, -62.6], [104, -62.6], [104, -69.6], [104, -78.5], [67.2, -80], [66.4, -53.5]], [0, 14.0], 'gris'), mass([[104, -69.6], [127, -69.6], [127.3, -77], [104, -78.5]], [0, 14.0], 'gris'), mass([[26, -73], [-19, -71], [-20, -82.5], [14, -81]], [0, 9.0], 'gris'), mass([[68, -36], [68, -80], [40, -74], [26, -73], [-20, -71], [-20, -52], [12.6, -52], [37, -61.6], [56, -61.7]], [0, 7.5], 'claro', 'azotea')]
    parts += [{'is': 'roof', 'rect': [-92, -26, 75, -14.6], 'y': WALL, 'rise': 1.9, 'thickness': 0.25, 'along': 'x', 'kind': 'gable', 'top': 'techoAzul', 'side': 'gris', 'bottom': 'cielo'}, turned([-5.5, 0, -28], [[8.8, 15.5], [8.8, 18.6], [7.6, 20.2], [4.4, 21.4], [0, 21.8]], 'domo', 32)]
    rnd = random.Random('mall del sur')
    parts += [box([rnd.uniform(-16, 60), 15.5, rnd.uniform(-48, -40)], [rnd.uniform(2, 3.4), 1.6, 2.0], 'aire', near=True) for _ in range(8)]
    parts += [box([72 + 5.2 * k, 14.0, -58], [3.2, 1.5, 2.2], 'aire', near=True) for k in range(10)]
    return parts


t = math.radians(TURN)
world = lambda x, z: [AT[0] + x * math.cos(t) - z * math.sin(t), AT[1] + x * math.sin(t) + z * math.cos(t)]
rnd, plants = random.Random('mall'), {}


def put(kind, x, z, wide, high, y=0.0):
    plants.setdefault(kind, []).append([*(round(v, 2) for v in world(x, z)), rnd.randrange(360), wide, high, round(y * 100)])  # ancho y alto en decímetros; la altura va sobre el suelo del juego


# Las diez palmas reales, con el paso medido en dos fotos, y los árboles del lado sur.
for x in (4.9, 12.9, 21.0, 27.8, 37.4, 45.4, 52.5, 60.4, 67.9, 74.5):
    put('palma_real', x, 2.75, rnd.randrange(58, 66), rnd.randrange(126, 141))
for x in (-52.0, -58.5, -64.5, -71.0):
    put('ficus', x, 2.6, rnd.randrange(44, 54), rnd.randrange(56, 68))

parts = paving() + halls() + front() + shops() + north() + south()
lamps = []
for x in (-52, -37, -21, -6, 9, 24, 40, 55, 70, 86, 105, -86, -100):
    a, b = world(x, 1.4)
    lamps.append({'x': a, 'z': b, 'lift': 0, 'h': 4.4, 'out': 0, 'power': 0.4, 'led': True})
file = {
    'name': 'Mall del Sur',
    'generated': 'config/sites/mall-del-sur/build.py',
    'sources': [
        'Frente: kaart_2 en Mapillary, 1196464137701471, 1134600394600456, 783153880192881, 782171446643881 y 626265352330480 (2023-04-12), CC BY-SA 4.0. Ajuste conjunto; largo ±1 m, alturas ±0,5 m',
        'Entrada norte y local de la esquina: kaart_2 en Mapillary, 965501697819805 (2023-04-12), CC BY-SA 4.0. Cilindro y muro de la calle lateral: 1294544428090296 y 134947442811928 (2023-04-12)',
        'Techos, cilindro y domo: aérea de Esri World Imagery, solo para medir (±2 m)',
        'Supuesto: el alto de las naves de atrás y del domo; el muro oeste. En el juego la vereda tiene 4 m y en la foto unos 8: los toldos vuelan 1,9 m en vez de 3 y las palmas quedan más cerca de la pared',
    ],
    'origin': list(AT),
    'clear': [[world(x, z) for x, z in ((-128, 3), (137, 3), (137, -60), (120, -75), (100, -90), (20, -100), (-10, -106), (-60, -121), (-100, -124))]],
    'near': 220,
    'wall': 0.3,
    'finishes': {'vidrio': {'roughness': 0.14, 'metalness': 0}},
    'looks': LOOKS,
    'buildings': [{'id': 'mallDelSur', 'base': FLOOR, 'at': list(AT), 'turn': TURN, 'parts': parts}],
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
    elif key == 'looks':
        rows.append(f'"{key}": {{\n  ' + ',\n  '.join(f'"{k}": {one(v)}' for k, v in value.items()) + '}')
    else:
        rows.append(f'"{key}": {one(value)}')
OUT.write_text('{\n' + ',\n'.join(rows) + '\n}\n')
json.loads(OUT.read_text())
PLANTS.write_text('{"note": "Lo escribe config/sites/mall-del-sur/build.py. De las fotos: las diez palmas reales y su paso (±1 m); los árboles del lado sur, de la aérea (±2 m); estimado: su especie.", "plants": {\n' + ',\n'.join(f'  "{k}": {json.dumps(v)}' for k, v in plants.items()) + '}}\n')
json.loads(PLANTS.read_text())
print(OUT.name, len(parts), 'piezas', OUT.stat().st_size // 1024, 'kB;', sum(map(len, plants.values())), 'matas')
