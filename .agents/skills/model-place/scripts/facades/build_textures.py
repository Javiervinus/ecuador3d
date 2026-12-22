#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = ["pyproj>=3.6", "numpy>=2", "scipy>=1.14", "shapely>=2", "opencv-python-headless>=4.10", "PyMaxflow>=1.3"]
# ///
"""La foto de frente de cada fachada de una zona, armada con las panorámicas que la ven, y sus medidas
de calidad: qué tan bien calzan las vistas, qué parte se ve de verdad y a qué resolución.

  uv run .agents/skills/model-place/scripts/facades/build_textures.py aguirre [<id> …]

1. Cada cámara se proyecta sobre el plano medido por find_facades.py.
2. Lo que está delante de la fachada (postes, cables, ramas, autos) se reconoce por su distancia (dos
   vistas calzan ahí mejor delante del plano que en él) y por votación: lo que solo aparece en una
   vista no es la fachada.
3. Cada zona de la fachada sale de una sola cámara, la mejor (de frente, cerca y sin nada delante), y
   los empalmes van por donde las dos fotos coinciden (corte mínimo de grafo): no se promedia.
4. Se iguala la exposición entre cámaras y se recorta el cielo sobre la línea del techo.
Nada se inventa: lo que ninguna cámara ve cuenta en contra y puede dejar la fachada afuera.

Escribe en el caché de la zona textures/<id>.png (la fachada desde el portal del juego hasta el techo,
con el cielo transparente), textures/<id>-check.jpg (qué cámara puso cada parte) y textures.json, con
las medidas y qué umbral de `quality` no pasa cada una.
"""
import argparse
import json

import cv2
import maxflow
import numpy as np
from scipy.ndimage import grey_dilation, grey_erosion

from facadelib import REPO, Cameras, Wall, Zone
from find_facades import detail, roofline


def exposure(small: list, valid: list, E: dict) -> np.ndarray:
    """Ganancia de cada vista y canal (en luz lineal aproximada) que iguala lo que comparten."""
    n = len(small)
    logs = [np.log(np.clip(v.astype(np.float32), 4, 255) / 255) * E['gamma'] for v in small]
    rows, rhs = [], []
    for i in range(n):
        for j in range(i + 1, n):
            m = valid[i] & valid[j] & (small[i].max(2) < E['burnt']) & (small[j].max(2) < E['burnt'])
            if m.sum() < E['minPixels']:
                continue
            r = np.zeros(n)
            r[i], r[j] = 1, -1
            w = np.sqrt(m.sum() / m.size)
            rows.append(r * w)
            rhs.append((np.median(logs[j][m], 0) - np.median(logs[i][m], 0)) * w)
    # La luz se iguala entera; el tono, solo un poco: con poco en común se iría a un color falso.
    pull = np.array(rhs).reshape(-1, 3)
    light = pull.mean(1, keepdims=True)
    solve = lambda want, prior: np.linalg.lstsq(np.vstack([np.array(rows).reshape(-1, n), np.eye(n) * prior]), np.vstack([want, np.zeros((n, want.shape[1]))]), rcond=None)[0]
    g = solve(light, E['prior']) + solve(pull - light, E['tonePrior'])
    # Solo se igualan entre ellas: la luz y el tono de la mayoría quedan como en la foto.
    g -= np.median(g, 0)
    return np.exp(np.clip(g, -np.log(E['max']), np.log(E['max'])))


def apply_gain(image: np.ndarray, gain: np.ndarray, gamma: float) -> np.ndarray:
    return np.clip(255 * ((np.maximum(image, 0) / 255) ** gamma * gain) ** (1 / gamma), 0, 255)


def ncc(a: np.ndarray, b: np.ndarray, k: int) -> np.ndarray:
    """Correlación de dos dibujos (sin media) en una ventana de k píxeles."""
    box = lambda v: cv2.blur(v, (k, k))
    return box(a * b) / np.sqrt(box(a * a) * box(b * b) + 1e-6)


def in_front(cams: Cameras, wall: Wall, views: list, s: np.ndarray, y: np.ndarray, D: dict) -> tuple:
    """Por vista, dónde lo que se ve está delante de la fachada, y cuánto calza la vista con las
    demás en el plano. Para cada píxel se prueba el punto 3D a varias distancias del plano, sobre el
    rayo de esa cámara: el poste calza con las otras fotos a 3 m de la pared, no en ella."""
    p = wall.points(s, y)
    place = wall.local(cams.center[views])
    k = max(3, round(D['window'] * D['ppm']) | 1)
    drawing = [detail(cams.view(n, p, D['ppm'], c[2]), D['sigma'] * D['ppm']) for n, c in zip(views, place)]
    front, fit = [], []
    for i, n in enumerate(views):
        others = sorted((j for j in range(len(views)) if j != i), key=lambda j: abs(place[j, 0] - place[i, 0]))[: D['others']]
        texture = cv2.blur(drawing[i] ** 2, (k, k)) ** 0.5 > D['texture']
        scores = []
        for d in D['depths']:
            if d >= place[i, 2] * D['share']:
                continue
            q = cams.center[n] + (p - cams.center[n]) * (1 - d / place[i, 2])
            each = [ncc(drawing[i], detail(cams.view(views[j], q, D['ppm'], place[j, 2]), D['sigma'] * D['ppm']), k) for j in others]
            # Con las dos que mejor calzan: a las otras puede taparlas algo.
            scores.append((d, np.sort(each, 0)[-2:].mean(0)))
        plane = np.max([v for d, v in scores if abs(d) <= D['near']], 0)
        ahead = np.max([v for d, v in scores if d >= D['ahead']], 0)
        mask = (ahead > plane + D['margin']) & (ahead > D['minScore']) & texture
        mask = cv2.morphologyEx(mask.astype(np.uint8), cv2.MORPH_OPEN, np.ones((D['open'], D['open']), np.uint8))
        front.append(cv2.dilate(mask, np.ones((D['grow'], D['grow']), np.uint8)) > 0)
        fit.append(np.where(texture, plane, np.nan))
    return front, fit


def best_views(cost: np.ndarray, colors: np.ndarray, L: dict) -> np.ndarray:
    """Qué vista pone cada píxel (expansión alfa): `cost` (vistas × alto × ancho) es lo que cuesta
    usar cada una y `colors` lo que muestra; cambiar de vista cuesta lo que se notaría el empalme."""
    n, h, w = cost.shape
    label = cost.argmin(0)
    rows, cols = np.mgrid[:h, :w]

    def jump(a: np.ndarray, b: np.ndarray, dy: int, dx: int) -> np.ndarray:
        """Costo de pasar de la vista `a` (aquí) a la `b` (el vecino)."""
        out = np.zeros((h, w))
        y, x = rows[: h - dy, : w - dx], cols[: h - dy, : w - dx]
        la, lb = a[: h - dy, : w - dx], b[: h - dy, : w - dx]
        here = np.abs(colors[la, y, x] - colors[lb, y, x]).sum(-1)
        there = np.abs(colors[la, y + dy, x + dx] - colors[lb, y + dy, x + dx]).sum(-1)
        out[: h - dy, : w - dx] = np.where(la == lb, 0, L['step'] + L['seam'] * (here + there))
        return out

    def energy(at: np.ndarray) -> float:
        e = cost[at, rows, cols].sum()
        for dy, dx in ((0, 1), (1, 0)):
            e += jump(at, np.roll(at, (-dy, -dx), (0, 1)), dy, dx).sum()
        return float(e)

    best = energy(label)
    for _ in range(L['rounds']):
        before = best
        for alpha in range(n):
            g = maxflow.Graph[float]()
            nodes = g.add_grid_nodes((h, w))
            to_alpha = cost[alpha].copy()
            stay = cost[label, rows, cols].copy()
            other = np.full((h, w), alpha)
            for dy, dx in ((0, 1), (1, 0)):
                q = np.roll(label, (-dy, -dx), (0, 1))
                a, b, c = jump(label, q, dy, dx), jump(label, other, dy, dx), jump(other, q, dy, dx)
                # E = A + (C − A)·p + (0 − C)·q + (B + C − A)·(1 − p)·q
                to_alpha += c - a
                to_alpha[dy:, dx:] -= c[: h - dy, : w - dx]
                structure = np.zeros((3, 3))
                structure[1 + dy, 1 + dx] = 1
                g.add_grid_edges(nodes, np.maximum(b + c - a, 0), structure, symmetric=False)
            low = np.minimum(to_alpha, stay)
            g.add_grid_tedges(nodes, to_alpha - low, stay - low)
            g.maxflow()
            new = np.where(g.get_grid_segments(nodes), alpha, label)
            e = energy(new)
            if e < best - 1e-6:
                label, best = new, e
        if best > before - 1e-6:
            break
    return label


def blend(views: list, label: np.ndarray, levels: int) -> np.ndarray:
    """Junta las vistas según `label` por bandas: lo fino cambia en el empalme y lo grueso (la luz),
    de a poco."""
    total = weights = None
    for i, v in enumerate(views):
        mask = (label == i).astype(np.float32)
        if not mask.any():
            continue
        image, bands = v.astype(np.float32), []
        for _ in range(levels):
            small = cv2.pyrDown(image)
            bands.append((image - cv2.pyrUp(small, dstsize=image.shape[1::-1]), mask))
            image, mask = small, cv2.pyrDown(mask)
        bands.append((image, mask))
        if total is None:
            total = [b * m[..., None] for b, m in bands]
            weights = [m.copy() for _, m in bands]
        else:
            for t, w, (b, m) in zip(total, weights, bands):
                t += b * m[..., None]
                w += m
    out = None
    for t, w in zip(reversed(total), reversed(weights)):
        band = t / np.maximum(w, 1e-6)[..., None]
        out = band if out is None else cv2.pyrUp(out, dstsize=band.shape[1::-1]) + band
    return np.clip(out, 0, 255).astype(np.uint8)


def cover(image: np.ndarray, boxes: list, s0: float, y1: float, ppm: float, band: float) -> float:
    """Borra lo que ninguna cámara ve detrás de un estorbo que las medidas no notaron (un camión):
    cada fila sigue con el color del muro de al lado, sin inventar detalle. Devuelve qué parte es."""
    h, w = image.shape[:2]
    k = round(band * ppm)
    total = 0
    for box in boxes:
        a, b = (int(np.clip(round((v - s0) * ppm), 0, w)) for v in box['s'])
        c, d = (int(np.clip(round((y1 - v) * ppm), 0, h)) for v in reversed(box['y']))
        side = image[c:d, b : b + k] if box['from'] == 'right' else image[c:d, a - k : a]
        image[c:d, a:b] = np.median(side, 1, keepdims=True)
        total += (b - a) * (d - c)
    return total / (h * w)


def drift(a: np.ndarray, b: np.ndarray, valid: np.ndarray, seam: np.ndarray, ppm: float, M: dict) -> list:
    """Cuánto está corrida una vista contra otra (m) por donde se empalman, por cuadros: la
    correlación en una vuelta corta alrededor de cero, para no confundirse con la ventana de al lado."""
    k, r = round(M['tile'] * ppm), round(M['search'] * ppm)
    out = []
    for y in range(r, a.shape[0] - k - r + 1, k // 2):
        for x in range(r, a.shape[1] - k - r + 1, k // 2):
            if seam[y : y + k, x : x + k].sum() < k / 2 or valid[y - r : y + k + r, x - r : x + k + r].mean() < M['minValid']:
                continue
            t = a[y : y + k, x : x + k]
            if t.std() < M['texture']:
                continue
            m = cv2.matchTemplate(b[y - r : y + k + r, x - r : x + k + r], t, cv2.TM_CCOEFF_NORMED)
            _, top, _, (px, py) = cv2.minMaxLoc(m)
            if top > M['minScore']:
                out.append(float(np.hypot(px - r, py - r) / ppm))
    return out


def soffit(image: np.ndarray, y1: float, top: float, ppm: float, B: dict) -> float | None:
    """Dónde empiezan los pisos altos: la losa del portal, el borde de lado a lado con sombra debajo."""
    light = cv2.cvtColor(image, cv2.COLOR_BGR2LAB)[..., 0].astype(np.float32)
    k = round(B['band'] * ppm)
    total = np.cumsum(np.vstack([np.zeros((1, light.shape[1])), light]), 0)
    best = (0.0, None)
    for r in range(k, len(light) - k):
        y = y1 - r / ppm
        if not B['range'][0] <= y <= min(B['range'][1], top - B['below']):
            continue
        step = (total[r] - total[r - k] - total[r + k] + total[r]) / k
        score = float(np.median(step)) * float((step > B['minStep']).mean())
        if score > best[0]:
            best = (score, y)
    return best[1] if best[0] > B['minStep'] * B['minShare'] else None


def build(zone: Zone, cams: Cameras, f: dict, own: dict, portal: float) -> dict:
    """Arma una fachada; devuelve sus medidas."""
    T = zone.cfg['texture']
    wall = Wall(np.array(f['a']), np.array(f['u']), np.array(f['n']), f['length'], f['ground'], f['offset'], f['slope'])
    (s0, s1), top = f['span'], f['top']
    y0, y1 = own.get('bottom', portal), top + T['above']
    center = wall.local(cams.center)
    away = np.maximum(0, np.maximum(s0 - center[:, 0], center[:, 0] - s1))
    good = (center[:, 2] > T['distance'][0]) & (center[:, 2] < T['distance'][1]) & (away < T['reach'] * center[:, 2])
    middle = np.abs(center[:, 0] - (s0 + s1) / 2) / center[:, 2]
    views = [int(n) for n in np.flatnonzero(good)[np.argsort(middle[good])]][: T['views']]
    out = {'id': f['id'], 'views': [cams.ids[n] for n in views]}
    if len(views) < T['minViews']:
        return {**out, 'fail': [f'solo {len(views)} cámaras de frente']}
    place = center[views]

    # Análisis, a poca resolución: qué tapa cada vista, qué opina la mayoría y quién pone cada parte.
    D = T['depth']
    s, y = wall.grid(s0, s1, y0, y1, D['ppm'])
    p = wall.points(s, y)
    small = [cams.view(n, p, D['ppm'], c[2]) for n, c in zip(views, place)]
    seen = [np.abs(s - c[0]) < T['reach'] * c[2] for c in place]
    wallish = y < top - T['depth']['edge']
    gain = exposure(small, [m & wallish for m in seen], T['exposure'])
    small = [apply_gain(v, g, T['exposure']['gamma']) for v, g in zip(small, gain)]
    front, fit = in_front(cams, wall, views, s, y, D)
    lab = np.stack([cv2.cvtColor((v / 255).astype(np.float32), cv2.COLOR_BGR2LAB) for v in small])
    stack = np.where(np.stack(seen)[..., None], lab, np.nan)
    with np.errstate(all='ignore'):
        vote = np.nanmedian(stack, 0)
    many = np.stack(seen).sum(0) >= T['vote']['minViews']
    V, C = T['vote'], T['cost']
    odd = []
    for v in lab:
        # Lo que se mueve un poco por el relieve (un balcón) no es raro: vale el vecino más parecido.
        # En los dos sentidos, para que un poste delgado no se salve por la pared que tiene al lado.
        near = [(dy, dx) for dy in (-V['shift'], 0, V['shift']) for dx in (-V['shift'], 0, V['shift'])]
        missing = np.min([np.linalg.norm(np.roll(v, k, (0, 1)) - vote, axis=2) for k in near], 0)
        extra = np.min([np.linalg.norm(v - np.roll(vote, k, (0, 1)), axis=2) for k in near], 0)
        gap = np.maximum(missing, extra)
        odd.append(np.where(many, cv2.blur(np.nan_to_num(gap).astype(np.float32), (3, 3)), 0))
    cost = np.stack([
        C['side'] * ((s - c[0]) / c[2]) ** 2 + C['up'] * np.maximum(0, (y - cams.height) / c[2] - 1) ** 2 + C['far'] * c[2]
        + C['front'] * a + C['odd'] * np.minimum(o / V['color'], 1) + np.where(m, 0, C['unseen'])
        for c, a, o, m in zip(place, front, odd, seen)])
    label = best_views(cost, lab, T['labels'])

    # La foto, a resolución completa: el doble y después se achica (sin escalones ni centelleo).
    ppm, k = T['ppm'], T['oversample']
    sf, yf = wall.grid(s0, s1, y0, y1, ppm * k)
    pf = wall.points(sf, yf)
    size = (round((s1 - s0) * ppm), round((y1 - y0) * ppm))
    used = sorted(set(label.ravel().tolist()))
    full = []
    for i in range(len(views)):
        if i in used:
            image = cv2.resize(cams.view(views[i], pf, ppm * k, place[i, 2]), size, interpolation=cv2.INTER_AREA)
            full.append(apply_gain(image, gain[i], T['exposure']['gamma']))
        else:
            full.append(np.zeros((size[1], size[0], 3), np.float32))
    big = np.stack([cv2.GaussianBlur(cv2.resize((label == i).astype(np.float32), size, interpolation=cv2.INTER_LINEAR), (0, 0), T['labels']['soften'] * ppm) for i in range(len(views))]).argmax(0)
    image = blend(full, big, T['blend'])

    covered = cover(image, own.get('cover', []), s0, y1, ppm, T['coverBand'])

    # El techo recorta el cielo, y la losa del portal dice desde dónde vale la foto.
    roof = roofline(image, y1, ppm, zone.cfg['find']['roof'])
    # Lo angosto que asoma (antenas, postes, el borde del vecino) no es el techo.
    k = round(T['spike'] * ppm)
    line = grey_dilation(grey_erosion(roof, k, mode='constant', cval=-99), k, mode='constant', cval=-99).astype(np.float32)
    grid_y = y1 - (np.arange(size[1]) + 0.5) / ppm
    # Un poco por debajo del borde: sobre él queda un filo de cielo.
    alpha = (grid_y[:, None] < line[None, :] - T['trim']).astype(np.uint8) * 255
    base = own.get('base', soffit(image, y1, top, ppm, T['base']))
    cv2.imwrite(str(zone.path('textures', f"{f['id']}.png")), np.dstack([image, alpha]))

    # Medidas, sobre lo que de verdad va a la fachada (de la losa al techo).
    M = T['metrics']
    body = (y > (base or y0)) & (y < np.interp(s, s0 + (np.arange(size[0]) + 0.5) / ppm, line) - D['edge'])
    rows, cols = np.mgrid[: s.shape[0], : s.shape[1]]
    pick = lambda stack: np.stack(stack)[label, rows, cols]
    drawings = [detail(np.clip(v, 0, 255).astype(np.uint8), D['sigma'] * D['ppm']) for v in small]
    moved = []
    for i in used:
        for j in used:
            if i < j:
                near = [cv2.dilate((label == k).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0 for k in (i, j)]
                moved += drift(drawings[i], drawings[j], seen[i] & seen[j] & body & ~front[i] & ~front[j], near[0] & near[1], D['ppm'], M)
    slant = np.sqrt((s - place[label, 0]) ** 2 + (y - cams.height) ** 2 + place[label, 2] ** 2)
    pixels = 5760 / (2 * np.pi) * place[label, 2] / slant**2
    seams = []
    for dy, dx in ((0, 1), (1, 0)):
        a, b = label[: s.shape[0] - dy, : s.shape[1] - dx], label[dy:, dx:]
        m = (a != b) & body[: s.shape[0] - dy, : s.shape[1] - dx]
        r, c = np.nonzero(m)
        seams += np.linalg.norm(lab[a[m], r, c] - lab[b[m], r, c], axis=1).tolist()
    fits = pick([np.where(np.isfinite(v), v, -9) for v in fit])[body]
    hidden = pick(front) | (pick(odd) > V['color'])
    hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV)
    inside = (grid_y[:, None] < line[None, :]) & (grid_y[:, None] > (base or y0))
    # Follaje: verde y con dibujo fino (un muro pintado de verde es liso).
    rough = cv2.blur(np.abs(detail(image, M['leaf'] * ppm)), (round(M['leaf'] * ppm),) * 2) > M['leafTexture']
    green = rough & (hsv[..., 0] > M['green'][0]) & (hsv[..., 0] < M['green'][1]) & (hsv[..., 1] > M['green'][2]) & (hsv[..., 2] < M['green'][3])
    out.update({
        'used': [cams.ids[views[i]] for i in used], 'size': list(size), 'base': None if base is None else round(base, 2), 'top': top,
        'covered': round(covered, 3), 'gain': np.round(gain[used], 3).tolist(),
        'drift': round(float(np.median(moved)), 3) if moved else None, 'driftTiles': len(moved),
        'match': round(float(np.median(fits[fits > -9])), 3) if (fits > -9).any() else None,
        'visible': round(float(1 - hidden[body].mean()), 3),
        'seam': round(float(np.percentile(seams, 75)), 1) if seams else 0.0,
        'pixels': round(float(np.percentile(pixels[body], 10)), 1),
        'green': round(float((green & inside).sum() / max(1, inside.sum())), 3),
        'roofSpread': round(float(np.percentile(line, 90) - np.percentile(line, 10)), 2),
        'stretch': round(f['length'] / (s1 - s0), 3)})

    check = image.copy()
    colors = cv2.applyColorMap((np.arange(len(views)) * (255 // len(views))).astype(np.uint8), cv2.COLORMAP_HSV).reshape(-1, 3)
    tint = (check * 0.6 + colors[big] * 0.4).astype(np.uint8)
    blocked = cv2.resize((hidden & body).astype(np.uint8), size, interpolation=cv2.INTER_NEAREST) > 0
    tint[blocked] = (0, 0, 255)
    check[alpha == 0] = (255, 0, 255)
    if base:
        cv2.line(check, (0, round((y1 - base) * ppm)), (size[0], round((y1 - base) * ppm)), (0, 255, 0), 1)
    cv2.imwrite(str(zone.path('textures', f"{f['id']}-check.jpg")), np.hstack([check, tint]))
    return out


def judge(f: dict, t: dict, Q: dict) -> list:
    """Los umbrales que no pasa una fachada, en palabras."""
    if 'fail' in t:
        return t['fail']
    out = []
    say = lambda bad, text: out.append(text) if bad else None
    say(f['support'] < Q['support'], f"plano sin apoyo ({f['support']} puntos)")
    say(not Q['stretch'][0] <= t['stretch'] <= Q['stretch'][1], f"la huella no calza con el edificio ({f['length']:.1f} m contra {f['span'][1] - f['span'][0]:.1f} m)")
    say(f['cut'] < Q['cut'] and 'span' not in f['measured'], f"límites del edificio dudosos ({f['cut']:.2f})")
    say(t['drift'] is None or t['drift'] > Q['drift'], f"las vistas no calzan ({'sin medir' if t['drift'] is None else format(t['drift'] * 100, '.0f') + ' cm'})")
    say(t['match'] is None or t['match'] < Q['match'], f"poco parecido entre vistas ({t['match']})")
    say(t['visible'] < Q['visible'], f"tapada ({1 - t['visible']:.0%})")
    # Dos vistas corridas solo se notan si además el empalme cambia de color ahí.
    step = (t['drift'] or 0) * t['seam']
    say(t['covered'] > Q['covered'], f"rellenada a mano ({t['covered']:.0%})")
    say(t['seam'] > Q['seam'] or step > Q['step'], f"empalmes visibles (color {t['seam']:.0f}, corrimiento {(t['drift'] or 0) * 100:.0f} cm)")
    say(t['pixels'] < Q['pixels'], f"poca resolución ({t['pixels']:.0f} px/m)")
    say(t['green'] > Q['green'], f"árboles delante ({t['green']:.0%})")
    say(t['roofSpread'] > Q['roofSpread'], f"línea del techo dudosa (varía {t['roofSpread']:.1f} m)")
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('zone', help='zona de config/facades/')
    ap.add_argument('ids', nargs='*', help='solo estas fachadas (el resto queda como estaba)')
    args = ap.parse_args()
    zone = Zone(args.zone)
    cams = Cameras(zone)
    portal = json.loads((REPO / 'config' / 'game.json').read_text())['buildings']['facade']['portales']['height']
    path = zone.folder / 'inventory.json'
    inventory = json.loads(path.read_text()) if path.exists() else {}
    done = zone.cache / 'textures.json'
    out = {t['id']: t for t in json.loads(done.read_text())} if done.exists() and args.ids else {}
    for f in zone.read('facades.json'):
        if args.ids and f['id'] not in args.ids:
            continue
        t = build(zone, cams, f, inventory.get(f['id'], {}), portal) if f['top'] >= zone.cfg['quality']['minTop'] else {'id': f['id'], 'fail': [f"sin pisos altos ({f['top']:.1f} m)"]}
        t['fail'] = judge(f, t, zone.cfg['quality'])
        out[f['id']] = t
        keys = ('drift', 'match', 'visible', 'seam', 'pixels', 'green', 'roofSpread', 'stretch', 'base')
        print(f"{f['id']:>8}  " + '  '.join(f'{k} {t[k]}' for k in keys if k in t) + ('  PASA' if not t['fail'] else '  no: ' + '; '.join(t['fail'])), flush=True)
    zone.write(list(out.values()), 'textures.json')
    print(f"{sum(not t['fail'] for t in out.values())} de {len(out)} pasan las medidas; falta mirarlas (review.py)")


if __name__ == '__main__':
    main()
