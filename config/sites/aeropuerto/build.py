#!/usr/bin/env python3
"""El aeropuerto José Joaquín de Olmedo: el salón de vidrio y piedra bajo su techo de ala, el paso cubierto de dos pisos hacia el viaducto, las oficinas y el vestíbulo de embarque (tipo `pavilion`).

  python3 config/sites/aeropuerto/build.py      (sin dependencias; escribe config/sites/aeropuerto.json y config/grounds/plants/aeropuerto.json)

Planta: aérea de Esri World Imagery, solo para medir. Alzados: dos panorámicas de kaart_2 ajustadas a la vez contra las esquinas del techo y de los
muros (±0,5 m). Marco: x a lo largo del frente, hacia el norte de la pista; z hacia la calle y el parqueo; y = 0 es el piso. El suelo de los datos
traía ahí un cerro de 3 m que no existe: lo empareja la zona `aeropuerto` de config/region.json. La calzada del viaducto de salidas no es de este
archivo: es el puente 330 de los datos (config/overpasses); aquí van las dos veredas que llegan a ella, a la misma altura (`DECK`).
"""
import json
import math
import pathlib
import random

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT, PLANTS = ROOT / 'config/sites/aeropuerto.json', ROOT / 'config/grounds/plants/aeropuerto.json'
AT, TURN, FLOOR = (-1330.0, -2960.0), 120.1, 5.1
SOUTH, NORTH = -89.3, 69.5  # las puntas de los dos muros de piedra
GLASS = (-49.5, 33.0)  # el muro de vidrio, entre los dos
FACE, STONE = 0.64, 12.4  # la cara de la piedra y su alto
WING = (-91.8, 72.0)  # de dónde a dónde va el techo
# El perfil del techo (z, y): por arriba de la punta hacia atrás, y por abajo de vuelta.
CROWN = ((8.0, 19.6), (7.4, 19.9), (2.06, 19.65), (-11.3, 18.55), (-34.3, 16.6))
BELLY = ((-34.3, 14.0), (-7.2, 14.9), (-0.5, 15.8), (3.4, 17.0), (7.8, 19.0))
DECK, EDGE = 6.2, 25.8  # el piso del viaducto y dónde empieza su calzada
LEGS = ((-49.5, -39.0), (22.0, 33.0))  # las dos patas del paso cubierto
BAR = 19.5  # y su tramo junto al viaducto
WALK = (33.0, 103.0)  # la vereda descubierta
COLUMNS = [round(-63.85 + 10.74 * k, 2) for k in range(2, 16)]  # las columnas redondas, frente a las del viaducto (puente 330 de los datos)
BACK = (-128.0, 206.5, -84.0, -57.0)  # el vestíbulo de embarque

LOOKS = {
    'piedra': {'color': '#b9a893', 'pattern': 'blocks', 'scale': [2.9, 2.9], 'tone': 0.22},
    'tosca': {'color': '#ab9d89', 'pattern': 'blocks', 'scale': [1.5, 0.85], 'tone': 0.75},
    'vidrio': {'color': '#2b6660', 'finish': 'vidrio', 'glow': {'color': '#dff2e6', 'intensity': 0.2}},
    'marco': {'color': '#8fa3a1'},
    'ala': {'color': '#8a9195', 'pattern': 'slabs', 'scale': [0.6, 0.4]},
    'techo': {'color': '#cfd1cf', 'pattern': 'corrugated', 'scale': [0.3, 0.3]},
    'canto': {'color': '#b4babc'},
    'gris': {'color': '#b3b8ba', 'pattern': 'stucco'},
    'lamas': {'color': '#9aa0a3'},
    'claro': {'color': '#c3beb2', 'pattern': 'stucco'},
    'cielo': {'color': '#8d9092', 'pattern': 'stucco', 'ao': 0.8},
    'azotea': {'color': '#a59a8f', 'pattern': 'stucco'},
    'azul': {'color': '#6f86bd', 'pattern': 'corrugated', 'scale': [0.3, 0.3]},
    'blanco': {'color': '#d9dbda', 'pattern': 'stucco'},
    'hormigon': {'color': '#a39c8b', 'pattern': 'stucco'},
    'sombra': {'color': '#34383a', 'pattern': 'stucco'},
    'cortina': {'color': '#4d4238', 'pattern': 'corrugated', 'scale': [0.3, 0.3]},
    'vereda': {'color': '#8b8a86', 'pattern': 'slabs', 'scale': [0.8, 0.8]},
    'calzada': {'color': '#8a8882', 'pattern': 'slabs', 'scale': [1.2, 1.6]},
    'ladrillo': {'color': '#93523f', 'pattern': 'pavers'},
    'bordillo': {'color': '#d5a824'},
    'cesped': {'color': '#4f7030', 'pattern': 'soil'},
    'tierra': {'color': '#4c4a2c', 'pattern': 'soil'},
    'letras': {'color': '#1f5fae'},
    'letrasCanto': {'color': '#174a88'},
    'aire': {'color': '#c2c4c3', 'pattern': 'bars'},
    'rojo': {'color': '#c23b2c'},
    'foco': {'color': '#f2efe4', 'glow': {'color': '#fff1d8', 'intensity': 2.4}},
}
FINISHES = {'vidrio': {'roughness': 0.14, 'metalness': 0.0}}

box = lambda at, size, look, **k: {'is': 'box', 'at': at, 'size': size, 'look': look, 'open': True, **k}
bar = lambda path, look, **k: {'is': 'bar', 'path': path, 'look': look, **k}
slab = lambda ring, y, top, **k: {'is': 'slab', 'ring': ring, 'y': y, 'top': top, **k}
rect = lambda x0, z0, x1, z1: [{'rect': [min(x0, x1), min(z0, z1), max(x0, x1), max(z0, z1)]}]
mass = lambda x0, z0, x1, z1, y0, y1, wall, **k: {'is': 'mass', 'ring': rect(x0, z0, x1, z1), 'y': [y0, y1], 'wall': wall, **k}
RAIL = {'height': 1.05, 'post': {'every': 2.6, 'size': [0.06, 0.06], 'look': 'canto'}, 'lines': {'at': [0.18, 0.36, 0.54, 0.72, 0.9], 'r': 0.016, 'look': 'canto'}, 'cap': {'r': 0.035, 'look': 'canto'}}
solids = []


def mullions(x0, x1, z, y0, y1, side=1, up=1.0, along=2.4):
    """La carpintería de un muro de vidrio que mira a la calle: travesaños cada `up` y montantes cada `along`."""
    rows, posts = int((y1 - y0) / up), int((x1 - x0) / along)
    return [box([(x0 + x1) / 2, y0 + up * 0.5, z + 0.04 * side], [x1 - x0, 0.07, 0.1], 'marco', repeat={'count': rows, 'step': [0, up, 0]}),
            box([x0 + along / 2, y0, z + 0.02 * side], [0.06, y1 - y0, 0.08], 'marco', near=True, repeat={'count': posts, 'step': [along, 0, 0]})]


def flank(z0, z1, x, y0, y1, side, up=1.0):
    """Lo mismo en un costado."""
    return [box([x + 0.04 * side, y0 + up * 0.5, (z0 + z1) / 2], [0.1, 0.07, abs(z1 - z0)], 'marco', repeat={'count': int((y1 - y0) / up), 'step': [0, up, 0]}),
            box([x + 0.03 * side, y0, (z0 + z1) / 2], [0.08, y1 - y0, 0.06], 'marco', near=True)]


def hall():
    """El salón: dos muros de piedra, el vidrio de en medio y de encima, y el ala."""
    a, b = GLASS
    parts = [
        mass(SOUTH, -5.2, a, FACE, -0.5, STONE, 'piedra', top='gris'),
        mass(b, -5.2, NORTH, FACE, -0.5, STONE, 'piedra', top='gris'),
        mass(SOUTH + 0.3, -8.8, NORTH - 0.3, -0.5, -0.5, 16.4, 'vidrio', top='gris'),
        mass(-95.6, -34.0, 75.8, -8.8, -0.5, 12.1, 'tosca', top='gris'),
        mass(WING[0] + 1.5, -33.6, WING[1] - 1.5, -9.2, 12.1, 14.4, 'gris'),
        # La franja que separa la piedra del vidrio alto.
        box([(SOUTH + a) / 2, STONE, FACE - 0.5], [a - SOUTH, 0.16, 1.2], 'canto'),
        box([(b + NORTH) / 2, STONE, FACE - 0.5], [NORTH - b, 0.16, 1.2], 'canto'),
    ]
    parts += mullions(SOUTH + 0.3, a, -0.5, STONE + 0.2, 15.9, up=1.15) + mullions(b, NORTH - 0.3, -0.5, STONE + 0.2, 15.9, up=1.15) + mullions(a, b, -0.5, 0.0, 15.9)
    parts += flank(-8.8, -5.2, SOUTH + 0.3, 0, STONE, -1) + flank(-8.8, -5.2, NORTH - 0.3, 0, STONE, 1) + flank(-8.8, -0.5, SOUTH + 0.3, STONE, 15.0, -1) + flank(-8.8, -0.5, NORTH - 0.3, STONE, 15.0, 1)
    # La celosía gris de encima de la piedra tosca, en la esquina y el costado de cada punta, y el hueco café del norte.
    for x0, x1, side in ((-95.6, SOUTH + 0.3, -95.6), (NORTH - 0.3, 75.8, 75.8)):
        parts += [box([(x0 + x1) / 2, 12.2, -8.9], [x1 - x0, 0.15, 0.08], 'lamas', repeat={'count': 5, 'step': [0, 0.3, 0]}), box([side, 12.2, -21.4], [0.08, 0.15, 25.0], 'lamas', repeat={'count': 5, 'step': [0, 0.3, 0]})]
        parts.append(box([side, 12.1, -8.9], [0.12, 1.5, 0.12], 'marco', near=True))
    parts += [box([75.8, 7.6, -17.0], [0.12, 2.7, 6.4], 'cortina'), box([75.9, 10.3, -17.0], [0.5, 0.16, 6.8], 'tosca', near=True)]
    # El ala: su panza y su canto, y la piel de encima.
    parts.append({'is': 'plate', 'at': [WING[0], 0, 0], 'turn': 90, 'outline': [list(p) for p in CROWN + BELLY], 'thickness': WING[1] - WING[0], 'face': 'canto', 'back': 'canto', 'edge': 'ala'})
    for (z0, y0), (z1, y1) in zip(CROWN, CROWN[1:]):
        parts.append({'is': 'sail', 'corners': [[WING[0], y0 + 0.05, z0], [WING[1], y0 + 0.05, z0], [WING[1], y1 + 0.05, z1], [WING[0], y1 + 0.05, z1]], 'sag': [0, 0], 'grid': [1, 1], 'look': 'canto' if z0 == 8.0 else 'techo', 'under': 'canto'})
    parts.append(box([(WING[0] + WING[1]) / 2, 19.02, 7.95], [WING[1] - WING[0], 0.62, 0.14], 'canto'))
    parts.append({'is': 'letters', 'text': 'Aeropuerto José Joaquín de Olmedo', 'font': 'bold', 'height': 1.2, 'depth': 0.16, 'at': [(b + NORTH) / 2, 9.9, FACE], 'turn': 0, 'flush': True, 'spacing': 0.2, 'face': 'letras', 'side': 'letrasCanto'})
    return parts


def walkway():
    """El paso cubierto de dos pisos, en U, y la vereda descubierta del viaducto."""
    parts, (a, b) = [], (LEGS[0][0], LEGS[1][1])
    floors = [rect(*LEGS[0][:1], -0.4, LEGS[0][1], BAR), rect(LEGS[1][0], -0.4, LEGS[1][1], BAR), rect(a, BAR, b, EDGE)]
    for ring in floors:
        parts += [slab(ring, [DECK - 1.1, DECK], 'vereda', side='blanco', bottom='cielo'), slab(ring, [9.15, 9.95], 'techo', side='blanco', bottom='cielo', floor=False)]
    # Las columnas blancas de los dos pisos.
    spots = [(x, z) for x0, x1 in LEGS for x in (x0 + 0.35, x1 - 0.35) for z in (3.1, 9.9, 16.6)] + [(x, BAR + 0.35) for x in (a + 0.35, -39.35, -28.8, -18.6, -8.5, 1.6, 11.8, 22.35, b - 0.35)]
    for x, z in spots:
        parts += [bar([[x, 0, z], [x, DECK - 1.1, z]], 'blanco', r=0.17, sides=8, solid=True), bar([[x, DECK, z], [x, 9.15, z]], 'blanco', r=0.11, sides=8, solid=True)]
    parts += [bar([[x, DECK, EDGE - 0.4], [x, 9.15, EDGE - 0.4]], 'blanco', r=0.11, sides=8, solid=True) for x in (a + 0.35, -39.35, -28.8, -18.6, -8.5, 1.6, 11.8, 22.35, b - 0.35)]
    # Las barandas: por fuera de la U, y por dentro.
    y = DECK
    parts += [{'is': 'rail', 'path': p, **RAIL} for p in (
        [[a + 0.12, y, 0.3], [a + 0.12, y, EDGE - 0.1]],
        [[LEGS[0][1] - 0.12, y, 0.3], [LEGS[0][1] - 0.12, y, BAR + 0.12], [LEGS[1][0] + 0.12, y, BAR + 0.12], [LEGS[1][0] + 0.12, y, 0.3]],
        [[b - 0.12, y, 0.3], [b - 0.12, y, 20.6]],
    )]
    # Las puertas de abajo y de arriba, y los focos del techo.
    for x0, x1 in LEGS:
        m = (x0 + x1) / 2
        parts += [box([m, 0.05, -0.42], [5.2, 2.9, 0.16], 'sombra'), box([m, DECK, -0.42], [5.2, 2.6, 0.16], 'sombra'), box([m, 2.95, -0.36], [5.6, 0.16, 0.3], 'blanco'), box([m, DECK + 2.6, -0.36], [5.6, 0.16, 0.3], 'blanco')]
        parts += [box([m, top, 3.0], [1.4, 0.07, 0.2], 'foco', repeat={'count': 4, 'step': [0, 0, 5.0]}) for top in (DECK - 1.17, 9.08)]
    parts += [box([a + 6, 9.08, 22.6], [1.4, 0.07, 0.2], 'foco', repeat={'count': 8, 'step': [10.0, 0, 0]}), box([a + 6, DECK - 1.17, 22.6], [1.4, 0.07, 0.2], 'foco', repeat={'count': 8, 'step': [10.0, 0, 0]})]
    # La vereda descubierta, su canto, sus vigas y sus columnas redondas.
    inner, (u, v) = 20.6, WALK
    parts += [slab(rect(u, inner, v, EDGE), [DECK - 0.35, DECK], 'vereda', side='hormigon', bottom='hormigon'), box([(u + v) / 2, DECK - 1.35, inner + 0.25], [v - u, 1.05, 0.4], 'hormigon'), box([v - 0.2, DECK - 1.35, (inner + EDGE) / 2], [0.4, 1.05, EDGE - inner], 'hormigon')]
    for x in COLUMNS:
        if x < u or x < v - 1:
            r = 0.6 if x > u else 0.5
            parts.append(bar([[x, 0, 21.4], [x, DECK - 1.1 if x < u else DECK - 1.6, 21.4]], 'hormigon', r=r, sides=14, solid=True))
            if x > u:
                parts.append(box([x, DECK - 1.7, (inner + EDGE) / 2 + 0.1], [1.0, 1.35, EDGE - inner - 0.2], 'hormigon'))
    # La baranda blanca de tubos del viaducto, también de este lado.
    white = {'height': 0.95, 'post': {'every': 2.9, 'size': [0.28, 0.22], 'look': 'blanco'}, 'lines': {'at': [0.42, 0.78], 'r': 0.06, 'look': 'blanco'}, 'cap': {'r': 0.07, 'look': 'blanco'}}
    parts.append({'is': 'rail', 'path': [[u, DECK, inner + 0.2], [v - 0.2, DECK, inner + 0.2], [v - 0.2, DECK, EDGE]], **white})
    return parts


def offices():
    """Las oficinas del sur: vidrio en la punta, el muro de piedra, el vidrio hundido y la piedra volada; y el ala de vidrio que las une al salón."""
    parts = [
        mass(-181.0, -41.0, -164.0, -18.0, -0.5, 13.5, 'vidrio'),
        mass(-181.3, -41.2, -163.8, -17.7, 13.5, 14.5, 'gris', top='azotea', bottom='gris'),
        mass(-164.0, -41.0, -143.0, -18.0, -0.5, 14.4, 'piedra', top='azotea'),
        mass(-143.0, -41.0, -126.0, -19.0, -0.5, 3.4, 'sombra'),
        mass(-143.0, -41.0, -126.0, -16.5, 3.4, 10.5, 'vidrio', bottom='cielo'),
        mass(-143.0, -41.0, -126.0, -16.2, 10.5, 12.9, 'gris', top='azotea', bottom='gris'),
        mass(-126.2, -23.0, -116.2, -10.0, 3.4, 11.0, 'piedra', top='azotea', bottom='cielo'),
        mass(-126.0, -41.0, -116.2, -14.5, -0.5, 3.4, 'sombra'),
        mass(-126.0, -41.0, -116.2, -23.0, 3.4, 11.6, 'gris', top='azul'),
        box([-119.0, 14.4 - 1.5, -30.0], [9.0, 1.6, 5.0], 'aire', near=True),
        # El ala de vidrio, sobre el paso de los carros, con su cortina metálica al fondo.
        mass(-116.4, -33.0, -95.6, -17.5, 3.4, 10.9, 'vidrio', bottom='cielo'),
        mass(-116.2, -33.2, -95.4, -16.9, 10.9, 12.4, 'gris', top='azotea', bottom='gris'),
        mass(-116.2, -33.2, -95.4, -16.9, 3.0, 3.5, 'gris', bottom='cielo'),
        mass(-116.4, -33.0, -95.6, -31.0, -0.5, 3.4, 'claro'),
        box([-108.0, 0, -30.95], [8.4, 2.9, 0.16], 'cortina'),
    ]
    parts += mullions(-181, -164, -18.0, 0.2, 13.4) + flank(-41, -18, -181.0, 0.2, 13.4, -1) + mullions(-143, -126, -16.5, 3.5, 10.5) + mullions(-116.2, -95.6, -17.5, 3.6, 10.9)
    parts += [bar([[x, 0, z], [x, 3.4, z]], 'claro', r=0.28, sides=10, solid=True) for x, z in ((-125.4, -10.8), (-120.1, -10.8), (-116.8, -10.8), (-141.6, -17.4), (-134.5, -17.4), (-127.4, -17.4), (-112.6, -18.4), (-96.4, -18.4))]
    parts += [box([x, 3.0, z], [1.4, 0.07, 0.2], 'foco') for x, z in ((-108, -20), (-101, -20), (-108, -27), (-101, -27))]
    # Lo que queda detrás: el galpón blanco, el angosto y el cuarto azul.
    parts += [mass(-184.0, -57.5, -138.0, -46.5, -0.5, 8.6, 'claro', top='blanco'), mass(-187.0, -66.5, -140.0, -61.5, -0.5, 6.2, 'claro', top='azotea'), mass(-137.0, -71.0, -113.5, -47.0, -0.5, 7.2, 'claro', top='azul')]
    return parts


def boarding():
    """El vestíbulo de embarque, el cuerpo que lo une al salón y las mangas."""
    x0, x1, z0, z1 = BACK
    parts = [
        mass(x0 + 1.5, z0 + 1.0, x1 - 1.5, z1 - 1.0, -0.5, 5.4, 'claro'),
        mass(x0 + 2.0, z0 + 1.5, x1 - 2.0, z1 - 1.5, 5.4, 11.2, 'vidrio'),
        slab(rect(x0, z0 - 1.6, x1, z1 + 1.6), [11.2, 12.1], 'techo', side='canto', bottom='ala', floor=False),
        mass(-85.0, -57.5, 63.0, -33.8, -0.5, 9.2, 'claro', top='azotea'),
        mass(-52.0, -57.5, 30.0, -33.8, 9.2, 13.6, 'gris', top='techo'),
        mass(-113.0, -57.5, -85.0, -33.8, -0.5, 8.4, 'claro', top='blanco'),
    ]
    parts += mullions(x0 + 2.0, x1 - 2.0, z1 - 1.5, 5.5, 11.0, up=1.4, along=4.8) + mullions(x0 + 2.0, x1 - 2.0, z0 + 1.5, 5.5, 11.0, side=-1, up=1.4, along=4.8)
    parts += [box([x, 9.2, z], [3.2, 1.7, 2.4], 'aire', near=True, repeat={'count': 4, 'step': [0, 0, -4.6]}) for x, z in ((-79.0, -38.0), (-70.0, -38.0), (-61.0, -38.0), (38.0, -38.0), (47.0, -38.0), (56.0, -38.0))]
    # Cada manga: el pasillo fijo, la rotonda sobre su columna y el brazo que sale al avión.
    for x, swing in ((191.0, 12.0), (122.0, 8.0), (39.0, -26.0), (-44.0, 10.0), (-119.0, 14.0)):
        t = math.radians(swing)
        far = (x + 24.0 * math.sin(t), -107.0 - 24.0 * math.cos(t))
        parts += [box([x, 4.3, -94.5], [3.6, 3.0, 22.0], 'blanco'), {'is': 'turned', 'at': [x, 4.0, -107.0], 'profile': [[2.7, 0], [2.7, 3.5], [0, 3.9]], 'sides': 12, 'look': 'gris'}, bar([[x, 0, -107.0], [x, 4.0, -107.0]], 'gris', r=0.5, sides=8, solid=True),
                  box([(x + far[0]) / 2, 4.2, (-107.0 + far[1]) / 2], [2.9, 2.8, 24.0], 'blanco', turn=-swing), bar([[(x + 3 * far[0]) / 4, 0, (-107.0 + 3 * far[1]) / 4], [(x + 3 * far[0]) / 4, 4.2, (-107.0 + 3 * far[1]) / 4]], 'gris', r=0.35, sides=8, solid=True)]
        solids.append({'box': [x, -91.0, 1.8, 7.0, 0], 'y': [4.3, 7.3]})
    return parts


BEDS = {
    'sur': ((-96.8, 0.9), (-50.4, 0.9), (-50.4, 10.2), (-94.0, 10.2), (-96.8, 7.4)),
    'esquina': ((-96.8, -8.6), (-90.0, -8.6), (-90.0, 0.9), (-96.8, 0.9)),
    'patio': ((-38.4, 0.0), (21.4, 0.0), (21.4, 18.2), (-38.4, 18.2)),
    'norte': ((33.7, 0.9), (76.2, 0.9), (76.2, -34.0), (62.0, -34.0), (62.0, -50.0), (131.0, -50.0), (131.0, -31.0), (166.0, 9.0), (150.0, 13.5), (122.0, 17.0), (104.0, 18.6), (84.0, 17.4), (60.0, 13.2), (33.7, 11.4)),
    'entrada': ((-121.8, -7.6), (-114.6, -7.6), (-114.6, 7.6), (-117.4, 10.0), (-121.8, 8.6)),
}


def grounds():
    """Las veredas, los jardines, la entrada de ladrillo con su barrera, el piso de la calle bajo el viaducto y la marquesina del parqueo."""
    parts = [slab([list(p) for p in ring], [-0.4, 0.2], 'cesped', side='vereda') for ring in BEDS.values()]
    walk = [(-97.2, 10.0), (-94.0, 10.2), (-50.0, 10.2), (-50.0, 0.4), (-38.6, 0.4), (-38.6, 18.2), (21.6, 18.2), (21.6, 0.4), (33.6, 0.4), (33.6, 11.4), (60.0, 13.2), (84.0, 17.4), (104.0, 18.6), (104.0, 20.2), (-69.0, 20.2), (-76.0, 18.4), (-94.0, 18.4), (-97.2, 16.0)]
    parts.append(slab([list(p) for p in walk], [-0.4, 0.14], 'vereda', side='bordillo'))
    parts.append(slab(rect(-113.4, -31.0, -97.4, 18.6), [-0.4, 0.05], 'ladrillo', side='ladrillo', floor=False))
    parts += [box([-98.4, 0, 9.0], [0.5, 1.1, 0.5], 'blanco'), box([-102.6, 0.92, 9.0], [7.6, 0.1, 0.12], 'rojo', near=True), *[bar([[x, 0, 12.6], [x, 0.95, 12.6]], 'rojo', r=0.09, sides=8, near=True) for x in (-111.6, -109.6, -107.8)]]
    # Los letreros blancos de la vereda, vistos de atrás.
    for x, z in ((-95.6, 14.4), (-90.4, 14.8), (-72.0, 15.2)):
        parts += [bar([[x, 0, z], [x, 2.3, z]], 'blanco', r=0.045, sides=6, near=True), box([x, 1.9, z], [0.75, 0.95, 0.05], 'blanco', near=True)]
    # La marquesina que cruza el parqueo.
    parts.append(slab(rect(-47.0, 56.0, -41.0, 162.0), [3.0, 3.25], 'blanco', side='canto', bottom='cielo', floor=False))
    parts += [bar([[x, 0, 58.0 + 10.2 * k], [x, 3.0, 58.0 + 10.2 * k]], 'canto', r=0.09, sides=8, solid=True) for x in (-46.3, -41.7) for k in range(11)]
    return parts


t = math.radians(TURN)
world = lambda x, z: [AT[0] + x * math.cos(t) - z * math.sin(t), AT[1] + x * math.sin(t) + z * math.cos(t)]
ring = lambda x0, z0, x1, z1: [world(x, z) for x, z in ((x0, z0), (x1, z0), (x1, z1), (x0, z1))]
lamps = []
for x, z, h, p in [((a + b) / 2, z, 4.9, 0.5) for a, b in LEGS for z in (6.0, 15.0)] + [(x, 22.6, 4.9, 0.45) for x in (-28.0, -8.0, 12.0)] + [(x, 13.0, 9.0, 0.7) for x in (-84.0, -62.0, 44.0, 64.0)] + [(-104.0, -22.0, 3.0, 0.5), (-120.0, -12.0, 3.2, 0.4)]:
    a, b = world(x, z)
    lamps.append({'x': a, 'z': b, 'lift': 0, 'h': h, 'out': 0, 'power': p, 'led': True})

parts = hall() + walkway() + offices() + boarding() + grounds()
file = {
    'name': 'Aeropuerto José Joaquín de Olmedo',
    'generated': 'config/sites/aeropuerto/build.py',
    'sources': [
        'Muros, vidrios, techo, paso cubierto y oficinas: panorámicas de kaart_2 en Mapillary, 912800296651891, 1167051090636762, 1168938083797377, 1404512017059394, 912971916577138 y 1129869028415477 (2023-04-13), CC BY-SA 4.0. Alturas ±0,5 m',
        'Planta: aérea de Esri World Imagery, solo para medir',
        'Supuesto: las fachadas que dan a la pista, las mangas y los techos de atrás salen solo de la aérea; las puertas del salón',
    ],
    'origin': list(AT),
    'clear': [ring(-129, -100, 208, 28), ring(-190, -72, -112, -9), ring(-48, 54, -40, 164)],
    'opens': [ring(LEGS[0][0], BAR, LEGS[1][1], EDGE + 0.5), ring(WALK[0], 20.6, WALK[1], EDGE + 0.5)],
    'near': 280,
    'wall': 0.3,
    'finishes': FINISHES,
    'looks': LOOKS,
    'buildings': [{'id': 'aeropuerto', 'candidate': 'El lado de la pista no sale en ninguna foto de la calle: es sencillo y sigue la aérea', 'base': FLOOR, 'at': list(AT), 'turn': TURN, 'parts': parts, 'solids': solids}],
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

# Las matas: de las fotos, las palmas contra la piedra, los setos y las copas del parqueo; de la aérea, el bosque del jardín del norte.
rnd, plants = random.Random('aeropuerto'), {}


def put(kind, x, z, wide, high, y=0.2):
    plants.setdefault(kind, []).append([*(round(v, 2) for v in world(x, z)), rnd.randrange(360), wide, high, round(y * 100)])  # la altura va sobre el suelo del juego


def hedge(kinds, x0, x1, z0, z1, every, wide, high):
    """Matas en filas parejas y algo movidas."""
    for i in range(int((x1 - x0) / every)):
        for j in range(max(1, int((z1 - z0) / every))):
            put(rnd.choice(kinds), x0 + every * (i + rnd.uniform(0.3, 0.7)), z0 + every * (j + rnd.uniform(0.3, 0.7)), rnd.randrange(wide - 1, wide + 2), rnd.randrange(high - 1, high + 2))


def inside(x, z, poly):
    hit = False
    for (a, b), (c, d) in zip(poly, poly[1:] + poly[:1]):
        if (b > z) != (d > z) and x < (c - a) * (z - b) / (d - b) + a:
            hit = not hit
    return hit


for x, z, high in ((-86.5, 3.2, 9), (-82.6, 3.6, 9), (-74.6, 3.2, 12), (-71.4, 4.6, 8), (-67.4, 3.2, 12), (-65.6, 4.4, 11), (-60.8, 3.2, 10), (-59.4, 4.4, 10), (-54.4, 3.4, 11)):
    put('manila', x, z, 10, high)
for x, z, high in ((36.5, 3.4, 10), (41.0, 3.2, 11), (46.2, 3.6, 10), (52.0, 3.2, 11), (57.0, 3.4, 10), (61.8, 3.2, 11), (66.5, 3.4, 10), (72.0, 2.4, 10)):
    put('manila', x, z, 10, high)
for x, z, high in ((-94.0, 3.6, 13), (-117.6, 4.0, 13), (-120.4, 1.4, 11)):
    put('palma_real', x, z, 12, high)
for x, z, wide, high in ((49.5, 9.6, 13, 9), (57.5, 10.2, 12, 8)):  # los dos sauces: lo más parecido que hay
    put('neem', x, z, wide, high)
for x, z in ((-95.0, -2.0), (-94.4, 7.2), (-88.6, 7.6), (-92.8, -5.4)):
    put('fenix', x, z, 11, 9)
hedge(['duranta', 'seto_dorado'], -92.0, -51.0, 8.6, 10.0, 1.3, 13, 9)
hedge(['heliconia', 'ginger', 'hoja_ancha', 'cordyline'], -92.0, -51.0, 5.6, 8.4, 1.9, 13, 11)
hedge(['ixora', 'croto'], -96.0, -93.0, 8.0, 9.6, 1.2, 11, 9)
hedge(['duranta', 'ixora'], 35.0, 60.0, 9.4, 11.0, 1.3, 12, 9)
hedge(['croto', 'hoja_ancha', 'cordyline'], 35.0, 74.0, 5.0, 8.6, 2.2, 13, 11)
hedge(['cordyline', 'croto', 'hoja_ancha'], -37.6, 20.8, 13.4, 17.4, 2.2, 13, 11)
for x in range(-36, 21, 6):
    put('washingtonia' if x % 12 else 'manila', x + rnd.uniform(-1, 1), 6.5 + rnd.uniform(-2.0, 2.5), 10, rnd.randrange(8, 11))
hedge(['ixora', 'croto'], -121.0, -115.4, 6.6, 7.8, 1.3, 12, 9)
grove = list(BEDS['norte'])
for x in range(80, 160, 9):
    for z in range(-46, 14, 9):
        u, v = x + rnd.uniform(-2.6, 2.6), z + rnd.uniform(-2.6, 2.6)
        # El claro de césped junto a la calle queda sin árboles, como en la foto.
        if inside(u - 3, v, grove) and inside(u + 3, v, grove) and v < 4 - max(0, u - 118) * 0.2:
            kind = rnd.choice(['neem', 'ficus', 'almendro', 'manila', 'fenix', 'neem'])
            put(kind, u, v, rnd.randrange(8, 12), rnd.randrange(8, 12))
hedge(['heliconia', 'hoja_ancha', 'duranta', 'croto'], 80.0, 128.0, 4.6, 8.4, 2.3, 14, 12)
# Las copas redondas del borde del parqueo y las de la calle de las oficinas.
for k in range(28):
    x = -189.0 + 9.0 * k
    if not any(a < x < b for a, b in ((-48, -40), (24, 33), (-114, -94), (43, 90))):
        put('ficus', x + rnd.uniform(-0.8, 0.8), 45.0, 9, 7, 0)
for x in range(-188, -128, 8):
    put('ficus', x + rnd.uniform(-0.8, 0.8), 16.4, 8, 6, 0)
PLANTS.write_text('{"note": "Lo escribe config/sites/aeropuerto/build.py. De las fotos: las palmas contra la piedra, los setos y las copas del parqueo (±2 m); de la aérea: el bosque del norte; estimado: la especie.", "plants": {\n' + ',\n'.join(f'  "{k}": {one(v)}' for k, v in sorted(plants.items())) + '\n}}\n')
json.loads(PLANTS.read_text())
print(OUT.name, len(parts), 'piezas', len(solids), 'cajas', OUT.stat().st_size // 1024, 'kB;', sum(map(len, plants.values())), 'matas')
