import game from '../../../config/game.json';
import { lendAhead } from '../../core/ahead';
import { insist } from '../../core/retry';
import type { SteadyWorker } from '../../core/steadyWorker';
import type { WorldManifest } from '../../core/types';
import { buildingCrew } from '../../world/buildings';
import { roadCrew } from '../../world/roads';

/** Los que arman la ciudad fuera de la página. */
export interface Crews {
  roads: readonly SteadyWorker[];
  buildings: readonly SteadyWorker[];
}

/** Se abren ya: cuando haya qué pedirles, están listos. */
export function openCrews({ roads, walks, bridges, lamps }: WorldManifest, manifestUrl: string): Crews {
  const crews = { roads: roads ? roadCrew(game.streaming.roadWorkers) : [], buildings: buildingCrew(game.streaming.workers) };
  const lent = [walks, bridges, lamps].flatMap((it) => (it?.url ? [new URL(it.url, manifestUrl).href] : []));
  lendAhead(lent, crews.buildings, async (url) => (await insist(url)).blob());
  return crews;
}
