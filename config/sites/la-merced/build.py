#!/usr/bin/env python3
"""La Basílica de Nuestra Señora de La Merced y su casa parroquial, frente a la plaza (tipo `pavilion`).

  python3 config/sites/la-merced/build.py      (sin dependencias; escribe config/sites/la-merced.json)

Planta: la huella 26_28#177 de los datos, 19,3 × 44 m. Alzados: panorámicas de kaart_2 puestas de frente sobre su plano (tools/details/fachada.py) y
escaladas para que el frente mida lo que la huella; alturas ±1 m. Marco: el centro de la huella, x a lo largo del frente (este-sureste) y z hacia la
plaza (sur-suroeste); y = 0 es la vereda. Lo que se repite se arma en el marco de su pared: x a lo largo, z hacia afuera.
"""
import json
import math
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT = ROOT / 'config/sites/la-merced.json'
FOOT = [(-929.5, 1646.4), (-947.1, 1686.7), (-929.4, 1694.4), (-911.8, 1654.1)]
AT = [round(sum(p[k] for p in FOOT) / 4, 2) for k in (0, 1)]
TURN, FLOOR = 23.55, 2.56
W, FRONT, BACK = 9.65, 22.0, -22.0  # medio ancho, el frente y el fondo de la huella
CENTER = 4.75  # medio ancho del cuerpo del medio
TOWER, REAR = 21.25, 15.9  # el frente y la espalda de las torres
HOUSE = -14.3  # donde acaba la nave y empieza la casa parroquial
SIDE = 9.3  # la pared de la nave, metida respecto de la torre
EAVE, TOP = 28.6, 30.1  # la cornisa de las torres
BAY, FIRST = 5.75, 14.6  # las pilastras del costado

LOOKS = {
    'crema': {'color': '#cfc2a3', 'pattern': 'slabs', 'scale': [0.05, 6.4]},
    'liso': {'color': '#d6caac', 'pattern': 'stucco'},
    'moldura': {'color': '#8f7668', 'pattern': 'stucco'},
    'panel': {'color': '#ab9683', 'pattern': 'stucco'},
    'claro': {'color': '#c9b79b', 'pattern': 'stucco'},
    'zocalo': {'color': '#5f473a', 'pattern': 'stucco'},
    'rombo': {'color': '#745a4b', 'pattern': 'diamonds', 'scale': [0.9, 0.7]},
    'puerta': {'color': '#2f3632', 'pattern': 'stucco'},
    'madera': {'color': '#6d4a3c', 'pattern': 'stucco'},
    'vitral': {'color': '#8b7f78', 'pattern': 'diamonds', 'scale': [2.0, 1.5]},
    'vidrio': {'color': '#3f4648', 'finish': 'vidrio'},
    'rosa': {'color': '#4d5f7d'},
    'estrella': {'color': '#d7d3c8'},
    'reloj': {'color': '#eceae2'},
    'aguja': {'color': '#2c2a28'},
    'terraza': {'color': '#b5a68c', 'pattern': 'stucco'},
    'cubierta': {'color': '#8b8378', 'pattern': 'corrugated'},
    'casa': {'color': '#dccfb9', 'pattern': 'stucco'},
    'casaBaja': {'color': '#c3aaa5', 'pattern': 'stucco'},
    'casaMoldura': {'color': '#a38f89', 'pattern': 'stucco'},
    'persiana': {'color': '#4c4643', 'pattern': 'shutter'},
    'letra': {'color': '#4a3a38'},
    'escudo': {'color': '#c9a24c'},
}
FINISHES = {'vidrio': {'roughness': 0.16, 'metalness': 0.0}}
rect_window = lambda fill, w, **k: {'depth': 0.18, 'fill': fill, 'reveal': 'casaMoldura', 'surround': {'look': 'casaMoldura', 'size': [0.14, 0.06]}, **k}
OPENINGS = {
    'ventana': rect_window('vidrio', 1.3, frame={'look': 'estrella', 'size': [0.05, 0.04], 'bars': [2, 2]}, sill={'look': 'casaMoldura', 'size': [0.12, 0.14, 0.12]}),
    'local': {'depth': 0.2, 'fill': 'persiana', 'reveal': 'casaBaja'},
    'respiradero': {'depth': 0.12, 'fill': 'aguja', 'reveal': 'casaMoldura'},
}

box = lambda at, size, look, **k: {'is': 'box', 'at': at, 'size': size, 'look': look, 'open': True, **k}
bar = lambda path, look, **k: {'is': 'bar', 'path': path, 'look': look, **k}
plate = lambda at, outline, look, thick, edge=None, **k: {'is': 'plate', 'at': at, 'outline': outline, 'thickness': thick, 'face': look, 'edge': edge or look, **k}
turned = lambda at, profile, look, sides, **k: {'is': 'turned', 'at': at, 'profile': profile, 'look': look, 'sides': sides, **k}
group = lambda at, turn, parts, **k: {'is': 'group', 'at': at, 'turn': turn, 'parts': parts, **k}
rect = lambda x0, y0, x1, y1: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
span = lambda x0, x1, y0, y1, z, out, look, **k: box([(x0 + x1) / 2, y0, z + out / 2], [abs(x1 - x0), y1 - y0, out], look, **k)


def arch(w, s, top, x=0.0, n=6):
    """Los puntos de un arco apuntado, de izquierda a derecha: medio ancho, arranque y punta."""
    h = top - s
    r = (w * w + h * h) / (2 * w)
    t = math.atan2(h, r - w)
    left = [[x + (r - w) - r * math.cos(t * k / n), s + r * math.sin(t * k / n)] for k in range(n + 1)]
    return left + [[2 * x - a, b] for a, b in left[-2::-1]]


lancet = lambda w, y0, s, top, x=0.0, n=5: [[x - w, y0], *arch(w, s, top, x, n), [x + w, y0]]
circle = lambda x, y, r, n=18: [[x + r * math.cos(2 * math.pi * k / n), y + r * math.sin(2 * math.pi * k / n)] for k in range(n)]


def ring(z, outer, inner, look, thick, y0=0.0, **k):
    """La faja entre dos arcos (medio ancho, arranque, punta), abierta por abajo."""
    a, b = arch(*outer), arch(*inner)
    return plate([0, 0, z], [[-outer[0], y0], *a, [outer[0], y0], [inner[0], y0], *b[::-1], [-inner[0], y0]], look, thick, **k)


hoop = lambda x, y, z, r, w, look, thick, n=18, **k: plate([0, 0, z], circle(x, y, r, n), look, thick, holes=[circle(x, y, r - w, n)], **k)


def tube(z, spec, look, r, y0, **k):
    pts = arch(*spec)
    return bar([[-spec[0], y0, z], *[[a, b, z] for a, b in pts], [spec[0], y0, z]], look, r=r, sides=5, **k)


def rose(x, y, r, z, look='claro'):
    """Un medallón de cuatro hojas."""
    parts = [hoop(x, y, z + 0.1, r, r * 0.2, 'moldura', 0.12)]
    parts.append(plate([0, 0, z + 0.03], circle(x, y, r * 0.86, 12), 'panel', 0.03))
    for k in range(4):
        a = math.pi / 4 + math.pi / 2 * k
        parts.append(hoop(x + r * 0.38 * math.cos(a), y + r * 0.38 * math.sin(a), z + 0.1, r * 0.36, r * 0.1, look, 0.08, 8, near=True))
    return parts


def crockets(p, q, z, look='moldura', step=0.5, size=0.2):
    """Las hojitas que suben por un canto inclinado."""
    n = max(1, round(math.dist(p, q) / step))
    a = math.degrees(math.atan2(q[1] - p[1], q[0] - p[0]))
    return [box([p[0] + (q[0] - p[0]) * (k + 0.5) / n, p[1] + (q[1] - p[1]) * (k + 0.5) / n - size / 2, z], [size, size, size * 0.8], look, tilt=[a + 20, 0], near=True) for k in range(n)]


def raking(half, foot, apex, z, w, out, look):
    """Las dos fajas inclinadas de un gablete, en una sola pieza."""
    k = w * math.hypot(half, apex - foot) / half  # alto que quita el ancho de la faja
    return plate([0, 0, z + out], [[-half, foot], [0, apex], [half, foot], [half - w * 1.15, foot], [0, apex - k], [-half + w * 1.15, foot]], look, out)


def lights(half, shift=0.0):
    """El paño de ventanas de las torres: dos ojivas abajo, dos arriba y el reloj. Devuelve lo que se cala en la pared y lo que se le pone."""
    y0, y1, u = 11.7, 27.8, half * 0.41
    holes = [lancet(half * 0.25, a, s, t, shift + side * u) for a, s, t in ((13.3, 16.6, 17.9), (21.1, 23.3, 24.4)) for side in (-1, 1)] + [circle(shift, 25.5, 0.55, 16)]
    parts = [
        plate([0, 0, 0.05], rect(shift - half + 0.2, y0, shift + half - 0.2, y1), 'panel', 0.05, holes=holes),
        plate([0, 0, 0.2], rect(shift - half, y0, shift + half, y1), 'moldura', 0.2, holes=[rect(shift - half + 0.3, y0 + 0.3, shift + half - 0.3, y1 - 0.3)]),
        span(shift - half - 0.12, shift + half + 0.12, y0 - 0.12, y0 + 0.18, 0, 0.4, 'moldura'),
        span(shift - half + 0.15, shift + half - 0.15, 20.65, 20.95, 0, 0.38, 'moldura'),
        plate([0, 0, -0.33], rect(shift - half * 0.8, 13, shift + half * 0.8, 24.6), 'vitral', 0.04),
        plate([0, 0, -0.12], circle(shift, 25.5, 0.6, 16), 'reloj', 0.04),
        bar([[shift, 25.5, -0.09], [shift + 0.24, 25.78, -0.09]], 'aguja', flat=[0.05, 0.02], near=True),
        bar([[shift, 25.5, -0.09], [shift - 0.42, 25.36, -0.09]], 'aguja', flat=[0.04, 0.02], near=True),
        hoop(shift, 25.5, 0.16, 0.74, 0.17, 'claro', 0.16, 16),
    ]
    for s, t, foot in ((16.2, 20.2, y0 + 0.3), (23.0, 27.2, 21.0)):  # los arcos grandes que abrazan cada par
        wide = half - 0.34
        parts.append(group([shift, 0, 0], 0, [ring(0.17, (wide, s, t), (wide - 0.2, s, t - 0.35), 'moldura', 0.13, foot)]))
    for a, s, t in ((13.3, 16.6, 17.9), (21.1, 23.3, 24.4)):
        for side in (-1, 1):
            w = half * 0.25
            parts.append(group([shift + side * u, 0, 0], 0, [ring(0.15, (w + 0.13, s, t + 0.22), (w, s, t), 'moldura', 0.12, a)]))
    for side in (-1, 1):
        parts.append(plate([0, 0, 0.14], rect(shift + side * u - 0.32, 12.15, shift + side * u + 0.32, 12.85), 'claro', 0.1, holes=[circle(shift + side * u, 12.5, 0.2, 8)], near=True))
        parts.append(bar([[shift + side * (half - 0.35), 20.55, 0.12], [shift, 18.75, 0.12]], 'moldura', flat=[0.14, 0.1], near=True))
    parts.append(plate([0, 0, 0.12], [[shift - 0.35, 18.5], [shift, 17.9], [shift + 0.35, 18.5], [shift, 19.2]], 'claro', 0.08, near=True))
    return holes, parts


def side_portal():
    """La puerta de cada torre, con su conopio y sus arquivoltas."""
    hole = lancet(1.3, 0, 3.1, 5.15)
    parts = [
        ring(0.32, (1.95, 3.2, 6.7), (1.62, 3.2, 6.1), 'moldura', 0.32, 3.1),
        ring(0.2, (1.62, 3.2, 6.1), (1.28, 3.1, 5.15), 'claro', 0.2, 0.3),
        tube(0.2, (1.44, 3.15, 5.6), 'moldura', 0.07, 0.3, near=True),
        ring(-0.25, (1.32, 3.1, 5.2), (1.12, 3.0, 4.9), 'moldura', 0.25, 0),
        ring(-0.45, (1.16, 3.0, 4.95), (0.95, 2.95, 4.65), 'claro', 0.2, 0),
        plate([0, 0, -0.68], lancet(1.0, 0, 2.95, 4.7), 'puerta', 0.05),
        plate([0, 0, -0.63], rect(-0.03, 0.1, 0.03, 4.4), 'aguja', 0.05, near=True),
        turned([0, 6.55, 0.2], [[0.1, 0], [0.12, 0.35], [0.26, 0.55], [0.1, 0.75], [0.03, 1.15], [0, 1.2]], 'moldura', 6),
        *rose(0, 5.62, 0.3, 0.2),
    ]
    for s in (-1, 1):
        parts.append(box([s * 1.8, 2.75, 0.2], [0.42, 0.4, 0.4], 'moldura'))
        parts += [box([s * (1.95 - 1.95 * (1 - math.cos(t)) * 0.95), 3.3 + 3.35 * math.sin(t), 0.3], [0.17, 0.17, 0.17], 'moldura', tilt=[45, 0], near=True) for t in (0.15, 0.35, 0.55, 0.75, 0.95, 1.15)]
    return hole, parts


def plinth(x0, x1, z=0.0, top=2.25, out=0.12):
    """Un tablero del zócalo: marco claro y rombos."""
    return [span(x0, x1, 0, 0.32, z, out + 0.06, 'zocalo'), span(x0, x1, 0.32, top, z, out, 'liso'), span(x0 + 0.2, x1 - 0.2, 0.55, top - 0.22, z, out + 0.05, 'rombo')]


def spire():
    """La aguja: pirámide con hojas en sus cantos, un gablete por cara y pináculos en las esquinas."""
    r, high = 2.1, 10.8
    parts = [box([0, 0, 0], [4.9, 0.45, 4.9], 'moldura'), turned([0, 0.45, 0], [[r * math.sqrt(2), 0], [0.05, high], [0, high]], 'liso', 4, flat=True, turn=45)]
    for k in range(4):
        a = math.radians(45 + 90 * k)
        c, d = math.cos(a) * math.sqrt(2) * r, math.sin(a) * math.sqrt(2) * r
        parts.append(bar([[c, 0.45, d], [c * 0.03, high + 0.35, d * 0.03]], 'moldura', flat=[0.16, 0.16]))
        for j in range(17):
            t = (j + 0.7) / 18
            parts.append(box([c * (1.05 - t), 0.45 + high * t, d * (1.05 - t)], [0.24, 0.2, 0.24], 'moldura', turn=45, near=True))
        parts.append(turned([c * 0.98, 0.45, d * 0.98], [[0.3, 0], [0.3, 1.3], [0.42, 1.45], [0, 3.0]], 'claro', 4, flat=True, turn=45))
        parts.append(group([0, 0.45, 0], 90 * k, [
            plate([0, 0, r + 0.12], [[-1.25, 0], [1.25, 0], [1.25, 0.6], [0, 3.7], [-1.25, 0.6]], 'claro', 0.95, 'liso'),
            raking(1.4, 0.4, 4.0, r + 0.12, 0.24, 0.12, 'moldura'),
            hoop(0, 1.3, r + 0.22, 0.52, 0.14, 'moldura', 0.1, 10),
        ]))
    y = high + 0.4
    parts += [bar([[0, y, 0], [0, y + 1.6, 0]], 'aguja', flat=[0.09, 0.09]), bar([[-0.42, y + 1.05, 0], [0.42, y + 1.05, 0]], 'aguja', flat=[0.09, 0.09])]
    return parts


def tower(s):
    """Una torre: s = -1, la de la izquierda; 1, la de la esquina."""
    x0, x1 = sorted((s * (CENTER - 0.05), s * W))
    c, half = (x0 + x1) / 2, (x1 - x0) / 2
    holes, panes = lights(1.85)
    door, portal = side_portal()
    parts = [group([c, 0, TOWER], 0, [
        plate([0, 0, 0], rect(-half, 0, half, EAVE), 'crema', 0.8, 'liso', holes=[*holes, lancet(1.32, 0, 3.1, 5.2)]),
        *panes, *portal, *plinth(*sorted((s * 1.98, s * half))), *plinth(*sorted((-s * 1.98, -s * (half - 0.1)))),
    ])]
    # El cuerpo, y el costado que da a la calle con su ojo de buey.
    parts.append({'is': 'mass', 'ring': [{'rect': [x0 if s > 0 else x0, REAR, x1 - (0.5 if s > 0 else 0), TOWER - 0.8]}], 'y': [-0.3, EAVE], 'wall': 'crema', 'top': 'terraza'})
    if s > 0:
        holes, panes = lights(1.6, -0.3)
        run = (TOWER - 0.8 - REAR) / 2
        eye = circle(-0.3, 10.2, 0.72, 16)
        parts.append(group([W, 0, REAR + run], -90, [
            plate([0, 0, 0], rect(-run, 0, run, EAVE), 'crema', 0.5, 'liso', holes=[*holes, eye]), *panes,
            hoop(-0.3, 10.2, 0.2, 0.98, 0.26, 'moldura', 0.2, 16), plate([0, 0, -0.25], circle(-0.3, 10.2, 0.8, 16), 'rosa', 0.04),
            *[bar([[-0.3, 10.2, -0.2], [-0.3 + 0.72 * math.cos(a), 10.2 + 0.72 * math.sin(a), -0.2]], 'estrella', flat=[0.05, 0.03], near=True) for a in (math.pi / 4 * k for k in range(8))],
            span(-run - 0.8, run, 0, 2.25, 0, 0.05, 'zocalo'),
            plate([0, 0, 0.05], rect(-1.75, 2.25, 1.15, 8.7), 'crema', 0.05, 'moldura'),
        ]))
    d = (TOWER - REAR) / 2
    for y, h, out in ((EAVE - 0.35, 0.5, 0.2), (EAVE + 0.15, 0.4, 0.5), (EAVE + 0.55, 0.5, 0.75), (EAVE + 1.05, 0.45, 0.9)):
        parts.append(box([c, y, REAR + d], [2 * half + 2 * out, h, 2 * d + 2 * out], 'moldura'))
    parts.append(group([c, TOP, REAR + d], 0, spire()))
    return parts


def center():
    """El cuerpo del medio: la portada con su gablete, el rosetón con la Virgen y el frontón."""
    z = 0.0
    door = (3.05, 3.5, 8.1)
    parts = [plate([0, 0, z], rect(-CENTER, 0, CENTER, 18.6), 'crema', 0.6, 'liso', holes=[lancet(door[0], 0, door[1], door[2], 0, 7), circle(0, 15.9, 1.35, 20)])]
    parts.append(ring(0.32, (3.42, 3.4, 8.75), (3.02, 3.5, 8.1), 'moldura', 0.32, 3.2))
    for k in range(6):  # las arquivoltas, cada una más adentro
        a, b = (3.08 - 0.27 * k, 3.5 + 0.13 * k, 8.12 - 0.34 * k), (3.08 - 0.27 * (k + 1), 3.5 + 0.13 * (k + 1), 8.12 - 0.34 * (k + 1))
        parts.append(ring(-0.1 - 0.27 * k, a, b, 'claro' if k % 2 else 'moldura', 0.29, 0))
        parts.append(tube(-0.1 - 0.27 * k, b, 'claro' if k % 2 == 0 else 'moldura', 0.075, 0, near=True))
    parts.append(plate([0, 0, -1.8], lancet(1.5, 0, 4.28, 6.1), 'puerta', 0.05))
    parts.append(plate([0, 0, -1.74], rect(-0.04, 0.1, 0.04, 5.9), 'aguja', 0.05, near=True))
    for s in (-1, 1):
        for y in (0.5, 1.7, 2.9):
            parts.append(plate([0, 0, -1.76], rect(min(s * 0.2, s * 1.3), y, max(s * 0.2, s * 1.3), y + 1.0), 'puerta', 0.05, 'aguja', near=True))
    # El gablete sobre la puerta, con sus tres medallones.
    foot, apex, half = 5.6, 14.6, 3.5
    over = [p for p in arch(3.42, 3.4, 8.75) if p[1] > foot + 0.2]
    parts.append(plate([0, 0, 0.12], [[-half + 0.25, foot + 0.2], [0, apex - 0.4], [half - 0.25, foot + 0.2], *over[::-1]], 'panel', 0.12))
    parts.append(raking(half, foot, apex, 0, 0.42, 0.42, 'moldura'))
    parts.append(raking(half - 0.5, foot + 1.0, apex - 1.55, 0, 0.14, 0.24, 'claro'))
    for s in (-1, 1):
        parts += crockets([s * (half + 0.05), foot + 0.1], [s * 0.12, apex], 0.24, step=0.46, size=0.26)
    for x, y, r in ((0, 10.55, 0.6), (-0.58, 9.4, 0.5), (0.58, 9.4, 0.5)):
        parts += rose(x, y, r, 0.1)
    # El rosetón, con su recuadro, la estrella y la Virgen en la punta del gablete.
    parts.append(plate([0, 0, 0.3], rect(-2.3, 13.6, 2.3, 18.2), 'moldura', 0.3, holes=[rect(-1.95, 13.95, 1.95, 17.85)]))
    parts.append(plate([0, 0, 0.12], rect(-1.95, 13.95, 1.95, 17.85), 'claro', 0.12, holes=[circle(0, 15.9, 1.35, 20)]))
    parts.append(plate([0, 0, 0.2], rect(-1.85, 14.05, 1.85, 17.75), 'panel', 0.08, holes=[rect(-1.65, 14.25, 1.65, 17.55)], near=True))
    parts.append(hoop(0, 15.9, 0.26, 1.6, 0.3, 'moldura', 0.26, 20))
    parts.append(plate([0, 0, -0.25], circle(0, 15.9, 1.4, 20), 'rosa', 0.04))
    parts.append(plate([0, 0, -0.18], [[(1.25 if k % 2 == 0 else 0.6) * math.cos(math.pi / 8 * k), 15.9 + (1.25 if k % 2 == 0 else 0.6) * math.sin(math.pi / 8 * k)] for k in range(16)], 'estrella', 0.04))
    parts.append(turned([0, apex - 0.1, 0.35], [[0.3, 0], [0.34, 0.2], [0.42, 0.35], [0.36, 1.0], [0.3, 1.5], [0.12, 1.75], [0.17, 1.9], [0.16, 2.08], [0.0, 2.2]], 'claro', 10))
    # La cornisa y el frontón, con su medallón y sus tres triángulos.
    for y, h, out in ((18.45, 0.35, 0.2), (18.8, 0.5, 0.45), (19.3, 0.45, 0.7), (19.75, 0.35, 0.55)):
        parts.append(box([0, y, -0.9 + out / 2], [2 * CENTER + 2 * out - 0.3, h, 1.8 + out], 'moldura'))
    y, top = 20.1, 28.6
    parts.append(plate([0, 0, 0.05], [[-4.4, y], [4.4, y], [0, top - 0.3]], 'liso', 0.9))
    parts.append(raking(4.7, y, top + 0.1, 0, 0.5, 0.4, 'moldura'))
    parts.append(raking(3.6, y + 0.55, top - 1.7, 0, 0.2, 0.2, 'moldura'))
    parts.append(span(-3.4, 3.4, y + 0.45, y + 0.68, 0, 0.2, 'moldura'))
    parts += rose(0, y + 2.55, 1.05, 0.05)
    for tri in ([[-1.95, y + 0.95], [-0.75, y + 0.95], [-1.15, y + 2.1]], [[1.95, y + 0.95], [1.15, y + 2.1], [0.75, y + 0.95]], [[-0.55, y + 4.0], [0.55, y + 4.0], [0, y + 5.4]]):
        parts.append(plate([0, 0, 0.14], tri, 'panel', 0.09, 'moldura'))
    for s in (-1, 1):
        parts += crockets([s * 4.75, y + 0.2], [s * 0.15, top + 0.1], 0.2, step=0.62, size=0.22)
        parts += [box([s * 4.35, y, 0.05], [0.95, 0.75, 0.9], 'liso'), box([s * 4.35, y + 0.75, 0.05], [1.1, 0.16, 1.05], 'moldura')]
    parts.append(turned([0, top - 0.1, -0.1], [[0.22, 0], [0.16, 0.5], [0.26, 0.6], [0.2, 1.2], [0.08, 1.35], [0.12, 1.55], [0, 1.7]], 'aguja', 8))
    # Los zócalos a los lados de la puerta y las columnitas de la junta.
    for s in (-1, 1):
        x0, x1 = sorted((s * 3.15, s * (CENTER + 0.15)))
        parts += [span(x0, x1, 0, 0.4, 0, 0.5, 'zocalo'), span(x0 + 0.05, x1 - 0.05, 0.4, 2.3, 0, 0.36, 'liso'), span(x0 + 0.25, x1 - 0.25, 0.65, 2.05, 0, 0.42, 'rombo'), span(x0, x1, 2.3, 2.5, 0, 0.48, 'moldura'),
                  span(x0 + 0.05, x1 - 0.05, 2.5, 3.05, 0, 0.32, 'liso'), span(x0 + 0.25, x1 - 0.25, 2.62, 2.93, 0, 0.36, 'rombo'), span(x0, x1, 3.05, 3.25, 0, 0.44, 'moldura')]
        parts.append(turned([s * 4.6, 3.25, 0.12], [[0.24, 0], [0.24, 0.3], [0.11, 0.45], [0.1, 5.1], [0.2, 5.25], [0.2, 5.45], [0, 5.9]], 'moldura', 8))
    return parts


def flank():
    """El costado de la nave, a la calle: pilastras, tríos de ojivas arriba y abajo, la puerta lateral y la cornisa con pináculos. x crece hacia el norte."""
    a, b = -REAR, -HOUSE  # en el marco de la pared este, x = -z
    marks = [-(FIRST - BAY * k) for k in range(6)]
    holes, parts = [], []
    for k in range(5):
        c = (marks[k] + marks[k + 1]) / 2
        for u in (-1.25, 0, 1.25):
            for w, y0, s, t in ((0.42, 14.5, 15.9, 16.75), (0.29, 5.5, 7.9, 8.7)):
                holes.append(lancet(w, y0, s, t, c + u, 4))
                parts.append(group([c + u, 0, 0], 0, [ring(0.09, (w + 0.14, s, t + 0.2), (w, s, t), 'moldura', 0.09, y0)]))
        parts += [span(c - 1.95, c + 1.95, 14.25, 14.5, 0, 0.22, 'moldura'), *[span(c + u - 0.5, c + u + 0.5, 5.3, 5.5, 0, 0.2, 'moldura') for u in (-1.25, 0, 1.25)]]
    gate = (marks[1] + marks[2]) / 2
    holes.append(lancet(1.45, 0, 3.2, 4.6, gate, 5))
    wall = plate([0, 0, 0], rect(a, 0, b, 18.2), 'crema', 0.4, 'liso', holes=holes)
    parts = [wall, *parts, plate([0, 0, -0.32], rect(a + 0.2, 14.3, b - 0.2, 17), 'vitral', 0.04), plate([0, 0, -0.32], rect(a + 0.2, 5.3, b - 0.2, 8.9), 'vitral', 0.04), plate([0, 0, -0.3], lancet(1.5, 0, 3.2, 4.65, gate, 5), 'madera', 0.05, near=False)]
    parts.append(group([gate, 0, 0], 0, [ring(0.14, (1.75, 3.2, 5.0), (1.44, 3.2, 4.6), 'moldura', 0.14, 0), *[plate([0, 0, -0.24], rect(x, y, x + 1.05, y + 0.85), 'madera', 0.06, 'zocalo', near=True) for x in (-1.2, 0.15) for y in (0.3, 1.35, 2.4)]]))
    for p, q in ((a, gate - 1.75), (gate + 1.75, b)):
        parts.append(span(p, q, 0, 2.25, 0, 0.05, 'zocalo'))
    for m in marks:
        parts += [span(m - 0.38, m + 0.38, 0, 2.25, 0, 0.37, 'zocalo'), span(m - 0.36, m + 0.36, 2.25, 17.5, 0, 0.32, 'liso')]
        parts += [span(m - 0.42, m + 0.42, 18.4, 19.4, -0.45, 0.8, 'liso'), span(m - 0.52, m + 0.52, 19.4, 19.55, -0.55, 1.0, 'moldura'), turned([m, 19.55, -0.05], [[0.6, 0], [0.1, 0.85], [0, 1.1]], 'claro', 4, flat=True, turn=45)]
    for y, h, out in ((17.3, 0.35, 0.4), (17.65, 0.2, 0.75), (17.85, 0.5, 1.0)):
        parts.append(span(a, b, y, y + h, -0.4, out + 0.4, 'moldura'))
    parts += [span(a, b, 18.35, 19.15, -0.4, 0.45, 'liso'), span(a, b, 19.15, 19.3, -0.45, 0.6, 'moldura')]
    return parts


def house_front(x0, x1, bays, portal=None):
    """Una pared de la casa parroquial, de tres pisos. `bays`: el centro de cada ventana."""
    parts = [span(x0, x1, 4.35, 4.6, 0, 0.14, 'casaMoldura'), span(x0, x1, 10.75, 10.9, 0, 0.1, 'casaMoldura')]
    for x in bays:  # el par de arquitos del último piso
        for u in (-0.42, 0.42):
            parts += [plate([0, 0, 0.03], [[x + u - 0.31, 8.95], [x + u + 0.31, 8.95], [x + u + 0.31, 10.25], *circle(x + u, 10.25, 0.31, 12)[1:6], [x + u - 0.31, 10.25]], 'vidrio', 0.03),
                      group([x + u, 0, 0], 0, [plate([0, 0, 0.1], [[-0.42, 8.95], [-0.42, 10.25], *circle(0, 10.25, 0.42, 12)[5:0:-1], [0.42, 10.25], [0.42, 8.95], [0.31, 8.95], [0.31, 10.25], *circle(0, 10.25, 0.31, 12)[1:6], [-0.31, 10.25], [-0.31, 8.95]], 'casaMoldura', 0.1)])]
        parts.append(span(x - 1.0, x + 1.0, 8.8, 8.95, 0, 0.18, 'casaMoldura'))
    return parts


def house():
    """La casa parroquial: el portal con su balcón y el nombre, el alero y el remate con el escudo. En el marco de la pared norte."""
    c, bays = 2.7, [-7.1, -4.0, -1.0, 6.3, 8.55]
    parts = house_front(-W, W, bays)
    parts += [bar([[-6.6, 6.6, 0.06], [-6.6, 8.0, 0.06], [-2.8, 8.0, 0.06], [-2.8, 6.6, 0.06]], 'casaMoldura', flat=[0.35, 0.08])]
    for x in (-9.2, c - 2.5, c + 2.5):
        parts.append(span(x - 0.32, x + 0.32, 0, 11.0, 0, 0.16, 'casa'))
        parts.append(box([x, 10.2, 0.4], [0.34, 0.9, 0.7], 'casaMoldura'))
    # El portal: dos arcos, el balcón con sus dos ventanas de frontón y los cinco arquitos.
    for u, fill in ((-1.05, 'casaBaja'), (1.05, 'aguja')):
        half = [[c + u - 0.85, 0.02], [c + u + 0.85, 0.02], [c + u + 0.85, 2.85], *circle(c + u, 2.85, 0.85, 16)[1:8], [c + u - 0.85, 2.85]]
        parts.append(plate([0, 0, 0.03], half, fill, 0.03))
        parts.append(plate([0, 0, 0.14], [[c + u - 1.0, 2.85], *circle(c + u, 2.85, 1.0, 16)[8:0:-1][1:], [c + u + 1.0, 2.85], [c + u + 0.85, 2.85], *circle(c + u, 2.85, 0.85, 16)[1:8], [c + u - 0.85, 2.85]], 'casaMoldura', 0.14))
    parts.append(plate([0, 0, 0.05], [[c - 1.9, 2.85], [c - 0.2, 2.85], *circle(c - 1.05, 2.85, 0.85, 16)[1:8]], 'aguja', 0.02))
    parts += [box([c, 4.3, 0.55], [5.6, 0.22, 1.1], 'casaMoldura'), box([c, 4.52, 0.55], [5.4, 0.85, 1.0], 'claro'), box([c, 5.37, 0.55], [5.6, 0.16, 1.14], 'casaMoldura')]
    parts += [box([c + 0.8 * k, 4.72, 1.07], [0.55, 0.42, 0.06], 'casa', near=True) for k in range(-3, 4)]
    for u in (-1.05, 1.05):
        parts += [plate([0, 0, 0.04], rect(c + u - 0.5, 5.5, c + u + 0.5, 6.9), 'vidrio', 0.03), span(c + u - 0.62, c + u - 0.5, 5.5, 7.0, 0, 0.1, 'casaMoldura'), span(c + u + 0.5, c + u + 0.62, 5.5, 7.0, 0, 0.1, 'casaMoldura'),
                  plate([0, 0, 0.22], [[c + u - 0.8, 7.0], [c + u + 0.8, 7.0], [c + u, 7.45]], 'casaMoldura', 0.22)]
    for k in range(5):
        x = c + 0.78 * (k - 2)
        parts.append(plate([0, 0, 0.04], [[x - 0.28, 8.75], [x + 0.28, 8.75], [x + 0.28, 10.1], *circle(x, 10.1, 0.28, 12)[1:6], [x - 0.28, 10.1]], 'vidrio', 0.03))
        parts.append(span(x + 0.28, x + 0.5, 8.75, 10.1, 0, 0.12, 'casaMoldura'))
    parts += [span(c - 2.0, c - 1.84, 8.75, 10.1, 0, 0.12, 'casaMoldura'), span(c - 2.05, c + 2.05, 8.6, 8.75, 0, 0.2, 'casaMoldura')]
    parts.append({'is': 'letters', 'text': 'BASILICA MENOR DE LA MERCED', 'font': 'bold', 'height': 0.27, 'depth': 0.05, 'at': [c, 7.95, 0.02], 'flush': True, 'spacing': 0.12, 'face': 'letra', 'side': 'letra', 'near': True})
    parts.append({'is': 'letters', 'text': 'DESPACHO PARROQUIAL', 'font': 'serif', 'height': 0.15, 'depth': 0.04, 'at': [c, 7.65, 0.02], 'flush': True, 'spacing': 0.12, 'face': 'letra', 'side': 'letra', 'near': True})
    # El remate curvo con el escudo.
    parts.append(plate([c, 0, 0.55], [[-2.6, 11.7], [-2.6, 12.35], [-1.55, 12.35], *[[1.45 * math.cos(math.radians(a)), 12.2 + 1.25 * math.sin(math.radians(a))] for a in range(170, 9, -20)], [1.55, 12.35], [2.6, 12.35], [2.6, 11.7]], 'casa', 0.35, 'casaMoldura'))
    parts.append(plate([c, 0, 0.62], [[-0.32, 12.2], [0, 11.95], [0.32, 12.2], [0.34, 12.85], [-0.34, 12.85]], 'escudo', 0.08))
    parts.append(bar([[c, 13.4, 0.4], [c, 15.2, 0.4]], 'aguja', r=0.03, sides=5, near=True))
    return parts


def house_body():
    """La casa con sus huecos cuadrados, el alero ancho y el pretil."""
    z0, z1 = BACK, HOUSE
    north = lambda vs: sorted(round(W + v, 3) for v in vs)  # desde la izquierda, visto de afuera: el este
    c, bays = 2.7, [-7.1, -4.0, -1.0, 6.3, 8.55]
    east = [2.3, 5.6]
    doors = {'n': (1.75, north([-7.1, -4.0, -1.0, 6.3])), 'e': (2.0, east)}
    low = [{'on': side, 'rows': [{'style': 'local', 'y': 0.3, 'h': 2.75, 'w': w, 'at': at}]} for side, (w, at) in doors.items()]
    high = [{'on': side, 'rows': [{'style': 'respiradero', 'y': 0.35, 'h': 0.4, 'w': 1.6, 'at': doors[side][1]}, {'style': 'ventana', 'y': 2.3, 'h': 1.7, 'w': 1.2, 'at': at}]} for side, at in (('n', north(bays)), ('e', east))]
    parts = [{'is': 'mass', 'ring': [{'rect': [-W, z0, W, z1], 'on': ['n', 'e', '', '']}], 'y': [-0.3, 3.25], 'wall': 'casaBaja', 'facades': low},
             {'is': 'mass', 'ring': [{'rect': [-W, z0, W, z1], 'on': ['n', 'e', '', '']}], 'y': [3.25, 12.0], 'wall': 'casa', 'top': 'terraza', 'parapet': {'drop': 0.5, 'thickness': 0.25}, 'facades': high}]
    parts.append({'is': 'slab', 'ring': [{'rect': [-W, z0 - 1.05, W + 1.05, z1]}], 'y': [11.1, 11.35], 'top': 'casaMoldura', 'side': 'casaMoldura', 'bottom': 'casa', 'open': True})
    parts.append(group([0, 0, BACK], 180, house()))
    parts.append(group([W, 0, (z0 + z1) / 2], -90, house_front((z0 - z1) / 2, (z1 - z0) / 2, [(z1 - z0) / 2 - 5.6, (z1 - z0) / 2 - 2.3])))
    return parts


def nave():
    """El cuerpo de la nave, su terraza y el techo que llega al frontón."""
    parts = [{'is': 'mass', 'ring': [{'rect': [-W, HOUSE, SIDE - 0.4, REAR]}], 'y': [-0.3, 19.2], 'wall': 'crema', 'top': 'terraza', 'parapet': {'drop': 0.9, 'thickness': 0.3}}]
    parts.append({'is': 'mass', 'ring': [{'rect': [-CENTER + 0.05, REAR, CENTER - 0.05, FRONT - 1.85]}], 'y': [-0.3, 19.2], 'wall': 'crema', 'top': 'terraza'})
    parts.append({'is': 'roof', 'rect': [-4.35, REAR, 4.35, FRONT - 0.85], 'y': 19.6, 'rise': 8.2, 'thickness': 0.12, 'along': 'z', 'kind': 'gable', 'top': 'cubierta', 'side': 'moldura', 'bottom': 'cubierta', 'open': True})
    return parts


solids = []
for s in (-1, 1):  # las jambas: la puerta grande y las de las torres
    x0, x1 = sorted((s * 1.55, s * CENTER))
    solids.append({'box': [(x0 + x1) / 2, FRONT - 0.92, (x1 - x0) / 2, 0.92, 0], 'y': [0, 18.6]})
    c = s * (CENTER - 0.05 + W) / 2
    for u in (-1, 1):
        solids.append({'box': [c + u * (1.05 + 2.47) / 2, TOWER - 0.4, (2.47 - 1.05) / 2, 0.4, 0], 'y': [0, EAVE]})
solids.append({'box': [SIDE - 0.2, (REAR + HOUSE) / 2, 0.2, (REAR - HOUSE) / 2, 0], 'y': [0, 19.2]})
solids.append({'box': [W - 0.25, (REAR + TOWER - 0.8) / 2, 0.25, (TOWER - 0.8 - REAR) / 2, 0], 'y': [0, EAVE]})

corner = lambda x, z: [AT[0] + x * math.cos(math.radians(TURN)) - z * math.sin(math.radians(TURN)), AT[1] + x * math.sin(math.radians(TURN)) + z * math.cos(math.radians(TURN))]
file = {
    'name': 'Basílica de La Merced',
    'generated': 'config/sites/la-merced/build.py',
    'sources': [
        'Frente, torres y costado: panorámicas de kaart_2 en Mapillary, 705613047983875, 627847059387844 y 933159627735975 (2023-04-12), CC BY-SA 4.0, con sus difuminados. Alturas ±1 m',
        'Casa parroquial: 180547404887054 y 561936822595171 de kaart_2 (2023-04-12), CC BY-SA 4.0',
        'Planta: huella de los datos (OpenStreetMap) y aérea de Esri World Imagery, solo para medir. La nave se acorta un 10 % para que quepa en la huella',
        'Supuesto: la terraza y el lado que toca al edificio vecino',
    ],
    'origin': AT,
    'clear': [[corner(x, z) for x, z in ((-W + 0.4, BACK + 0.4), (W - 0.4, BACK + 0.4), (W - 0.4, FRONT - 0.4), (-W + 0.4, FRONT - 0.4))]],
    'near': 160,
    'wall': 0.3,
    'finishes': FINISHES,
    'looks': LOOKS,
    'openings': OPENINGS,
    'buildings': [
        {'id': 'iglesia', 'base': FLOOR, 'at': AT, 'turn': TURN, 'parts': nave() + tower(-1) + tower(1) + [group([0, 0, FRONT], 0, center()), group([SIDE, 0, 0], -90, flank())], 'solids': solids},
        {'id': 'casa', 'candidate': 'El costado de la casa que da a Pedro Carbo casi no se ve en las fotos: repite el frente', 'base': FLOOR, 'at': AT, 'turn': TURN, 'parts': house_body()},
    ],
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
    elif key in ('looks', 'openings'):
        rows.append(f'"{key}": {{\n  ' + ',\n  '.join(f'"{k}": {one(v)}' for k, v in value.items()) + '}')
    else:
        rows.append(f'"{key}": {one(value)}')
OUT.write_text('{\n' + ',\n'.join(rows) + '\n}\n')
json.loads(OUT.read_text())
print(OUT.name, {b['id']: len(b['parts']) for b in file['buildings']}, OUT.stat().st_size // 1024, 'kB', 'origen', AT)
