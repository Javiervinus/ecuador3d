import type * as THREE from 'three/webgpu';
import game from '../../../config/game.json';
import waterConfig from '../../../config/water.json';
import overheadWiresConfig from '../../../config/overhead-wires.json';
import type { FrameBudget } from '../../core/frameBudget';
import { NearFirst } from '../../core/nearFirst';
import { batchStill } from '../../render/stillBatch';
import { AvenuePoles } from '../../world/avenuePoles';
import { AvenueWalls } from '../../world/avenueWalls';
import { GroundScene } from '../../world/grounds/scene';
import type { Structures } from '../../world/grounds/structures/scene';
import { dropSpares } from '../../world/monumentParts';
import type { Monuments } from '../../world/monuments';
import type { Water } from '../../world/water';
import type { Land } from './relief';

/** Lo que se hizo a mano: cada cosa se arma al acercarse. */
export interface Places {
  /** Los suelos propios, más finos que el relieve. */
  groundScene: GroundScene;
  monuments: Monuments;
  avenueWalls: AvenueWalls;
  avenuePoles: AvenuePoles;
  /** Quien arma lo que falta, empezando por lo de cerca. */
  nearFirst: NearFirst;
}

interface Parts {
  scene: THREE.Scene;
  budget: FrameBudget;
  land: Land;
  water: Water;
  structures: Structures;
  /** Los arma, si todavía no están. */
  monuments(): Monuments;
}

export function standPlaces({ scene, budget, land, water, structures, ...build }: Parts): Places {
  const { heightmap, tunnels } = land;
  const { terrainRadius, terrainHysteresis, placesHysteresis, placesKept } = game.streaming;
  const ground = (x: number, z: number): number => heightmap.sample(x, z);
  const groundScene = new GroundScene(heightmap, waterConfig, water.maps, terrainRadius + terrainHysteresis);
  const monuments = build.monuments();
  monuments.work = budget.line('standing', 1, 2);
  scene.add(groundScene.group, tunnels.group, monuments.group);
  for (const monument of monuments.group.children) batchStill(monument);
  const avenueWalls = new AvenueWalls(game.avenueWalls, monuments.material, ground);
  const avenuePoles = new AvenuePoles(game.avenuePoles, overheadWiresConfig, monuments.material, ground);
  scene.add(avenueWalls.group, avenuePoles.group);
  const unseen = [groundScene, structures, monuments, avenueWalls, avenuePoles].flatMap((it) => it.unseen);
  const nearFirst = new NearFirst(unseen, budget, placesHysteresis, placesKept);
  dropSpares();
  return { groundScene, monuments, avenueWalls, avenuePoles, nearFirst };
}
