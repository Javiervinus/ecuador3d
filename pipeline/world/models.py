"""Los modelos de los personajes: el paso `assets`."""

from __future__ import annotations

from world.base import ROOT, Ctx, log


def step_assets(ctx: Ctx) -> None:
    """Anota el modelo y el crédito de cada personaje. El del Humano está en git; los de public/people los arma `npm run people`."""
    part = {}
    for name, asset in ctx.assets.items():
        part[name] = {"url": asset["publicUrl"], "credit": asset["credit"]}
        file = ROOT / "public" / asset["publicUrl"]
        if file.exists():
            log(f"Asset '{name}' listo ({file.stat().st_size / 1e6:.1f} MB)")
        else:
            log(f"Aviso: falta {file.relative_to(ROOT)} ('{name}'): lo arma `npm run people`")
    ctx.save_part("assets", {"assets": part})
