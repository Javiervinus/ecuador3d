#!/usr/bin/env python3
"""Borde del parterre de la avenida Samborondón (km 1,5 a 2,5): bordillo amarillo, grava roja con medias lunas blancas,
el seto que la cierra y las palmas del medio.

  python3 pipeline/plan_verge.py      (sin dependencias; escribe config/avenues/samborondon-verge.json y config/grounds/plants/samborondon.json)

Cada tramo se da por las `z` donde empieza y termina y el lado del parterre; el anillo va del medio del parterre (la
línea de los postes de luz) hasta pasado su bordillo, y el shader lo recorta con el bordillo del juego. El seto va a
`depth` m de ese mismo bordillo (pipeline/planting/avenida-samborondon-curbs.json).
"""
import json
import math
import pathlib
import random
import re

ROOT = pathlib.Path(__file__).resolve().parent.parent
LAMPS = [p[:2] for p in json.loads((ROOT / 'config/avenues/samborondon-poles.json').read_text())['lamps']]
STEP, OUT = 20.0, 12.0

# (lado, z del sur, z del norte, centro de una media luna, período, cuánto entra). Medido en la imagen satelital de Esri (2025-05); los dos
# primeros del este, en obras en esa imagen, son los de las fotos de 2023 (3400260546914138 y 986217702325808; 1131004801628136 y 773479344191235).
BEDS = [
    ('e', -4040, -4141, -4117.0, 20.0, 2.2), ('e', -4690, -4812, -4697.0, 20.0, 2.6),
    ('w', -4028, -4186, -4048.0, 20.0, 1.9), ('e', -4141, -4186, -4151.0, 20.0, 1.9),
    ('w', -4388, -4437, -4398.0, 15.0, 1.9), ('e', -4388, -4437, -4403.0, 15.0, 1.9),
    ('e', -4437, -4572, -4455.0, 19.9, 3.3),
    ('w', -4686, -4785, -4707.0, 20.0, 2.6),
]
# Amarillo donde se ve en las fotos (Mapillary, kaart_2, 2023-04-14), cada tramo hasta medio camino de la primera foto donde ya no está.
PAINT = [
    ('e', -4030, -4410, '986217702325808, 3400260546914138, 953594232438050, 247742064488902, 810006490456401'),
    ('e', -4600, -4812, '758215392637671, 1131004801628136, 773479344191235'),
    ('e', -4890, -4965, '971514353854658'),
    ('w', -4285, -4360, '1248828245764537'),
    ('w', -4600, -4680, '607939804552078'),
    ('w', -4900, -4965, '6427511243966091'),
]
# La vereda de Samborondón Plaza: entre estas x.
PLAZA = (984.0, 1001.0, -4086.0, -4178.0)


def mid(z):
    for (x0, z0), (x1, z1) in zip(LAMPS, LAMPS[1:]):
        if z0 >= z >= z1:
            return x0 + (x1 - x0) * (z0 - z) / (z0 - z1)
    raise SystemExit(f'fuera de los postes: {z}')


def strip(side, a, b):
    n = max(1, round((a - b) / STEP))
    zs = [a + (b - a) * k / n for k in range(n + 1)]
    out = OUT if side == 'e' else -OUT
    line = [(mid(z), z) for z in zs] + [(mid(z) + out, z) for z in reversed(zs)]
    return [round(v, 1) for p in line for v in p]


x0, x1, z0, z1 = PLAZA
file = {
    'source': 'Grava roja con medias lunas blancas: imagen satelital de Esri (Maxar, 2025-05) y Mapillary, kaart_2, 2023-04-14, CC BY-SA 4.0. Bordillo amarillo: las mismas fotos (sus números, en cada tramo); la imagen satelital no llega a mostrar si sigue pintado. Lo escribe pipeline/plan_verge.py.',
    'look': {
        'depth': 3.3, 'red': '#93523f', 'white': '#cfc8ba', 'grain': {'size': 0.055, 'contrast': 0.5},
        'paint': {'color': '#c9921c', 'chips': 0.7},
    },
    'beds': [{'ring': strip(s, a, b), 'white': {'centre': c, 'period': p, 'depth': d}} for s, a, b, c, p, d in BEDS],
    'paint': [{'photos': photos, 'ring': strip(s, a, b)} for s, a, b, photos in PAINT]
    + [{'photos': '3513325445623618, 973923163781221, 634497848563261', 'ring': [x0, z0, x1, z0, x1, z1, x0, z1]}],
}
text = json.dumps(file, ensure_ascii=False, indent=1)
text = re.sub(r'\[\s*((?:-?[\d.]+)(?:,\s*-?[\d.]+)*)\s*\]', lambda m: '[' + re.sub(r'\s*\n\s*', ' ', m.group(1)) + ']', text)
(ROOT / 'config/avenues/samborondon-verge.json').write_text(text + '\n')
print(len(file['beds']), 'franjas,', len(file['paint']), 'tramos amarillos')

# ------------------------------------------------------------------ las plantas

CURBS = json.loads((ROOT / 'pipeline/planting/avenida-samborondon-curbs.json').read_text())
TREES = [t['trees'][o:o + 2] for t in json.loads((ROOT / 'config/avenues/samborondon.json').read_text())['tiles'] for o in range(0, len(t['trees']), 4)]
RAISE = round(json.loads((ROOT / 'config/pavement.json').read_text())['raise']['height'] * 100)
seed = random.Random('parterre samborondon')

# Palmas reales del parterre: `z` de cada sombra en la imagen satelital de Esri (2025-05, ±1 m); -4734 y -4744, por la foto 773479344191235.
PALMS = [-3979, -4015, -4123, -4156, -4200, -4225, -4236, -4248, -4297, -4331, -4368, -4392, -4435, -4462, -4539, -4561, -4597, -4632,
         -4644, -4656, -4679, -4734, -4744, -4800, -4872, -4894]
# Frente a Samborondón Plaza: x, z y alto (m) de las palmas reales de la vereda, y las de copa ancha de su entrada sur (por la misma imagen y la foto 3513325445623618).
WALK = [(984.6, -4110.0, 16.5), (983.6, -4136.0, 16.0), (984.0, -4142.0, 17.0), (984.4, -4149.0, 16.0)]
ENTRY = [(978.0, -4066.0, 9.5), (981.0, -4070.5, 10.5), (980.5, -4084.0, 9.0)]
HEDGE = {'behind': 0.35, 'every': 0.95, 'red': 0.28}


def curb(side, z):
    k = min(max((z - CURBS['z']) / CURBS['step'], 0), len(CURBS['west']) - 1.001)
    row = CURBS['west' if side == 'w' else 'east']
    return row[int(k)] + (row[int(k) + 1] - row[int(k)]) * (k - int(k))


turn = lambda: seed.randrange(360)
plants = {'palma_real': [], 'coco': [], 'seto': [], 'ixora': []}
for z in PALMS:
    # Dentro del margen de la medida, donde más lejos queda de un árbol o de un poste.
    clear = lambda q: min(math.dist((mid(q), q), p) for p in TREES + LAMPS)
    z = max((z + d / 4 for d in range(-6, 7)), key=clear)
    plants['palma_real'].append([round(mid(z), 1), round(z, 1), turn(), round(seed.uniform(50, 58)), round(seed.uniform(96, 112)), RAISE])
plants['palma_real'] += [[x, z, turn(), 68, round(h * 10)] for x, z, h in WALK]
plants['coco'] = [[x, z, turn(), 82, round(h * 10)] for x, z, h in ENTRY]
for side, a, b, *_ in BEDS:
    inside = (file['look']['depth'] + HEDGE['behind']) * (1 if side == 'w' else -1)
    z, red, left = a - 0.6, 0, seed.randrange(5, 11)
    while z > b + 0.6:
        x = curb(side, z) + inside
        # Bloques de 5 a 10 m con un claro de césped entre uno y otro.
        left -= 1
        if left < 0:
            left, red = seed.randrange(5, 11), 0
            z -= HEDGE['every'] * seed.uniform(1.2, 2.2)
            continue
        # La ixora va por tramos, no salteada.
        red = red - 1 if red else (seed.randrange(3, 8) if seed.random() < HEDGE['red'] / 5 else 0)
        if red:
            plants['ixora'].append([round(x, 1), round(z, 1), turn(), round(seed.uniform(10, 12)), 0, RAISE])
        else:
            plants['seto'].append([round(x, 1), round(z, 1), round(math.degrees(math.atan2(1, (curb(side, z - 5) - curb(side, z + 5)) / 10))) + seed.randrange(-4, 5), 11, 0, RAISE])
        z -= HEDGE['every']
note = 'Lo escribe pipeline/plan_verge.py. Palmas: imagen satelital de Esri (Maxar, 2025-05) y Mapillary, kaart_2, 2023-04-14, CC BY-SA 4.0. Estimado: el largo exacto del seto, dónde florece y el alto de cada palma (±1 m).'
rows = lambda name: f'  "{name}": [' + ', '.join(json.dumps(p) for p in plants[name]) + ']'
(ROOT / 'config/grounds/plants/samborondon.json').write_text('{"note": ' + json.dumps(note, ensure_ascii=False) + ', "plants": {\n' + ',\n'.join(rows(n) for n in plants) + '\n}}\n')
print({k: len(v) for k, v in plants.items()})
