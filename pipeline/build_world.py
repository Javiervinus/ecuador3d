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
"""Construye los datos del mundo 3D a partir de config/region.json.

Pasos (las descargas quedan en cacheDir; reprocesar es rápido):
  water      Overture water -> polígonos locales
  terrain    Copernicus DEM (DSM) -> heightmap local sin "bultos" de edificios (y zonas planas)
  buildings  Overture (huellas) + Google Open Buildings 2.5D (alturas y edificios sin huella)
  imagery    Esri World Imagery -> vista general (lejos + minimapa) y tiles para árboles
  roads      OpenStreetMap (Overpass) -> ejes de calles con ancho, material, carriles y cruces; parques y canchas
  bridges    puentes de OSM -> tablero con su perfil de altura, pilas y postes de luz
  aerial     teleféricos de OSM (la Aerovía) -> torres con su altura, estaciones y bocas del cable
  traffic    calles de OSM -> red de tramos entre cruces para el tráfico (sentido, carriles, velocidad)
  walks      calles y senderos de OSM -> red peatonal (veredas a cada lado, senderos, cruces)
  overpasses alturas de las rampas y de las calles que entran a ellas, bordes abiertos y calles que se
             corren a un lado (overpasses.py); va una vez sobre `traffic`, `walks`, `roads` y `bridges`
  moves      calles que OSM dibuja sobre un edificio bien puesto -> corridas a su sitio (config roads.moves);
             va después de `overpasses`, que necesita las redes tal como salen de OSM
  corners    red de tráfico -> las esquinas con semáforo, que siempre llevan sus pasos cebra
  roofs      color de la foto + forma -> techos de teja (dos o cuatro aguas) o losa plana
  shops      negocios de Overture (los del buscador) + calles -> locales con su letrero en las plantas bajas
  avenues    correcciones una por una de edificios que pisan una avenida (config buildings.avenues.list)
  alleys     plantas que tapan una calle chica: se recortan hasta el bordillo donde la foto aérea muestra la
             calle (alleys.py); ningún edificio se borra
  skyline    edificios altos de toda la ciudad, en grupos -> el horizonte lejano
  trees      altura de copas (Meta/WRI) -> árboles con su altura real y el color de la foto
  ao         edificios + copas + relieve + puentes -> cielo visible desde el suelo (oclusión ambiental)
  landmarks  Nominatim acotado al bbox
  places     lugares con ficha (config/places.json): barrios de OSM y fotos de Wikimedia Commons
  search     calles y cruces de OSM, negocios de Overture, barrios -> índice del buscador (search.json)
  assets     modelo y crédito de cada personaje (config/assets.json)

Aparte, solo si se pide:
  settle     cambia los niveles del suelo (terrain.levels) de un mundo ya hecho y vuelve a apoyar
             edificios, horizonte, árboles, puentes y teleféricos, sin descargar nada
  deck_shade pone la sombra de cielo de los puentes en la oclusión ya hecha, sin rehacer la de las copas

Uso:
  uv run pipeline/build_world.py                 # todo
  uv run pipeline/build_world.py --steps imagery  # solo algunos pasos
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import warnings
from pathlib import Path

import pyproj

from world.aerial import step_aerial
from world.avenues import step_avenues
from world.base import ROOT, Ctx, build_frame, log, write_file
from world.bridges import step_bridges
from world.buildings import step_buildings
from world.ground import step_terrain, step_water
from world.imagery import step_imagery
from world.interchanges import step_overpasses
from world.lanes import step_alleys
from world.models import step_assets
from world.moves import step_moves
from world.parks import step_park_floors, step_pitch_surfaces
from world.places import step_landmarks, step_places
from world.roads import step_roads
from world.roofs import step_roofs
from world.search import step_search
from world.settle import step_seat, step_settle
from world.shops import step_shops
from world.sky import step_ao, step_deck_shade
from world.skyline import step_skyline
from world.traffic import step_corners, step_traffic
from world.trees import step_park_trees, step_trees
from world.walks import step_walks

STEPS = (
    "water",
    "terrain",
    "buildings",
    "imagery",
    "roads",
    "bridges",
    "aerial",
    "traffic",
    "walks",
    "overpasses",
    "moves",
    "corners",
    "roofs",
    "shops",
    "avenues",
    "alleys",
    "skyline",
    "trees",
    "ao",
    "landmarks",
    "places",
    "search",
    "assets",
)


def write_manifest(ctx: Ctx) -> None:
    fr = ctx.frame
    cfg = ctx.cfg
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        proj4 = pyproj.CRS.from_user_input(fr.projection).to_proj4()
    lon0, lat0 = fr.to_geo().transform(fr.e0, fr.n0)
    manifest: dict = {
        "version": 1,
        "id": cfg["id"],
        "name": cfg["name"],
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "proj4": proj4,
        "origin": {"easting": fr.e0, "northing": fr.n0, "lon": lon0, "lat": lat0},
        "bbox": cfg["bbox"],
        "chunks": {"size": fr.chunk, "nx": fr.nx, "nz": fr.nz, "xmin": fr.xmin, "zmin": fr.zmin},
        "geocoder": cfg["geocoder"],
        # Sin repetir: varios modelos pueden venir de la misma fuente.
        "attributions": list(
            dict.fromkeys(
                [
                    cfg["imagery"]["attribution"],
                    *cfg["attributions"],
                    *[a["credit"] for a in ctx.assets.values()],
                ]
            )
        ),
    }
    missing = [step for step in STEPS if not (ctx.parts / f"{step}.json").exists()]
    path = ctx.out / "manifest.json"
    before = json.loads(path.read_text()) if path.exists() else {}
    manifest = {**manifest, **{k: v for k, v in ctx.manifest().items() if k not in manifest}}
    if {**before, "generatedAt": ""} == {**manifest, "generatedAt": ""}:
        log("El manifest no cambia")
        return
    write_file(path, json.dumps(manifest, ensure_ascii=False, indent=1))
    if missing:
        log(f"Aviso: faltan pasos en el manifest: {', '.join(missing)}")
    log(f"Manifest listo en {ctx.out / 'manifest.json'}")


RUNNERS = {
    "water": step_water,
    "terrain": step_terrain,
    "buildings": step_buildings,
    "imagery": step_imagery,
    "roads": step_roads,
    "bridges": step_bridges,
    "aerial": step_aerial,
    "traffic": step_traffic,
    "walks": step_walks,
    "overpasses": step_overpasses,
    "moves": step_moves,
    "corners": step_corners,
    "roofs": step_roofs,
    "shops": step_shops,
    "avenues": step_avenues,
    "alleys": step_alleys,
    "skyline": step_skyline,
    "trees": step_trees,
    "park_trees": step_park_trees,
    "pitch_surfaces": step_pitch_surfaces,
    "park_floors": step_park_floors,
    "ao": step_ao,
    "landmarks": step_landmarks,
    "places": step_places,
    "search": step_search,
    "assets": step_assets,
    "settle": step_settle,
    "deck_shade": step_deck_shade,
    "seat": step_seat,
}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--config", default=str(ROOT / "config" / "region.json"))
    parser.add_argument("--assets", default=str(ROOT / "config" / "assets.json"))
    parser.add_argument("--steps", default=",".join(STEPS), help=f"Pasos separados por coma: {','.join(RUNNERS)}")
    args = parser.parse_args()

    cfg = json.loads(Path(args.config).read_text())
    # config/footpaths.json: peatonales de barrio, medidas por find_footpaths.py. Se corren con las demás calles y se abren en `alleys`.
    paths = json.loads((ROOT / "config" / "footpaths.json").read_text())
    cfg["roads"]["moves"] += paths["moves"]
    cfg["buildings"]["alleys"]["footpaths"] = paths
    # config/districts/<barrio>/map.json: lo que se corrige en un barrio. Se suma a las listas de region.json, después de ellas.
    for extra in sorted((ROOT / "config" / "districts").glob("*/map.json")):
        name = str(extra.relative_to(ROOT))
        more = json.loads(extra.read_text())
        if unknown := set(more) - {"why", "buildings", "moves", "levels"}:
            sys.exit(f"{name}: no existe {sorted(unknown)}")
        # Cada una sabe de qué archivo salió: si no encuentra su lugar, se dice dónde está escrita.
        here = {"file": name}
        cfg["buildings"]["avenues"]["list"] += [{**fix, **here} for fix in more.get("buildings", [])]
        cfg["roads"]["moves"] += [{**move, **here} for move in more.get("moves", [])]
        cfg["terrain"]["levels"]["zones"] += more.get("levels", [])
    # config/assets.json agrupa los modelos (personajes, multitud…): cada uno queda como "grupo/nombre".
    groups = json.loads(Path(args.assets).read_text())
    assets = {f"{group}/{name}": asset for group, items in groups.items() for name, asset in items.items()}
    steps = [s.strip() for s in args.steps.split(",") if s.strip()]
    unknown = [s for s in steps if s not in RUNNERS]
    if unknown:
        sys.exit(f"Pasos desconocidos: {unknown}. Válidos: {', '.join(RUNNERS)}")

    frame = build_frame(cfg)
    ctx = Ctx(cfg=cfg, assets=assets, frame=frame, out=ROOT / cfg["outputDir"], cache=ROOT / cfg["cacheDir"])
    ctx.out.mkdir(parents=True, exist_ok=True)
    ctx.cache.mkdir(parents=True, exist_ok=True)
    log(
        f"{cfg['name']}: {frame.nx}×{frame.nz} chunks de {frame.chunk:.0f} m · origen UTM {frame.e0:.0f}, {frame.n0:.0f}"
    )

    for step in RUNNERS:
        if step in steps:
            t0 = time.time()
            RUNNERS[step](ctx)
            log(f"· {step} en {time.time() - t0:.1f}s")
    write_manifest(ctx)
    if ctx.lost:
        listed = "\n".join(f"  {lost}" for lost in ctx.lost)
        sys.exit(f"El mapa quedó entero. Correcciones que ya no encuentran su lugar ({len(ctx.lost)}):\n{listed}")


if __name__ == "__main__":
    main()
