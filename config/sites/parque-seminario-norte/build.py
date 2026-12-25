#!/usr/bin/env python3
"""El costado norte del Parque Seminario, por Clemente Ballén: la esquina blanca, el edificio crema de arcos, el hotel de paneles blancos y el de portales de Chile (tipo `pavilion`).

  python3 config/sites/parque-seminario-norte/build.py      (sin dependencias; escribe config/sites/parque-seminario-norte.json y config/grounds/plants/parque-seminario-norte.json)

Fotos: nueve de kaartcam, 12 jun 2016, tomadas cada 7 m frente a la cuadra, y una panorámica de kaart_2, 12 abr 2023, desde el otro lado del parque para los altos.
Marco: x hacia el este por Clemente Ballén, z hacia el parque; z = 0 es más o menos el muro de los locales e y = 0 el suelo del juego.
"""
import json
import math
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT, PLANTS = ROOT / 'config/sites/parque-seminario-norte.json', ROOT / 'config/grounds/plants/parque-seminario-norte.json'
AT, TURN = (-1181.5, 2125.5), 12.0
SLOPE = (-0.0019, 0.0)
TOP = 0.19  # el piso del portal sobre el suelo: un par de dedos más que la vereda del juego
# Los cuatro edificios, de oeste a este: dónde empieza cada uno y dónde va su frente (sobre la vereda).
WEST, ARCH, HOTEL, EAST, END = -40.2, -23.6, -7.8, 20.4, 36.2
Z_ARCH, Z_HOTEL, Z_EAST = 3.5, 3.2, 2.75

LOOKS = {
    'blanco': {'color': '#d6d6d1', 'pattern': 'stucco'},
    'gris': {'color': '#7e8184', 'pattern': 'stucco'},
    'piedra': {'color': '#6f757d', 'pattern': 'stucco'},
    'junta': {'color': '#50555c'},
    'crema': {'color': '#cfc7b2', 'pattern': 'stucco'},
    'cremaClaro': {'color': '#d8d2c2', 'pattern': 'stucco'},
    'fondo': {'color': '#aaa28f', 'pattern': 'stucco', 'ao': 0.85},
    'cielo': {'color': '#c3bcaa', 'pattern': 'stucco', 'ao': 0.75},
    'terraza': {'color': '#75746f', 'pattern': 'stucco'},
    'teja': {'color': '#a3654a', 'pattern': 'corrugated'},
    'panel': {'color': '#dcdcd8'},
    'raya': {'color': '#77756f'},
    'sofito': {'color': '#2c2825', 'ao': 0.8},
    'pilar': {'color': '#b7a985', 'pattern': 'stucco'},
    'letrero': {'color': '#b8b09c', 'pattern': 'stucco'},
    'marquesina': {'color': '#aea48b'},
    'marquesinaAbajo': {'color': '#c5bda9', 'ao': 0.85},
    'tira': {'color': '#efe6cf', 'glow': {'color': '#ffe8bf', 'intensity': 1.3}},
    'madera': {'color': '#2f231b'},
    'interior': {'color': '#5b4326', 'glow': {'color': '#ffc986', 'intensity': 0.09}},
    'lobby': {'color': '#5e4a30', 'glow': {'color': '#ffd59a', 'intensity': 0.13}},
    'verde': {'color': '#4d9a38', 'glow': {'color': '#6fd04e', 'intensity': 0.35}},
    'cafe': {'color': '#4b4239'},
    'portal': {'color': '#c6b983', 'pattern': 'stucco'},
    'concreto': {'color': '#cdccc4', 'pattern': 'stucco'},
    'muroAlto': {'color': '#cbc8bb', 'pattern': 'stucco'},
    'persiana': {'color': '#c2b887', 'pattern': 'bars'},
    'persianaGris': {'color': '#c9c09a', 'pattern': 'bars'},
    'persianaRoja': {'color': '#7d3a2a', 'pattern': 'bars'},
    'rojo': {'color': '#a8322f'},
    'azul': {'color': '#2b3044'},
    'letra': {'color': '#d9d8d0'},
    'vidrio': {'color': '#454d52', 'finish': 'vidrio'},
    'prendido': {'color': '#4a5254', 'finish': 'vidrio', 'glow': {'color': '#ffe2b3', 'intensity': 0.3}},
    'hueco': {'color': '#26282a'},
    'marco': {'color': '#d0cbbd'},
    'bronce': {'color': '#4a3b2a'},
    'foco': {'color': '#f2e8cf', 'glow': {'color': '#ffdca6', 'intensity': 2.0}},
    'aire': {'color': '#b9bab6', 'pattern': 'bars'},
    'piso': {'color': '#5c4035', 'pattern': 'slabs', 'scale': [2.4, 2.4]},
    'filo': {'color': '#8f8b80', 'pattern': 'stucco'},
    'bolardo': {'color': '#25272a'},
}
FINISHES = {'vidrio': {'roughness': 0.16, 'metalness': 0.0}}
OPENINGS = {
    'reticula': {'depth': 0.28, 'fill': 'vidrio', 'frame': {'look': 'marco', 'size': [0.06, 0.05], 'bars': [6, 4]}, 'sill': {'look': 'cremaClaro', 'size': [0.16, 0.14, 0.1]}},
    'corrida': {'depth': 0.18, 'fill': 'vidrio'},
    'corridaPrendida': {'depth': 0.18, 'fill': 'prendido'},
    'ancha': {'depth': 0.35, 'fill': 'vidrio', 'frame': {'look': 'marco', 'size': [0.07, 0.05], 'bars': [4, 1]}},
    'anchaPrendida': {'depth': 0.35, 'fill': 'prendido', 'frame': {'look': 'marco', 'size': [0.07, 0.05], 'bars': [4, 1]}},
    'rollo': {'depth': 0.18, 'fill': 'persiana'},
    'rolloGris': {'depth': 0.18, 'fill': 'persianaGris'},
    'cafeteria': {'depth': 0.2, 'fill': 'interior', 'frame': {'look': 'madera', 'size': [0.09, 0.07], 'bars': [10, 3]}},
    'entrada': {'depth': 0.9, 'fill': 'lobby', 'frame': {'look': 'madera', 'size': [0.12, 0.08], 'bars': [6, 1]}},
}

parts = []
add = parts.append
box = lambda at, size, look, **k: {'is': 'box', 'at': at, 'size': size, 'look': look, 'open': True, **k}
mass = lambda ring, y0, y1, wall, **k: {'is': 'mass', 'ring': ring, 'y': [y0, y1], 'wall': wall, **k}
block = lambda x0, z0, x1, z1: [{'rect': [x0, z0, x1, z1], 'on': ['n', 'e', 's', 'o']}]
plate = lambda z, outline, look, thick=0.03, **k: {'is': 'plate', 'at': [0, 0, z], 'turn': 0, 'outline': outline, 'thickness': thick, 'face': look, 'edge': look, 'open': True, **k}


def arch(x, half, y0, spring, rise, n=12):
    """La silueta de una puerta o ventana con remate en arco."""
    return [[x - half, y0], [x + half, y0], *[[x + half * math.cos(math.pi * k / n), spring + rise * math.sin(math.pi * k / n)] for k in range(n + 1)]]


def lantern(x, z):
    add(box([x, 3.0, z + 0.1], [0.24, 0.46, 0.2], 'bronce', near=True))
    add(box([x, 3.08, z + 0.12], [0.16, 0.28, 0.2], 'foco', near=True))


# 1. La vereda de baldosa roja, desde los locales hasta el bordillo, por las tres calles.
walk = [[-42.5, -23.5], [-37.3, -23.5], [-37.3, -0.4], [32.9, -0.4], [32.9, -38], [39.4, -38], [39.4, 2.3], [38.5, 3.1], [24, 3.2], [16, 3.65], [8, 4.25], [0, 4.65], [-40.6, 4.4], [-42.5, 2.4]]
add({'is': 'slab', 'ring': walk, 'y': [-0.6, TOP], 'slope': list(SLOPE), 'top': 'piso', 'side': 'filo', 'floor': True})

# 2. La esquina blanca de Chimborazo: abajo retirada, arriba en voladizo y con la punta cortada.
add(mass([[-37.3, -23.4, 'n'], [ARCH, -23.4, 'e'], [ARCH, -0.4, 's'], [-34.9, -0.4, 'q'], [-37.3, -2.8, 'o']], -0.5, 4.7, 'blanco', facades=[{'on': 'o', 'rows': [{'style': 'rolloGris', 'y': 0.7, 'h': 2.7, 'w': 2.2, 'count': 5, 'margin': 1.2}]}]))
add(box([(-34.9 + ARCH) / 2, 0.15, -0.37], [ARCH + 34.9, 1.2, 0.08], 'gris'))
add(box([-37.33, 0.15, -13.0], [0.08, 1.2, 20.4], 'gris'))
add({'is': 'turned', 'at': [-36.2, -0.4, -1.0], 'profile': [[0.62, 0], [0.62, 5.1]], 'sides': 18, 'look': 'blanco', 'solid': True})
add(plate(-0.28, arch(-30.4, 1.35, 0.1, 1.75, 1.35), 'persianaRoja', 0.05))
add(box([-30.4, 3.32, -0.3], [3.1, 0.5, 0.14], 'letra', near=True))
x0, z0 = WEST, Z_ARCH
FLOORS = [7.9 + 2.75 * k for k in range(4)]
upper = [{'style': 'corridaPrendida' if k == 1 else 'corrida', 'y': y - 4.7 + 0.75, 'h': 1.3, 'count': 4, 'gap': 0.8, 'margin': 1.0} for k, y in enumerate(FLOORS)]
add(mass([[x0, -23.4, 'n'], [ARCH, -23.4, 'e'], [ARCH, z0, 's'], [x0 + 3.0, z0, 'q'], [x0, z0 - 3.0, 'o']], 4.7, 18.6, 'blanco', top='terraza', bottom='cielo', parapet={'drop': 0.8, 'thickness': 0.25}, facades=[
    {'on': 's', 'rows': upper[1:]}, {'on': 'o', 'rows': [{**r, 'count': 6} for r in upper]},
    {'on': 'q', 'rows': [{'style': 'corrida', 'y': 1.0, 'h': 3.0, 'w': 1.25, 'count': 2, 'gap': 0.35}] + [{**r, 'count': 1} for r in upper[1:]]}], bands=[{'on': 's', 'look': 'cremaClaro', 'size': [0.35, 0.3, 0.16]}, {'on': 'o', 'look': 'cremaClaro', 'size': [0.35, 0.3, 0.16]}]))
q = (x0 + 1.5, z0 - 1.5)  # el centro del corte de la esquina: su franja roja
add({'is': 'box', 'at': [q[0] - 0.05, 5.15, q[1] + 0.05], 'size': [3.3, 0.5, 0.1], 'look': 'rojo', 'turn': 45, 'open': True})
for a in (-33.0, -27.2):  # las dos ventanas en medio punto del primer piso
    add(plate(z0 + 0.10, arch(a, 2.45, 5.55, 5.85, 2.1, 16), 'cremaClaro', 0.09))
    add(plate(z0 + 0.13, arch(a, 2.15, 5.75, 5.9, 1.8, 16), 'vidrio', 0.02))
    add(box([a, 5.75, z0 + 0.15], [0.08, 1.92, 0.05], 'marco', near=True))
    add(box([a, 6.6, z0 + 0.15], [4.0, 0.07, 0.05], 'marco', near=True))

# 3. El edificio crema de arcos: cinco pilares almohadillados, cuatro arcos, el balcón corrido y dos pisos de ventanas de cuadritos.
z = Z_ARCH
STEP = (HOTEL - ARCH - 0.92) / 4
PILLARS = [ARCH + 0.46 + STEP * k for k in range(5)]
rolls = [{'style': 'rolloGris', 'y': 0.65, 'h': 2.7, 'w': 2.7, 'at': [p + STEP / 2 - ARCH for p in PILLARS[:4]]}]
add(mass(block(ARCH, -25, HOTEL, -0.4), -0.5, 4.4, 'fondo', facades=[{'on': 's', 'rows': rolls}]))
for p in PILLARS:
    add({**box([p, -0.4, z - 0.46], [0.9, 4.2, 0.9], 'cremaClaro'), 'open': False})
    add(box([p, 0.12, z - 0.46], [0.98, 0.5, 0.98], 'piedra', repeat={'count': 4, 'step': [0, 0.54, 0]}))
    add(box([p, 0.12, z - 0.46], [0.94, 2.1, 0.94], 'junta'))
    add(box([p, 3.55, z - 0.46], [1.06, 0.2, 1.06], 'cremaClaro'))
    add(box([p, 4.75, z + 0.16], [0.44, 1.1, 0.34], 'cremaClaro'))
    add(box([p, 5.3, z + 0.27], [0.44, 0.55, 0.56], 'cremaClaro'))
    add(box([p, 7.0, z + 0.08], [0.62, 6.1, 0.18], 'cremaClaro'))
    add(box([p, 12.75, z + 0.12], [0.8, 0.4, 0.28], 'cremaClaro', near=True))
low = [[ARCH, 3.75]]
for p in PILLARS[:4]:
    c, half = p + STEP / 2, STEP / 2 - 0.45
    low += [[c - half * math.cos(math.pi * k / 14), 3.75 + 0.86 * math.sin(math.pi * k / 14)] for k in range(15)]
low += [[HOTEL, 3.75], [HOTEL, 5.3], [ARCH, 5.3]]
add(plate(z, low, 'crema', 0.8))
rows = [{'style': 'reticula', 'y': y - 4.6, 'h': h, 'w': 2.55, 'at': [p + STEP / 2 - ARCH for p in PILLARS[:4]]} for y, h in ((6.75, 2.55), (10.3, 2.2))]
add(mass(block(ARCH, -25, HOTEL, z), 4.6, 14.2, 'crema', top='terraza', bottom='cielo', facades=[{'on': 's', 'rows': rows}, {'on': 'n', 'rows': [{'style': 'corrida', 'y': 2.2, 'h': 1.4, 'count': 4, 'gap': 1.6, 'margin': 1.2}, {'style': 'corrida', 'y': 5.6, 'h': 1.4, 'count': 4, 'gap': 1.6, 'margin': 1.2}]}], bands=[{'on': 's', 'look': 'cremaClaro', 'size': [0.72, 0.2, 0.5]}, {'on': 's', 'look': 'cremaClaro', 'size': [5.0, 0.22, 0.2]}, {'on': 's', 'look': 'cremaClaro', 'size': [8.55, 0.3, 0.35]}, {'on': 's', 'look': 'cremaClaro', 'size': [8.85, 0.25, 0.6]}]))
add({'is': 'roof', 'rect': [ARCH, -25, HOTEL, z + 0.5], 'y': 14.2, 'rise': 2.4, 'thickness': 0.16, 'along': 'x', 'kind': 'gable', 'hip': [5, 5], 'top': 'teja', 'side': 'cremaClaro', 'bottom': 'cielo'})
for p in PILLARS[:4]:  # la baranda de balaústres, por tramos entre ménsulas
    add({'is': 'rail', 'path': [[p + 0.22, 5.5, z + 0.4], [p + STEP - 0.22, 5.5, z + 0.4]], 'height': 0.82, 'post': {'every': 0.27, 'size': [0.11, 0.11], 'look': 'cremaClaro'}, 'lines': {'at': [0.06], 'r': 0.05, 'look': 'cremaClaro'}, 'cap': {'r': 0.075, 'look': 'cremaClaro'}, 'near': True, 'open': True})
for a, y in ((-22.4, 6.35), (-18.7, 6.35), (-11.6, 6.35)):
    add(box([a, y, z + 0.42], [0.95, 0.75, 0.5], 'aire', near=True))

# 4. El hotel: cuatro pilares anchos, los locales al fondo del portal, el cuerpo de paneles blancos y su torre.
z = Z_HOTEL
at = lambda x: x - HOTEL
add(mass(block(HOTEL, -16.5, EAST, -0.6), -0.5, 5.0, 'letrero', facades=[{'on': 's', 'rows': [
    {'style': 'cafeteria', 'y': 0.72, 'h': 2.45, 'w': 4.7, 'at': [at(-1.8), at(5.0)]}, {'style': 'entrada', 'y': 0.72, 'h': 2.95, 'w': 6.6, 'at': [at(13.0)]}, {'style': 'cafeteria', 'y': 0.72, 'h': 2.6, 'w': 1.3, 'at': [at(-6.5)]}]}]))
for p in (-5.0, 1.6, 8.6, 17.6):
    add({**box([p, -0.4, z - 1.0], [1.5, 5.5, 1.15], 'pilar'), 'open': False})
    add(box([p, 0.1, z - 1.0], [1.8, 0.3, 1.45], 'pilar'))
for p in (8.6, 17.6):
    lantern(p, z - 0.43)
add(box([-1.7, 3.12, -0.5], [5.1, 0.95, 0.2], 'letrero'))
add(box([5.1, 3.12, -0.5], [5.5, 0.95, 0.2], 'letrero'))
add(box([5.1, 1.75, -0.56], [4.7, 1.3, 0.06], 'persianaGris', near=True))
say = lambda text, x, y, z, high, look, font='bold', **k: add({'is': 'letters', 'text': text, 'font': font, 'height': high, 'depth': 0.05, 'at': [x, y, z], 'turn': 0, 'flush': True, 'spacing': 0.08, 'face': look, 'side': look, 'open': True, **k})
say('Uni', -2.75, 3.32, -0.38, 0.62, 'verde')
say('Café', -1.0, 3.36, -0.38, 0.46, 'cafe')
add(mass([[HOTEL, -16.5, 'n'], [EAST, -16.5, 'e'], [EAST, z, 's'], [HOTEL, z, 'o']], 5.0, 12.7, 'panel', top='terraza', bottom='sofito'))
add(box([(HOTEL + EAST) / 2, 4.82, z - 0.12], [EAST - HOTEL, 0.2, 0.2], 'sofito'))
count = 26
pitch = (EAST - HOTEL) / count
add(box([HOTEL + pitch, 5.02, z + 0.01], [0.06, 7.66, 0.03], 'raya', near=True, repeat={'count': count - 1, 'step': [round(pitch, 4), 0, 0]}))
add(mass(block(HOTEL + 0.4, -16.0, EAST - 0.4, z - 1.3), 12.6, 13.7, 'hueco'))
add(mass(block(HOTEL, -16.5, EAST, z - 0.15), 13.7, 15.2, 'blanco', top='terraza', bottom='sofito', parapet={'drop': 0.9, 'thickness': 0.25}))
say('uniPark', 12.2, 7.3, z + 0.02, 1.15, 'verde')
say('Hotel', 16.7, 7.3, z + 0.02, 0.72, 'cafe')
for a, b in (([14.55, 8.2], [15.6, 8.85]), ([15.6, 8.85], [17.0, 9.0]), ([17.0, 9.0], [18.5, 8.72])):
    add({'is': 'bar', 'path': [[*a, z + 0.05], [*b, z + 0.05]], 'flat': [0.05, 0.14], 'look': 'verde', 'open': True})
bulge = [[18.9 - 11.6 * k / 12, 2.75 + 1.0 * math.sin(math.pi * k / 12) ** 0.6] for k in range(13)]
add(mass([[7.3, 1.2], [18.9, 1.2], *bulge], 4.2, 5.2, 'marquesina', top='marquesina', bottom='marquesinaAbajo', open=True))
add(mass([[8.2, 1.0], [18.0, 1.0], *[[13.1 + (a - 13.1) * 0.84, b - 0.42] for a, b in bulge]], 4.02, 4.2, 'marquesinaAbajo', bottom='marquesinaAbajo', open=True))
for k in range(3):
    add(box([13.1, 4.0, 1.5 + 0.55 * k], [7.0 - k, 0.03, 0.07], 'tira'))
cut = 2.6
tower = [[HOTEL + 3.0 + cut, -16.5, 'n'], [EAST - cut, -16.5, 'ne'], [EAST, -16.5 + cut, 'e'], [EAST, -5.0 - cut, 'se'], [EAST - cut, -5.0, 's'], [HOTEL + 3.0 + cut, -5.0, 'so'], [HOTEL + 3.0, -5.0 - cut, 'o'], [HOTEL + 3.0, -16.5 + cut, 'no']]
lit = {'s': (2, 6), 'n': (3, 8)}
strips = lambda side, n: [{'style': 'corridaPrendida' if k in lit.get(side, ()) else 'corrida', 'y': 2.0 + 3.15 * k, 'h': 1.25, 'count': n, 'gap': 1.1, 'margin': 0.7} for k in range(10)]
add(mass(tower, 14.4, 48.0, 'blanco', top='terraza', parapet={'drop': 1.0, 'thickness': 0.25}, facades=[{'on': s, 'rows': strips(s, n)} for s, n in (('n', 5), ('s', 5), ('e', 2), ('o', 2))]))
add(mass(block(2.0, -13.5, 9.5, -8.0), 47.0, 51.0, 'blanco', top='terraza'))

# 5. El edificio de portales de la esquina de Chile: pilares crema, locales de persiana y diez pisos con repisas de concreto.
z = Z_EAST
bay = (END - EAST - 0.8) / 3
souths = [EAST + 0.4 + bay * k for k in range(4)]
wests = [z - 0.4 - 4.35 * k for k in range(1, 10)]
for p in souths:
    add({**box([p, -0.4, z - 0.4], [0.8, 5.5, 0.8], 'portal'), 'open': False})
for w in wests:
    add({**box([END - 0.4, -0.4, w], [0.8, 5.5, 0.8], 'portal'), 'open': False})
doors = [{'style': 'rollo', 'y': 0.65, 'h': 2.75, 'w': 3.7, 'at': [souths[0] + bay / 2 - EAST, souths[1] + bay / 2 - EAST]}]
add(mass([[EAST, -16.5, 'a'], [24, -16.5, 'b'], [24, -38, 'n'], [32.9, -38, 'e'], [32.9, -2.4, 'q'], [30.9, -0.4, 's'], [EAST, -0.4, 'o']], -0.5, 5.0, 'portal', facades=[
    {'on': 's', 'rows': doors}, {'on': 'q', 'rows': [{'style': 'rollo', 'y': 0.65, 'h': 2.75, 'w': 1.9, 'count': 1}]}, {'on': 'e', 'rows': [{'style': 'rollo', 'y': 0.65, 'h': 2.75, 'count': 8, 'gap': 0.75, 'margin': 0.6}]}]))
for p, text, high in ((souths[0] + bay / 2, 'Mundo Joyas', 0.34), (souths[1] + bay / 2, 'El Palacio de las Joyas', 0.27)):
    add(box([p, 3.3, -0.32], [3.9, 0.72, 0.16], 'azul'))
    say(text, p, 3.54, -0.22, high, 'letra', 'serif', near=True)
add(box([souths[0] + 0.75, 3.3, -0.1], [0.85, 0.62, 0.4], 'aire', near=True))
add(box([souths[1] + 0.1, 3.3, -0.1], [0.5, 0.85, 0.4], 'aire', near=True))
floors = range(10)
some = {('s', 2), ('s', 7), ('e', 1), ('e', 5)}
wide = lambda side, n, g: [{'style': 'anchaPrendida' if (side, k) in some else 'ancha', 'y': 1.55 + 3.45 * k, 'h': 1.6, 'count': n, 'gap': g, 'margin': 0.9} for k in floors]
ledge = lambda side: [{'on': side, 'look': 'concreto', 'size': [0.0, 1.05, 0.38]}] + [{'on': side, 'look': 'concreto', 'size': [3.45 * k + 0.35, 0.75, 0.2]} for k in floors if k]
add(mass([[EAST, -16.5, 'a'], [24, -16.5, 'b'], [24, -38, 'n'], [END, -38, 'e'], [END, z, 's'], [EAST, z, 'o']], 5.0, 41.0, 'muroAlto', top='terraza', bottom='cielo', parapet={'drop': 1.0, 'thickness': 0.25}, facades=[{'on': 's', 'rows': wide('s', 3, 1.3)}, {'on': 'e', 'rows': wide('e', 8, 1.3)}, {'on': 'b', 'rows': [{**r, 'style': 'corrida', 'count': 4} for r in wide('b', 4, 2.0)]}, {'on': 'n', 'rows': [{**r, 'style': 'corrida', 'count': 2} for r in wide('n', 2, 2.0)]}], bands=ledge('s') + ledge('e')))

# 6. Los bolardos del borde y los basureros negros.
edge = lambda x: 4.2 if x < 0 else 4.2 - 1.0 * min(x, 24) / 24 - 0.35 * (x > 8)
for x in (-21.0, -13.6, -9.9, 23.2, 37.9):
    add({'is': 'turned', 'at': [x, 0.1, edge(x) if x < 37 else 1.6], 'profile': [[0.09, 0], [0.09, 0.78], [0.05, 0.84]], 'sides': 8, 'look': 'bolardo', 'solid': True, 'near': True})
for x, w in ((-31.8, 3.9), (37.4, 0.6)):
    add({**box([x, 0.1, w], [0.55, 1.15, 0.42], 'bolardo', near=True), 'open': False})

# 7. Los faroles negros de fierro, uno por punta y uno en medio (los datos ya traen otros), con su luz; y la de la marquesina.
lamps = []
for x, w, turn in ((-39.0, 3.75, 90), (-13.85, 4.2, 90), (38.4, 2.4, 60)):
    d = (math.cos(math.radians(turn)), math.sin(math.radians(turn)))
    add({'is': 'turned', 'at': [x, 0.1, w], 'profile': [[0.2, 0], [0.2, 0.12], [0.13, 0.3], [0.11, 1.0], [0.075, 1.1], [0.055, 4.9], [0.0, 5.3]], 'sides': 10, 'look': 'bolardo', 'solid': True})
    add({'is': 'bar', 'path': [[x, 4.6, w], [x + 0.3 * d[0], 5.05, w + 0.3 * d[1]], [x + 0.7 * d[0], 5.0, w + 0.7 * d[1]]], 'r': 0.03, 'sides': 6, 'look': 'bolardo', 'open': True})
    add({'is': 'turned', 'at': [x + 0.7 * d[0], 4.42, w + 0.7 * d[1]], 'profile': [[0.0, 0], [0.13, 0.05], [0.17, 0.24]], 'sides': 10, 'look': 'foco'})
    add({'is': 'turned', 'at': [x + 0.7 * d[0], 4.65, w + 0.7 * d[1]], 'profile': [[0.27, 0], [0.24, 0.08], [0.05, 0.26], [0.0, 0.4]], 'sides': 10, 'look': 'bolardo'})
    lamps.append((x + 0.7 * d[0], w + 0.7 * d[1], 4.8, 0.45))
lamps.append((13.1, 2.0, 4.25, 0.35))

plants = {'neem': [[-28.6, 4.1, 40, 56, 72, 19], [28.4, 2.85, 140, 58, 76, 19], [34.4, 2.85, 250, 60, 80, 19]]}

t = math.radians(TURN)
world = lambda x, z: [AT[0] + x * math.cos(t) - z * math.sin(t), AT[1] + x * math.sin(t) + z * math.cos(t)]
area = lambda x0, z0, x1, z1: [world(*p) for p in ((x0, z0), (x1, z0), (x1, z1), (x0, z1))]
file = {
    'name': 'Costado norte del Parque Seminario (Clemente Ballén)',
    'sources': [
        'Frentes, portales, letreros y colores: kaartcam en Mapillary, 949743298758645, 946159796201783, 827990381461885, 133279222180184, 207549450980014, 481175266670782, 349603946580147, 1011258832737604 y 1244719805960994 (2016-06-12), CC BY-SA 4.0',
        'Alto del edificio de arcos, del cuerpo de paneles y de la torre: kaart_2 en Mapillary, 137049835915829 (2023-04-12), CC BY-SA 4.0',
        'Planta: huellas de la ciudad y aérea de Esri World Imagery; el edificio de la esquina de Chile y la esquina blanca, con el alto de los datos',
        'Supuesto: las ventanas de la torre y de los pisos altos, que las fotos no alcanzan; el sitio de los pilares (±1 m)',
    ],
    'origin': list(AT),
    'clear': [area(-41, -22, -2, 3.9), area(-2, -17, 24, 3.4), area(24, -38, 36.6, 3.0)],
    'near': 90,
    'wall': 0.3,
    'finishes': FINISHES,
    'looks': LOOKS,
    'openings': OPENINGS,
    'lights': [{**dict(zip('xz', world(x, z))), 'lift': 0, 'h': h, 'out': 0, 'power': power, 'led': False} for x, z, h, power in lamps],
    'buildings': [{'id': 'parqueSeminarioNorte', 'base': 'ground', 'at': list(AT), 'turn': TURN, 'parts': parts}],
}


def tidy(v):
    if isinstance(v, float):
        v = round(v, 3)
        return int(v) if v == int(v) else v
    if isinstance(v, dict):
        return {k: tidy(x) for k, x in v.items()}
    return [tidy(x) for x in v] if isinstance(v, (list, tuple)) else v


file = tidy(file)
file['buildings'][0]['parts'] = [{**p, 'slope': list(SLOPE)} if 'slope' in p else p for p in file['buildings'][0]['parts']]
one = lambda v: json.dumps(v, ensure_ascii=False, separators=(', ', ': '))
lines = []
for key, value in file.items():
    if key == 'buildings':
        blocks = ['  {' + ', '.join(f'"{k}": {one(v)}' for k, v in b.items() if k != 'parts') + ', "parts": [\n    ' + ',\n    '.join(map(one, b['parts'])) + ']}' for b in value]
        lines.append('"buildings": [\n' + ',\n'.join(blocks) + ']')
    elif key in ('looks', 'openings'):
        lines.append(f'"{key}": {{\n  ' + ',\n  '.join(f'"{k}": {one(v)}' for k, v in value.items()) + '}')
    else:
        lines.append(f'"{key}": {one(value)}')
OUT.write_text('{\n' + ',\n'.join(lines) + '\n}\n')
json.loads(OUT.read_text())
planted = {k: [[*map(lambda v: round(v, 2), world(x, z)), *rest] for x, z, *rest in v] for k, v in plants.items()}
PLANTS.write_text('{"note": "Lo escribe config/sites/parque-seminario-norte/build.py. De las fotos: los tres árboles del borde de la vereda; estimado: su especie.", "plants": {\n' + ',\n'.join(f'  "{k}": {json.dumps(v)}' for k, v in planted.items()) + '}}\n')
json.loads(PLANTS.read_text())
print(OUT.name, len(parts), 'piezas', OUT.stat().st_size // 1024, 'kB;', sum(map(len, plants.values())), 'matas')
