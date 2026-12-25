import type * as THREE from 'three/webgpu';
import buildingsConfig from '../../../config/buildings.json';
import game from '../../../config/game.json';
import type { Coming } from '../../core/coming';
import type { SteadyWorker } from '../../core/steadyWorker';
import type { CityShadow } from '../../render/cityShadow';
import type { Programs } from '../../render/programs';
import { Buildings, type Placement } from '../../world/buildings';
import type { Heightmap } from '../../world/heightmap';
import { PhotoFacades } from '../../world/photoFacades';
import type { StreetLamps } from '../../world/streetLamps';
import type { StreetFit } from '../../world/streets/fit';
import type { Tools } from './tools';

interface Parts {
  tools: Tools;
  shadow: CityShadow;
  heightmap: Heightmap;
  crew: readonly SteadyWorker[];
  /** Dónde y cómo van. */
  plan: Placement;
  /** Dónde termina cada calzada. */
  fit: Coming<StreetFit | null>;
}

/** Las casas de la ciudad, que se arman al acercarse. */
export function openHouses({ tools, shadow, heightmap, crew, plan, fit }: Parts): Buildings {
  const { manifest, manifestUrl, imagery, sky, uploads, budget } = tools;
  return new Buildings(
    manifestUrl,
    manifest,
    imagery,
    sky,
    shadow,
    buildingsConfig,
    game.streaming,
    game.collision.gridCell,
    heightmap,
    uploads,
    budget,
    crew,
    plan,
    (x, z, pad) => !!fit.now?.roadway(x, z, pad),
  );
}

/** Fachadas con foto: se bajan al acercarse a su zona. */
export function openFacades({ geo, uploads }: Pick<Tools, 'geo' | 'uploads'>, renderer: THREE.WebGPURenderer, buildings: Buildings, programs: Programs): PhotoFacades {
  const { relief } = buildingsConfig;
  return new PhotoFacades(geo, buildings.index, game.facades, renderer.getMaxAnisotropy(), uploads, relief.enabled ? relief.sink : 0, relief.enabled, (mesh) => programs.compile(mesh));
}

/** Los faroles de las fachadas: lo que las casas digan antes de que haya postes se guarda, y se entrega al llamar a lo que devuelve. */
export function holdLanterns(buildings: Buildings): (lamps: StreetLamps) => void {
  const told: Parameters<Buildings['onLanterns']>[] = [];
  buildings.onLanterns = (...lanterns) => told.push(lanterns);
  return (lamps) => {
    buildings.onLanterns = (chunk, list) => lamps.setLanterns(chunk, list);
    for (const lanterns of told) lamps.setLanterns(...lanterns);
  };
}
