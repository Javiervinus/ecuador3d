#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = [
#   "numpy>=2",
#   "scipy>=1.13",
#   "rasterio>=1.4",
#   "pyproj>=3.6",
#   "shapely>=2.0",
#   "pillow>=10",
#   "pyarrow>=16",
#   "overturemaps>=0.14",
# ]
# ///
"""¿Qué flota o quedó enterrado? Compara dos mundos (antes y después de cambiar el suelo) en los
sitios donde cambió, con el mismo suelo que dibuja el juego (triángulos de la grilla).

Uso:
  uv run pipeline/check_ground.py <public/world de antes> <public/world de después>

Tres columnas: el mundo de antes; el suelo nuevo con las cosas de antes (lo que pasaría sin el
paso `settle`); y el mundo de después. Cuenta lo que se aparta más de --tolerance m del suelo
firme; lo que quedó sobre la orilla hundida por `terrain.levels.river` se cuenta aparte.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import shapely

from world.base import read_heightmap


class World:
    def __init__(self, path: Path) -> None:
        self.path = path
        self.manifest = json.loads((path / "manifest.json").read_text())
        self.info = self.manifest["heightmap"]
        self.heights = read_heightmap(path, self.info, "solid").data
        self.sunk = self.heights - read_heightmap(path, self.info).data

    def ground(self, x, z, heights: np.ndarray | None = None) -> np.ndarray:
        """Como `Heightmap.sample` del juego: dos triángulos por celda."""
        h = self.heights if heights is None else heights
        c = np.clip((np.asarray(x, float) - self.info["xmin"]) / self.info["spacing"], 0, h.shape[1] - 1.001)
        r = np.clip((np.asarray(z, float) - self.info["zmin"]) / self.info["spacing"], 0, h.shape[0] - 1.001)
        c0, r0 = c.astype(int), r.astype(int)
        tx, tz = c - c0, r - r0
        h00, h10, h01, h11 = h[r0, c0], h[r0, c0 + 1], h[r0 + 1, c0], h[r0 + 1, c0 + 1]
        upper = h00 + tx * (h10 - h00) + tz * (h01 - h00)
        lower = h11 + (1 - tx) * (h01 - h11) + (1 - tz) * (h10 - h11)
        return np.where(tx + tz <= 1, upper, lower)

    def buildings(self) -> dict:
        out = {"y0": [], "y1": [], "xy": [], "owner": [], "rep": [], "stand": []}
        n = 0
        for i, j, _ in self.manifest["buildings"]["chunks"]:
            data = json.loads((self.path / "buildings" / f"{i}_{j}.json").read_text())
            stands = set(data.get("g", []))
            for k, (y0, y1, _, shell, *_holes) in enumerate(data["b"]):
                ring = np.reshape(shell, (-1, 2))
                out["y0"].append(y0)
                out["y1"].append(y1)
                out["xy"].append(ring)
                out["owner"].append(np.full(len(ring), n))
                out["stand"].append(k in stands)
                n += 1
        polys = np.asarray([shapely.Polygon(r) for r in out["xy"]], dtype=object)
        reps = shapely.point_on_surface(polys)
        return {
            "y0": np.array(out["y0"]),
            "y1": np.array(out["y1"]),
            "xy": np.concatenate(out["xy"]),
            "owner": np.concatenate(out["owner"]),
            "rep": np.column_stack([shapely.get_x(reps), shapely.get_y(reps)]),
            "stand": np.array(out["stand"]),
        }

    def trees(self) -> np.ndarray:
        rows = [np.fromfile(self.path / "trees" / f"{i}_{j}.bin", "<f4").reshape(-1, 8)[:, :3] for i, j, *_ in self.manifest["trees"]["chunks"]]
        return np.concatenate(rows)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("--tolerance", type=float, default=0.3)
    parser.add_argument("--sink", type=float, default=0.4, help="buildings.baseSink de config/region.json")
    args = parser.parse_args()
    a, b = World(args.before), World(args.after)
    tol = args.tolerance
    change = b.heights - a.heights
    print(f"Suelo: {int((change != 0).sum())} celdas distintas, de {change.min():+.1f} a {change.max():+.1f} m")

    def row(label: str, *counts) -> None:
        print(f"  {label:<62}" + "".join(f"{c:>12}" for c in counts))

    def moved(x, z) -> np.ndarray:
        return np.abs(a.ground(x, z, change)) > 0.01

    old, new = a.buildings(), b.buildings()
    n = len(old["y0"])
    area = moved(*old["rep"].T)
    area[old["owner"][moved(*old["xy"].T)]] = True

    def lowest(world: World) -> np.ndarray:
        low = np.full(n, np.inf)
        np.minimum.at(low, old["owner"], world.ground(*old["xy"].T))
        return low

    low_a, low_b = lowest(a), lowest(b)
    own = old["y1"] - a.ground(*old["rep"].T)
    house = area & ~old["stand"]
    print(f"Edificios: {n}, {int(area.sum())} donde cambia el suelo ({int((area & old['stand']).sum())} filas de gradería aparte)")
    row("", "antes", "sin settle", "después")
    cases = ((old["y0"], old["y1"], low_a, a), (old["y0"], old["y1"], low_b, b), (new["y0"], new["y1"], low_b, b))
    row(f"flotan más de {tol} m", *(int((house & (y0 > low + tol)).sum()) for y0, _, low, _ in cases))
    row(f"la base se hunde más de {tol} m de lo debido", *(int((house & (y0 < low - args.sink - tol)).sum()) for y0, _, low, _ in cases))
    row(f"su altura sobre el suelo cambia más de {tol} m", *(int((house & (np.abs(y1 - w.ground(*old["rep"].T) - own) > tol)).sum()) for _, y1, _, w in cases))
    over = np.zeros(n, dtype=bool)
    over[old["owner"][b.ground(*old["xy"].T, b.sunk) > tol]] = True
    print(f"  asoman sobre la orilla hundida: {int(over.sum())} edificios")
    same = ~area
    print(f"  fuera de ahí, edificios distintos: {int((same & ((old['y0'] != new['y0']) | (old['y1'] != new['y1']))).sum())}")

    ta, tb = a.trees(), b.trees()
    at = moved(ta[:, 0], ta[:, 2])
    print(f"Árboles donde cambia el suelo: {int(at.sum())}")
    row(f"a más de {tol} m del suelo", *(int((at & (np.abs(t[:, 1] - w.ground(t[:, 0], t[:, 2])) > tol)).sum()) for t, w in ((ta, a), (ta, b), (tb, b))))

    files = [json.loads((w.path / "bridges.json").read_text()) for w in (a, b)]
    decks = [[np.reshape(r["pts"], (-1, 3)) for r in f["bridges"]] for f in files]
    kinds = [r["kind"] for r in files[0]["bridges"]]
    near = [k for k, p in enumerate(decks[0]) if moved(p[:, 0], p[:, 1]).any()]
    ends = np.array([(k, e) for k in near if kinds[k] != "quay" for e in (0, -1)]).reshape(-1, 2)
    gap = [np.array([d[k][e, 2] - w.ground(*d[k][e, :2]) for k, e in ends]) for d, w in ((decks[0], a), (decks[0], b), (decks[1], b))]
    landed = np.abs(gap[0]) <= tol
    print(f"Puentes donde cambia el suelo: {len(near)}; puntas en tierra: {int(landed.sum())} de {len(ends)} (el resto se une a otro tablero)")
    row(f"puntas en tierra a más de {tol} m del suelo", *(int((landed & (np.abs(g) > tol)).sum()) for g in gap))
    row("puntas en otro tablero que se apartan de su altura", *(int((~landed & (np.abs(g - gap[0]) > tol)).sum()) for g in gap))
    clear = [
        np.concatenate([d[k][:, 2] - np.maximum(w.ground(*d[k][:, :2].T), b.manifest["waterLevel"]) for k in near if kinds[k] != "quay"])
        for d, w in ((decks[0], a), (decks[0], b), (decks[1], b))
    ]
    row(f"puntos del tablero con más de {tol} m menos de gálibo", *(int((c < clear[0] - tol).sum()) for c in clear))
    row("puntos del tablero bajo el suelo (más de 5 cm)", *(int((c < -0.05).sum()) for c in clear))

    lines = [np.concatenate([np.column_stack([d[k][:-1], d[k][1:]]) for k in near]) for d in decks]

    def above_deck(items: np.ndarray, segments: np.ndarray) -> np.ndarray:
        p, q = segments[:, None, :3], segments[:, None, 3:]
        u = q[..., :2] - p[..., :2]
        t = np.clip(((items[None, :, :2] - p[..., :2]) * u).sum(-1) / np.maximum((u * u).sum(-1), 1e-9), 0, 1)
        far = np.hypot(*np.moveaxis(p[..., :2] + u * t[..., None] - items[None, :, :2], -1, 0))
        dy = items[None, :, 2] - (p[..., 2] + (q[..., 2] - p[..., 2]) * t)
        cost = np.where(far < 13, far + 4 * np.abs(dy), np.inf)
        k = cost.argmin(0)
        return np.where(np.isfinite(cost.min(0)), dy[k, np.arange(len(k))], np.nan)

    for key, label in (("lamps", "Postes"), ("palms", "Palmeras")):
        before, after = (np.array([r[:3] for r in f[key]]) for f in files)
        on = above_deck(before, lines[0])
        there = np.isfinite(on) & (np.abs(on) <= tol)
        print(f"{label} sobre esos tableros y muelles: {int(there.sum())}")
        row(f"a más de {tol} m de su tablero", 0, int((np.abs(above_deck(before[there], lines[1])) > tol).sum()), int((~(np.abs(above_deck(after[there], lines[1])) <= tol)).sum()))


if __name__ == "__main__":
    main()
