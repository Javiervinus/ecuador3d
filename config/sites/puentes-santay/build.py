#!/usr/bin/env python3
"""Los dos puentes a la isla Santay (tipo `pavilion`): mástiles, velas, cercha y rayas. El tablero sale del mapa y la baranda, de config/game.json (`bent`).

  python3 config/sites/puentes-santay/build.py      (sin dependencias; escribe config/sites/puente-guayaquil-santay.json y puente-duran-santay.json)

Cada 80 m hay cuatro mástiles rojos, dos por lado, que se abren hacia afuera; en casi todas esas estaciones cuelga entre ellos una vela blanca,
amarrada arriba en dos esquinas opuestas y a media altura en las otras dos. De estación a estación el tablero cuelga de una cercha azul en equis,
con el cordón de abajo blanco: baja hacia el medio del tramo, y ahí las equis también son blancas.
Medidas: las estaciones, de la foto aérea (±1 m); la forma, de la foto de frente, con el ancho del tablero como regla (±0,3 m).
Marco: x por el tablero, hacia la isla; z cruzándolo, a la derecha; las alturas, desde el piso del tablero (4,0 en el mundo).
"""
import json
import math
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[3]
DECK = 4.0

SPREAD = 6.1  # del centro de la estación a cada par de mástiles, por el tablero
FOOT, TIP = (2.55, -0.35), (8.1, 8.2)  # el eje del mástil: cuánto hacia afuera y a qué alto
MAST = (0.56, 0.24, 0.36)  # ancho al pie y en la punta, y grueso
HIGH, LOW = 0.93, 0.48  # a qué parte del mástil se amarra cada esquina de la vela
LINK = 0.55  # de la esquina de la vela al mástil: el tensor
ANCHOR = (3.75, -0.45)  # donde bajan los cables, en la punta de la ménsula
SAIL = {'sag': [0, 0], 'grid': [14, 14], 'bow': 0.13}

BAY, SIDE = 2.4, 1.95  # la cercha: cada cuánto un montante, y a cuánto del eje va cada cara
TOP, ENDS, BELLY = -0.6, -1.85, -3.05  # su cordón de arriba, y el de abajo en las puntas y al medio (de verdad baja más: aquí el tablero va más cerca del agua)
PALE = 0.11  # qué parte del tramo, a cada lado del medio, va blanca
BED = -13.0  # hasta dónde bajan las columnas
STRIPE, DASH, GAP = 0.12, 1.2, 1.5  # las rayas del piso (m)
WALK, LANE = -0.45, 0.8  # la raya llena (a un lado, los que caminan) y la cortada (entre las dos manos de las bicis)

LOOKS = {
    'mastil': {'color': '#cf1f1c', 'finish': 'pintura'},
    'vela': {'color': '#e9e6dc', 'finish': 'lona'},
    'sombra': {'color': '#c9c5b8', 'finish': 'lona'},
    'cable': {'color': '#5a5e60'},
    'cercha': {'color': '#2450a4', 'finish': 'pintura'},
    'cordon': {'color': '#dcdedb', 'finish': 'pintura'},
    'cabezal': {'color': '#c3c4bf', 'pattern': 'stucco'},
    'columna': {'color': '#70767a', 'finish': 'pintura'},
    'pilote': {'color': '#44474a', 'finish': 'pintura'},
    'viga': {'color': '#8d9397', 'finish': 'pintura'},
    'amarillo': {'color': '#e0a51f'},
    'blanco': {'color': '#dfdfda'},
    'cabina': {'color': '#cfd0ca', 'pattern': 'stucco'},
    'techo': {'color': '#b9bdbd'},
    'vidrio': {'color': '#33434b', 'finish': 'pintura'},
}

# Hasta dónde, a cada lado del eje, se quitan esas casas (m).
CLEAR = 14.0

BRIDGES = [
    {
        'file': 'puente-guayaquil-santay', 'name': 'El puente de Guayaquil a la isla Santay',
        'from': (-1455.84, 4711.59), 'to': (-634.81, 4777.03), 'along': 0,
        'sails': (-1374.5, -1095.0, -1015.0, -698.5), 'bare': (-1302.0, -936.0, -857.0, -777.0),
        # Entre las dos plataformas (`lift`) el tablero se levanta para los barcos: ahí no hay cercha.
        'lift': (-1240.0, -1166.0), 'paint': (-1432.0, -626.0), 'cabin': -1232.5,
        # Lo que el mapa toma por casas en medio del río son las velas y las sombras del puente.
        'clear': (-1035.0, -1018.0),
    },
    {
        'file': 'puente-duran-santay', 'name': 'El puente de Durán a la isla Santay',
        'from': (1806.83, 1555.58), 'to': (1746.86, 2164.49), 'along': 1,
        'sails': (1612.0, 1691.0, 1771.0, 1850.7, 2010.0, 2089.5), 'bare': (1929.0,),
        'paint': (1557.0, 2163.0), 'clear': (1562.0, 2100.0),
    },
]
SOURCES = {
    'puente-guayaquil-santay': [
        'Forma y color de mástiles, velas, piso y baranda: «Puente santay.jpg», Spring Travel, 2014-07-29, CC BY-SA 4.0, y las fotos de la agencia ANDES del 2018-06-21, CC BY-SA 2.0, en Wikimedia Commons',
        'Dónde va cada estación y cuáles tienen vela: aérea de Esri World Imagery (solo para medir)',
        'Estimado: lo que hay bajo el tramo que se levanta, el alto de la caseta, y que la cercha siga igual después del segundo tramo',
    ],
    'puente-duran-santay': [
        'Dónde va cada estación y cuáles tienen vela: aérea de Esri World Imagery (solo para medir); mástiles y velas miden en ella lo mismo que en el puente gemelo de Guayaquil',
        'Forma y color: los de su gemelo, por «Puente santay.jpg», Spring Travel, 2014-07-29, CC BY-SA 4.0, y las fotos de la agencia ANDES del 2018-06-21, CC BY-SA 2.0, en Wikimedia Commons',
        'Estimado: el azul de la cercha y sus columnas (la aérea solo muestra el cordón claro al costado)',
    ],
}

r3 = lambda v: round(v, 3)
p3 = lambda q: [r3(v) for v in q]
bar = lambda path, look, **k: {'is': 'bar', 'path': [p3(q) for q in path], 'look': look, **k}


def mast(t):
    """El eje del mástil a la parte `t` de su largo: cuánto hacia afuera y a qué alto."""
    return FOOT[0] + (TIP[0] - FOOT[0]) * t, FOOT[1] + (TIP[1] - FOOT[1]) * t


def strip(b):
    """La franja del río junto al tablero (metros del mundo) donde se quitan las casas que inventa el mapa."""
    (x0, z0), (x1, z1) = b['from'], b['to']
    long = math.hypot(x1 - x0, z1 - z0)
    ux, uz = (x1 - x0) / long, (z1 - z0) / long
    a, c = ([v, z0 + (v - x0) * uz / ux] if b['along'] == 0 else [x0 + (v - z0) * ux / uz, v] for v in b['clear'])
    return [[round(q[0] - s * uz * CLEAR, 1), round(q[1] + s * ux * CLEAR, 1)] for q, s in ((a, 1), (c, 1), (c, -1), (a, -1))]


def station():
    """Los cuatro mástiles con sus cables, las ménsulas donde bajan y las dos filas de columnas."""
    lean = math.hypot(TIP[0] - FOOT[0], TIP[1] - FOOT[1])
    n = ((TIP[1] - FOOT[1]) / lean, (FOOT[0] - TIP[0]) / lean)
    outline = [[r3(p[0] + s * w / 2 * n[0]), r3(p[1] + s * w / 2 * n[1])] for p, w, s in ((FOOT, MAST[0], -1), (FOOT, MAST[0], 1), (TIP, MAST[1], 1), (TIP, MAST[1], -1))]
    parts = [bar([(-SPREAD, ENDS, s * SIDE), (SPREAD, ENDS, s * SIDE)], 'cordon', flat=[0.34, 0.34]) for s in (-1, 1)]
    for x in (-SPREAD, SPREAD):
        parts.append({'is': 'box', 'at': [x, r3(ANCHOR[1] - 0.3), 0], 'size': [0.5, 0.42, r3(2 * ANCHOR[0] + 0.3)], 'look': 'cordon', 'open': True})
        parts.append({'is': 'box', 'at': [x, r3(ENDS - 0.75), 0], 'size': [1.1, 0.6, 5.4], 'look': 'cordon', 'open': True})
        for s in (-1, 1):
            parts.append(bar([(x, BED, s * 2.5), (x, ENDS - 0.7, s * 1.9)], 'columna', r=0.42, sides=12, solid=True))
            # Cada mástil es una caja que se afina hacia la punta.
            parts.append({'is': 'plate', 'at': [r3(x - s * MAST[2] / 2), 0, 0], 'turn': 90 * s, 'outline': outline, 'thickness': MAST[2], 'face': 'mastil', 'back': 'mastil', 'edge': 'mastil'})
            top = (x, mast(0.985)[1], s * mast(0.985)[0])
            for d in (-0.35, 0.35):
                parts.append(bar([top, (x + d, ANCHOR[1] + 0.1, s * (ANCHOR[0] - 0.05))], 'cable', r=0.018, sides=4))
    return parts


def wires():
    """Donde no hay vela, un cable une las puntas de cada par de mástiles."""
    out, up = mast(0.97)
    return [bar([(x, up, -out), (x, up, out)], 'cable', r=0.02, sides=4) for x in (-SPREAD, SPREAD)]


def sail():
    """La vela entre los cuatro mástiles: alta en dos esquinas opuestas y baja en las otras dos."""
    ends, parts = [], []
    for x, s, t in ((-1, -1, HIGH), (1, -1, LOW), (1, 1, HIGH), (-1, 1, LOW)):
        out, up = mast(t)
        tie = (x * SPREAD, up, s * (out - 0.1))
        size = math.hypot(tie[0], tie[2])
        corner = tuple(v * (1 - LINK / size) if k != 1 else v for k, v in enumerate(tie))
        ends.append(p3(corner))
        parts.append(bar([corner, tie], 'cable', r=0.05, sides=4))
    return [{'is': 'sail', 'corners': ends, **SAIL, 'look': 'vela', 'under': 'sombra'}, *parts]


def face(n):
    """Una cara de un tramo de la cercha, de `n` paños y centrado en 0: la otra es su reflejo."""
    half = n * BAY / 2
    low = lambda x: BELLY + (ENDS - BELLY) * abs(x) / half
    parts = [bar([(-half, ENDS, SIDE), (0, BELLY, SIDE), (half, ENDS, SIDE)], 'cordon', flat=[0.34, 0.34])]
    for k in range(n + 1):
        x = -half + k * BAY
        look = 'cordon' if abs(x) < PALE * 2 * half else 'cercha'
        parts.append(bar([(x, low(x) + 0.1, SIDE), (x, TOP, SIDE)], look, flat=[0.2, 0.2]))
        if k % 2 == 0:
            parts.append(bar([(x, low(x), 0), (x, low(x), SIDE)], 'cordon', flat=[0.18, 0.18]))
        if k < n:
            look = 'cordon' if abs(x + BAY / 2) < PALE * 2 * half else 'cercha'
            parts.append(bar([(x, low(x) + 0.1, SIDE), (x + BAY, TOP, SIDE)], look, flat=[0.14, 0.2]))
            parts.append(bar([(x, TOP, SIDE), (x + BAY, low(x + BAY) + 0.1, SIDE)], look, flat=[0.13, 0.2]))
    return parts


def lift(x0, x1):
    """El tramo que se levanta: dos vigas entre las plataformas, y el apoyo de cada una."""
    parts = [bar([(x0, -1.05, s * SIDE), (x1, -1.05, s * SIDE)], 'viga', flat=[0.35, 1.0]) for s in (-1, 1)]
    for x in (x0, x1):
        parts.append({'is': 'box', 'at': [x, r3(ENDS - 0.9), 0], 'size': [3.4, 1.1, 8.0], 'look': 'cordon', 'open': True})
        for s in (-1, 1):
            parts.append(bar([(x, BED, s * 2.6), (x, ENDS - 0.9, s * 2.6)], 'pilote', r=0.85, sides=16, solid=True))
    return parts


def flat(x0, x1, z0, z1, look, **k):
    """Una raya pintada en el piso."""
    return {'is': 'slab', 'ring': [{'rect': [r3(x0), r3(z0), r3(x1), r3(z1)]}], 'y': [0, 0.014], 'top': look, 'open': True, 'near': True, **k}


def paint(x0, x1):
    parts = [flat(x0, x1, WALK - STRIPE / 2, WALK + STRIPE / 2, 'amarillo')]
    parts += [flat(x0, x1, s * 1.93 - 0.06, s * 1.93 + 0.06, 'blanco') for s in (-1, 1)]
    n = int((x1 - x0) / (DASH + GAP))
    parts.append(flat(x0, x0 + DASH, LANE - STRIPE / 2, LANE + STRIPE / 2, 'amarillo', repeat={'count': n, 'step': [DASH + GAP, 0, 0]}))
    return parts


def cabin(x):
    """La caseta desde donde se levanta el puente, en su plataforma al costado."""
    return [
        {'is': 'box', 'at': [x, -0.7, -5.2], 'size': [8.0, 0.7, 6.0], 'look': 'cabezal', 'open': True},
        {'is': 'box', 'at': [x, 0, -5.4], 'size': [5.0, 3.2, 4.2], 'look': 'cabina'},
        {'is': 'box', 'at': [x, 1.25, -5.4], 'size': [5.06, 1.1, 4.26], 'look': 'vidrio', 'open': True},
        {'is': 'box', 'at': [x, 3.2, -5.4], 'size': [6.6, 0.22, 5.8], 'look': 'techo', 'open': True},
    ]


def site(b):
    (ax, az), (bx, bz) = b['from'], b['to']
    at = (r3((ax + bx) / 2), r3((az + bz) / 2))
    span = (bx - ax, bz - az)
    turn = r3(math.degrees(math.atan2(span[1], span[0])))
    # De la coordenada del mundo que corre con el puente a su distancia desde el centro.
    along = lambda v: r3((v - at[b['along']]) / span[b['along']] * math.hypot(*span))
    parts = []
    for v in sorted((*b['sails'], *b['bare'])):
        parts.append({'is': 'use', 'module': 'estacion', 'at': [along(v), 0, 0]})
        parts.append({'is': 'use', 'module': 'vela' if v in b['sails'] else 'cables', 'at': [along(v), 0, 0]})
    # Un tramo de cercha entre cada apoyo y el siguiente.
    modules = {'estacion': station(), 'vela': sail(), 'cables': wires()}
    ends = sorted([along(v) for v in (*b['sails'], *b['bare'])] + [along(v) for v in b.get('lift', ())])
    raised = [along(v) for v in b.get('lift', ())]
    for x0, x1 in zip(ends, ends[1:]):
        if [x0, x1] == raised:
            parts += lift(x0, x1)
            continue
        x0, x1 = x0 + (0 if x0 in raised else SPREAD), x1 - (0 if x1 in raised else SPREAD)
        n = round((x1 - x0) / BAY)
        modules.setdefault(f'tramo{n}', face(n))
        parts += [{'is': 'use', 'module': f'tramo{n}', 'at': [r3((x0 + x1) / 2), 0, 0], **m} for m in ({}, {'mirror': True})]
    parts += paint(*map(along, b['paint']))
    if 'cabin' in b:
        parts += cabin(along(b['cabin']))
    data = {
        'name': b['name'],
        'generated': 'config/sites/puentes-santay/build.py',
        'sources': SOURCES[b['file']],
        'origin': list(at),
        'clear': [strip(b)],
        'near': 650,
        'wall': 0.3,
        'finishes': {'pintura': {'roughness': 0.45, 'metalness': 0.0}, 'lona': {'roughness': 0.85, 'metalness': 0.0}},
        'looks': LOOKS,
        'modules': modules,
        'buildings': [{'id': b['file'], 'base': DECK, 'at': list(at), 'turn': turn, 'parts': parts}],
    }
    used = json.dumps([data['modules'], parts])
    data['looks'] = {k: v for k, v in LOOKS.items() if f'"{k}"' in used}
    row = lambda p: json.dumps(p, ensure_ascii=False)
    body = []
    for k, v in data.items():
        if k == 'buildings':
            head = {a: c for a, c in v[0].items() if a != 'parts'}
            body.append('"buildings": [\n  ' + row(head)[:-1] + ', "parts": [\n' + ',\n'.join('    ' + row(p) for p in parts) + ']}]')
        elif k == 'modules':
            body.append('"modules": {\n' + ',\n'.join(f'  "{m}": [\n' + ',\n'.join('    ' + row(p) for p in ps) + ']' for m, ps in v.items()) + '}')
        else:
            body.append(f'"{k}": {row(v)}')
    out = ROOT / 'config/sites' / (b['file'] + '.json')
    out.write_text('{\n' + ',\n'.join(body) + '\n}\n')
    print(out.relative_to(ROOT), at, turn, len(parts), 'piezas')


if __name__ == '__main__':
    for bridge in BRIDGES:
        site(bridge)
