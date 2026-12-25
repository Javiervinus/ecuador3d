import type { Texture, WebGPURenderer } from 'three/webgpu';
import game from '../../../config/game.json';
import type { Coming } from '../../core/coming';
import type { SteadyWorker } from '../../core/steadyWorker';
import type { Bridges } from '../../world/bridges';
import type { Buildings } from '../../world/buildings';
import type { Grounds } from '../../world/grounds/grounds';
import type { Structures } from '../../world/grounds/structures/scene';
import type { Monuments } from '../../world/monuments';
import type { PhotoFacades } from '../../world/photoFacades';
import type { DistrictSetup } from '../../world/relief/districts';
import type { Roads } from '../../world/roads';
import type { StreetLamps } from '../../world/streetLamps';
import type { StreetFit } from '../../world/streets/fit';
import { Terrain } from '../../world/terrain';
import type { Water } from '../../world/water';
import type { Late } from '../play/late';
import { housePlan, roadPlan, wholeMap } from './cityPlan';
import { holdLanterns, openFacades, openHouses } from './houses';
import { type Places, standPlaces } from './places';
import type { Land } from './relief';
import type { Stage } from './stage';
import type { Tools } from './tools';
import { inWater } from './waterside';

/** Lo que se espera antes de poner nada. */
interface Arrived {
  land: Land;
  /** La vista general de la ciudad, desde arriba. */
  overview: Texture;
  water: Water;
  bridges: Bridges | null;
  structures: Structures;
  roads: Roads;
  districts: DistrictSetup;
  /** Los lugares, si alcanzaron a armarse. */
  placed: Monuments | null;
}

interface Parts {
  arrived: Arrived;
  tools: Tools;
  stage: Stage;
  renderer: WebGPURenderer;
  /** Zonas con su propio suelo. */
  grounds: Grounds;
  crew: readonly SteadyWorker[];
  /** Dónde termina cada calzada. */
  fit: Coming<StreetFit | null>;
  /** Arma los lugares, si todavía no están. */
  build(land: Land): Monuments;
}

/** La ciudad que se puede poner sin esperar a que bajen las calles. */
export interface Raised extends Land, Places, Pick<Arrived, 'bridges' | 'structures' | 'water' | 'roads'> {
  grounds: Grounds;
  buildings: Buildings;
  facades: PhotoFacades;
  terrain: Terrain;
  late: Late;
  /** Pone en los postes los faroles de las fachadas. */
  lightHouses(lamps: StreetLamps): void;
}

/**
 * Lo de alrededor de `start` se pide antes de armar nada: los workers trabajan mientras aquí se hace el resto. No se pone nada
 * antes del próximo turno, así que quien escucha a los edificios tiene hasta ahí para apuntarse. Las calles se bajan ya, y se
 * arman cuando ya escuchan todos los que se arman con ellas.
 */
export function raiseCity(start: { x: number; z: number }, { arrived, tools, stage, renderer, grounds, crew, fit, build }: Parts): Raised {
  const { land, overview, water, bridges, structures, roads, districts, placed } = arrived;
  const { heightmap, tunnels } = land;
  const { manifest, geo, budget, uploads, imagery, sky } = tools;
  const { scene, env, programs } = stage;
  const { streaming } = game;
  roads.setDistricts(districts, roadPlan(geo, grounds, bridges));
  void roads.ensure(start.x, start.z, streaming.prepareRoads);
  const buildings = openHouses({ tools, shadow: env.cityShadow, heightmap, crew, plan: housePlan(geo, grounds, districts), fit });
  void buildings.ensure(start.x, start.z, streaming.prepareRadius);
  const terrain = new Terrain(manifest, heightmap, imagery, roads, sky, game.terrain, streaming, uploads);
  terrain.buildFar(overview);
  water.setPhoto(overview, wholeMap(manifest));
  scene.add(terrain.group, water.group);
  const places = standPlaces({ scene, budget, land, water, structures, monuments: () => placed ?? build(land) });
  water.setBed(heightmap, inWater(manifest, geo, bridges));
  heightmap.rise = (x, z) => (grounds.covers(x, z) ? 0 : roads.riseAt(x, z));
  const late: Late = { streetsTried: !manifest.traffic, traffic: null, pedestrians: null, parkedCars: null, aerialways: null, guide: null };
  roads.onChange((i, j) => {
    const { size, xmin, zmin } = manifest.chunks;
    buildings.relief.settle(xmin + i * size, zmin + j * size, size);
    late.parkedCars?.settle(i, j);
  });
  scene.add(buildings.group);
  buildings.index.onAdd = (records) => water.addBuildings(records);
  // Los macizos de los lugares (el Palacio Municipal) se trepan y se caminan como edificios: los que ya están, y los que lleguen.
  const { monuments } = places;
  buildings.index.keep(monuments.records);
  monuments.onBlocks = (records) => buildings.index.keep(records);
  const facades = openFacades(tools, renderer, buildings, programs);
  scene.add(facades.group);
  buildings.relief.prepare = (mesh) => programs.compile(mesh);
  const lightHouses = holdLanterns(buildings);
  return { heightmap, tunnels, grounds, bridges, structures, water, roads, buildings, facades, terrain, late, lightHouses, ...places };
}
