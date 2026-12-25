"""Los postes de alumbrado y cómo se guardan (lamps.bin)."""

from __future__ import annotations

import math

import numpy as np

from world.base import Ctx, log, write_file

LAMP_DTYPE = np.dtype([("x", "<i2"), ("z", "<i2"), ("h", "u1"), ("flags", "u1"), ("arm", "u1"), ("seed", "u1")])
LAMP_LED = 1
LAMP_DEAD = 2
# Poste de un tablero a ras del suelo (muelles): alumbra también el suelo, como uno de la calle.
LAMP_GROUND = 4


def street_lamps(
    ctx: Ctx,
    lines: list[dict],
    pts: list[np.ndarray],
    arc: list[np.ndarray],
    width: np.ndarray,
    park: np.ndarray,
    sidewalk: np.ndarray,
    prio: np.ndarray,
    unpaved: np.ndarray,
) -> dict:
    """Postes de alumbrado a lo largo de las calles: separación, altura y lados por tipo de vía,
    luminaria de sodio (naranja) o LED (blanca) y alguna apagada, al borde de la calzada (pasado
    el estacionamiento de su lado). Se escriben todos en un binario (lamps.bin) que el juego usa
    para la luz de noche, los halos y los postes.

    Por poste, 8 bytes: x y z (int16, en `unit` m), altura (uint8, en `heightUnit` m), banderas
    (LED, apagada), dirección del brazo hacia la calle (uint8, vuelta completa) y una semilla.
    """
    lc = ctx.cfg["roads"]["lamps"]
    fr = ctx.frame
    rng = np.random.default_rng(lc["seed"])
    unit = lc["unit"]
    cell = lc["minDistance"]
    taken: set[tuple[int, int]] = set()
    rows: list[tuple[float, float, float, int, float]] = []
    led_names = [n.lower() for n in lc["ledNames"]]
    # Primero las vías principales: sus postes ganan en los cruces.
    for r in np.argsort(-prio, kind="stable"):
        tags = lines[r]["tags"]
        spec = lc["classes"].get(tags["highway"])
        if spec is None or tags.get("lit") in lc["unlitValues"]:
            continue
        if unpaved[r] and rng.random() > lc["unpavedKeep"]:
            continue
        p, s = pts[r], arc[r]
        total = float(s[-1])
        if total < lc["minRoadLength"]:
            continue
        name = (tags.get("name") or "").lower()
        led_share = 1.0 if any(n in name for n in led_names) else spec["led"]
        phase = rng.random() * spec["spacing"]
        side_one = 1 if rng.random() < 0.5 else -1
        at = np.arange(phase, total, spec["spacing"])
        for k, sk in enumerate(at):
            seg = min(int(np.searchsorted(s, sk, side="right")) - 1, len(p) - 2)
            a, b = p[seg], p[seg + 1]
            d = b - a
            length = float(np.hypot(d[0], d[1]))
            if length <= 0:
                continue
            t = d / length
            u = (sk - s[seg]) / max(float(s[seg + 1] - s[seg]), 1e-6)
            c = a + d * u
            # x = este, z = sur: la normal (t_z, -t_x) queda a la izquierda del sentido de la vía.
            left = np.array([t[1], -t[0]])
            if spec["sides"] == "both":
                sides = [1, -1]
            elif spec["sides"] == "staggered":
                sides = [1 if k % 2 == 0 else -1]
            else:
                sides = [side_one]
            for side in sides:
                k_side = 0 if side > 0 else 1
                walk = sidewalk[r, k_side]
                offset = width[r] / 2 + park[r, k_side] + (lc["curbInset"] if walk > 0 else lc["shoulder"])
                x, z = c + left * side * offset
                key = (math.floor(x / cell), math.floor(z / cell))
                if any((key[0] + di, key[1] + dj) in taken for di in (-1, 0, 1) for dj in (-1, 0, 1)):
                    continue
                if not (fr.xmin <= x < fr.xmax and fr.zmin <= z < fr.zmax):
                    continue
                taken.add(key)
                # El brazo apunta a la calle (el lado contrario al desplazamiento).
                arm = math.atan2(-left[1] * side, -left[0] * side)
                flags = (LAMP_LED if rng.random() < led_share else 0) | (LAMP_DEAD if rng.random() < lc["deadShare"] else 0)
                rows.append((x, z, spec["height"], flags, arm))
    lamps = np.zeros(len(rows), dtype=LAMP_DTYPE)
    if rows:
        arr = np.array([r[:3] for r in rows])
        lamps["x"] = np.round(arr[:, 0] / unit).astype(np.int16)
        lamps["z"] = np.round(arr[:, 1] / unit).astype(np.int16)
        lamps["h"] = np.clip(np.round(arr[:, 2] / lc["heightUnit"]), 0, 255).astype(np.uint8)
        lamps["flags"] = np.array([r[3] for r in rows], dtype=np.uint8)
        arm = np.array([r[4] for r in rows])
        lamps["arm"] = (np.round((arm % (2 * math.pi)) / (2 * math.pi) * 256) % 256).astype(np.uint8)
        lamps["seed"] = rng.integers(0, 256, len(rows), dtype=np.uint8)
    write_file(ctx.out / "lamps.bin", lamps.tobytes())
    led = int(np.count_nonzero(lamps["flags"] & LAMP_LED))
    dead = int(np.count_nonzero(lamps["flags"] & LAMP_DEAD))
    log(f"  {len(lamps)} postes de alumbrado ({led} LED, {dead} apagados) · {lamps.nbytes / 1e6:.1f} MB")
    return {
        "url": "lamps.bin",
        "count": int(len(lamps)),
        "stride": LAMP_DTYPE.itemsize,
        "unit": unit,
        "heightUnit": lc["heightUnit"],
        "flags": {"led": LAMP_LED, "dead": LAMP_DEAD},
    }
