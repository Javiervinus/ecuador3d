#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["numpy>=2", "scipy>=1.13", "rasterio>=1.4", "pyproj>=3.6", "shapely>=2.0", "pillow>=10", "pyarrow>=16"]
# ///
"""Prueba cuándo una planta corregida ya está puesta (`opened`, en `world/avenues.py`), con plantas y calles inventadas.

    uv run pipeline/checks/check_plans.py
"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

import shapely
import shapely.affinity

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "pipeline"))

from world.avenues import opened  # noqa: E402

LAID = shapely.box(0, 0, 40, 30)
WIDE, HALF = 3.0, 2.5
ALLEY = [[-10, 15], [50, 15]]  # a lo largo de la planta, por el medio


class Opened(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        out = Path(self.folder.name)
        (out / "roads").mkdir()
        self.street = out / "roads" / "0_0.json"
        self.path = out / "buildings" / "0_0.json"
        self.alleys = {"footpaths": {"wide": WIDE, "open": []}, "open": {"paths": []}}
        # El marco de prueba no proyecta: un punto [lat, lon] ya es [z, x] en metros.
        self.ctx = SimpleNamespace(
            out=out,
            cfg={"buildings": {"alleys": self.alleys, "simplifyTolerance": 0.3}},
            frame=SimpleNamespace(lonlat_to_local=lambda lon, lat: (lon, lat)),
        )

    def put_street(self, line: list[list[float]] = ALLEY) -> None:
        self.street.write_text(json.dumps({"r": [[1, HALF, 0, 0, 0, 0, 0, 0, [v for point in line for v in point]]]}))

    def is_open(self, plan: shapely.Geometry) -> bool:
        return opened(self.ctx, self.path, LAID, plan)

    def test_whole_plan(self):
        self.assertTrue(self.is_open(LAID))
        self.put_street()
        self.assertTrue(self.is_open(LAID))

    def test_plan_with_its_street_open(self):
        plan = shapely.difference(LAID, shapely.box(-1, 15 - HALF, 41, 15 + HALF))
        self.assertFalse(self.is_open(plan), "sin calle ahí, el hueco no es de una calle")
        self.put_street()
        self.assertTrue(self.is_open(plan))

    def test_plan_with_a_footpath_open(self):
        plan = shapely.difference(LAID, shapely.box(20 - WIDE / 2, -1, 20 + WIDE / 2, 31))
        self.assertFalse(self.is_open(plan))
        self.alleys["footpaths"]["open"] = [[[-10, 20], [40, 20]]]
        self.assertTrue(self.is_open(plan))

    def test_gap_beside_the_street(self):
        self.put_street()
        self.assertFalse(self.is_open(shapely.difference(LAID, shapely.box(-1, 9, 41, 14))))

    def test_moved_plan(self):
        self.put_street()
        self.assertFalse(self.is_open(shapely.affinity.translate(LAID, 1, 0)))
        self.assertFalse(self.is_open(shapely.affinity.translate(LAID, 30, 0)))

    def test_plan_still_uncorrected(self):
        self.assertFalse(self.is_open(shapely.box(0, 0, 40, 34)), "el bloque de los datos es más grande")
        self.assertFalse(self.is_open(shapely.box(0, 0, 40, 26)), "le falta un lado que no es calle")


if __name__ == "__main__":
    unittest.main()
