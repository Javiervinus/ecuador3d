import type * as THREE from 'three/webgpu';
import renderConfig from '../../../config/render.json';
import monumentsConfig from '../../../config/monuments.json';
import { giveWay } from '../../core/pace';
import { markStill } from '../../render/three/observer';
import { sendOnce } from '../../render/three/sendOnce';
import { batchStill } from '../../render/stillBatch';
import type { Bridges } from '../../world/bridges';
import { lightDecks } from '../../world/deckLight';
import type { Heightmap } from '../../world/heightmap';
import { hangBoards } from '../../world/overheadBoards';
import type { StreetLamps } from '../../world/streetLamps';

/** Pone los puentes, con la luz que les dan sus postes de noche y los letreros que cuelgan de ellos. */
export async function putBridges(scene: THREE.Scene, bridges: Bridges, lamps: StreetLamps | null, heightmap: Heightmap): Promise<void> {
  scene.add(bridges.group);
  if (lamps) {
    // El aviso del worker puede estar esperando su turno. Si todavía no termina, la cuenta se hace aquí.
    await giveWay();
    bridges.bakeNight(lamps.takeDecks() ?? lightDecks(bridges.nightJob(lamps.data, renderConfig.lighting.streetLights)));
  }
  markStill(bridges.group);
  batchStill(bridges.group);
  const boards = hangBoards(bridges, monumentsConfig.signs, heightmap);
  if (boards) {
    sendOnce(boards.geometry);
    markStill(boards);
    scene.add(boards);
  }
  await giveWay();
}
