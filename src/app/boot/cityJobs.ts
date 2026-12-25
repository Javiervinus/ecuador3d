import type { Texture } from 'three/webgpu';
import game from '../../../config/game.json';
import waterConfig from '../../../config/water.json';
import { again } from '../../core/retry';
import { Signal } from '../../core/signal';
import type { SteadyWorker } from '../../core/steadyWorker';
import type { Avatar } from '../../player/avatar';
import type { Bridges } from '../../world/bridges';
import type { Grounds } from '../../world/grounds/grounds';
import { loadGrounds } from '../../world/grounds/scene';
import { districts as districtsConfig, fronts } from '../../world/districtFiles';
import { type DistrictSetup, loadDistricts } from '../../world/relief/districts';
import type { StreetLamps } from '../../world/streetLamps';
import type { StreetFit } from '../../world/streets/fit';
import { Water } from '../../world/water';
import { openCrews } from './crews';
import type { FirstAsks } from './firstAsks';
import { LandJobs } from './landJobs';
import type { LoadingBar } from './loadingBar';
import { askLongest, type Longest } from './longest';
import { MaterialTurns } from './materialTurns';
import type { Drawing } from './openRenderer';
import type { Land } from './relief';

/** Lo único que se carga completo al inicio, cada cosa en camino. */
export interface CityJobs {
  /** Zonas con su propio suelo, más fino que el relieve (config/grounds/): ahí no va nada de los datos. */
  grounds: Grounds;
  crew: readonly SteadyWorker[];
  onLand: LandJobs;
  districts: Promise<DistrictSetup>;
  /** Dónde termina cada calzada, para las calles: cuando ya escuchan todos los que se arman con ellas. */
  edges: Signal<StreetFit | null>;
  longest: Promise<Longest>;
  materials: MaterialTurns;
  /** Con lo primero que llega se arma casi toda la ciudad. */
  base: Promise<[land: Land, overview: Texture, water: Water, avatar: Avatar, bridges: Bridges | null]>;
  /** Las calles son lo que más pesa y lo último: hasta tenerlas falta lo de las veredas, los cables y los postes. */
  streets: Promise<[lamps: StreetLamps | null, fit: StreetFit | null]>;
}

/** Relieve, vista general, agua y el personaje elegido (los demás se bajan la primera vez que se eligen). */
export function askCity(first: FirstAsks, { card, stage, tools }: Drawing, bar: LoadingBar): CityJobs {
  const { manifest, manifestUrl, roster, character, relief, fit } = first;
  const { geo, uploads, imagery } = tools;
  const { weights } = game.loading;
  const crews = openCrews(manifest, manifestUrl);
  const grounds = loadGrounds();
  const onLand = new LandJobs({ manifest, manifestUrl, geo, grounds, relief, fit });
  const overview = again(() => imagery.loadOverview(manifestUrl));
  const districts = loadDistricts(districtsConfig, fronts, manifestUrl, manifest);
  const edges = new Signal<StreetFit | null>();
  const longest = overview.then(() => askLongest(card.oneByOne ? null : stage.programs, { ...tools, crew: crews.roads, edges: edges.given }));
  // El dibujo del suelo se pide con lo primero: después, mientras se arma la ciudad y se compilan los shaders, lo que
  // avisa un worker espera varios segundos su turno, y se entraba con el asfalto liso.
  const materials = new MaterialTurns(card.renderer, uploads);
  const base = Promise.all([
    bar.step(weights.heightmap, onLand.land),
    bar.step(weights.overview, overview),
    bar.step(weights.water, Water.load(manifestUrl, manifest, waterConfig, grounds.river)),
    bar.step(weights.avatar, again(() => roster.avatar(character))),
    bar.step(weights.bridges, onLand.bridges),
  ]);
  const streets = Promise.all([bar.step(weights.lamps, onLand.lamps()), fit.job]);
  // Si fallan, lo dice quien los espera.
  for (const job of [longest, streets]) job.catch(() => {});
  return { grounds, crew: crews.buildings, onLand, districts, edges, longest, materials, base, streets };
}
