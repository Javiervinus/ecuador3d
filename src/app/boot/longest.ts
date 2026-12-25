import buildingsConfig from '../../../config/buildings.json';
import game from '../../../config/game.json';
import type { SteadyWorker } from '../../core/steadyWorker';
import type { StaticBatch } from '../../render/three/instancing';
import type { Programs } from '../../render/programs';
import { blockSample, housesSample, skylineSample } from '../../world/buildings';
import type { Imagery } from '../../world/imagery';
import { Roads } from '../../world/roads';
import type { SkyOcclusion } from '../../world/skyOcclusion';
import type { StreetFit } from '../../world/streets/fit';
import { groundSample } from '../../world/terrain';
import type { Supply } from './supply';

export interface Longest {
  roads: Roads;
  /** La pieza vacía del horizonte: se suelta cuando ya está el de verdad. */
  horizon: StaticBatch | null;
}

interface Parts extends Supply {
  imagery: Imagery;
  sky: SkyOcclusion;
  crew: readonly SteadyWorker[];
  /** Dónde termina cada calzada: cuando ya escuchan todos los que se arman con las calles. */
  edges: Promise<StreetFit | null>;
}

/**
 * Los programas del suelo y de las casas son los más largos: se piden con una pieza vacía apenas está la vista general, y la
 * tarjeta los compila mientras llega el resto y se arma la ciudad. Con el respaldo (`programs` es `null`) van de a uno, después.
 */
export async function askLongest(programs: Programs | null, parts: Parts): Promise<Longest> {
  const { manifest, manifestUrl, uploads, flight, imagery, sky, crew, edges } = parts;
  const asked: Promise<unknown>[] = [];
  const horizon = programs && skylineSample(buildingsConfig, manifest, imagery, sky);
  if (programs && horizon) {
    asked.push(programs.ask(horizon), programs.ask(blockSample(buildingsConfig, manifest, imagery, sky)));
    // Los detalles de cerca de las casas llegan al final, y la entrada los esperaba.
    if (buildingsConfig.relief.enabled) asked.push(programs.ask(housesSample(buildingsConfig, manifest, imagery, sky)));
  }
  const roads = new Roads(manifestUrl, manifest, game.roads, game.streaming, uploads, crew, flight, edges);
  if (programs) asked.push(programs.ask(groundSample(game.terrain, manifest, imagery, roads, sky)));
  await Promise.all(asked);
  return { roads, horizon };
}
