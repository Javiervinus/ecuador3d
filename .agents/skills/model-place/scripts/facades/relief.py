#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = ["pyproj>=3.6", "numpy>=2", "opencv-python-headless>=4.10"]
# ///
"""Para marcar y revisar el relieve de las fachadas: dibuja sobre cada foto, en los metros del juego,
la cuadrícula y las piezas de config/facades/<zona>/relief.json, y las valida.

  uv run .agents/skills/model-place/scripts/facades/relief.py aguirre [<id> …] [--out carpeta]
      [--bare] [--ppm 160 --grid 0.5 --crop x0 y0 x1 y1]

Escribe relief/<id>.jpg (la foto y al lado la foto con las piezas) y relief/sheet.jpg con todas en
el caché de la zona, o relief-<id>.jpg y relief-sheet.jpg en `--out`. Con `--crop` sale solo ese
pedazo, para leer las medidas; con `--bare`, sin las piezas.
"""
import argparse
from pathlib import Path

import cv2
import numpy as np

from facadelib import Fit, Zone, fits


def overlap(a: list, b: list, slack: float) -> bool:
    return min(a[2], b[2]) - max(a[0], b[0]) > slack and min(a[3], b[3]) - max(a[1], b[1]) > slack


def problems(zone: Zone, relief: dict) -> list:
    """Lo que está mal en relief.json, en palabras (vacío si nada)."""
    R = zone.cfg['relief']
    chosen = {f['id']: (f, t) for f, t in zone.approved()}
    out = [f'{i}: no es una fachada aprobada' for i in relief if i not in chosen]
    out += [f"{i}: la losa ({e['portal']} m) no está entre {R['portal'][0]} y {R['portal'][1]} m" for i, e in relief.items()
            if 'portal' in e and not R['portal'][0] <= e['portal'] <= R['portal'][1]]
    _, _, fitted = fits(zone, relief)
    for i, entry in relief.items():
        if i not in chosen:
            continue
        f, t = chosen[i]
        fit = fitted[i]
        if 'portal' in entry and abs(fit.photo - fit.bottom) > R['maxPortalGap']:
            out.append(f'{i}: la losa se ve en la foto a {fit.photo} m y relief.json dice {fit.bottom} m')
        lowest = f['top'] + zone.cfg['texture']['above'] - t['size'][1] / zone.cfg['texture']['ppm']
        if fit.photo < lowest - 0.02:
            out.append(f'{i}: la foto empieza a {lowest:.2f} m, más arriba que la losa ("bottom" en inventory.json y rehacer la textura)')
        limit = [0, fit.bottom, f['length'], fit.game(roof(zone, f))]
        good = []
        for n, piece in enumerate(entry.get('pieces', [])):
            name = f"{i} pieza {n} ({piece.get('kind')})"
            if set(piece) != {'kind', 'rect', 'depth'} or piece['kind'] not in R['depth']:
                out.append(f'{name}: tiene que llevar kind, rect y depth, y kind uno de {", ".join(R["depth"])}')
                continue
            rect, (low, high) = piece['rect'], R['depth'][piece['kind']]
            if len(rect) != 4 or rect[2] - rect[0] < R['minSize'] or rect[3] - rect[1] < R['minSize']:
                out.append(f'{name}: rect {rect} va [x0, y0, x1, y1] y mide al menos {R["minSize"]} m por lado')
                continue
            if any(rect[k] < limit[k] - R['slack'] for k in (0, 1)) or any(rect[k] > limit[k] + R['slack'] for k in (2, 3)):
                out.append(f'{name}: {rect} se sale de la fachada {[round(v, 2) for v in limit]}')
            if not low <= piece['depth'] <= high:
                out.append(f"{name}: depth {piece['depth']} fuera de {low}…{high}")
            for m, other in good:
                same = (other['depth'] < 0) == (piece['depth'] < 0)
                if same and (piece['depth'] < 0 or 'ac' not in (piece['kind'], other['kind'])) and overlap(rect, other['rect'], R['slack']):
                    out.append(f"{name}: se encima con la pieza {m} ({other['kind']})")
            good.append((n, piece))
    return out


def roof(zone: Zone, f: dict) -> float:
    """Lo más alto que se ve de la fachada (m de la foto): un remate puede pasar del techo medido."""
    alpha = cv2.imread(str(zone.path('textures', f"{f['id']}.png")), cv2.IMREAD_UNCHANGED)[..., 3]
    return max(f['top'], f['top'] + zone.cfg['texture']['above'] - int(np.flatnonzero(alpha.any(1))[0]) / zone.cfg['texture']['ppm'])


def straight(zone: Zone, f: dict, fit: Fit, box: tuple, ppm: float) -> np.ndarray:
    """La foto de frente en los metros del juego: `box` = x0, y0, x1, y1."""
    image = cv2.imread(str(zone.path('textures', f"{f['id']}.png")), cv2.IMREAD_UNCHANGED)
    flat = np.where(image[..., 3:] > 0, image[..., :3], 255).astype(np.uint8)
    x0, y0, x1, y1 = box
    x, y = np.meshgrid(x0 + (np.arange(round((x1 - x0) * ppm)) + 0.5) / ppm, y1 - (np.arange(round((y1 - y0) * ppm)) + 0.5) / ppm)
    real = fit.photo + (y - fit.bottom) / fit.scale
    u = x * flat.shape[1] / f['length'] - 0.5
    v = (f['top'] + zone.cfg['texture']['above'] - real) * zone.cfg['texture']['ppm'] - 0.5
    return cv2.remap(flat, u.astype(np.float32), v.astype(np.float32), cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)


def ruled(image: np.ndarray, box: tuple, ppm: float, step: float) -> np.ndarray:
    """La cuadrícula en metros, con los números en el margen."""
    side, head = 44, 22
    out = cv2.copyMakeBorder(image, head, 0, side, 0, cv2.BORDER_CONSTANT, value=(30, 30, 30))
    lines = out.copy()
    x0, y0, x1, y1 = box
    ticks = lambda a, b: np.arange(np.ceil(a / step - 1e-6), np.floor(b / step + 1e-6) + 1) * step
    for x in ticks(x0, x1):
        c = round((x - x0) * ppm) + side
        cv2.line(lines, (c, head), (c, out.shape[0]), (0, 255, 255), 1)
        cv2.putText(lines, f'{x:g}', (c - 10, 15), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (0, 255, 255), 1, cv2.LINE_AA)
    for y in ticks(y0, y1):
        r = round((y1 - y) * ppm) + head
        cv2.line(lines, (side, r), (out.shape[1], r), (0, 255, 255), 1)
        cv2.putText(lines, f'{y:g}', (2, r + 4), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (0, 255, 255), 1, cv2.LINE_AA)
    out[head:, side:] = cv2.addWeighted(lines, 0.35, out, 0.65, 0)[head:, side:]
    out[:head], out[:, :side] = lines[:head], lines[:, :side]
    return out


def draw(image: np.ndarray, pieces: list, box: tuple, ppm: float, colors: dict) -> np.ndarray:
    """Las piezas: el borde del color de su clase, su número y, si se hunde, una cruz."""
    out = image.copy()
    for n, piece in enumerate(pieces):
        a, b, c, d = piece['rect']
        p, q = (round((a - box[0]) * ppm), round((box[3] - d) * ppm)), (round((c - box[0]) * ppm), round((box[3] - b) * ppm))
        color = tuple(int(colors[piece['kind']][k : k + 2], 16) for k in (5, 3, 1))
        if piece['depth'] < 0:
            cross = out.copy()
            cv2.line(cross, p, q, color, 1, cv2.LINE_AA)
            cv2.line(cross, (p[0], q[1]), (q[0], p[1]), color, 1, cv2.LINE_AA)
            out = cv2.addWeighted(cross, 0.4, out, 0.6, 0)
        cv2.rectangle(out, p, q, color, 1)
        cv2.putText(out, str(n), (p[0] + 2, p[1] + 11), cv2.FONT_HERSHEY_SIMPLEX, 0.36, (0, 0, 0), 3, cv2.LINE_AA)
        cv2.putText(out, str(n), (p[0] + 2, p[1] + 11), cv2.FONT_HERSHEY_SIMPLEX, 0.36, color, 1, cv2.LINE_AA)
    return out


def contact(images: list, columns: int, height: int) -> np.ndarray:
    """Todas en una hoja, al mismo alto y por filas de `columns`."""
    images = [cv2.resize(m, (round(m.shape[1] * height / m.shape[0]), height), interpolation=cv2.INTER_AREA) for m in images]
    rows = [np.hstack([cv2.copyMakeBorder(m, 0, 8, 0, 8, cv2.BORDER_CONSTANT) for m in images[k : k + columns]]) for k in range(0, len(images), columns)]
    width = max(r.shape[1] for r in rows)
    return np.vstack([cv2.copyMakeBorder(r, 0, 0, 0, width - r.shape[1], cv2.BORDER_CONSTANT) for r in rows])


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('zone', help='zona de config/facades/')
    ap.add_argument('ids', nargs='*', help='solo estas fachadas')
    ap.add_argument('--out', type=Path, help='carpeta donde escribir (por defecto, el caché de la zona)')
    ap.add_argument('--bare', action='store_true', help='sin dibujar las piezas')
    ap.add_argument('--ppm', type=float, help='píxeles por metro')
    ap.add_argument('--grid', type=float, help='paso de la cuadrícula (m)')
    ap.add_argument('--crop', type=float, nargs=4, metavar=('X0', 'Y0', 'X1', 'Y1'), help='solo este pedazo (m)')
    args = ap.parse_args()
    zone = Zone(args.zone)
    sheet, relief = zone.cfg['relief']['sheet'], zone.own('relief')
    ppm, step = args.ppm or sheet['ppm'], args.grid or sheet['grid']
    _, _, fitted = fits(zone, relief)
    target = lambda name: args.out / f'relief-{name}.jpg' if args.out else zone.path('relief', f'{name}.jpg')
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
    marked = []
    for f, _ in zone.approved():
        if args.ids and f['id'] not in args.ids:
            continue
        fit, pieces = fitted[f['id']], relief.get(f['id'], {}).get('pieces', [])
        box = tuple(args.crop) if args.crop else (0, fit.bottom, f['length'], fit.game(roof(zone, f)))
        photo = straight(zone, f, fit, box, ppm)
        over = ruled(photo if args.bare else draw(photo, pieces, box, ppm, sheet['color']), box, ppm, step)
        title = np.full((24, over.shape[1], 3), 30, np.uint8)
        cv2.putText(title, f"{f['id']}  losa {fit.bottom:g} m  {len(pieces)} piezas", (4, 17), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1, cv2.LINE_AA)
        over = np.vstack([title, over])
        marked.append(over)
        plain = cv2.copyMakeBorder(photo, over.shape[0] - photo.shape[0], 0, 0, 8, cv2.BORDER_CONSTANT)
        cv2.imwrite(str(target(f['id'])), over if args.bare or args.crop else np.hstack([plain, over]), [cv2.IMWRITE_JPEG_QUALITY, 92])
    if not args.ids:
        cv2.imwrite(str(target('sheet')), contact(marked, sheet['columns'], sheet['height']), [cv2.IMWRITE_JPEG_QUALITY, 90])
    wrong = problems(zone, relief)
    print('\n'.join(wrong) if wrong else f'{len(relief)} fachadas con relieve, {sum(len(e.get("pieces", [])) for e in relief.values())} piezas, sin errores')


if __name__ == '__main__':
    main()
