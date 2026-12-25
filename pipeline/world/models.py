"""Los modelos que se descargan: el paso `assets`."""

from __future__ import annotations

import json
import shutil
import subprocess
import urllib.error
import urllib.parse
import zlib
from pathlib import Path

from world.base import ROOT, Ctx, cached_download, log


def gltf_with_resources(ctx: Ctx, base_url: str, rel: str, folder: Path) -> Path:
    """Descarga un .gltf y los archivos que referencia (.bin, texturas) respetando sus rutas relativas."""
    path = cached_download(ctx, base_url + rel, folder / rel)
    doc = json.loads(path.read_text())
    parent = rel.rsplit("/", 1)[0] + "/" if "/" in rel else ""
    for item in [*doc.get("buffers", []), *doc.get("images", [])]:
        uri = item.get("uri")
        if uri and not uri.startswith("data:"):
            cached_download(ctx, base_url + parent + urllib.parse.quote(uri), folder / parent / uri)
    return path


def build_model(ctx: Ctx, name: str, asset: dict) -> None:
    """Personaje compuesto (cuerpo + accesorios + animaciones de otra librería) en un solo .glb."""
    spec = asset["build"]
    out = ROOT / asset["output"]
    script = ROOT / "pipeline" / "build_model.ts"
    folder = ctx.cache / "models" / name
    # Se rehace solo si cambia la receta o el script que la arma.
    stamp = folder / "built.json"
    key = json.dumps({"spec": spec, "script": zlib.crc32(script.read_bytes())}, sort_keys=True)
    if out.exists() and stamp.exists() and stamp.read_text() == key:
        return
    node = shutil.which("node")
    if not node:
        raise SystemExit("Hace falta Node.js (el mismo del proyecto) para armar el modelo del personaje")
    anim = spec["animations"]
    # La librería de animaciones la comparten varios modelos: se descarga una sola vez.
    library = ctx.cache / "models" / "libraries" / Path(urllib.parse.urlparse(anim["url"]).path).name
    local = {
        "body": str(gltf_with_resources(ctx, spec["baseUrl"], spec["body"], folder)),
        "attachments": [str(gltf_with_resources(ctx, spec["baseUrl"], a, folder)) for a in spec["attachments"]],
        "animations": {
            "path": str(cached_download(ctx, anim["url"], library)),
            "clips": anim["clips"],
            "translationBones": anim["translationBones"],
        },
        "dropAttributes": spec["dropAttributes"],
        "textureSize": spec["textureSize"],
        "textureFormat": spec["textureFormat"],
        "textureQuality": spec["textureQuality"],
        "lods": spec.get("lods", []),
        "output": str(out),
    }
    out.parent.mkdir(parents=True, exist_ok=True)
    spec_path = folder / "spec.json"
    spec_path.write_text(json.dumps(local))
    subprocess.run([node, str(script), str(spec_path)], check=True, cwd=ROOT)
    stamp.write_text(key)


def step_assets(ctx: Ctx) -> None:
    part = {}
    for name, asset in ctx.assets.items():
        try:
            if "build" in asset:
                build_model(ctx, name, asset)
            elif "sourceUrl" in asset:  # los de public/people los arma `npm run people`
                cached_download(ctx, asset["sourceUrl"], ROOT / asset["output"])
        except urllib.error.HTTPError as error:
            ctx.skip("personajes", name, f"su origen ya no lo entrega ({error.code}): {error.url}", {"file": "config/assets.json"})
        part[name] = {"url": asset["publicUrl"], "credit": asset["credit"]}
        file = ROOT / "public" / asset["publicUrl"]
        if file.exists():
            log(f"Asset '{name}' listo ({file.stat().st_size / 1e6:.1f} MB)")
        else:
            log(f"Asset '{name}': falta {file.relative_to(ROOT)}" + ("" if "output" in asset else "; lo arma `npm run people`"))
    ctx.save_part("assets", {"assets": part})
