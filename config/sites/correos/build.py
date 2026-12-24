#!/usr/bin/env python3
"""El Palacio de Correos, al oeste de la Gobernación: la manzana blanca y celeste con portal por los cuatro lados (tipo `pavilion`).

  python3 config/sites/correos/build.py      (sin dependencias; escribe config/sites/correos.json)

Planta: la huella 26_29#115 de los datos, 60,6 × 70,8 m. Alzados: panorámicas de kaart_2 puestas de frente sobre su plano (tools/details/fachada.py)
y escaladas contando los tramos que caben en la huella; alturas ±0,7 m. Marco: el centro de la manzana, x hacia el este-sureste y z hacia el
sur-suroeste; y = 0 es el piso del portal. Cada fachada se arma en su propio marco: x a lo largo, z hacia afuera.
"""
import json
import math
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT = ROOT / 'config/sites/correos.json'
FOOT = [(-1046.9, 2083.6), (-1105.9, 2070.2), (-1123.9, 2138.0), (-1063.8, 2152.9)]
AT = [round(sum(p[k] for p in FOOT) / 4, 2) for k in (0, 1)]
TURN, FLOOR = 13.9, 2.74
HX, HZ = 30.2, 35.2  # medio ancho (este-oeste) y medio largo
PORCH = 4.6  # el fondo del portal
PIER, CORNER, THICK = 1.25, 1.9, 1.3  # ancho de los pilares, el de la esquina y su grueso
MARBLE, LINTEL = 3.05, 4.6  # hasta dónde va el mármol, y el techo del portal
BAND, TOP = 16.5, 18.6  # la franja celeste de arriba y el pretil
WING = 15.4  # el ancho de las alas en las fachadas norte y sur
DEEP = 4.6  # cuánto se mete el cuerpo del medio en esas fachadas
FACE = 0.2  # cuánto se mete el muro blanco respecto de los pilares
FLOORS = ((6.2, 8.1), (10.4, 12.3), (14.5, 16.4))  # las ventanas de las alas, piso por piso

LOOKS = {
    'blanco': {'color': '#d8d6d2', 'pattern': 'stucco'},
    'celeste': {'color': '#3f93d6', 'pattern': 'stucco'},
    'marmol': {'color': '#ab8a62', 'pattern': 'slabs', 'scale': [4.2, 3.0]},
    'franja': {'color': '#74492f', 'pattern': 'stucco'},
    'fondo': {'color': '#cfcdc6', 'pattern': 'stucco'},
    'cielo': {'color': '#c6c5c0', 'pattern': 'stucco', 'ao': 0.8},
    'piso': {'color': '#7a4f40', 'pattern': 'tiles', 'scale': [0.9, 0.9]},
    'vereda': {'color': '#a3a29c', 'pattern': 'stucco'},
    'azul': {'color': '#2f74d8', 'pattern': 'glazing'},
    'terraza': {'color': '#b9b7b0', 'pattern': 'stucco'},
    'vidrio': {'color': '#4c5356', 'finish': 'vidrio'},
    'marco': {'color': '#3b3d3e'},
    'persiana': {'color': '#4a4845', 'pattern': 'shutter'},
    'sombra': {'color': '#2a2b2b'},
    'gris': {'color': '#8e8d88', 'pattern': 'glazing'},
    'alero': {'color': '#5b5a57', 'pattern': 'corrugated'},
    'aire': {'color': '#c9cac8', 'pattern': 'bars'},
    'cancha': {'color': '#3f7a4f', 'pattern': 'stucco'},
    'raya': {'color': '#dfe5dc'},
    'letrero': {'color': '#ffffff', 'pattern': 'sign'},
    'foco': {'color': '#f2efe4', 'glow': {'color': '#fff0d2', 'intensity': 2.4}},
}
FINISHES = {'vidrio': {'roughness': 0.18, 'metalness': 0.0}}
pane = lambda bars, depth=0.45: {'depth': depth, 'fill': 'vidrio', 'reveal': 'blanco', 'frame': {'look': 'marco', 'size': [0.05, 0.04], 'bars': bars}}
OPENINGS = {
    'ventana': pane([2, 2], 0.2),
    'corrida': pane([3, 2], 0.25),
    'puerta': {'depth': 0.25, 'fill': 'persiana', 'reveal': 'franja'},
    'local': {'depth': 0.35, 'fill': 'sombra', 'reveal': 'franja', 'frame': {'look': 'marco', 'size': [0.07, 0.05], 'bars': [4, 1]}},
}

box = lambda at, size, look, **k: {'is': 'box', 'at': at, 'size': size, 'look': look, 'open': True, **k}
span = lambda x0, x1, y0, y1, z0, z1, look, **k: box([(x0 + x1) / 2, y0, (z0 + z1) / 2], [abs(x1 - x0), y1 - y0, abs(z1 - z0)], look, **k)
bar = lambda path, look, **k: {'is': 'bar', 'path': path, 'look': look, **k}
slab = lambda ring, y, look, **k: {'is': 'slab', 'ring': ring, 'y': y, 'top': look, **k}

PILLARS = {'largo': [], 'corto': []}  # para la física: [desde, hasta] a lo largo de cada fachada


def pillar(side, x0, x1, top, out=0.0, look='celeste'):
    """Un pilar: mármol abajo y celeste hasta arriba. El cuerpo sale `out` del muro."""
    PILLARS[side].append((x0, x1))
    return [span(x0 - 0.09, x1 + 0.09, 0, 0.2, -THICK - 0.09, out + 0.09, 'marmol', near=True), span(x0 - 0.04, x1 + 0.04, 0, MARBLE, -THICK - 0.04, out + 0.04, 'marmol'), span(x0, x1, MARBLE, top, -THICK, out, look)]


def wing(side, s, edge, twin):
    """Un ala: el pilar ancho de la esquina, tres tramos y, si `twin`, el par de pilares con su franja blanca. Devuelve también dónde acaba."""
    parts, x = [], edge
    def go(w):
        nonlocal x
        a, x = x, x - w
        return tuple(sorted((s * a, s * x)))
    parts += pillar(side, *go(CORNER), BAND + 1.3)
    for k in range(3):
        a, b = go(3.25)
        parts += [box([a + 0.8 + 1.7 * (k % 2), 8.4, 0], [0.75, 0.5, 0.45], 'aire', near=True)] if k != 1 else []
        if k < 2:
            parts += pillar(side, *go(PIER), BAND)
    inner = x
    if twin:
        a, b = go(4.9)
        PILLARS[side].append((a, b))
        parts += [span(a - 0.04, b + 0.04, 0, MARBLE, -THICK - 0.04, 0.5, 'marmol'), span(a, b, MARBLE, TOP + 0.5, -THICK, 0.42, 'celeste'), span((a + b) / 2 - 0.6 - s * 0.35, (a + b) / 2 + 0.6 - s * 0.35, MARBLE, TOP + 0.52, 0.42, 0.5, 'blanco')]
    else:
        parts += pillar(side, *go(PIER), BAND + 1.3)
    a, b = sorted((s * (edge - 0.02), s * inner))
    parts += [span(a, b, BAND, BAND + 1.3, -FACE - 0.05, 0, 'celeste'), span(a, b, BAND + 1.3, TOP, -0.5, 0, 'blanco')]
    return parts, x


def long_side():
    """Las fachadas largas (este y oeste): dos alas y siete tramos en medio, con la franja celeste sobre el primer piso."""
    parts = []
    for s in (-1, 1):
        more, x = wing('largo', s, HZ, True)
        parts += more
    clear = (2 * x - 6 * PIER) / 7
    u = -x
    for k in range(7):
        a, b = u, u + clear
        m = (a + b) / 2
        # Arriba de la franja: dos pisos de ventanas angostas entre machones blancos.
        parts.append(span(m - 0.22, m + 0.22, 11.55, BAND + 0.05, -FACE - 0.05, -0.1, 'blanco'))
        parts.append(box([m + 0.9, 10.9, 0.02], [0.75, 0.5, 0.1], 'sombra', near=True))
        if k < 6:
            parts += pillar('largo', b, b + PIER, 9.0)
            parts.append(span(b, b + PIER, 11.55, BAND + 0.05, -FACE - 0.05, -0.02, 'blanco'))
        u = b + PIER
    parts += [span(-x, x, 8.9, 11.6, -FACE - 0.05, 0.06, 'celeste'), span(-x, x, BAND, BAND + 1.3, -FACE - 0.05, 0, 'celeste'), span(-x, x, BAND + 1.3, TOP, -0.5, 0, 'blanco')]
    return parts


def short_side():
    """Las fachadas norte y sur: dos alas y, en medio, el portal de un piso con su terraza y los balcones celestes corridos."""
    parts = []
    for s in (-1, 1):
        more, x = wing('corto', s, HX, False)
        parts += more
    clear = (2 * x - 6 * PIER) / 7
    u = -x
    for k in range(6):
        u += clear
        parts += pillar('corto', u, u + PIER, 5.4)
        u += PIER
    parts += [span(-x, x, LINTEL, 5.4, -0.9, -0.1, 'blanco'), span(-x, x, 5.35, 6.5, -0.5, 0.04, 'celeste')]
    for y in (10.0, 14.2):
        parts += [span(-x, x, y - 0.3, y, -DEEP, -DEEP + 0.95, 'blanco'), span(-x, x, y - 0.25, y + 0.85, -DEEP + 0.8, -DEEP + 1.0, 'celeste')]
    return parts


def body():
    """El cuerpo: los pisos de arriba detrás de los pilares, el fondo del portal, el piso y la terraza con su cancha."""
    parts = [slab([{'rect': [-HX - 0.9, -HZ - 0.9, HX + 0.9, HZ + 0.9]}], [-0.5, 0], 'piso', side='vereda')]
    names = ['n', 'e', 's', 'o']
    bays = {'largo': [], 'corto': []}
    def pairs(edge):
        out, x = [], edge
        x -= CORNER
        for k in range(3):
            m = x - 3.25 / 2
            out += [m + 0.9, m - 0.9]
            x -= 3.25 + PIER
        return out, x + PIER
    wingL, xl = pairs(HZ)
    wingC, _ = pairs(HX)
    xl -= 4.9
    clear = (2 * xl - 6 * PIER) / 7
    mid = [-xl + clear / 2 + k * (clear + PIER) + t for k in range(7) for t in (-1.0, 1.0)]
    ax, az = HX - FACE, HZ - FACE
    # Metros desde la izquierda de cada lado, visto de afuera.
    north = lambda vs, x1: sorted(round(x1 - v, 3) for v in vs)
    south = lambda vs, x0: sorted(round(v - x0, 3) for v in vs)
    row = lambda style, y, h, w, at: {'style': style, 'y': round(y - LINTEL, 3), 'h': h, 'w': w, 'at': at}
    for s in (-1, 1):  # las dos alas largas, de calle a calle
        x0, x1 = sorted((s * (HX - WING + 0.3), s * ax))
        lw = [z for z in wingL] + [-z for z in wingL]
        cw = [s * v for v in wingC]
        along = (lambda vs: sorted(round(az - v, 3) for v in vs)) if s > 0 else (lambda vs: sorted(round(v + az, 3) for v in vs))
        rows = [row('ventana', lo, round(hi - lo, 3), 1.42, along(lw)) for lo, hi in FLOORS]
        rows += [row('ventana', 6.6, 2.3, 1.5, along(mid)), row('ventana', 11.7, 2.0, 1.15, along(mid)), row('ventana', 15.0, 1.5, 1.15, along(mid))]
        parts.append({'is': 'mass', 'ring': [{'rect': [x0, -az, x1, az], 'on': ['n', 'l' if s > 0 else '', 's', 'l' if s < 0 else '']}], 'y': [LINTEL, TOP - 0.6], 'wall': 'blanco', 'top': 'terraza', 'bottom': 'cielo',
                      'facades': [{'on': 'l', 'rows': rows}, {'on': 'n', 'rows': [row('ventana', lo, round(hi - lo, 3), 1.42, north(cw, x1)) for lo, hi in FLOORS]}, {'on': 's', 'rows': [row('ventana', lo, round(hi - lo, 3), 1.42, south(cw, x0)) for lo, hi in FLOORS]}]})
        # El piso de más: al norte, ventanal con techo plano; al noroeste, un cobertizo azul; al sur, techo oscuro de cuatro aguas.
        for t in (-1, 1):
            z0, z1 = sorted((t * (HZ - 0.9), t * (HZ - 15.5)))
            a, b = sorted((s * (HX - 0.9), s * (HX - 13.8)))
            parts.append({'is': 'mass', 'ring': [{'rect': [a, z0, b, z1]}], 'y': [TOP - 0.7, 20.5], 'wall': 'azul' if (s, t) == (-1, -1) else 'gris'})
            if t < 0:
                parts.append(slab([{'rect': [a - 0.35, z0 - 0.35, b + 0.35, z1 + 0.35]}], [20.5, 20.68], 'azul' if s < 0 else 'blanco', side='blanco', bottom='blanco', open=True))
            else:
                parts.append({'is': 'roof', 'rect': [a - 0.8, z0 - 0.8, b + 0.8, z1 + 0.8], 'y': 20.5, 'rise': 1.3, 'thickness': 0.12, 'along': 'z', 'kind': 'gable', 'hip': [4, 4], 'top': 'alero', 'side': 'alero', 'bottom': 'alero', 'open': True})
    hx = HX - WING + 0.3
    for s in (-1, 1):  # las crujías de en medio, metidas, y la terraza sobre el portal
        z0, z1 = sorted((s * (HZ - DEEP), s * 12.5))
        cols = [-hx + 0.4 + (2 * hx - 0.8) * (k + 0.5) / 8 for k in range(8)]
        spot = north(cols, hx) if s < 0 else south(cols, -hx)
        parts.append({'is': 'mass', 'ring': [{'rect': [-hx, z0, hx, z1], 'on': ['f' if s < 0 else '', '', 'f' if s > 0 else '', '']}], 'y': [LINTEL, TOP - 0.6], 'wall': 'blanco', 'top': 'terraza', 'bottom': 'cielo',
                      'facades': [{'on': 'f', 'rows': [row('corrida', lo, h, 2.9, spot) for lo, h in ((7.0, 1.9), (11.1, 1.8), (15.3, 1.5))]}]})
        a, b = sorted((s * (HZ - DEEP - 0.1), s * (HZ - 0.5)))
        parts.append(slab([{'rect': [-hx, a, hx, b]}], [LINTEL, 5.35], 'terraza', side='blanco', bottom='cielo'))
    parts.append({'is': 'mass', 'ring': [{'rect': [-hx, -12.5, hx, 12.5]}], 'y': [LINTEL, 14.0], 'wall': 'blanco', 'top': 'terraza', 'bottom': 'cielo'})
    # El fondo del portal, con sus puertas y sus locales, y la franja café a media altura.
    bx, bz = HX - PORCH, HZ - PORCH
    # [dónde, ancho, hueco] a lo largo de cada fachada; la del este sale de las fotos (Correos junto a la esquina norte y el pasaje en medio).
    east = [(-28.2, 3.8, 'local'), (-22.0, 2.4, 'puerta'), (-14.6, 3.4, 'local'), (-9.4, 3.2, 'local'), (-4.6, 3.2, 'local'), (0.9, 2.2, 'puerta'), (4.8, 4.8, 'local'), (9.2, 2.2, 'puerta'), (19.4, 3.6, 'local'), (25.8, 3.4, 'local')]
    short = [(-22.6, 3.2, 'puerta'), (-16.0, 3.6, 'local'), (-9.4, 4.2, 'local'), (-2.6, 4.2, 'local'), (4.4, 2.6, 'puerta'), (10.8, 4.2, 'local'), (18.6, 4.0, 'local')]
    walls = {'n': (bx, [(-v, w, k) for v, w, k in short]), 'e': (bz, [(-v, w, k) for v, w, k in east]), 's': (bx, short), 'o': (bz, east)}  # desde la izquierda, visto de afuera
    parts.append({'is': 'mass', 'ring': [{'rect': [-bx, -bz, bx, bz], 'on': ['n', 'e', 's', 'o']}], 'y': [-0.3, LINTEL], 'wall': 'fondo', 'facades': [
        {'on': key, 'rows': [{'style': kind, 'y': 0.32, 'h': 2.8 if kind == 'puerta' else 3.0, 'w': w, 'at': [round(half + v, 3)]} for v, w, kind in sorted(doors)]} for key, (half, doors) in walls.items()]})
    # El zócalo café con sus paños blancos, entre puerta y puerta.
    for key, (half, doors) in walls.items():
        put = lambda m, y, h, w, out, look, **k: box({'n': [-m, y, -bz - out / 2], 's': [m, y, bz + out / 2], 'e': [bx + out / 2, y, -m], 'o': [-bx - out / 2, y, m]}[key], [w, h, out] if key in 'ns' else [out, h, w], look, **k)
        u = -half
        for v, w, _ in sorted(doors) + [(half, 0, '')]:
            a, b = u, v - w / 2 - 0.12
            if b - a > 0.3:
                parts.append(put((a + b) / 2, 0, 2.3, b - a, 0.05, 'franja'))
                n = int((b - a) // 1.9)
                parts += [put(a + (b - a) * (k + 0.5) / n, 0.34, 1.5, (b - a) / n - 0.5, 0.09, 'fondo', near=True) for k in range(n)]
            u = v + w / 2 + 0.12
    # La cancha de la terraza norte y su malla.
    y = TOP - 0.6
    parts += [slab([{'rect': [-13, -29.4, 11, -18.4]}], [y, y + 0.05], 'cancha', open=True), *[span(x - 0.05, x + 0.05, y + 0.05, y + 0.06, -29.2, -18.6, 'raya', near=True) for x in (-12.6, -1, 10.6)], *[span(-12.6, 10.6, y + 0.05, y + 0.06, z - 0.05, z + 0.05, 'raya', near=True) for z in (-29.1, -18.7)]]
    for x in (-13, -7, -1, 5, 11):
        parts += [bar([[x, y, -29.5], [x, y + 4.2, -29.5]], 'marco', r=0.05, sides=5), bar([[x, y, -18.3], [x, y + 4.2, -18.3]], 'marco', r=0.05, sides=5)]
    parts += [bar([[-13, y + 4.2, z], [11, y + 4.2, z]], 'marco', r=0.04, sides=5) for z in (-29.5, -18.3)] + [bar([[x, y + 4.2, -29.5], [x, y + 4.2, -18.3]], 'marco', r=0.04, sides=5) for x in (-13, 11)]
    # Los focos del portal y los dos rótulos que se leen en las fotos.
    for v in range(-28, 29, 8):
        parts += [box([s * (HX - 2.9), LINTEL - 0.1, v], [0.22, 0.09, 1.3], 'foco') for s in (-1, 1)]
    for v in range(-20, 21, 8):
        parts += [box([v, LINTEL - 0.1, s * (HZ - 2.9)], [1.3, 0.09, 0.22], 'foco') for s in (-1, 1)]
    parts += [{'is': 'sign', 'text': 'CORREOS', 'at': [bx + 0.08, 3.82, -28.0], 'turn': -90, 'size': [4.4, 0.8], 'background': '#e8e8e4', 'color': '#23405f', 'weight': 700, 'fill': 0.55, 'depth': 0},
              {'is': 'sign', 'text': 'PASAJE COMERCIAL', 'at': [bx + 0.08, 3.98, 4.8], 'turn': -90, 'size': [4.8, 0.5], 'background': '#cfcdc6', 'color': '#5e4d40', 'weight': 700, 'fill': 0.66, 'depth': 0},
              {'is': 'sign', 'text': 'EL CORREO', 'at': [bx + 0.08, 3.5, 4.8], 'turn': -90, 'size': [4.8, 0.45], 'background': '#cfcdc6', 'color': '#5e4d40', 'weight': 700, 'fill': 0.62, 'depth': 0}]
    return parts


modules = {'largo': long_side(), 'corto': short_side()}


def physics():
    """Los pilares del portal, en el marco del edificio."""
    out = []
    for side, turn in (('corto', 0), ('corto', 180), ('largo', -90), ('largo', 90)):
        c, d = {0: (1, 0), 180: (-1, 0), -90: (0, -1), 90: (0, 1)}[turn]
        half = HZ if side == 'corto' else HX
        for a, b in PILLARS[side]:
            m, h, z = (a + b) / 2, (b - a) / 2, half - THICK / 2
            px, pz = m * c - z * d, m * d + z * c
            out.append({'box': [px, pz, *((h, THICK / 2) if side == 'corto' else (THICK / 2, h)), 0], 'y': [0, LINTEL]})
    return out


t = math.radians(TURN)
world = lambda x, z: [AT[0] + x * math.cos(t) - z * math.sin(t), AT[1] + x * math.sin(t) + z * math.cos(t)]
lamps = []
for v in (-24, -8, 8, 24):
    for s in (-1, 1):
        x, z = world(s * (HX - 2.9), v)
        lamps.append({'x': x, 'z': z, 'lift': 0, 'h': 4.4, 'out': 0, 'power': 0.35, 'led': True})
for v in (-12, 12):
    for s in (-1, 1):
        x, z = world(v, s * (HZ - 2.9))
        lamps.append({'x': x, 'z': z, 'lift': 0, 'h': 4.4, 'out': 0, 'power': 0.35, 'led': True})
file = {
    'name': 'Palacio de Correos',
    'generated': 'config/sites/correos/build.py',
    'sources': [
        'Este, norte y esquinas: panorámicas de kaart_2 en Mapillary, 1229121174378388, 208369895243583, 1268245620773596, 223635870355555 y 3070999353045977 (2023-04-12), CC BY-SA 4.0. Alturas ±0,7 m',
        'Planta y terraza: huella de los datos (OpenStreetMap) y aérea de Esri World Imagery, solo para medir',
        'Supuesto: el lado oeste repite el este, y las puertas del portal fuera de las que se ven al este',
    ],
    'origin': AT,
    'clear': [[world(x, z) for x, z in ((-HX + 0.5, -HZ + 0.5), (HX - 0.5, -HZ + 0.5), (HX - 0.5, HZ - 0.5), (-HX + 0.5, HZ - 0.5))]],
    'near': 170,
    'wall': 0.3,
    'finishes': FINISHES,
    'looks': LOOKS,
    'openings': OPENINGS,
    'modules': modules,
    'buildings': [
        {'id': 'manzana', 'candidate': 'El lado oeste no sale en ninguna foto: repite el este', 'base': FLOOR, 'at': AT, 'turn': TURN, 'parts': [
            {'is': 'use', 'module': 'corto', 'at': [0, 0, HZ], 'turn': 0}, {'is': 'use', 'module': 'corto', 'at': [0, 0, -HZ], 'turn': 180},
            {'is': 'use', 'module': 'largo', 'at': [HX, 0, 0], 'turn': -90}, {'is': 'use', 'module': 'largo', 'at': [-HX, 0, 0], 'turn': 90}] + body(), 'solids': physics()},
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
print(OUT.name, {k: len(v) for k, v in modules.items()}, len(file['buildings'][0]['parts']), OUT.stat().st_size // 1024, 'kB', 'origen', AT)
