#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["numpy>=2"]
# ///
"""Prueba la regla que decide de qué es una cancha (`world/pitches.py`) con colores puestos a mano, sin red ni fotos.

    uv run pipeline/checks/check_pitches.py
"""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "pipeline"))

from world.pitches import PITCH_SPORTS, PITCH_SURFACES, surface_of_colors  # noqa: E402

PHOTO = json.loads((ROOT / "config/region.json").read_text())["grounds"]["pitchPhoto"]
SHADE, TREE, LEAF = (38, 42, 36), (30, 44, 28), (96, 122, 70)
ORANGE, PALE, CEMENT, EARTH = (214, 140, 118), (206, 200, 190), (148, 144, 136), (170, 134, 92)
WORN_TURF, DRY, LAWN = (72, 76, 68), (112, 104, 78), (92, 116, 66)
BLUE, TEAL = (96, 130, 178), (92, 140, 128)
DEEP_BLUE, BLUE_SHADE = (24, 48, 84), (38, 42, 48)


def surface(tagged: str, *parts: tuple[tuple[int, int, int], int], sport: str = "soccer", half: float = 15) -> str:
    """Lo que decide la regla de una cancha con tantos puntos de cada color."""
    seen = np.array([color for color, points in parts for _ in range(points)], dtype=np.int16).reshape(-1, 3)
    return PITCH_SURFACES[surface_of_colors(PHOTO, PITCH_SPORTS.index(sport), PITCH_SURFACES.index(tagged), half, seen)]


class PitchRule(unittest.TestCase):
    def test_painted_ground_tagged_as_grass_is_hard(self):
        self.assertEqual(surface("grass", (ORANGE, 60), (PALE, 40)), "hard")
        self.assertEqual(surface("turf", (CEMENT, 100)), "hard")
        self.assertEqual(surface("grass", (EARTH, 100)), "hard")

    def test_shade_and_trees_over_it_do_not_make_it_grass(self):
        self.assertEqual(surface("turf", (ORANGE, 65), (SHADE, 35), sport="basketball"), "hard")
        self.assertEqual(surface("grass", (CEMENT, 60), (TREE, 30), (LEAF, 10)), "hard")

    def test_green_is_counted_only_in_the_sun(self):
        # Con la misma parte verde del total, al sol pesa más cuando hay sombra.
        self.assertEqual(surface("grass", (CEMENT, 84), (LEAF, 16)), "hard")
        self.assertEqual(surface("grass", (CEMENT, 59), (LEAF, 16), (SHADE, 25)), "grass")

    def test_worn_turf_is_dark_and_stays(self):
        self.assertEqual(surface("turf", (WORN_TURF, 95), (LAWN, 5), half=40), "turf")
        self.assertEqual(surface("turf", (SHADE, 45), (CEMENT, 55)), "turf")

    def test_deep_blue_is_turf_only_when_large(self):
        self.assertEqual(surface("grass", (DEEP_BLUE, 85), (PALE, 15), half=45), "blueTurf")
        self.assertEqual(surface("turf", (DEEP_BLUE, 56), (CEMENT, 44), half=50), "blueTurf")
        self.assertEqual(surface("photo", (DEEP_BLUE, 100), sport="tennis", half=34), "blue")
        self.assertEqual(surface("turf", (DEEP_BLUE, 80), (ORANGE, 20), sport="basketball"), "blue")
        self.assertEqual(surface("grass", (DEEP_BLUE, 80), (ORANGE, 20)), "blue")
        self.assertEqual(surface("turf", (BLUE_SHADE, 100), half=45), "turf")

    def test_dry_grass_stays(self):
        self.assertEqual(surface("grass", (DRY, 75), (LAWN, 25), half=40), "grass")
        self.assertEqual(surface("grass", (DRY, 36), (LAWN, 11), (WORN_TURF, 26), (TREE, 27), half=40), "grass")

    def test_paint_and_other_tags_are_as_before(self):
        self.assertEqual(surface("grass", (BLUE, 70), (CEMENT, 30)), "blue")
        self.assertEqual(surface("photo", (TEAL, 70), (CEMENT, 30)), "teal")
        self.assertEqual(surface("grass", (LAWN, 80), (EARTH, 20), half=40), "grass")
        self.assertEqual(surface("photo", (CEMENT, 100)), "photo")
        self.assertEqual(surface("sand", (PALE, 100), sport="volleyball"), "sand")
        self.assertEqual(surface("grass"), "grass")


if __name__ == "__main__":
    unittest.main()
