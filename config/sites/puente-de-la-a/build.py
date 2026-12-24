#!/usr/bin/env python3
"""El arco del Puente de la A, sobre el Estero Salado (tipo `pavilion`).

  python3 config/sites/puente-de-la-a/build.py      (sin dependencias; escribe config/sites/puente-de-la-a.json)

Un arco de cajón de acero blanco cruza las dos calzadas en diagonal, de orilla a orilla del tablero. A cada lado, un tubo curvo nace en
la otra punta, sube, baja hasta el borde del tablero y vuelve a subir para apoyarse en el arco; entre el arco y cada tubo, un abanico de
tirantes. La figura es igual si se la gira media vuelta: aquí se describe el lado sur y el norte es su giro.
Medidas: siete fotos de Mapillary a la vez (posición y giro de cada cámara, y las curvas, por mínimos cuadrados), con 5 píxeles de error
de 2.048. El tablero del juego es más ancho que el real: lo que pasa por fuera de la baranda se corre hacia afuera otro tanto.
Marco: x hacia el este, por la calle; z hacia el sur, cruzándola; las alturas, desde la calzada (3,8 en el mundo).
"""
import json
import math
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT = ROOT / 'config/sites/puente-de-la-a.json'
AT, TURN, DECK = (-4804.48, 4820.43), -23.14, 3.8

HALF, CROWN, POWER = (43.3, 12.6), 16.47, 2.28  # del centro a cada pie, lo que sube el eje del arco y qué tan llena es su curva
BOX = (0.72, 1.3)  # el cajón: ancho y peralte
LATTICE = 3.0  # hasta esta altura los costados del arco son una celosía
FOOT = -1.3  # hasta dónde bajan las patas, bajo la calzada
TUBE = 0.21  # radio del tubo curvo
# El eje del tubo sur: pie, cumbre, el punto más bajo por fuera de la baranda y el apoyo en el arco.
ARM = [(-46.4, 14.1, FOOT), (-37.4, 11.2, 5.0), (-28.9, 9.4, 9.1), (-18.5, 8.0, 11.9), (-10.7, 8.2, 10.9), (1.9, 10.2, 7.2), (8.6, 11.7, 4.0), (14.6, 12.3, 1.75), (17.6, 12.1, 1.8), (20.1, 11.2, 3.0), (23.1, 9.6, 5.5), (25.4, 8.2, 8.7), (26.5, 7.71, 10.8)]
# Los tirantes: en el arco, uno cada 2,05 m; en el tubo se van abriendo hacia el apoyo (metros por su eje, desde el pie).
ON_ARCH, STEP = 28.1, 2.05
ON_ARM = [23.6]
for step in [1.75] * 9 + [2.0, 2.3, 2.6, 2.9, 3.1, 3.2, 3.1, 3.0, 2.9, 2.8, 2.6, 2.5, 2.3, 2.2]:
    ON_ARM.append(ON_ARM[-1] + step)
TIE, LINK = 0.085, 0.022  # radios del tirante y de la cadena de sus puntas
FLOODS = [4, 11, 17, 23, 28.5, 34, 39.5, 45]  # los reflectores, sobre el tubo
# Los postes de los datos que caen bajo el arco: en las fotos no hay ninguno entre los dos pies. Su luz queda, que es la de los reflectores.
POSTS = [(-4781.9, 4803.0), (-4810.1, 4823.3), (-4844.2, 4830.2), (-4806.7, 4830.4), (-4778.3, 4810.2)]

LOOKS = {
    'blanco': {'color': '#c8c9c4', 'finish': 'pintura'},
    'cadena': {'color': '#8e908e'},
    'reflector': {'color': '#26282a'},
    'lente': {'color': '#cfd6d8', 'glow': {'color': '#fff1d6', 'intensity': 1.6}},
    'zapata': {'color': '#9b9790', 'pattern': 'stucco'},
}

r3 = lambda v: round(v, 3)
bar = lambda path, look, **k: {'is': 'bar', 'path': [[r3(x), r3(y), r3(z)] for x, z, y in path], 'look': look, **k}
turned = lambda p: (-p[0], -p[1], p[2])


def along(line):
    run = [0]
    for a, b in zip(line, line[1:]):
        run.append(run[-1] + math.dist(a, b))
    return run


def at(line, run, s):
    k = max(1, next((i for i, v in enumerate(run) if v >= s), len(run) - 1))
    f = (s - run[k - 1]) / (run[k] - run[k - 1])
    return tuple(a + (b - a) * f for a, b in zip(line[k - 1], line[k]))


def spline(points, n=7):
    """Catmull-Rom centrípeta: pasa por todos los puntos sin ondas en los codos cerrados."""
    sub = lambda a, b, k=1.0: tuple((x - y) * k for x, y in zip(a, b))
    add = lambda *v: tuple(map(sum, zip(*v)))
    p = [sub(points[0], sub(points[1], points[0])), *points, add(points[-1], sub(points[-1], points[-2]))]
    d = [math.sqrt(math.dist(a, b)) for a, b in zip(p, p[1:])]
    out = []
    for i in range(1, len(p) - 2):
        a, b, c = d[i - 1:i + 2]
        m1 = add(sub(p[i], p[i - 1], b / a), sub(p[i + 1], p[i - 1], -b / (a + b)), sub(p[i + 1], p[i]))
        m2 = add(sub(p[i + 1], p[i]), sub(p[i + 2], p[i], -b / (b + c)), sub(p[i + 2], p[i + 1], b / c))
        for k in range(n):
            t = k / n
            out.append(tuple((2 * t**3 - 3 * t**2 + 1) * u + (t**3 - 2 * t**2 + t) * v + (3 * t**2 - 2 * t**3) * w + (t**3 - t**2) * q for u, v, w, q in zip(p[i], m1, p[i + 1], m2)))
    return out + [points[-1]]


def rib(t):
    """El eje del arco: t va de -1 (pie oeste) a 1 (pie este)."""
    return HALF[0] * t, HALF[1] * t, CROWN * (1 - abs(t) ** POWER)


def arch():
    """El cajón, en tramos rectos cortos, y sus dos patas de celosía."""
    top = lambda y: (1 - y / CROWN) ** (1 / POWER)
    n, edge = 36, top(LATTICE)
    parts, line = [], [rib(-edge + 2 * edge * k / n) for k in range(n + 1)]
    for a, b in zip(line, line[1:]):
        k = 0.02 / math.dist(a, b)  # se montan un poco: así no se abre la junta por fuera de la curva
        grow = tuple((q - p) * k for p, q in zip(a, b))
        parts.append(bar([tuple(p - g for p, g in zip(a, grow)), tuple(q + g for q, g in zip(b, grow))], 'blanco', flat=list(BOX)))
    for s in (-1, 1):
        t = [edge + (top(FOOT) - edge) * k / 4 for k in range(5)]
        leg = [rib(s * v) for v in t]
        dx, dz, dy = (b - a for a, b in zip(leg[0], leg[-1]))
        run = math.hypot(dx, dz)
        out = (dx / run * -dy, dz / run * -dy, run)  # hacia afuera de la curva, en el plano del arco
        size = math.dist((0, 0, 0), out)
        side = (-dz / run * (BOX[0] / 2 - 0.05), dx / run * (BOX[0] / 2 - 0.05), 0)
        flange = lambda p, k: tuple(v + o / size * k * (BOX[1] / 2 - 0.04) for v, o in zip(p, out))
        for k in (-1, 1):
            parts.append(bar([flange(p, k) for p in leg], 'blanco', flat=[BOX[0], 0.08]))
        for f in (-1, 1):
            face = lambda p, k: tuple(v + f * w for v, w in zip(flange(p, k), side))
            zigzag = [face(at(leg, along(leg), along(leg)[-1] * q / 6), 1 if q % 2 else -1) for q in range(7)]
            parts.append(bar(zigzag, 'blanco', flat=[0.08, 0.1]))
    return parts


def arm():
    """El tubo sur, sus tirantes con las cadenas de las puntas y sus reflectores."""
    line, ribs = spline(ARM), [rib(-1 + 2 * k / 120) for k in range(121)]
    run, over = along(line), along(ribs)
    parts, near = [bar(line, 'blanco', r=TUBE, sides=14)], []
    whole = run[-1] / 81.9  # lo que mide el eje de aquí respecto del medido en las fotos
    for k, s in enumerate(ON_ARM):
        low, high = at(line, run, s * whole), at(ribs, over, ON_ARCH + STEP * k)
        high = (high[0], high[1], high[2] - BOX[1] / 2)
        pull = math.dist(low, high)
        foot, head = (tuple(a + (b - a) * f for a, b in zip(low, high)) for f in ((TUBE + 0.3) / pull, 1 - 0.45 / pull))
        parts.append(bar([foot, head], 'blanco', r=TIE, sides=8))
        near += [bar([low, foot], 'cadena', r=LINK, near=True), bar([head, high], 'cadena', r=LINK, near=True)]
    for s in FLOODS:
        x, z, y = at(line, run, s * whole)
        parts.append({'is': 'box', 'at': [r3(x), r3(y + TUBE + 0.06), r3(z)], 'size': [0.36, 0.3, 0.16], 'look': 'reflector', 'turn': 18, 'tilt': [0, -25], 'open': True, 'near': True})
        parts.append({'is': 'box', 'at': [r3(x + 0.02), r3(y + TUBE + 0.1), r3(z - 0.09)], 'size': [0.3, 0.22, 0.02], 'look': 'lente', 'turn': 18, 'tilt': [0, -25], 'open': True, 'near': True})
    return parts + near


def footings():
    """Lo que no sale en las fotos: los apoyos de concreto bajo cada pata."""
    feet = [(HALF[0] * 1.03, HALF[1] * 1.03), ARM[0][:2]]
    return [{'is': 'box', 'at': [r3(x), -8.0, r3(z)], 'size': [2.4, 8.0 + FOOT + 0.25, 2.4], 'look': 'zapata'} for x, z in feet]


def main():
    half = arm() + footings()
    data = {
        'name': 'El arco del Puente de la A',
        'generated': 'config/sites/puente-de-la-a/build.py',
        'sources': [
            'Forma, color y medidas: fotos de kaart_2 en Mapillary, 2023-04-12, CC BY-SA 4.0 (1556938948049496, 222309193774325, 229387563110245, 920156149249010, 281579020859992, 779863753625630, 566275302163099 y 1423459401741296), con sus difuminados',
            'Dónde va: el tablero del Puente de la A de los datos (OpenStreetMap) y aérea de Esri World Imagery (solo para medir). Las patas y los tubos pasan por fuera de la baranda, como en las fotos',
            'Estimado: los apoyos de concreto bajo el tablero y el grueso de las cadenas',
        ],
        'origin': list(AT),
        'near': 170,
        'posts': [list(p) for p in POSTS],
        'wall': 0.3,
        'finishes': {'pintura': {'roughness': 0.5, 'metalness': 0.0}},
        'looks': LOOKS,
        'modules': {'lado': half},
        'buildings': [{'id': 'arco', 'base': DECK, 'at': list(AT), 'turn': TURN, 'parts': [*arch(), {'is': 'use', 'module': 'lado', 'at': [0, 0, 0]}, {'is': 'use', 'module': 'lado', 'at': [0, 0, 0], 'turn': 180}]}],
    }
    rows = lambda items: '[\n' + ',\n'.join('    ' + json.dumps(i, ensure_ascii=False) for i in items) + ']'
    body = []
    for k, v in data.items():
        if k == 'modules':
            body.append('"modules": {"lado": ' + rows(v['lado']) + '}')
        elif k == 'buildings':
            b = dict(v[0])
            parts = b.pop('parts')
            body.append('"buildings": [\n  ' + json.dumps(b, ensure_ascii=False)[:-1] + ', "parts": ' + rows(parts) + '}]')
        elif k == 'looks':
            body.append('"looks": {\n' + ',\n'.join(f'  {json.dumps(n)}: {json.dumps(l, ensure_ascii=False)}' for n, l in v.items()) + '}')
        else:
            body.append(f'{json.dumps(k)}: {json.dumps(v, ensure_ascii=False)}')
    OUT.write_text('{\n' + ',\n'.join(body) + '\n}\n')
    print(OUT.relative_to(ROOT), len(arch()) + 2 * len(half), 'piezas')


if __name__ == '__main__':
    main()
