"""Alto del relieve del juego (public/world/heightmap.bin) en un punto, sin dependencias: para los guiones que ponen plantas y pisos a mano."""
import array
import functools
import gzip
import itertools
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
WORLD = ROOT / 'public/world'
MAP = json.loads((WORLD / 'manifest.json').read_text())['heightmap']


@functools.cache
def grid():
    raw = array.array('H')
    raw.frombytes(gzip.decompress((WORLD / MAP['url']).read_bytes()))
    return raw


@functools.cache
def line(j):
    """La fila `j`, que viene en diferencias."""
    w = MAP['width']
    return [MAP['offset'] + (v & 0xFFFF) * MAP['scale'] for v in itertools.accumulate(grid()[j * w:(j + 1) * w])]


def ground(x, z):
    fx, fz = (x - MAP['xmin']) / MAP['spacing'], (z - MAP['zmin']) / MAP['spacing']
    i, j = int(fx), int(fz)
    a, b = fx - i, fz - j
    top, low = line(j), line(j + 1)
    return (top[i] * (1 - a) + top[i + 1] * a) * (1 - b) + (low[i] * (1 - a) + low[i + 1] * a) * b
