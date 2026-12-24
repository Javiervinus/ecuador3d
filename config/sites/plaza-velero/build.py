#!/usr/bin/env python3
"""La plaza redonda, la cubierta en abanico y el paseo al pie del Puente del Velero (tipo `pavilion`).

  python3 config/sites/plaza-velero/build.py      (sin dependencias; escribe config/sites/plaza-velero.json y config/grounds/plants/plaza-velero.json)

Planta: aérea de Esri (solo para medir), que ahí calza con el puente y las casas de los datos. Alturas: cuatro fotos de carro de kaart_2, con su giro y
su foco (tools/details/rayos.py), ±0,4 m. Marco: metros del mundo desde (-3180, 1600), x al este y z al sur; las alturas, las del mundo.
"""
import json
import math
import pathlib
import random

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT, PLANTS = ROOT / 'config/sites/plaza-velero.json', ROOT / 'config/grounds/plants/plaza-velero.json'
AT = (-3180, 1600)
LEVEL = 2.37  # el piso junto al agua
SLOPE = (2.13, 0.0232, 0.02)  # y hacia la calle, el terreno de ahí: alto en el origen y cuánto sube por metro al este y al sur
DISC, RIM = (-6.4, 9.3), 10.5  # la plaza redonda
STAGE, RIBS = (-5.4, 9.4), 4.7  # la tarima y las costillas de madera que la rodean
FAN, INNER, OUTER, ROOF = (5, 65), 13.6, 27.0, 6.35  # la cubierta: de qué ángulo a cuál (0 = este, hacia el norte), sus radios y su alto sobre el piso
MASTS = [(r, a) for r in (16.8, 23.5) for a in (13.5, 27.5, 41, 55.5)]
GATE = [(21, 17.8), (21, 14), (21, 10.2)]
# El paseo hacia el sur: el eje de la ciclovía de los datos, que se cambia por este piso.
WALK = [(1.6, 16.2, 2.43), (-2.8, 18.2, 2.35), (-6.9, 20.9, 2.31), (-10.9, 23.7, 2.28), (-14.6, 26.8, 2.26), (-18.2, 30.1, 2.26), (-21.8, 33.5, 2.27), (-24.9, 37.2, 2.31), (-28.1, 40.9, 2.35), (-31.2, 44.7, 2.4), (-34.3, 48.4, 2.46), (-37.4, 52.2, 2.52), (-40.6, 55.9, 2.58), (-43.7, 59.7, 2.65), (-46.8, 63.4, 2.73)]

LOOKS = {
    'losa': {'color': '#8f8a84', 'pattern': 'blocks', 'scale': [1.25, 2.5]},
    'ladrillo': {'color': '#a5695a', 'pattern': 'pavers'},
    'grada': {'color': '#b9b2a6', 'pattern': 'stucco'},
    'canto': {'color': '#a39d93', 'pattern': 'stucco'},
    'celeste': {'color': '#4fa9bd', 'pattern': 'stucco'},
    'muro': {'color': '#c0c1bb', 'pattern': 'stucco'},
    'tabla': {'color': '#77706a', 'pattern': 'tiles', 'scale': [2.67, 0.2]},
    'madera': {'color': '#8a4a2e'},
    'tuboBlanco': {'color': '#dcdcd6'},
    'azul': {'color': '#1d2236'},
    'lamina': {'color': '#2a2f3f', 'pattern': 'corrugated'},
    'crema': {'color': '#d9d2bd', 'pattern': 'corrugated'},
    'varilla': {'color': '#8f969c'},
    'poste': {'color': '#6b2f28', 'pattern': 'stucco'},
    'acero': {'color': '#b9bcbb', 'finish': 'galvanizado'},
    'plancha': {'color': '#9b9d9b', 'finish': 'galvanizado'},
    'ocre': {'color': '#c9912c'},
    'cabeza': {'color': '#2c2d30'},
    'foco': {'color': '#eef0ea', 'glow': {'color': '#ffe9d2', 'intensity': 2.4}},
}

r3 = lambda v: round(v, 3)
box = lambda at, size, look, **k: {'is': 'box', 'at': [r3(v) for v in at], 'size': [r3(v) for v in size], 'look': look, **k}
bar = lambda path, look, **k: {'is': 'bar', 'path': [[r3(v) for v in p] for p in path], 'look': look, **k}
turned = lambda at, profile, look, **k: {'is': 'turned', 'at': [r3(v) for v in at], 'profile': [[r3(a), r3(b)] for a, b in profile], 'look': look, **k}
steel = lambda path, height=1.0: {'is': 'rail', 'path': [[r3(v) for v in p] for p in path], 'height': height, 'post': {'every': 2.0, 'size': [0.05, 0.05], 'look': 'acero'}, 'lines': {'at': [0.16, 0.34, 0.52, 0.7], 'r': 0.014, 'look': 'acero'}, 'cap': {'r': 0.03, 'look': 'acero'}}


def polar(r, a, c=DISC):
    """Un punto a `r` m del centro de la plaza: 0 grados al este, 90 al norte."""
    return c[0] + r * math.cos(math.radians(a)), c[1] - r * math.sin(math.radians(a))


def ground(x, z):
    """El piso: a nivel junto al agua, y hacia la calle, el del terreno."""
    return max(LEVEL, SLOPE[0] + SLOPE[1] * x + SLOPE[2] * z)


def slab(ring, y, look, side='canto', thick=0.5, **k):
    return {'is': 'slab', 'ring': [[r3(x), r3(z)] for x, z in ring], 'y': [r3(y - thick), r3(y)], 'top': look, 'side': side, 'bottom': 'canto', **k}


def paving(ring, look, thick):
    """Un piso que sigue al terreno: la parte a nivel, y la que sube hacia la calle de una pieza, que se pisa como el terreno que tiene debajo."""
    crease = lambda p: SLOPE[0] + SLOPE[1] * p[0] + SLOPE[2] * p[1] - LEVEL
    def half(sign):
        out = []
        for p, q in zip(ring, ring[1:] + ring[:1]):
            a, b = crease(p) * sign, crease(q) * sign
            if a >= 0:
                out.append(p)
            if a * b < 0:
                out.append((p[0] + (q[0] - p[0]) * a / (a - b), p[1] + (q[1] - p[1]) * a / (a - b)))
        return out
    parts, low, high = [], half(-1), half(1)
    if len(low) > 2:
        parts.append(slab(low, LEVEL, look, thick=thick))
    if len(high) > 2:
        parts.append({**slab(high, SLOPE[0], look, thick=thick), 'slope': list(SLOPE[1:]), 'open': True})
    return parts


def floors():
    parts = []
    # De la calle al portón, y del portón hacia la plaza.
    parts += paving([(35.5, 8.6), (36.6, 20.2), (22.4, 18.2), (21, 18.2), (10.6, 18.6), (4.5, 20.5), (-1.5, 12.0), (2.5, 4.0), (8.2, 7.9), (21, 9.6), (29, 8.6)], 'losa', 0.4)
    # El paseo: su piso, a los dos lados del eje, y el muro celeste hacia el agua.
    left, right = [], []
    for k, (x, z, _) in enumerate(WALK):
        (x0, z0, _), (x1, z1, _) = WALK[max(0, k - 1)], WALK[min(len(WALK) - 1, k + 1)]
        run = math.hypot(x1 - x0, z1 - z0)
        nx, nz = -(z1 - z0) / run, (x1 - x0) / run  # hacia el agua es el lado contrario
        water = 5.4 if x < -8 else 2.5
        left.append((x + nx * -3.6, z + nz * -3.6))
        right.append((x + nx * water, z + nz * water))
    for k in range(len(WALK) - 1):
        y = max(LEVEL, max(WALK[k][2], WALK[k + 1][2]) + 0.06)
        parts.append(slab([left[k], left[k + 1], right[k + 1], right[k]], y, 'losa', thick=0.4))
        if WALK[k][0] < -10:
            a, b = right[k], right[k + 1]
            parts.append(bar([[a[0], y - 0.9, a[1]], [b[0], y - 0.9, b[1]]], 'celeste', flat=[0.3, 2.0]))
    # La plaza redonda, de ladrillo, con su borde claro y el muro que baja al agua.
    parts.append({'is': 'slab', 'ring': [{'arc': [*DISC, RIM - 0.02, 0, 360, 48]}], 'y': [LEVEL - 0.4, LEVEL + 0.01], 'top': 'ladrillo', 'side': 'canto', 'bottom': 'canto'})
    parts.append(turned([DISC[0], -1.6, DISC[1]], [[RIM - 0.6, 0], [RIM, 0], [RIM, LEVEL + 1.6 + 0.02], [RIM - 0.6, LEVEL + 1.6 + 0.02]], 'grada', sides=48))
    # El piso de la cubierta, hasta el borde del agua por el oeste.
    a0, a1 = FAN[0] - 3, FAN[1] + 8
    ring = [polar(OUTER - 0.6, a0 + (a1 - a0) * k / 14) for k in range(15)] + [polar(RIM - 0.3, a1 - (a1 - a0) * k / 8) for k in range(9)]
    parts += paving(ring, 'losa', 0.5)
    # Donde el piso de la cubierta sube y ya no hay terreno debajo, se pisa en cuadros.
    solids, size = [], 1.5
    for i in range(20):
        for j in range(12):
            x, z = 4 + size * i, -20 + size * j
            r, a = math.hypot(x - DISC[0], z - DISC[1]), math.degrees(math.atan2(DISC[1] - z, x - DISC[0]))
            if RIM < r < OUTER and a0 < a < a1 and ground(x, z) > LEVEL:
                solids.append({'box': [r3(x), r3(z), size / 2, size / 2, 0], 'y': [r3(ground(x, z) - 0.4), r3(ground(x, z))], 'floor': True})
    return parts, solids


def stage():
    """La tarima, tres gradas más alta que la plaza, y las costillas de madera que se cierran arriba como el casco de una barca, con sus tubos blancos."""
    parts = []
    for k in range(3):
        parts.append({'is': 'slab', 'ring': [{'arc': [*STAGE, 6.5 - 0.42 * k, 0, 360, 40]}], 'y': [r3(LEVEL + 0.15 * k - 0.05), r3(LEVEL + 0.15 * (k + 1))], 'top': 'grada' if k < 2 else 'tabla', 'side': 'grada', 'bottom': 'grada'})
    floor = LEVEL + 0.45
    # Abiertas hacia la cubierta (norte) y hacia el portón (este); las más altas, en el medio de cada lado.
    sides = [(200, 268, 5), (288, 344, 4), (100, 176, 5)]
    def rib(a, high, t):
        """Un punto de la costilla: sale un poco hacia afuera y se cierra hacia adentro."""
        r = RIBS + 0.42 * math.sin(math.pi * min(1, t * 1.25)) - 1.5 * t ** 2.4
        x, z = polar(r, a, STAGE)
        return [r3(x), r3(floor + high * t), r3(z)]
    for lo, hi, n in sides:
        ribs = [(lo + (hi - lo) * k / (n - 1), 3.1 + 2.8 * math.sin(math.pi * (k + 0.6) / (n + 0.2))) for k in range(n)]
        for a, high in ribs:
            parts.append(bar([rib(a, high, t / 8) for t in range(9)], 'madera', flat=[0.13, 0.3]))
            x, z = polar(RIBS, a, STAGE)
            parts.append(turned([x, floor - 0.02, z], [[0.32, 0], [0.32, 0.12], [0, 0.12]], 'grada', sides=8))
        for (a, ha), (b, hb) in zip(ribs, ribs[1:]):
            for level in range(1, 8):
                y = 0.55 * level
                if y < min(ha, hb) - 0.25:
                    parts.append(bar([rib(a, ha, y / ha), rib(b, hb, y / hb)], 'tuboBlanco', r=0.03, sides=5, near=True))
    return parts


def canopy():
    """La cubierta: una lámina en abanico, plana, que cuelga de ocho pares de tubos azules con sus tensores."""
    a0, a1 = FAN
    top = LEVEL + ROOF
    ring = [polar(OUTER, a0 + (a1 - a0) * k / 16) for k in range(17)] + [polar(INNER, a1 - (a1 - a0) * k / 12) for k in range(13)]
    parts = [slab(ring, top, 'crema', side='azul', thick=0.24, floor=False)]
    parts[0]['bottom'] = 'lamina'
    for k in range(6):  # las vigas que se ven por debajo
        r = INNER + 1.2 + (OUTER - INNER - 2.4) * k / 5
        parts.append(bar([[*(p := polar(r, a0 + 1 + (a1 - a0 - 2) * j / 10))[:1], top - 0.32, p[1]] for j in range(11)], 'azul', flat=[0.1, 0.18], near=True))
    for r, a in MASTS:
        big = r > 20
        x, z = polar(r, a)
        foot, high = ground(x, z) - 0.05, top + (2.6 if big else 2.4)
        tx, tz = -math.sin(math.radians(a)), -math.cos(math.radians(a))  # a lo largo del arco
        for s in (-1, 1):
            parts.append(turned([x + s * tx * 0.24, foot, z + s * tz * 0.24], [[0.115, 0], [0.115, r3(high - foot)], [0, r3(high - foot)]], 'azul', sides=12, solid=True))
        collar = high - 0.78
        parts.append({'is': 'group', 'at': [r3(x), r3(collar), r3(z)], 'turn': r3(90 - a), 'parts': [box([0, -0.06, 0], [0.98, 0.12, 0.3], 'azul', open=True), box([0, -0.02, 0], [0.4, 0.05, 0.62], 'azul', open=True)]})
        for u, v in ((1, 1), (1, -1), (-1, 1), (-1, -1)):
            end = polar(r + 1.9 * v, a + math.degrees(2.0 * u / r))
            parts.append(bar([[x + tx * u * 0.42, collar, z + tz * u * 0.42], [end[0], top + 0.02, end[1]]], 'varilla', r=0.02, sides=5, near=True))
        # Las dos lámparas de cada par, bajo la lámina.
        for u in (-1, 1):
            at = [x + tx * u * 0.62, top - 0.95, z + tz * u * 0.62]
            parts.append(bar([[x + tx * u * 0.3, top - 1.0, z + tz * u * 0.3], at], 'azul', r=0.025, sides=5, near=True))
            parts.append(box([at[0], at[1], at[2]], [0.34, 0.1, 0.34], 'cabeza', open=True, near=True))
            parts.append(box([at[0], at[1] + 0.1, at[2]], [0.26, 0.02, 0.26], 'foco', open=True, near=True))
        if big:  # el tensor que amarra el borde de la lámina al pie del mástil
            edge = polar(OUTER - 0.4, a + 3)
            parts.append(bar([[edge[0], top - 0.2, edge[1]], [x, foot + 0.4, z]], 'varilla', r=0.03, sides=5))
    return parts


def gate():
    """El portón: tres postes granates con capuchón de acero, sus hojas abiertas de barrotes y un paño de plancha a cada lado."""
    parts = []
    for x, z in GATE:
        y = ground(x, z)
        parts.append(turned([x, y - 0.1, z], [[0.21, 0], [0.21, 2.95]], 'poste', sides=16, solid=True))
        parts.append(turned([x, y + 2.85, z], [[0.22, 0], [0.22, 0.3], [0, 0.3]], 'acero', sides=16))
    for (x, z), d in zip(GATE, (-1, -1, 1)):
        y = ground(x, z)
        xs = [x - 0.35 - 0.155 * k for k in range(11)]
        for u in xs:
            parts.append(bar([[u, y + 0.08, z + d * 0.28], [u, y + 2.02, z + d * 0.28]], 'acero', flat=[0.045, 0.045], near=True))
        for up in (0.25, 1.75):
            parts.append(bar([[xs[0], y + up, z + d * 0.28], [xs[-1], y + up, z + d * 0.28]], 'acero', flat=[0.05, 0.06], solid=up < 1))
    for z0, z1 in ((18.15, 21.3), (7.6, 9.85)):
        y, mid = ground(21, (z0 + z1) / 2), (z0 + z1) / 2
        parts.append(box([21, y - 0.3, mid], [0.3, 0.62, z1 - z0], 'celeste'))
        for k in range(2):
            parts.append(box([21, y + 0.34 + 1.07 * k, mid], [0.22, 1.05, z1 - z0], 'plancha'))
    return parts


def edges():
    """Lo que ataja: el muro claro de la calle, y las barandas de acero al agua."""
    parts = []
    wall = [(33.6, -8.8), (36.4, -3.6), (38.0, 2.5), (38.5, 9.0), (38.2, 15.0), (37.3, 21.6)]  # hasta la casa del sur queda un paso de 1,2 m: cabe la gente, no el carro
    for p, q in zip(wall, wall[1:]):
        a, b = [p[0], ground(*p), p[1]], [q[0], ground(*q), q[1]]
        parts.append(bar([[a[0], a[1] + 0.2, a[2]], [b[0], b[1] + 0.2, b[2]]], 'muro', flat=[0.34, 1.2], solid=True))
    rim = [polar(RIM - 0.55, a) for a in range(75, 247, 9)]
    parts.append(steel([[x, LEVEL, z] for x, z in rim]))
    # Alrededor de la cubierta: por el arco de afuera y por la punta del agua.
    arc = [polar(OUTER - 0.9, 4 + 6.0 * k) for k in range(12)]
    parts.append(steel([[x, ground(x, z), z] for x, z in arc] + [[*(p := polar(17, 71))[:1], LEVEL, p[1]], [*(p := polar(RIM - 0.55, 75))[:1], LEVEL, p[1]]]))
    # Al final del paseo, bolardos: pasa la gente, no el carro.
    (x, z, y), (x0, z0, _) = WALK[-1], WALK[-2]
    run = math.hypot(x - x0, z - z0)
    for k in range(-2, 4):
        side = 1.45 * k
        parts.append(turned([x - (z - z0) / run * side, y, z + (x - x0) / run * side], [[0.1, 0], [0.1, 0.78], [0.07, 0.84], [0, 0.85]], 'cabeza', sides=10, solid=True))
    return parts


def lamp(x, z):
    """El poste ocre de dos brazos con reflectores negros."""
    y = ground(x, z)
    parts = [turned([x, y - 0.05, z], [[0.16, 0], [0.16, 0.6], [0.11, 0.7], [0.09, 6.2], [0, 6.2]], 'ocre', sides=10, solid=True)]
    for s in (-1, 1):
        parts.append(bar([[x + s * 0.12, y + 4.9, z], [x + s * 0.16, y + 6.6, z], [x + s * 0.62, y + 7.05, z]], 'ocre', r=0.06, sides=6))
        parts.append(box([x + s * 0.72, y + 6.98, z], [0.42, 0.22, 0.34], 'cabeza', open=True))
        parts.append(box([x + s * 0.72, y + 6.96, z], [0.34, 0.025, 0.28], 'foco', open=True))
    return parts


FLOORS, SOLIDS = floors()
LAMPS = [(5.8, 19.6), (-13.0, 30.0), (-31.6, 51.6)]
file = {
    'name': 'Plaza redonda y cubierta del Malecón del Salado, junto al Puente del Velero',
    'generated': 'config/sites/plaza-velero/build.py',
    'sources': [
        'Forma, color y alturas: fotos de kaart_2 en Mapillary, 2023-04-12, CC BY-SA 4.0 (1115190609434673, 6480338282062527, 247430351126266, 976743646825804), con sus difuminados. Alturas ±0,4 m',
        'Planta: aérea de Esri World Imagery (solo para medir); el paseo sigue la ciclovía 382 de los datos (OpenStreetMap)',
        'Estimado: cuántas costillas hay y su curva, las gradas de la tarima, el dibujo del piso y las luces',
    ],
    'origin': list(AT),
    'replaces': [[-3194.6, 1626.8]],
    'clear': [[[AT[0] + x, AT[1] + z] for x, z in ((24, -8), (24, 9), (8, 16), (-8, 24), (-22, 12), (-12, -12), (6, -20))]],
    'near': 190,
    'wall': 0.3,
    'finishes': {'galvanizado': {'roughness': 0.42, 'metalness': 0.55}},
    'looks': LOOKS,
    'buildings': [
        {'id': name, 'base': 0, 'at': list(AT), 'turn': 0, 'parts': parts, **({'solids': SOLIDS} if name == 'pisos' else {})}
        for name, parts in (('pisos', FLOORS), ('tarima', stage()), ('cubierta', canopy()), ('porton', gate()), ('bordes', edges()), ('postes', [p for at in LAMPS for p in lamp(*at)]))
    ],
    'lights': [],
}


def tidy(v):
    if isinstance(v, float):
        v = round(v, 4)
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

# Las matas: el seto de ixora entre la vereda del puente y el portón, y las de hoja larga junto al muro de la entrada.
rnd, plants = random.Random('plaza'), {}
def put(kind, x, z, wide, high=0):
    plants.setdefault(kind, []).append([round(AT[0] + x, 2), round(AT[1] + z, 2), rnd.randrange(360), wide, high, 0])
for k in range(13):
    for row in range(3):
        put('ixora', 21.4 + 0.75 * k + rnd.uniform(-0.1, 0.1), 6.9 - 0.95 * row - 0.05 * k + rnd.uniform(-0.1, 0.1), rnd.randrange(10, 13), rnd.randrange(9, 12))
for k in range(9):
    put('matorral', 24.5 + rnd.uniform(-2.5, 2.5), -4.5 + 1.0 * k + rnd.uniform(-0.3, 0.3) - 4.0 * (k > 6), rnd.randrange(11, 16), rnd.randrange(9, 13))
for k in range(14):
    put('ginger', 22.6 + 0.95 * k, 19.0 + 0.16 * k + rnd.uniform(-0.12, 0.12), rnd.randrange(9, 12), rnd.randrange(9, 13))
PLANTS.write_text('{"note": "Lo escribe config/sites/plaza-velero/build.py. De la foto: dónde van y su alto (±0,3 m); estimado: la especie de las matas de atrás.", "plants": {\n' + ',\n'.join(f'  "{k}": {one(v)}' for k, v in sorted(plants.items())) + '\n}}\n')
json.loads(PLANTS.read_text())
