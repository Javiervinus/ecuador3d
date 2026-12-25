import aerialwaysConfig from '../../../config/aerialways.json';
import game from '../../../config/game.json';
import renderConfig from '../../../config/render.json';
import { stage as reached } from '../../core/bootGuard';
import { once } from '../../core/once';
import type { Avatar } from '../../player/avatar';
import type { StaticBatch } from '../../render/three/instancing';
import { Aerialways } from '../../world/aerialways';
import type { Crossing } from '../../world/footbridge';
import type { StreetFit } from '../../world/streets/fit';
import type { City } from './city';
import { askCity } from './cityJobs';
import { dressCity } from './dress';
import { workEarly } from './early';
import type { FirstAsks } from './firstAsks';
import type { LoadingBar } from './loadingBar';
import type { MaterialTurns } from './materialTurns';
import type { Drawing } from './openRenderer';
import { raiseCity } from './raise';

interface Parts {
  first: FirstAsks;
  drawing: Drawing;
  bar: LoadingBar;
  /** Dónde se empieza. */
  start: { x: number; z: number };
  /** ¿Ya se juega? */
  over(): boolean;
}

/** La ciudad puesta, y lo que queda en camino. */
export interface Loaded {
  city: City;
  /** El cuerpo de quien juega. */
  avatar: Avatar;
  fit: StreetFit | null;
  /** Por dónde se cruza a pie lo que dibujan los lugares en vez de los datos. */
  footbridges: readonly Crossing[];
  /** La pieza vacía del horizonte: se suelta cuando ya está el de verdad. */
  horizon: StaticBatch | null;
  materials: MaterialTurns;
  /** Aerovía: torres, cables y cabinas que recorren la línea real a su velocidad. */
  cableway(): Promise<Aerialways | null>;
  /** Lo hecho a mano de alrededor, si se pidió mientras llegaban las calles. */
  around: Promise<void> | null;
}

/** Arma la ciudad a medida que baja: primero lo que no necesita las calles, y con ellas lo de las veredas. */
export async function loadCity({ first, drawing, bar, start, over }: Parts): Promise<Loaded> {
  const { manifest, fit: ends } = first;
  const { card, stage, tools } = drawing;
  const { renderer, oneByOne } = card;
  const { scene, env } = stage;
  const { grounds, crew, onLand, edges, materials, ...jobs } = askCity(first, drawing, bar);
  const [land, overview, water, avatar, bridges] = await jobs.base;
  const structures = await onLand.structures;
  structures.castWith(env.cityShadow);
  scene.add(structures.group);
  if (bridges) bridges.others = structures;
  reached('city');
  const { roads, horizon } = await jobs.longest;
  const placed = await onLand.early;
  const districts = await jobs.districts;
  const arrived = { land, overview, water, bridges, structures, roads, districts, placed };
  const raised = raiseCity(start, { arrived, tools, stage, renderer, grounds, crew, fit: ends, build: (at) => onLand.build(at) });
  raised.buildings.relief.details = !oneByOne;
  const cableway = once(() => Aerialways.load(manifest, aerialwaysConfig, renderConfig.fog));
  const around = game.prewarm.gate.early && !ends.here ? workEarly(start, { city: raised, stage, renderer, oneByOne, cableway, over }) : null;
  const [lamps, fit] = await jobs.streets;
  const dressed = await dressCity({ city: raised, tools, stage, districts, lamps, fit, edges });
  return { city: { ...raised, ...dressed }, avatar, fit, footbridges: onLand.footbridges, horizon, materials, cableway, around };
}
