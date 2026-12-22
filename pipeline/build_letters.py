#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy>=2", "scipy>=1.13", "pillow>=10"]
# ///
"""Letras de los letreros de los locales (config/game.json → buildings.facade.shops.lettering).

Cada letra se guarda como distancia a su borde: así sale nítida a cualquier tamaño. Las dos tipografías
(libres, licencia OFL) van en los canales rojo y verde de un solo PNG, y sus medidas en
config/letters.json. Solo hay que volver a correrlo si cambian las letras o las tipografías:

  uv run pipeline/build_letters.py
"""

import io
import json
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy.ndimage import distance_transform_edt

ROOT = Path(__file__).resolve().parent.parent
OVERSAMPLE = 4


def distances(font: ImageFont.FreeTypeFont, ch: str, cell: list[int], pad: int, base: int, spread: int) -> np.ndarray:
    size = (cell[0] * OVERSAMPLE, cell[1] * OVERSAMPLE)
    image = Image.new("L", size, 0)
    ImageDraw.Draw(image).text((pad * OVERSAMPLE, base * OVERSAMPLE), ch, font=font, fill=255, anchor="ls")
    ink = np.asarray(image) > 127
    if not ink.any():
        return np.zeros((cell[1], cell[0]), np.uint8)
    signed = (distance_transform_edt(ink) - distance_transform_edt(~ink)) / OVERSAMPLE
    small = signed.reshape(cell[1], OVERSAMPLE, cell[0], OVERSAMPLE).mean(axis=(1, 3))
    return np.clip(np.round((0.5 + small / (2 * spread)) * 255), 0, 255).astype(np.uint8)


def main() -> None:
    shops = json.loads((ROOT / "config/game.json").read_text())["buildings"]["facade"]["shops"]
    cfg = shops["lettering"]
    letters, cap, spread, columns = cfg["letters"], cfg["capPixels"], cfg["spread"], cfg["columns"]
    faces, advances, ink = [], [], []
    for face in cfg["faces"]:
        with urllib.request.urlopen(face["url"]) as reply:
            data = reply.read()
        probe = ImageFont.truetype(io.BytesIO(data), 1000)
        height = -probe.getbbox("H", anchor="ls")[1]
        font = ImageFont.truetype(io.BytesIO(data), round(1000 * cap * OVERSAMPLE / height))
        faces.append(font)
        # En alturas de mayúscula, con el aire que pide un letrero.
        advances.append([round(probe.getlength(ch) / height + cfg["tracking"], 4) for ch in letters])
    pad = spread
    widest = max(f.getbbox(ch, anchor="ls")[2] for f in faces for ch in letters) / OVERSAMPLE
    tallest = max(-f.getbbox(ch, anchor="ls")[1] for f in faces for ch in letters) / OVERSAMPLE
    lowest = max(f.getbbox(ch, anchor="ls")[3] for f in faces for ch in letters) / OVERSAMPLE
    cell = [int(np.ceil(widest)) + 2 * pad, int(np.ceil(tallest + max(lowest, 0))) + 2 * pad]
    base = int(np.ceil(tallest)) + pad
    rows = -(-len(letters) // columns)
    atlas = np.zeros((rows * cell[1], columns * cell[0], 3), np.uint8)
    for k, font in enumerate(faces):
        for i, ch in enumerate(letters):
            r, c = divmod(i, columns)
            tile = distances(font, ch, cell, pad, base, spread)
            atlas[r * cell[1] : (r + 1) * cell[1], c * cell[0] : (c + 1) * cell[0], k] = tile
        used = [i for i, ch in enumerate(letters) if ch.isalpha()]
        solid = sum((atlas[(i // columns) * cell[1] :, (i % columns) * cell[0] :, k][: cell[1], : cell[0]] > 127).sum() for i in used)
        ink.append(round(float(solid / (cap * cap * sum(advances[k][i] for i in used))), 3))
    out = ROOT / "public" / cfg["atlas"]
    out.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(atlas).save(out, optimize=True)
    metrics = {"cell": cell, "pad": pad, "base": base, "rows": rows, "ink": ink, "advances": advances}
    (ROOT / "config/letters.json").write_text(json.dumps(metrics, ensure_ascii=False) + "\n")
    print(f"{out.relative_to(ROOT)}: {atlas.shape[1]}x{atlas.shape[0]}, {out.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
