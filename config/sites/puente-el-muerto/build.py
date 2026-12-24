#!/usr/bin/env python3
"""Los arcos del Puente Estero - El Muerto (tipo `pavilion`).

  python3 config/sites/puente-el-muerto/build.py      (sin dependencias; escribe config/sites/puente-el-muerto.json)

Dos tubos de acero nacen en las cuatro esquinas del tablero, se inclinan hacia adentro y se tocan en la cumbre, sobre el eje de la calle.
A cada lado de la cumbre los unen dos travesaños, y de cada tubo cuelga un tirante cada 12,9 m hasta el borde del tablero.
Medidas: cuatro fotos de Mapillary a la vez (posición y giro de cada cámara, y las curvas, por mínimos cuadrados), con 2 píxeles de error
de 2.048; la escala, de los travesaños en la foto aérea.
Marco: x por la calle, hacia el noreste; z cruzándola, hacia el sureste; las alturas, desde la calzada (3,8 en el mundo).
"""
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT = ROOT / 'config/sites/puente-el-muerto.json'
AT, TURN, DECK = (-4721.32, 6343.99), -40.19, 3.8

HALF, CROWN, POWER = (82.9, 8.11), 23.0, 2.03  # del centro a cada pie, lo que sube el eje y qué tan llena es su curva
LEAN = 0.92  # cómo se abren los tubos desde la cumbre hasta el pie
SUNK = 0.9  # el tablero de verdad sube hacia el medio; el del juego es plano: los pies arrancan un poco más abajo
TUBE, BRACE = 0.5, 0.42  # radios del tubo y del travesaño
BRACES = (35.7, 53.5)
STEP, TIE, SOCKET = 12.9, 0.03, 0.055  # los tirantes: cada cuánto, su radio y el del tensor de arriba
EDGE, RAIL = 7.55, 0.05  # dónde se agarran: por fuera de la baranda, a ras del tablero

LOOKS = {'tubo': {'color': '#b9bbb8', 'finish': 'pintura'}, 'cable': {'color': '#4a4c4d'}, 'zapata': {'color': '#9b9790', 'pattern': 'stucco'}}

r3 = lambda v: round(v, 3)
bar = lambda path, look, **k: {'is': 'bar', 'path': [[r3(x), r3(y), r3(z)] for x, y, z in path], 'look': look, **k}


def rib(x, side):
    """El eje de un tubo en `x`: de -83 (pie suroeste) a 83 (pie noreste)."""
    t = abs(x) / HALF[0]
    return x, CROWN * (1 - t**POWER) - SUNK, side * HALF[1] * t**LEAN


def arch(side):
    end, n = HALF[0] + 2, 40
    parts = [bar([rib(-end + 2 * end * k / n, side) for k in range(n + 1)], 'tubo', r=TUBE, sides=16)]
    for k in range(-6, 7):
        top = rib(k * STEP, side)
        foot = (top[0], RAIL, side * EDGE)
        size = sum((a - b) ** 2 for a, b in zip(top, foot)) ** 0.5
        if size < 2:
            continue
        f = min(2.6, size / 2) / size
        joint = tuple(a + (b - a) * f for a, b in zip(top, foot))
        parts += [bar([joint, foot], 'cable', r=TIE, sides=6), bar([top, joint], 'cable', r=SOCKET, sides=6, near=True), bar([top, joint], 'cable', r=TIE, sides=6)]
    for s in (-1, 1):
        x, _, z = rib(s * (HALF[0] + 1), side)
        parts.append({'is': 'box', 'at': [r3(x), -8.0, r3(z)], 'size': [3.2, 7.2, 2.2], 'look': 'zapata'})
    return parts


def main():
    parts = [*arch(-1), *arch(1), *(bar([rib(s * x, -1), rib(s * x, 1)], 'tubo', r=BRACE, sides=12) for x in BRACES for s in (-1, 1))]
    data = {
        'name': 'Los arcos del Puente Estero - El Muerto',
        'generated': 'config/sites/puente-el-muerto/build.py',
        'sources': [
            'Forma, color y medidas: fotos de kaart_2 en Mapillary, 2023-04-12, CC BY-SA 4.0 (211952921551603, 767914161563643, 625051639664225 y 627042045592714), con sus difuminados',
            'Dónde va: el tablero de los datos (OpenStreetMap) y aérea de Esri World Imagery (solo para medir)',
            'Estimado: los apoyos de concreto bajo el tablero y el grueso de los cables',
        ],
        'origin': list(AT),
        'near': 170,
        'wall': 0.3,
        'finishes': {'pintura': {'roughness': 0.5, 'metalness': 0.0}},
        'looks': LOOKS,
        'buildings': [{'id': 'arcos', 'base': DECK, 'at': list(AT), 'turn': TURN, 'parts': parts}],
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
