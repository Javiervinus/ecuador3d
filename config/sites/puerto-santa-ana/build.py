#!/usr/bin/env python3
"""Los edificios de Puerto Santa Ana y Ciudad del Río (tipo `quarter`).

  python3 config/sites/puerto-santa-ana/build.py      (sin dependencias; escribe config/sites/psa-*.json)

Aquí van las medidas de cada edificio en su propio marco (u a lo largo del frente, de izquierda a derecha visto desde
afuera; v hacia adentro; alturas sobre su planta baja) y se escriben los archivos que lee el juego, en metros del mundo.
"""
import json
import math
import pathlib

OUT = pathlib.Path(__file__).resolve().parent.parent

# ---------------------------------------------------------------- lo común

FINISHES = {
    'glass': {'roughness': 0.12, 'metalness': 0.1},
    'open': {'roughness': 1.0, 'metalness': 0.0},
    'rails': {'roughness': 0.3, 'metalness': 0.6, 'cutout': True},
    'bronze': {'roughness': 0.36, 'metalness': 0.55},
    'railGlass': {'roughness': 0.05, 'metalness': 0.1, 'opacity': 0.35},
}
WARM = {'color': '#ffe2b8', 'intensity': 0.7}
SHOP = {'color': '#fff1d6', 'intensity': 1.3}
DARK = {'color': '#000000', 'intensity': 0}


def glass(color, tone=0.45, share=0.18, glow=WARM, finish='glass', ao=(0.85, 0.6)):
    return {'color': color, 'tone': tone, 'finish': finish, 'share': share, 'glow': glow, 'ao': list(ao)}


GLASSES = {
    'oscuro': glass('#141b22'),
    'apagado': glass('#0f1418', share=0),
    'vitrina': glass('#33414a', 0.6, 0.75, SHOP, ao=(0.8, 0.5)),
    'cerrada': glass('#1c2327', 0.5, 0, DARK, ao=(0.75, 0.45)),
    'verde': glass('#41696a', 0.95, 0.16),
    'verdemuro': glass('#33595c', 0.72, 0.12),
    'noche': glass('#10151d', 0.4, 0.1),
    'azul': glass('#142036', 0.45, 0.14),
    'hueco': glass('#141516', 0.33, 0.12, {'color': '#ffd9a0', 'intensity': 0.25}, 'open', (0.5, 0.3)),
    'puerta': glass('#3b2a1e', 0.33, 0, DARK, 'open'),
    'metal': glass('#59615f', 0.33, 0, DARK, 'open'),
}


def r2(v):
    if isinstance(v, float):
        v = round(v, 3)
        return int(v) if v == int(v) else v
    if isinstance(v, dict):
        return {k: r2(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [r2(x) for x in v]
    return v


def outward(ring):
    """La huella recorrida de izquierda a derecha vista desde afuera."""
    area = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:] + ring[:1]))
    return ring[::-1] if area > 0 else ring


class Frame:
    """Marco de un frente: u de a hacia b (izquierda a derecha visto desde afuera), v hacia adentro."""

    def __init__(self, a, b):
        self.a, self.length = a, math.dist(a, b)
        self.d = ((b[0] - a[0]) / self.length, (b[1] - a[1]) / self.length)
        self.n = (self.d[1], -self.d[0])
        self.turn = math.degrees(math.atan2(self.d[1], self.d[0]))
        # Rumbo de la cara (atan2(z, x)), para los letreros.
        self.out = math.degrees(math.atan2(-self.n[1], -self.n[0]))

    def at(self, u, v, *rest):
        return [self.a[0] + self.d[0] * u + self.n[0] * v, self.a[1] + self.d[1] * u + self.n[1] * v, *rest]

    def uv(self, p):
        x, z = p[0] - self.a[0], p[1] - self.a[1]
        return x * self.d[0] + z * self.d[1], x * self.n[0] + z * self.n[1]

    def rect(self, u0, u1, v0, v1):
        """Lados: 0 = frente (v0), 1 = punta derecha, 2 = atrás, 3 = punta izquierda."""
        return [self.at(u0, v0), self.at(u1, v0), self.at(u1, v1), self.at(u0, v1)]

    def ring(self, pts):
        return [self.at(*p) for p in pts]

    def p3(self, u, y, v):
        x, z = self.at(u, v)
        return [x, y, z]


def opening(w, h, sill, reveal, glass, panes, **more):
    return {'w': w, 'h': h, 'sill': sill, 'reveal': reveal, 'glass': glass, 'panes': panes, **more}


def row(y, h, n, spans, *seq):
    return {'y': y, 'h': h, 'n': n, 'spans': [list(s) for s in spans], 'seq': list(seq)}


def belt(y, h, out, color, every=None, at=None, **more):
    return {'y': y, 'h': h, 'out': out, 'color': color, **({'every': list(every)} if every else {}), **({'at': list(at)} if at else {}), **more}


def rib(y0, y1, w, out, color, **more):
    return {'y': [y0, y1], 'w': w, 'out': out, 'color': color, **more}


def mass(ring, y0, y1, color, faces=(), **more):
    return {'ring': ring, 'y': [y0, y1], 'color': color, **({'faces': list(faces)} if faces else {}), **more}


def face(edges, style=None, smooth=False, **add):
    return {'edges': list(edges), **({'smooth': True} if smooth else {}), **({'style': style} if style else {}), **({'add': add} if add else {})}


def inset(ring, d):
    """La huella corrida `d` m hacia adentro (inglete)."""
    n, out = len(ring), []
    for i, p in enumerate(ring):
        a, b = ring[i - 1], ring[(i + 1) % n]
        e = []
        for s, t in ((a, p), (p, b)):
            L = math.dist(s, t)
            e.append(((t[1] - s[1]) / L, -(t[0] - s[0]) / L))
        k = 1 + e[0][0] * e[1][0] + e[0][1] * e[1][1]
        out.append([p[0] + d * (e[0][0] + e[1][0]) / k, p[1] + d * (e[0][1] + e[1][1]) / k])
    return out


# Dónde está cada archivo en el mundo (m): va con su `lat` y `lon` de config/monuments.json; si cambia uno, cambia el otro.
ORIGINS = {'psa-paseo': [-182, 680], 'psa-penas': [-217, 811], 'psa-rio': [-365, 504], 'psa-maxximus': [-410, 434], 'psa-bellini': [-479, 297]}


def write(name, title, detail, colors, openings, facades, rails, buildings, sources, clear, bronzes=None, seen=130):
    origin = ORIGINS[name]
    used = {o['glass'] for o in openings.values()}
    data = {
        'name': title, 'generated': 'config/sites/puerto-santa-ana/build.py', 'sources': sources, 'origin': origin, 'clear': clear, 'detail': detail, 'bury': 0.6, 'under': 0.5,
        'colors': colors, 'finishes': FINISHES, 'cutout': 'rails', 'glasses': {k: v for k, v in GLASSES.items() if k in used},
        'openings': openings, 'facades': facades, 'rails': rails, 'buildings': buildings,
        **({'bronzes': {'file': 'monuments/puerto-santa-ana.bin', 'finish': 'bronze', 'color': 'bronce', 'near': seen, 'figures': bronzes}} if bronzes else {}),
    }
    text = json.dumps(r2(data), ensure_ascii=False, indent=1)
    # Las listas de números, en una línea.
    import re
    for _ in range(3):
        text = re.sub(r'\[\s*((?:-?[\d.]+|\[[^\[\]]*\])(?:,\s*(?:-?[\d.]+|\[[^\[\]]*\]))*)\s*\]', lambda m: '[' + re.sub(r'\s*\n\s*', ' ', m.group(1)) + ']', text)
    (OUT / f'{name}.json').write_text(text + '\n')
    print(name, origin, len(buildings), f'{len(text) / 1000:.0f} kB')


PLANO = 'Huellas, alturas de base y pisos: plano de niveles de Puerto Santa Ana (OpenStreetMap, ODbL, © colaboradores de OpenStreetMap; satélite solo para medir)'

exec((pathlib.Path(__file__).parent / 'paseo.py').read_text())
exec((pathlib.Path(__file__).parent / 'rio.py').read_text())
