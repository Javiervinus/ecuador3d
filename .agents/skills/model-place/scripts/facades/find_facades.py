#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = ["pyproj>=3.6", "numpy>=2", "scipy>=1.14", "shapely>=2", "opencv-python-headless>=4.10"]
# ///
"""Las fachadas de una zona que alguna panorámica ve de frente, cada una con su plano medido en las
fotos, y dónde empieza, termina y qué alto tiene el edificio de verdad.

  uv run .agents/skills/model-place/scripts/facades/find_facades.py aguirre

1. De las huellas del juego, los lados que dan a la calle y tienen cámaras delante.
2. El plano: el que más puntos de la reconstrucción junta cerca de ese lado, afinado con las fotos
   (el corrimiento y el giro con que las vistas calzan entre sí, buscados solo a su alrededor).
3. Los límites reales: la huella puede estar corrida varios metros. En la vista de frente de cada
   lado se buscan la línea del techo y los cortes entre edificios (cambio de alto o de color de
   arriba abajo).

Escribe en el caché de la zona facades.json y sheets/<id>.jpg: cada lado visto de frente, con la
huella (rojo), el alto del juego (magenta) y lo medido (verde), para mirarlo. Lo que esté mal se
corrige en config/facades/<zona>/inventory.json ({"<id>": {"span": [s0, s1], "top": …, "base": …}}).
"""
import argparse
import json

import cv2
import numpy as np
from scipy.ndimage import gaussian_filter1d, median_filter
from shapely import LineString, Point, Polygon, STRtree

from facadelib import Cameras, Wall, Zone, game_buildings


def street_sides(zone: Zone, cams: Cameras) -> list:
    """Los lados de las huellas con la calle libre delante y cámaras que los ven."""
    F = zone.cfg['find']
    buildings = [b for b in game_buildings(zone.frame, zone.cfg['buildingMargin'])]
    shapes = [Polygon(b['st']).buffer(0) for b in buildings]
    tree = STRtree(shapes)
    plan = cams.center[:, [0, 2]]
    out = []
    for i in sorted(tree.query(Point(0, 0).buffer(1).union(LineString(plan).buffer(F['maxDistance'])))):
        ring = np.array(buildings[i]['st'])
        for k, (a, b) in enumerate(zip(ring, np.roll(ring, -1, 0))):
            length = float(np.hypot(*(b - a)))
            if length < F['minWidth']:
                continue
            # A lo largo, de izquierda a derecha mirando la fachada desde la calle.
            u = (b - a) / length
            n = np.array([-u[1], u[0]])
            m = (a + b) / 2
            if shapes[i].contains(Point(m + n * F['probe'])):
                a, b, u = b, a, -u
                n = -n
            if np.cross(np.append(u, 0), np.append(n, 0))[2] < 0:
                a, u = a + u * length, -u
            ray = LineString([m + n * F['probe'], m + n * F['clear']])
            if any(shapes[j].intersects(ray) for j in tree.query(ray) if j != i):
                continue
            q = plan - a
            s, d = q @ u, q @ n
            sees = (d > F['minDistance']) & (d < F['maxDistance']) & (s > -d * F['reach']) & (s < length + d * F['reach'])
            facing = sees & (s > -F['minDistance']) & (s < length + F['minDistance'])
            if facing.sum() < F['minCameras']:
                continue
            c = shapes[i].representative_point()
            out.append({'building': int(i), 'side': k, 'height': buildings[i]['h'], 'inside': [c.x, c.y],
                        'wall': Wall(a, u, n, length, cams.ground(sees)), 'cameras': np.flatnonzero(sees)})
    return out


def near_plane(wall: Wall, points: np.ndarray, F: dict) -> np.ndarray:
    """(s, d) de los puntos de la reconstrucción cerca de un lado, con d desde la huella."""
    q = Wall(wall.a, wall.u, wall.n, wall.length, wall.ground).local(points)
    q = q[(q[:, 0] > -F['along']) & (q[:, 0] < wall.length + F['along']) & (np.abs(q[:, 2]) < F['depth']) & (q[:, 1] > F['height'][0]) & (q[:, 1] < F['height'][1])]
    return q[:, [0, 2]]


def offset_of(q: np.ndarray, length: float, slope: float, F: dict) -> tuple:
    """El corrimiento que más puntos junta con ese giro, y cuántos son."""
    r = q[:, 1] - slope * (q[:, 0] - length / 2)
    h, e = np.histogram(r, np.arange(-F['depth'], F['depth'] + F['bin'], F['bin']))
    h = np.convolve(h, np.ones(3), 'same')
    at = e[h.argmax()] + F['bin'] / 2
    near = r[np.abs(r - at) < F['bin'] * 1.5]
    return (float(np.median(near)), len(near)) if len(near) else (0.0, 0)


def fit_plane(wall: Wall, points: np.ndarray, F: dict) -> int:
    """Pone en `wall` el plano que más puntos junta; devuelve cuántos."""
    q = near_plane(wall, points, F)
    best = (0.0, 0)
    for slope in np.tan(np.radians(np.arange(-F['turn'], F['turn'] + F['turnStep'], F['turnStep']))):
        offset, n = offset_of(q, wall.length, slope, F)
        # A igual apoyo, el menor giro.
        if n * (1 - abs(slope) * F['turnCost']) > best[0]:
            best = (n * (1 - abs(slope) * F['turnCost']), n)
            wall.slope, wall.offset = float(slope), offset
    return best[1]


def detail(image: np.ndarray, sigma: float) -> np.ndarray:
    """Solo el dibujo de la imagen (sin la exposición ni las sombras grandes), en escala de grises."""
    g = np.log1p(cv2.cvtColor(image, cv2.COLOR_BGR2GRAY).astype(np.float32))
    return g - cv2.GaussianBlur(g, (0, 0), sigma)


def levelness(image: np.ndarray, near: np.ndarray) -> float:
    """Qué parte de los bordes horizontales de una vista queda a un mismo alto de lado a lado
    (0…1): si el plano está girado, las losas y el techo salen en bajada."""
    g = np.gradient(image, axis=0)
    n = near.sum(1)
    rows = n > near.shape[1] * 0.2
    if not rows.any():
        return 0.0
    mean = np.where(near, g, 0)[rows].sum(1) / n[rows]
    return float((mean**2 * n[rows]).sum() / ((np.where(near, g, 0)[rows] ** 2).sum() + 1e-9))


def agreement(cams: Cameras, wall: Wall, views: list, span: tuple, R: dict) -> float:
    """Cuánto calzan entre sí las vistas de frente de las cámaras `views` sobre el plano (−1…1), más
    lo derechas que salen en él las líneas horizontales."""
    s, y = wall.grid(*span, R['height'][0], R['height'][1], R['ppm'])
    p = wall.points(s, y)
    images, near = [], []
    for n in views:
        c = wall.local(cams.center[n : n + 1])[0]
        images.append(detail(cams.view(n, p, R['ppm'], c[2]), R['sigma'] * R['ppm']))
        near.append(np.abs(s - c[0]) < R['reach'] * c[2])
    total = weight = 0.0
    for i in range(len(views)):
        for j in range(i + 1, len(views)):
            m = near[i] & near[j]
            if m.mean() < R['minOverlap']:
                continue
            a, b = images[i][m], images[j][m]
            ncc = float((a * b).sum() / np.sqrt((a * a).sum() * (b * b).sum() + 1e-9))
            total += ncc * m.sum()
            weight += m.sum()
    level = np.mean([levelness(a, m) for a, m in zip(images, near)])
    return (total / weight if weight else 0.0) + R['level'] * float(level)


def refine_plane(cams: Cameras, wall: Wall, views: np.ndarray, points: np.ndarray, F: dict, R: dict) -> tuple:
    """Afina el giro del plano con las fotos: el corrimiento lo siguen poniendo los puntos 3D (con
    las fotos solo se mueve `maxOffset`), que no se dejan engañar por una ventana repetida."""
    place = wall.local(cams.center[views])
    order = list(views[np.argsort(np.abs(place[:, 0] - wall.length / 2) / place[:, 2])][: R['views']])
    span = (0.0, wall.length)
    q = near_plane(wall, points, F)
    start = wall.slope
    best = first = agreement(cams, wall, order, span, R)
    at = (wall.offset, wall.slope)
    for step, turn in zip(R['offsets'], R['turns']):
        base = at
        for j in range(-R['tries'], R['tries'] + 1):
            slope = base[1] + np.tan(np.radians(j * turn))
            if abs(slope - start) > np.tan(np.radians(R['maxTurn'])):
                continue
            anchor, _ = offset_of(q, wall.length, slope, F)
            for i in range(-R['tries'], R['tries'] + 1):
                offset = (anchor if turn == R['turns'][0] else base[0]) + i * step
                if abs(offset - anchor) > R['maxOffset']:
                    continue
                wall.offset, wall.slope = offset, slope
                score = agreement(cams, wall, order, span, R)
                if score > best:
                    best, at = score, (offset, slope)
    wall.offset, wall.slope = float(at[0]), float(at[1])
    return first, best


def frontal(cams: Cameras, wall: Wall, views: np.ndarray, span: tuple, ppm: float) -> np.ndarray:
    """Vista de frente rápida: en cada columna, la cámara que la tiene más de frente."""
    s, y = wall.grid(*span, ppm)
    p = wall.points(s, y)
    out, best = np.zeros((*s.shape, 3), np.uint8), np.full(s.shape, np.inf)
    for n in views:
        c = wall.local(cams.center[n : n + 1])[0]
        cost = np.abs(s - c[0]) / c[2] + 0.02 * c[2]
        take = cost < best
        out[take] = cams.view(n, p, ppm, c[2])[take]
        best[take] = cost[take]
    return out


def roofline(image: np.ndarray, top: float, ppm: float, S: dict) -> np.ndarray:
    """Alto del techo en cada columna de una vista de frente: el camino de borde más fuerte con
    cielo encima (programación dinámica: saltar de alto cuesta, seguir derecho no)."""
    lab = cv2.cvtColor(cv2.GaussianBlur(image, (0, 0), S['blur'] * ppm), cv2.COLOR_BGR2LAB).astype(np.float32)
    k = max(1, round(S['step'] * ppm))
    edge = np.zeros(lab.shape[:2], np.float32)
    edge[k:-k] = np.linalg.norm(lab[: -2 * k] - lab[2 * k :], axis=2)
    # Cielo: claro o azul, y sin dibujo; una nube oscura también, por eso se acumula desde arriba.
    hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV).astype(np.float32)
    texture = cv2.blur(np.abs(detail(image, S['blur'] * ppm * 4)), (2 * k + 1, 2 * k + 1))
    sky = ((hsv[..., 2] > S['value']) & ((hsv[..., 1] < S['gray']) | ((hsv[..., 0] > S['blue'][0]) & (hsv[..., 0] < S['blue'][1]))) & (texture < S['texture'])).astype(np.float32)
    share = np.cumsum(sky, 0) / np.arange(1, len(sky) + 1)[:, None]
    gain = np.minimum(edge, S['cap']) * np.clip((share - S['minSky']) / (1 - S['minSky']), 0, 1)
    rows, cols = gain.shape
    jump = S['jump']
    score, back = gain[:, 0].copy(), np.zeros((rows, cols), np.int32)
    for c in range(1, cols):
        # Seguir en ±1 fila es gratis; un salto a cualquier alto cuesta `jump`.
        stay = np.stack([np.roll(score, 1), score, np.roll(score, -1)])
        stay[0, 0] = stay[2, -1] = -np.inf
        m = stay.argmax(0)
        near, far = stay.max(0), score.max() - jump
        back[:, c] = np.where(near >= far, np.arange(rows) + m - 1, score.argmax())
        score = np.maximum(near, far) + gain[:, c]
    path = np.empty(cols, int)
    path[-1] = score.argmax()
    for c in range(cols - 1, 0, -1):
        path[c - 1] = back[path[c], c]
    return top - (path + 0.5) / ppm


def cuts(image: np.ndarray, roof: np.ndarray, top: float, ppm: float, X: dict) -> np.ndarray:
    """Por columna, qué tan claro es ahí el corte entre dos edificios (0…1)."""
    lab = cv2.cvtColor(image, cv2.COLOR_BGR2LAB).astype(np.float32)
    k = max(1, round(X['step'] * ppm))
    w = round(X['side'] * ppm)
    rows = np.arange(len(image))
    y = top - (rows + 0.5) / ppm
    cols = image.shape[1]
    out = np.zeros(cols)
    for c in range(w, cols - w):
        low = min(np.median(roof[c - w : c]), np.median(roof[c : c + w]))
        m = (y > X['from']) & (y < low)
        rise = abs(np.median(roof[c - w : c]) - np.median(roof[c : c + w]))
        if m.sum() < X['minRows'] * ppm:
            out[c] = min(rise / X['rise'], 1) * X['roofShare']
            continue
        # Un corte es una línea de arriba abajo: en la mayoría de las filas cambia el color.
        line = np.linalg.norm(lab[m, c - k] - lab[m, c + k], axis=1)
        side = np.linalg.norm(np.median(lab[m, c - w : c], (0, 1)) - np.median(lab[m, c : c + w], (0, 1)))
        out[c] = X['roofShare'] * min(rise / X['rise'], 1) + X['lineShare'] * min(np.percentile(line, 30) / X['line'], 1) + X['sideShare'] * min(side / X['color'], 1)
    return gaussian_filter1d(out, X['smooth'] * ppm)


def spans(score: np.ndarray, s0: float, ppm: float, length: float, X: dict) -> list:
    """Pares de cortes que pueden ser los límites reales de una huella de `length` m: (valor, desde,
    hasta, el más débil de los dos)."""
    at = s0 + (np.arange(len(score)) + 0.5) / ppm
    peak = (score == np.maximum.reduce([np.roll(score, k) for k in range(-3, 4)])) & (score > X['minScore'])
    c, v = at[peak], score[peak]
    out = []
    for i in range(len(c)):
        for j in range(i + 1, len(c)):
            ratio = (c[j] - c[i]) / length
            if X['ratio'][0] < ratio < X['ratio'][1]:
                out.append((float(v[i] + v[j] - X['ratioCost'] * abs(np.log(ratio))), float(c[i]), float(c[j]), float(min(v[i], v[j]))))
    out.sort(reverse=True)
    return out[: X['keep']] or [(0.0, 0.0, length, 0.0)]


def runs(sides: list, X: dict) -> list:
    """Los lados que siguen uno al otro en el mismo frente de una cuadra, en orden."""
    left = sorted(range(len(sides)), key=lambda i: sides[i]['wall'].a @ sides[i]['wall'].u)
    out = []
    while left:
        run = [left.pop(0)]
        for i in list(left):
            a, b = sides[run[-1]]['wall'], sides[i]['wall']
            gap = b.a - (a.a + a.u * a.length)
            if a.u @ b.u > X['parallel'] and -X['gap'][0] < gap @ a.u < X['gap'][1] and abs(gap @ a.n) < X['across']:
                run.append(i)
                left.remove(i)
        out.append(run)
    return out


def assign(sides: list, run: list, X: dict) -> None:
    """Reparte los edificios reales entre las huellas de un frente, en el mismo orden y sin que dos
    huellas se queden con el mismo: así una huella corrida no toma la fachada del vecino. Las de una
    misma cuadra suelen estar corridas casi lo mismo."""
    def place(i: int, c: tuple) -> tuple:
        w = sides[i]['wall']
        base = w.a @ sides[run[0]]['wall'].u
        return base + c[1], base + c[2], (c[1] + c[2] - w.length) / 2

    best = [[(c[0] - X['shiftCost'] * abs(place(run[0], c)[2]), None) for c in sides[run[0]]['spans']]]
    for prev, i in zip(run[:-1], run[1:]):
        row = []
        for c in sides[i]['spans']:
            a0, _, shift = place(i, c)
            options = []
            for k, d in enumerate(sides[prev]['spans']):
                _, b1, before = place(prev, d)
                if a0 < b1 - X['overlap']:
                    continue
                shared = X['shared'] if abs(a0 - b1) < X['overlap'] else 0
                options.append((best[-1][k][0] + shared - X['shiftChange'] * abs(shift - before), k))
            top = max(options, default=(best[-1][0][0] - X['conflict'], 0))
            row.append((top[0] + c[0] - X['shiftCost'] * abs(shift), top[1]))
        best.append(row)
    k = max(range(len(best[-1])), key=lambda k: best[-1][k][0])
    for i, row in zip(reversed(run), reversed(best)):
        sides[i]['span'] = sides[i]['spans'][k]
        k = row[k][1]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('zone', help='zona de config/facades/')
    args = ap.parse_args()
    zone = Zone(args.zone)
    F = zone.cfg['find']
    cams = Cameras(zone)
    points = np.load(zone.path('points.npy'))[:, :3]
    path = zone.folder / 'inventory.json'
    inventory = json.loads(path.read_text()) if path.exists() else {}
    margin, top, ppm = F['margin'], F['top'], F['ppm']
    sides = street_sides(zone, cams)
    for f in sides:
        wall, ids = f['wall'], f['cameras']
        f['support'] = fit_plane(wall, points, F['plane'])
        f['fit'] = refine_plane(cams, wall, ids, points, F['plane'], F['refine']) if f['support'] >= F['plane']['minPoints'] else (-1.0, -1.0)
        f['image'] = frontal(cams, wall, ids, (-margin, wall.length + margin, 0, top), ppm)
        f['roof'] = roofline(f['image'], top, ppm, F['roof'])
        f['spans'] = spans(cuts(f['image'], f['roof'], top, ppm, F['cuts']), -margin, ppm, wall.length, F['cuts'])
    for run in runs(sides, F['runs']):
        assign(sides, run, F['runs'])

    out = []
    for f in sides:
        wall, ids, roof = f['wall'], f['cameras'], f['roof']
        name = f"{f['building']}-{f['side']}"
        own = inventory.get(name, {})
        _, s0, s1, sure = f['span']
        s0, s1 = own.get('span', (s0, s1))
        inside = roof[max(0, round((s0 + margin) * ppm)) : round((s1 + margin) * ppm)]
        inside = median_filter(inside, round(F['roof']['median'] * ppm))
        height = own.get('top', float(np.percentile(inside, F['roof']['percentile'])))
        before, after = f['fit']
        support = f['support']
        out.append({
            'id': name, 'building': f['building'], 'side': f['side'], 'inside': [round(v, 3) for v in f['inside']],
            'a': wall.a.tolist(), 'u': wall.u.tolist(), 'n': wall.n.tolist(), 'length': wall.length, 'ground': wall.ground,
            'offset': wall.offset, 'slope': wall.slope, 'support': support, 'agreement': [round(before, 3), round(after, 3)],
            'span': [round(s0, 2), round(s1, 2)], 'cut': round(sure, 2), 'gameHeight': round(f['height'], 2), 'top': round(height, 2),
            'roof': [round(float(np.percentile(inside, q)), 2) for q in (5, 50, 95)],
            'measured': sorted(k for k in own if k in ('span', 'top')), 'cameras': [cams.ids[n] for n in ids]})
        draw = f['image'].copy()
        px = lambda s, y: (round((s + margin) * ppm), round((top - y) * ppm))
        for s in (0, wall.length):
            cv2.line(draw, px(s, 0), px(s, top), (0, 0, 255), 1)
        for s in (s0, s1):
            cv2.line(draw, px(s, 0), px(s, height), (0, 255, 0), 2)
        cv2.line(draw, px(s0, height), px(s1, height), (0, 255, 0), 2)
        cv2.line(draw, px(0, f['height']), px(wall.length, f['height']), (255, 0, 255), 1)
        for c, r in enumerate(roof):
            draw[min(len(draw) - 1, max(0, round((top - r) * ppm))), c] = (0, 200, 255)
        for y in range(0, int(top), 5):
            cv2.putText(draw, str(y), px(-margin + 0.1, y), 0, 0.45, (0, 220, 255), 1)
        for s in range(0, int(wall.length) + 1, 5):
            cv2.putText(draw, str(s), px(s, 0.1), 0, 0.45, (0, 220, 255), 1)
        cv2.putText(draw, f'{name} x{f["inside"][0]:.0f} z{f["inside"][1]:.0f} {support}p {before:.2f}>{after:.2f}', (4, 16), 0, 0.45, (0, 120, 0), 2)
        cv2.imwrite(str(zone.path('sheets', f'{name}.jpg')), draw)
        print(f"{name:>8}  x {f['inside'][0]:6.0f} z {f['inside'][1]:5.0f}  huella {wall.length:4.1f} m  real {s0:5.1f}…{s1:4.1f}  alto {f['height']:4.1f} → {height:4.1f}  plano {support:4d} puntos {wall.offset:4.1f} m {np.degrees(np.arctan(wall.slope)):4.1f}°, calce {before:.2f} → {after:.2f}  cámaras {len(ids)}")
    zone.write(out, 'facades.json')
    print(f'{len(out)} fachadas con cámaras delante')


if __name__ == '__main__':
    main()
