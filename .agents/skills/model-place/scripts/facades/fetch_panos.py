#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = ["pyproj>=3.6", "numpy>=2", "opencv-python-headless>=4.10"]
# ///
"""Baja las panorámicas de Mapillary (CC BY-SA 4.0) de los corredores de una zona, a resolución
completa: las más nuevas, una cada `fetch.spacing` m por pasada, y nunca más de `fetch.maxTotal`
en toda la zona.

  MAPILLARY_TOKEN=… uv run .agents/skills/model-place/scripts/facades/fetch_panos.py aguirre
  … --dry-run   solo consulta y dice cuántas bajaría

El token va en la variable de entorno del bloque `mapillary` de street/defaults.json. Escribe en el
caché de la zona panos/<id>.jpg y panos.json: dónde y cuándo se tomó cada una, su autor y la pose
de la reconstrucción de Mapillary, que es el punto de partida de solve_cameras.py.
"""
import argparse
import json
import math
import os
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from facadelib import Zone, agent


def get(url: str, headers: dict, timeout: float, retries: int, pause: float) -> bytes:
    for k in range(retries):
        try:
            return urlopen(Request(url, headers=headers), timeout=timeout).read()
        except OSError as e:
            # Sin la URL: las de la API no llevan el token, pero las de las fotos van firmadas.
            if k + 1 == retries:
                raise SystemExit(f'Mapillary no responde ({type(e).__name__} {getattr(e, "code", "")})') from None
            time.sleep(pause * (k + 1))
    raise AssertionError


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('zone', help='zona de config/facades/')
    ap.add_argument('--dry-run', action='store_true', help='no baja ninguna foto')
    args = ap.parse_args()
    zone = Zone(args.zone)
    F, M = zone.cfg['fetch'], zone.street.cfg['mapillary']
    token = os.environ.get(M['tokenEnv'])
    if not token:
        raise SystemExit(f"Falta el token de Mapillary en la variable de entorno {M['tokenEnv']} ({M['tokenHelp']})")
    api = {'Authorization': f'OAuth {token}', 'User-Agent': agent()}

    def ask(url: str) -> dict:
        return json.loads(get(url, api, M['timeout'], F['retries'], F['pause']))

    # Metadatos: cada corredor por tramos, para no pasar del tope de fotos por consulta.
    found = {}
    for c in zone.spec['corridors']:
        (x0, x1), (z0, z1) = c['x'], c['z']
        nx, nz = (max(1, math.ceil((b - a) / F['step'])) for a, b in (c['x'], c['z']))
        for i in range(nx):
            for j in range(nz):
                xs = [x0 + (x1 - x0) * k / nx for k in (i, i + 1)]
                zs = [z0 + (z1 - z0) * k / nz for k in (j, j + 1)]
                geo = [zone.frame.geo(*zone.frame.from_street(x, z)) for x in xs for z in zs]
                lats, lons = zip(*geo)
                q = urlencode({'bbox': f'{min(lons):.7f},{min(lats):.7f},{max(lons):.7f},{max(lats):.7f}',
                               'fields': ','.join(F['fields']), 'is_pano': 'true', 'limit': M['limit']})
                for d in ask(f"{M['api']}?{q}")['data']:
                    found[d['id']] = d
                time.sleep(M['pause'])

    photos = []
    for d in found.values():
        g = (d.get('computed_geometry') or {}).get('coordinates')
        if not g or not d.get('computed_rotation') or d.get('camera_type') not in M['panoTypes']:
            continue
        x, z = zone.frame.ll_street(g[1], g[0])
        where = zone.in_corridor(x, z)
        if not where:
            continue
        when = datetime.fromtimestamp(d['captured_at'] / 1000, timezone.utc)
        photos.append({
            'id': d['id'], 'sequence': d['sequence'], 'corridor': where, 'time': d['captured_at'],
            'date': when.date().isoformat(), 'creator': (d.get('creator') or {}).get('username'),
            'link': M['app'].format(id=d['id']), 'x': round(x, 3), 'z': round(z, 3),
            'gps': [round(v, 3) for v in zone.frame.ll_street(*reversed(d['geometry']['coordinates']))],
            'rotation': d['computed_rotation'], 'altitude': d.get('computed_altitude'),
            'size': [d['width'], d['height']],
        })

    # Las pasadas más nuevas primero (hasta `fetch.passes` por corredor); en cada una, sin repetir
    # el punto donde el auto estuvo parado.
    chosen = []
    for c in zone.spec['corridors']:
        inside = [p for p in photos if p['corridor'] == c['name']]
        newest = {}
        for p in inside:
            newest[p['sequence']] = max(newest.get(p['sequence'], 0), p['time'])
        order = sorted(newest, key=newest.get, reverse=True)[: F['passes']]
        for sequence in order:
            last = None
            for p in sorted((p for p in inside if p['sequence'] == sequence), key=lambda p: p['time']):
                if last and math.hypot(p['x'] - last['x'], p['z'] - last['z']) < F['spacing']:
                    continue
                chosen.append(p)
                last = p
    print(f'{len(found)} panorámicas en la zona, {len(chosen)} elegidas:',
          dict(Counter((p['corridor'], p['date'], p['creator']) for p in chosen)))

    # El tope cuenta todo lo que ya está en el caché, aunque hoy no se use.
    folder = zone.cache / 'panos'
    folder.mkdir(exist_ok=True)
    have = {p.stem for p in folder.glob('*.jpg')}
    missing = [p for p in chosen if p['id'] not in have]
    if len(have) + len(missing) > F['maxTotal']:
        raise SystemExit(f"Serían {len(have) + len(missing)} panorámicas y el tope es {F['maxTotal']} (fetch.maxTotal): achicar los corredores o subir fetch.spacing")
    if args.dry_run:
        print(f'faltan {len(missing)} por bajar ({len(have)} en el caché)')
        return

    def download(p: dict) -> int:
        # El link de la foto vence: se pide justo antes de bajarla.
        url = ask(f"{M['api'].rsplit('/', 1)[0]}/{p['id']}?fields={F['thumb']}")[F['thumb']]
        data = get(url, {'User-Agent': agent()}, M['timeout'], F['retries'], F['pause'])
        (folder / f"{p['id']}.jpg").write_bytes(data)
        return len(data)

    with ThreadPoolExecutor(F['workers']) as pool:
        size = sum(pool.map(download, missing))
    zone.write(chosen, 'panos.json')
    print(f'bajadas {len(missing)} ({size / 1e6:.0f} MB); en el caché {len(have) + len(missing)} de {F["maxTotal"]}')


if __name__ == '__main__':
    main()
