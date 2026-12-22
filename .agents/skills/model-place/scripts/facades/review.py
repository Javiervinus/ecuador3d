#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = ["pyproj>=3.6", "numpy>=2", "opencv-python-headless>=4.10"]
# ///
"""Para mirar cada fachada antes de aprobarla: la textura armada junto a la foto real de la
panorámica que la ve más de frente, y la lista con medidas y veredictos.

  uv run .agents/skills/model-place/scripts/facades/review.py aguirre [--list lista.md] [--all]

Escribe review/<id>.jpg en el caché de la zona: la foto real y la textura al mismo tamaño, por
defecto de las que pasan las medidas (--all: también de las que no). El veredicto se anota a mano en
config/facades/<zona>/review.json: {"<id>": {"ok": true, "note": "…"}}. Las medidas no ven todo: un
poste partido, un letrero cortado o la mitad del edificio vecino solo se notan mirando.
"""
import argparse
import json
from pathlib import Path

import cv2
import numpy as np

from facadelib import Cameras, Wall, Zone, pano_uv


def straight_photo(cams: Cameras, f: dict, R: dict) -> np.ndarray:
    """La fachada como la ve la panorámica más de frente (perspectiva común, sin enderezar)."""
    wall = Wall(np.array(f['a']), np.array(f['u']), np.array(f['n']), f['length'], f['ground'], f['offset'], f['slope'])
    middle, half = np.mean(f['span']), (f['span'][1] - f['span'][0]) / 2
    place = wall.local(cams.center)
    seen = np.array([i in f['cameras'] for i in cams.ids])
    n = int(np.argmin(np.where(seen, np.abs(place[:, 0] - middle) / place[:, 2], np.inf)))
    y0, y1 = 0.0, f['top'] + R['above']
    corners = wall.points(np.array([middle - half, middle + half, middle - half, middle + half]), np.array([y0, y0, y1, y1])) - cams.center[n]
    aim = wall.points(np.array([middle]), np.array([(y0 + y1) / 2]))[0] - cams.center[n]
    ahead = aim / np.linalg.norm(aim)
    right = np.cross(ahead, [0, 1, 0])
    right /= np.linalg.norm(right)
    up = np.cross(right, ahead)
    depth = np.maximum(corners @ ahead, 0.5)
    kx, ky = np.abs(corners @ right / depth).max() * R['margin'], np.abs(corners @ up / depth).max() * R['margin']
    h = R['height']
    w = min(round(h * kx / ky), R['maxWidth'])
    x, y = np.meshgrid((np.arange(w) + 0.5) / w * 2 - 1, 1 - (np.arange(h) + 0.5) / h * 2)
    rays = ahead + x[..., None] * kx * right + y[..., None] * ky * up
    photo = cv2.imread(str(cams.zone.cache / 'panos' / f'{cams.ids[n]}.jpg'))
    return cv2.remap(photo, *pano_uv(rays @ cams.rotation[n].T, photo.shape[1], photo.shape[0]), cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)


def verdict(t: dict, own: dict | None) -> tuple:
    """(¿va al juego?, motivo)."""
    if t['fail']:
        return False, '; '.join(t['fail'] + ([own['note']] if own and own.get('note') else []))
    if own is None:
        return False, 'falta mirarla'
    return own['ok'], own.get('note', '')


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('zone', help='zona de config/facades/')
    ap.add_argument('--list', type=Path, help='escribir la lista de todas las fachadas en este archivo (Markdown)')
    ap.add_argument('--all', action='store_true', help='armar también las que no pasan las medidas')
    args = ap.parse_args()
    zone = Zone(args.zone)
    cams, R = Cameras(zone), zone.cfg['review']
    path = zone.folder / 'review.json'
    review = json.loads(path.read_text()) if path.exists() else {}
    textures = {t['id']: t for t in zone.read('textures.json')}
    dates = {p['id']: p['date'] for p in zone.read('panos.json')}
    rows = []
    for f in sorted(zone.read('facades.json'), key=lambda f: f['inside']):
        t = textures[f['id']]
        ok, why = verdict(t, review.get(f['id']))
        texture = zone.cache / 'textures' / f"{f['id']}.png"
        if texture.exists() and (args.all or not t['fail']):
            image = cv2.imread(str(texture), cv2.IMREAD_UNCHANGED)
            flat = np.where(image[..., 3:] > 0, image[..., :3], 255).astype(np.uint8)
            k = R['height'] / flat.shape[0]
            pair = np.hstack([straight_photo(cams, f, R), cv2.resize(flat, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)])
            cv2.imwrite(str(zone.path('review', f"{f['id']}.jpg")), pair, [cv2.IMWRITE_JPEG_QUALITY, 90])
        rows.append((f, t, ok, why))
        print(f"{f['id']:>8}  {'SÍ' if ok else 'no':2}  {why}")
    print(f'{sum(ok for *_, ok, _ in rows)} de {len(rows)} fachadas van al juego')
    if args.list:
        out = [f"# Fachadas de la zona «{zone.spec['title']}»", '',
               '| Fachada | x, z | Resultado | Motivo o nota | Alto antes (m) | Alto medido (m) | Fotos (Mapillary) | Fechas |', '|---|---|---|---|---|---|---|---|']
        for f, t, ok, why in rows:
            ids = t.get('used') or f['cameras']
            photos = ', '.join(f'[{i}](https://www.mapillary.com/app/?pKey={i}&focus=photo)' for i in ids)
            out.append(f"| {f['id']} | {f['inside'][0]:.0f}, {f['inside'][1]:.0f} | {'**pasa**' if ok else 'queda igual'} | {why} | {f['gameHeight']:.1f} | "
                       f"{f['top']:.1f} | {photos} | {', '.join(sorted({dates[i] for i in ids}))} |")
        args.list.write_text('\n'.join(out) + '\n')


if __name__ == '__main__':
    main()
