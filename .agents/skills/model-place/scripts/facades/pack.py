#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = ["pyproj>=3.6", "numpy>=2", "scipy>=1.14", "opencv-python-headless>=4.10", "pillow>=11"]
# ///
"""Lleva al juego las fachadas aprobadas de una zona: las junta en un atlas y escribe dónde va cada
una, su relieve, el alto y el color medidos de sus edificios y la lista de fotos con su autor y licencia.

  uv run .agents/skills/model-place/scripts/facades/pack.py aguirre

Entra una fachada solo si pasa los umbrales de `quality` y alguien la miró y la aprobó en
config/facades/<zona>/review.json ({"<id>": {"ok": true, "note": "…"}}). Todas las demás quedan en
el juego exactamente como estaban. Si config/facades/<zona>/relief.json trae la fachada (relief.py),
la foto empieza en la losa real del portal y sus piezas van en `relief`; si no, desde el portal del juego.

Escribe:
  config/facades/<zona>.json         lo que lee el juego (src/world/photoFacades.ts)
  public/facades/<zona>/atlas*.webp  las texturas (CC BY-SA 4.0, aparte del código)
  public/facades/<zona>/manifest.json y LICENSE.md
"""
import argparse
import json

import cv2
import numpy as np
from PIL import Image
from scipy.ndimage import median_filter

from facadelib import REPO, Fit, Wall, Zone, fits
from relief import problems


def facade_image(zone: Zone, f: dict, t: dict, fit: Fit, P: dict) -> tuple:
    """La foto lista para el juego y su muro medido (color sRGB): del portal al techo. Donde el techo
    baja, y bajo la losa real si la foto empieza antes, se prolonga el muro vecino."""
    ppm = zone.cfg['texture']['ppm']
    image = cv2.imread(str(zone.path('textures', f"{f['id']}.png")), cv2.IMREAD_UNCHANGED)
    rgb, alpha = image[..., :3].astype(np.float32), image[..., 3] > 0
    h, w = alpha.shape
    y1 = f['top'] + zone.cfg['texture']['above']
    row = lambda y: int(np.clip(round((y1 - y) * ppm), 0, h))
    if t['base'] is not None and t['base'] > fit.photo:
        # La franja de losa que falta: el promedio de la que sí se ve, a lo largo.
        at, band = row(t['base'] + P['beam']['skip']), round(P['beam']['band'] * ppm)
        strip = np.median(rgb[at - band : at], 0, keepdims=True)
        # Sin lo angosto (un foco, un poste), que saldría como una raya hasta el portal.
        strip = median_filter(strip, (1, round(P['beam']['ignore'] * ppm), 1), mode='nearest')
        k = round(P['beam']['smooth'] * ppm) | 1
        rgb[at:] = cv2.blur(cv2.copyMakeBorder(strip, 0, 0, k, k, cv2.BORDER_REPLICATE), (k, 1))[:, k:-k]
    top = row(f['top'])
    first = np.where(alpha.any(0), alpha.argmax(0), h - 1)
    for c in range(w):
        # El color del borde sigue hacia arriba: rellena el techo que baja y, donde queda
        # transparente, evita un filo oscuro al achicar la textura.
        rgb[: first[c], c] = rgb[min(first[c] + 2, h - 1), c]
    alpha[top:] = True
    end = row(fit.photo)
    rgb, alpha = rgb[:end], alpha[:end]
    # Un color y una luz parecidos entre fachadas: las panorámicas vienen con exposiciones distintas.
    body = rgb[top : row(max(t['base'] or f['top'] - 3, fit.photo) + P['beam']['skip'])].reshape(-1, 3)
    light = cv2.cvtColor((body[None] / 255).astype(np.float32), cv2.COLOR_BGR2LAB)[0]
    level = float(np.percentile(light[:, 0], P['light']['percentile']))
    gain = float(np.clip(P['light']['target'] / max(level, 1), *P['light']['gain'])) ** P['light']['share']
    # Las fotos traen ya la luz del día: el juego la suma otra vez, así que se aclaran y pierden algo de color.
    soft = lambda v: np.clip((v @ np.array([0.114, 0.587, 0.299]))[..., None] * (1 - P['light']['saturation']) + v * P['light']['saturation'], 0, 255)
    rgb = soft(rgb * gain)
    # El muro: lo claro de la fachada, sin ventanas ni sombras.
    wall = soft(np.median(body[light[:, 0] >= np.percentile(light[:, 0], P['wallPercentile'])], 0) * gain)
    # Sobre el techo solo hace falta hasta donde llega lo que se ve contra el cielo.
    rows = np.flatnonzero(alpha.any(1))
    start = max(0, rows[0] - 2)
    return np.dstack([rgb, alpha * 255.0])[start:].astype(np.uint8), y1 - start / ppm, wall


def shelves(sizes: list, width: int, gap: int) -> tuple:
    """Acomoda rectángulos por repisas, los más altos primero: ([(x, y)…], alto usado)."""
    out = [None] * len(sizes)
    x = y = row = 0
    for i in sorted(range(len(sizes)), key=lambda i: -sizes[i][1]):
        w, h = sizes[i]
        if x + w + 2 * gap > width:
            x, y, row = 0, y + row, 0
        out[i] = (x + gap, y + gap)
        x += w + 2 * gap
        row = max(row, h + 2 * gap)
    return out, y + row


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('zone', help='zona de config/facades/')
    args = ap.parse_args()
    zone = Zone(args.zone)
    P = zone.cfg['pack']
    textures = {f['id']: t for f, t in zone.approved()}
    chosen = [f for f, _ in zone.approved()]
    relief = zone.own('relief')
    wrong = problems(zone, relief)
    if wrong:
        raise SystemExit('config/facades/%s/relief.json:\n  %s' % (zone.name, '\n  '.join(wrong)))
    heights, portals, fitted = fits(zone, relief)
    ppm = zone.cfg['texture']['ppm']

    built = {}
    for f in chosen:
        built[f['id']] = facade_image(zone, f, textures[f['id']], fitted[f['id']], P)
    # Un edificio con dos fachadas tiene un solo alto: el promedio (difieren en centímetros).
    height, color = {}, {}
    for f in chosen:
        height.setdefault(f['building'], []).append(f['top'])
        color.setdefault(f['building'], []).append(built[f['id']][2])
    for b, tops in height.items():
        if max(tops) - min(tops) > P['maxCornerGap']:
            raise SystemExit(f'El edificio {b} mide {tops} m según la fachada: revisar "top" en inventory.json')

    # Cada fachada a la resolución que de verdad tienen sus fotos, sin pasar de `ppm`.
    scaled = []
    for f in chosen:
        image = built[f['id']][0]
        k = min(P['ppm'], textures[f['id']]['pixels'] * P['detail']) / ppm
        scaled.append(cv2.resize(image, None, fx=k, fy=k, interpolation=cv2.INTER_AREA))
    gap = P['gap']
    places, used = shelves([(m.shape[1], m.shape[0]) for m in scaled], P['width'], gap)
    tall = int(np.ceil(used / P['heightStep']) * P['heightStep'])
    atlas = np.zeros((tall, P['width'], 4), np.uint8)
    frame = zone.frame
    ll = lambda p: [round(v, 7) for v in frame.geo(*frame.from_street(float(p[0]), float(p[1])))]
    facades = []
    for f, image, (x, y) in zip(chosen, scaled, places):
        h, w = image.shape[:2]
        atlas[y - gap : y + h + gap, x - gap : x + w + gap] = cv2.copyMakeBorder(image, gap, gap, gap, gap, cv2.BORDER_REPLICATE)
        wall = Wall(np.array(f['a']), np.array(f['u']), np.array(f['n']), f['length'], f['ground'])
        fit, pieces = fitted[f['id']], relief.get(f['id'], {}).get('pieces')
        facades.append({
            'id': f['id'], 'building': str(f['building']), 'from': ll(wall.a), 'to': ll(wall.a + wall.u * wall.length),
            'bottom': fit.bottom, 'top': round(fit.game(built[f['id']][1]), 2),
            'uv': [round(v, 5) for v in (x / P['width'], 1 - (y + h) / tall, (x + w) / P['width'], 1 - y / tall)],
            **({'relief': pieces} if pieces is not None else {})})
    buildings = [{
        'id': str(b), 'at': ll(next(f['inside'] for f in chosen if f['building'] == b)), 'height': round(heights[b], 1),
        'color': '#' + ''.join(f'{round(v):02x}' for v in np.mean(color[b], 0)[::-1]),
        **({'portal': portals[b]} if b in portals else {})} for b in height]

    folder = REPO / 'public' / 'facades' / zone.name
    folder.mkdir(parents=True, exist_ok=True)
    names = {}
    for name, share in P['sizes'].items():
        image = atlas if share == 1 else cv2.resize(atlas, None, fx=share, fy=share, interpolation=cv2.INTER_AREA)
        file = folder / f'atlas-{name}.webp'
        # `exact`: que WebP no tire el color de lo transparente (si no, sale un filo negro).
        Image.fromarray(cv2.cvtColor(image, cv2.COLOR_BGRA2RGBA)).save(file, quality=P['quality'], method=6, exact=True)
        names[name] = f'facades/{zone.name}/{file.name}'
        print(f'{file.relative_to(REPO)}  {image.shape[1]}×{image.shape[0]}  {file.stat().st_size / 1e6:.2f} MB, en la GPU {image.shape[0] * image.shape[1] * 4 * 4 / 3 / 1e6:.1f} MB')

    panos = {p['id']: p for p in zone.read('panos.json')}
    used_in = {}
    for f in chosen:
        for i in textures[f['id']]['used']:
            used_in.setdefault(i, []).append(f['id'])
    authors = sorted({panos[i]['creator'] for i in used_in})
    years = sorted({panos[i]['date'][:4] for i in used_in})
    L = P['license']
    (folder / 'manifest.json').write_text(json.dumps({
        'title': zone.spec['title'], 'license': L['id'], 'licenseUrl': L['url'], 'source': P['source']['url'], 'changes': P['changes'],
        'photos': [{'id': i, 'author': panos[i]['creator'], 'authorUrl': P['authorUrl'].format(name=panos[i]['creator']), 'date': panos[i]['date'],
                    'url': panos[i]['link'], 'facades': used_in[i]} for i in sorted(used_in)]}, ensure_ascii=False, indent=1) + '\n')
    (folder / 'LICENSE.md').write_text(P['licenseText'].format(title=zone.spec['title'], authors=', '.join(authors), changes=P['changes'], **L))
    credit = {'text': P['credit'].format(title=zone.spec['title'], authors=', '.join(authors), years='–'.join(dict.fromkeys((years[0], years[-1])))),
              'license': {'name': L['name'], 'url': L['url']}, 'manifest': f'facades/{zone.name}/manifest.json', 'source': P['source']}
    out = REPO / 'config' / 'facades' / f'{zone.name}.json'
    rows = lambda items: ',\n'.join('    ' + json.dumps(i, ensure_ascii=False) for i in items)
    out.write_text('{\n' + f'  "name": {json.dumps(zone.name)},\n  "atlas": {json.dumps(names)},\n  "credit": {json.dumps(credit, ensure_ascii=False)},\n'
                   + f'  "buildings": [\n{rows(buildings)}\n  ],\n  "facades": [\n{rows(facades)}\n  ]\n}}\n')
    print(f'{out.relative_to(REPO)}: {len(facades)} fachadas de {len(buildings)} edificios, con {len(used_in)} fotos')


if __name__ == '__main__':
    main()
