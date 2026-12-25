import game from '../../../config/game.json';
import { giveWay } from '../../core/pace';
import type { Signal } from '../../core/signal';
import { CurbSide } from '../../world/curbSide';
import { Plants } from '../../world/grounds/plants/plants';
import type { OverheadWires } from '../../world/overheadWires';
import type { Palms } from '../../world/palms';
import { type DistrictSetup, districtFinder } from '../../world/relief/districts';
import type { StreetCharacter } from '../../world/streetCharacter';
import type { StreetClutter } from '../../world/streetClutter';
import type { StreetLamps } from '../../world/streetLamps';
import type { StreetFit } from '../../world/streets/fit';
import type { Trees } from '../../world/trees';
import type { WaterGlints } from '../../world/waterGlints';
import { putBridges } from './bridgeDecks';
import { plantPalms, plantTrees } from './greenery';
import type { Raised } from './raise';
import type { Stage } from './stage';
import { dressCorners, hangWires, scatterClutter, type Sidewalk } from './streetside';
import { Taken } from './taken';
import type { Tools } from './tools';
import { openGlints, outerGround } from './waterside';

interface Parts {
  city: Raised;
  tools: Tools;
  stage: Pick<Stage, 'scene' | 'env'>;
  districts: DistrictSetup;
  lamps: StreetLamps | null;
  fit: StreetFit | null;
  /** Las calles se arman desde que se da. */
  edges: Signal<StreetFit | null>;
}

/** Lo que va en las veredas y sale de ellas, y lo que lo espera. */
export interface Dressed {
  lamps: StreetLamps | null;
  trees: Trees;
  clutter: StreetClutter;
  wires: OverheadWires | null;
  character: StreetCharacter | null;
  palms: Palms | null;
  /** Plantas de las zonas con suelo propio (config/plants.json). */
  plants: Plants;
  glints: WaterGlints | null;
}

export async function dressCity({ city, tools, stage, districts, lamps, fit, edges }: Parts): Promise<Dressed> {
  const { heightmap, bridges, roads, buildings, monuments, avenueWalls, water, late } = city;
  const { manifest, geo, uploads } = tools;
  const { scene, env } = stage;
  const shadow = env.cityShadow;
  const put = <T extends { group: Parameters<typeof scene.add>[0] }>(it: T): T => {
    scene.add(it.group);
    return it;
  };
  const taken = new Taken(city);
  const trees = put(plantTrees({ supply: tools, shadow, taken, fit, avenueWalls, monuments, geo, heightmap }));
  const clutter = put(scatterClutter({ manifest, shadow, heightmap, buildings, monuments, trees, lamps, taken }));
  roads.onChange((i, j, layer) => clutter.set(i, j, layer?.spots ?? null));
  if (lamps) {
    put(lamps);
    city.lightHouses(lamps);
  }
  edges.give(fit);
  // Ya escuchan todos: desde aquí se cede el turno cada tanto. En Safari los workers no bajan nada si no, y en ninguno arrancan.
  await giveWay();
  const curb = new CurbSide(roads, buildings.index, taken.modeled, game.roads.crosswalk.length / 2 + 0.6, fit);
  const sidewalk: Sidewalk = { curb, buildings, district: districtFinder(districts), heightmap, late, shadow, uploads };
  const wires = lamps && put(hangWires(sidewalk, { lamps, roads, bridges, monuments, taken }));
  const character = wires && put(dressCorners(sidewalk, { manifest, wires, clutter, trees }));
  if (bridges) await putBridges(scene, bridges, lamps, heightmap);
  const palms = plantPalms(bridges, monuments, geo, heightmap);
  if (palms) put(palms);
  const plants = put(new Plants(heightmap, uploads));
  const glints = lamps && put(openGlints(lamps, heightmap, water, manifest.waterLevel, monuments));
  await giveWay();
  scene.add(outerGround(manifest.waterLevel));
  return { lamps, trees, clutter, wires, character, palms, plants, glints };
}
