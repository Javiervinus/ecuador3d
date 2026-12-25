"""De qué es el piso de una cancha según los colores de su foto. Sin red ni archivos: lo revisa `checks/check_pitches.py`."""

from __future__ import annotations

import numpy as np

PITCH_SPORTS = ("other", "soccer", "basketball", "volleyball", "tennis")  # contrato con src/formats/ground.ts
PITCH_SURFACES = ("photo", "grass", "turf", "hard", "earth", "sand", "blue", "teal", "blueTurf")


def surface_of_colors(pc: dict, sport: int, tagged: int, half: float, seen: np.ndarray) -> int:
    """Superficie de una cancha de medio largo `half` con los colores RGB `seen`; `pc` es `grounds.pitchPhoto`.

    Cuenta qué parte es azul, turquesa, oscura (césped sintético) o verde. Un azul oscuro es sintético
    azul en una cancha de fútbol grande, y piso pintado en las demás. Si nada alcanza vale la etiqueta de OSM,
    menos la de césped donde la foto es clara y casi no tiene verde al sol.
    """
    if not len(seen):
        return tagged
    r, g, b = seen.astype(float).T
    light = 0.2126 * r + 0.7152 * g + 0.0722 * b
    middle = np.median(light)
    lit = light >= pc["dark"]
    green = np.mean((g > r * 1.03) & (g > b * 1.12) & lit)
    lawn = PITCH_SURFACES[tagged] in ("grass", "turf")
    # La sombra también tira a azul, pero apenas: `deepBlue` es lo que el azul le lleva al rojo.
    if middle < pc["deepLight"] and np.mean((b > r * 1.12) & (b > g * 1.02) & (b - r >= pc["deepBlue"])) >= pc["deepShare"]:
        field = PITCH_SPORTS[sport] in ("soccer", "other") and half >= pc["deepHalf"]
        return PITCH_SURFACES.index("blueTurf" if field else "blue")
    if PITCH_SPORTS[sport] == "soccer" or lawn:
        small = half <= pc["smallHalf"] and (green >= pc["greenShare"] or middle < pc["smallDark"])
        if np.mean(~lit) >= pc["turfShare"] or small:
            return PITCH_SURFACES.index("turf")
        if green >= pc["greenShare"]:
            return PITCH_SURFACES.index("grass")
    blue = np.mean((b > r * 1.12) & (b > g * 1.02))
    teal = np.mean((g > r * 1.12) & (b > r * 1.08) & (b <= g * 1.02) & (light > pc["dark"]))
    if blue + teal >= pc["paintShare"] and middle < pc["pale"]:
        return PITCH_SURFACES.index("blue" if blue >= teal * 0.8 else "teal")
    # La sombra y los árboles no dicen de qué es el piso, así que el verde se cuenta solo al sol. El sintético gastado
    # también tiene poco verde, pero es oscuro. Un piso duro sale del color de su foto: sirve para el pintado y el de tierra.
    if lawn and middle >= pc["bareLight"] and green < pc["bareShare"] * np.mean(lit):
        return PITCH_SURFACES.index("hard")
    return tagged
