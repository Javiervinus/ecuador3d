#!/usr/bin/env python3
"""Las celosías del puente de la Av. Samborondón, sobre la vía a Durán (tipo `pavilion`).

  python3 config/sites/puente-samborondon/build.py      (sin dependencias; escribe config/sites/puente-samborondon.json)

A cada lado del puente, la vereda va detrás de una celosía de lamas que se abre hacia afuera: postes gruesos cada 4,2 m, uno delgado
entre dos, lamas grises y de color madera intercaladas y dos tubos a la altura de la mano. Sobre la parte del medio, un techo angosto
de lamas. La punta norte de cada una sube.
Medidas: el largo y el sitio, de la foto aérea; la separación, contando 21 postes en esos 88 m; el alto, de la separación en las fotos.
Marco: x hacia el este, z hacia el sur, desde `AT`; las alturas, sobre el nivel del mar del juego.
"""
import json
import math
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT = ROOT / 'config/sites/puente-samborondon.json'
AT = (800.0, -2470.0)

# El eje de cada vereda (x, z, alto), de los datos del juego (pipeline -> bridges), de sur a norte
WEST = [(775.53, -2431.68, 9.82), (775.89, -2434.97, 10.36), (777.33, -2442.37, 10.37), (779.19, -2451.91, 10.53), (781.0, -2461.17, 10.43), (782.53, -2469.02, 10.4), (784.06, -2476.88, 10.37), (785.7, -2485.27, 10.36), (787.51, -2494.54, 10.24), (788.66, -2500.43, 9.78), (789.81, -2506.32, 9.57), (790.87, -2512.23, 8.75), (791.47, -2516.2, 8.21)]
EAST = [(807.32, -2418.5, 9.51), (807.57, -2423.26, 9.87), (808.33, -2428.63, 10.12), (809.12, -2434.67, 10.35), (810.55, -2442.34, 10.54), (812.34, -2451.9, 10.47), (814.14, -2461.46, 10.44), (815.93, -2471.03, 10.42), (817.73, -2480.6, 10.42), (819.53, -2490.17, 10.07), (821.26, -2499.4, 9.62), (822.62, -2505.37, 9.36), (823.39, -2509.22, 9.18), (824.35, -2514.03, 8.97)]

EDGE = 1.32  # de la mitad de la vereda al pie de la celosía
TALL, LEAN = 3.5, 0.21  # alto, y cuánto se abre por metro que sube
BAY = 4.2  # entre dos postes gruesos
SLAT, FIRST = 0.205, 0.22  # lamas: cada cuánto y la primera
FLARE, BAYS = 1.55, 2  # cuánto crece la punta norte y en cuántos vanos
ROOF, REACH, OPEN = 3.1, 1.95, 3  # techo: alto, cuánto vuela hacia la calle y cuántos vanos quedan sin techo en cada punta

LOOKS = {
    'poste': {'color': '#4b4f51', 'finish': 'pintura'},
    'delgado': {'color': '#8f9496', 'finish': 'pintura'},
    'gris': {'color': '#565b5c', 'finish': 'pintura'},
    'madera': {'color': '#8a6a33', 'finish': 'pintura'},
    'oxido': {'color': '#6a4634', 'finish': 'pintura'},
    'tubo': {'color': '#8b9093', 'finish': 'pintura'},
}
r3 = lambda v: round(v, 3)


def bar(path, look, **k):
    return {'is': 'bar', 'path': [[r3(x - AT[0]), r3(y), r3(z - AT[1])] for x, y, z in path], 'look': look, **k}


def axis(line):
    """Punto, y hacia dónde queda la calle de afuera, a `s` metros del extremo sur."""
    run = [0.0]
    for a, b in zip(line, line[1:]):
        run.append(run[-1] + math.dist(a[:2], b[:2]))

    def at(s):
        s = min(max(s, 0), run[-1])
        k = max(i for i in range(len(line) - 1) if run[i] <= s)
        t = (s - run[k]) / (run[k + 1] - run[k])
        a, b = line[k], line[k + 1]
        # La dirección, tomada de lejos: en los quiebres los postes no se cruzan.
        p, q = line[max(k - 1, 0)], line[min(k + 2, len(line) - 1)]
        d = math.dist(p[:2], q[:2])
        return [a[i] + (b[i] - a[i]) * t for i in range(3)], ((q[0] - p[0]) / d, (q[1] - p[1]) / d)

    return at, run[-1]


def screen(line, side):
    """`side`: -1 si el borde de afuera queda al oeste, 1 al este."""
    at, length = axis(line)
    n = round(length / BAY)
    bay = length / n
    parts = []

    def spot(s, h, inward=0.0):
        (x, z, y), (tx, tz) = at(s)
        o = EDGE + h * LEAN - inward
        return x - tz * side * o, y + h, z + tx * side * o

    tall = lambda s: TALL * (1 + (FLARE - 1) * max(0, 1 - (length - s) / (BAYS * bay)))
    for k in range(n + 1):
        s = k * bay
        parts.append(bar([spot(s, -0.25), spot(s, tall(s) + 0.12)], 'poste', flat=[0.13, 0.3]))
        if k < n:
            parts.append(bar([spot(s + bay / 2, 0), spot(s + bay / 2, tall(s + bay / 2))], 'delgado', flat=[0.05, 0.07]))
    # Las lamas: rectas de poste en poste cada dos vanos, y las de arriba solo donde la punta sube.
    count = int((TALL * FLARE - FIRST) / SLAT)
    for i in range(count):
        h = FIRST + i * SLAT
        start = 0.0 if h < TALL else length - BAYS * bay * (1 - (h / TALL - 1) / (FLARE - 1))
        stops = [start] + [k * bay for k in range(n + 1) if k * bay > start + 0.3 and (k % 2 == 0 or k == n)]
        look = 'gris' if i % 2 else 'madera' if h < 2.1 else 'oxido'
        parts.append(bar([spot(s, h, -0.17) for s in stops], look, flat=[0.045, 0.085]))
    for h in (0.55, 1.05):
        parts.append(bar([spot(k * bay, h, 0.2) for k in range(0, n + 1)], 'tubo', r=0.05, sides=6))
    # El techo: un brazo por poste, con su puntal, y las lamas de punta a punta.
    first, last = OPEN, n - OPEN
    for k in range(first, last + 1):
        s = k * bay
        parts.append(bar([spot(s, ROOF), spot(s, ROOF + 0.12, REACH)], 'poste', flat=[0.1, 0.16]))
        parts.append(bar([spot(s, ROOF - 0.75, 0.1), spot(s, ROOF, 0.95)], 'poste', flat=[0.06, 0.08]))
    for i in range(7):
        w = 0.12 + i * (REACH - 0.15) / 6
        h = ROOF + 0.12 * w / REACH + 0.11
        ends = [first * bay - 0.4, *(k * bay for k in range(first + 1, last) if k % 2 == 0), last * bay + 0.4]
        parts.append(bar([spot(s, h, w) for s in ends], 'gris', flat=[0.2, 0.035]))
    return parts


def main():
    parts = screen(WEST, -1) + screen(EAST, 1)
    data = {
        'name': 'Las celosías del puente de la Av. Samborondón',
        'generated': 'config/sites/puente-samborondon/build.py',
        'sources': [
            'Forma y color: fotos de kaart_2 en Mapillary, 2023-04-13 y 2023-04-14, CC BY-SA 4.0 (539347001725344, 622915652693930, 1661800364269752, 256088023546956 y 187763803733156), con sus difuminados',
            'Dónde va y su largo: aérea de Esri World Imagery (solo para medir) y las veredas de los datos (OpenStreetMap)',
            'Estimado: el alto (3,5 m), el grueso de los perfiles y dónde empieza el techo',
        ],
        'origin': list(AT),
        'near': 150,
        'wall': 0.3,
        'finishes': {'pintura': {'roughness': 0.6, 'metalness': 0.0}},
        'looks': LOOKS,
        'buildings': [{'id': 'celosias', 'base': 0, 'at': list(AT), 'turn': 0, 'parts': parts}],
    }
    body = []
    for k, v in data.items():
        if k == 'buildings':
            b = dict(v[0])
            rows = ',\n'.join('    ' + json.dumps(p, ensure_ascii=False) for p in b.pop('parts'))
            body.append('"buildings": [\n  ' + json.dumps(b, ensure_ascii=False)[:-1] + ', "parts": [\n' + rows + ']}]')
        else:
            body.append(f'{json.dumps(k)}: {json.dumps(v, ensure_ascii=False)}')
    OUT.write_text('{\n' + ',\n'.join(body) + '\n}\n')
    print(OUT.relative_to(ROOT), len(parts), 'piezas')


if __name__ == '__main__':
    main()
