"""Los edificios altos que se ven de lejos: el paso `skyline`."""

from __future__ import annotations

import json
from collections import defaultdict

from world.base import Ctx, log, write_file
from world.shops import SHOP_FIELDS, SHOP_NAMED_FIELDS


def step_skyline(ctx: Ctx) -> None:
    """Horizonte lejano: los edificios altos de toda la ciudad (al menos `skyline.minHeight` m),
    juntados en grupos de `skyline.group`×`skyline.group` chunks. Mismo formato que los chunks de
    edificios (b, y r, g, s y sn con los índices del grupo) más "c": 2·chunk + nivel por edificio,
    con chunk = i + j·nx (la app no lo dibuja donde ya cargó ese chunk de cerca) y nivel 1 si llega a
    `skyline.tallHeight` m (los medianos, nivel 0, solo se ven a media distancia). Lee lo que
    dejaron los pasos `buildings`, `roofs` y `shops`: si se rehace alguno, hay que correr este de nuevo."""
    sc = ctx.cfg["buildings"]["skyline"]
    fr = ctx.frame
    span = int(sc["group"])
    groups: dict[tuple[int, int], dict[str, list]] = defaultdict(
        lambda: {"b": [], "r": [], "c": [], "g": [], "s": [], "sn": []}
    )
    # Letreros de cada grupo (cada chunk trae su propia lista "sn").
    sign_ids: dict[tuple[int, int], dict[str, int]] = defaultdict(dict)
    total = 0
    for path in sorted((ctx.out / "buildings").glob("*.json")):
        i, j = (int(v) for v in path.stem.split("_"))
        data = json.loads(path.read_text())
        roofs = {r[0]: r for r in data.get("r", [])}
        stands = set(data.get("g", []))
        shops = {s[0]: s for s in data.get("s", [])}
        signs = data.get("sn", [])
        group = groups[(i // span, j // span)]
        ids = sign_ids[(i // span, j // span)]
        for k, b in enumerate(data["b"]):
            if b[1] - b[0] < sc["minHeight"]:
                continue
            if k in roofs:
                group["r"].append([len(group["b"]), *roofs[k][1:]])
            if k in stands:
                group["g"].append(len(group["b"]))
            if k in shops:
                entry = [len(group["b"]), *shops[k][1:]]
                for f in range(SHOP_FIELDS + SHOP_NAMED_FIELDS - 1, len(entry), SHOP_NAMED_FIELDS):
                    entry[f] = ids.setdefault(signs[entry[f]], len(ids))
                group["s"].append(entry)
            group["b"].append(b)
            group["c"].append((i + j * fr.nx) * 2 + (1 if b[1] - b[0] >= sc["tallHeight"] else 0))
            total += 1
    out_dir = ctx.out / "skyline"
    index = []
    for (gi, gj), group in sorted(groups.items()):
        if not group["b"]:
            continue
        group["sn"] = list(sign_ids[(gi, gj)])
        write_file(out_dir / f"{gi}_{gj}.json", json.dumps(group, ensure_ascii=False, separators=(",", ":")))
        index.append([gi, gj, len(group["b"])])
    for old in set(out_dir.glob("*.json")) - {out_dir / f"{gi}_{gj}.json" for gi, gj, _ in index}:
        old.unlink()
    size = sum(f.stat().st_size for f in out_dir.glob("*.json"))
    log(f"Horizonte: {total} edificios de ≥ {sc['minHeight']} m en {len(index)} grupos · {size / 1e6:.1f} MB")
    ctx.save_part(
        "skyline",
        {
            "skyline": {
                "url": "skyline/{i}_{j}.json",
                "group": span,
                "minHeight": float(sc["minHeight"]),
                "tallHeight": float(sc["tallHeight"]),
                "count": total,
                "groups": index,
            }
        },
    )
