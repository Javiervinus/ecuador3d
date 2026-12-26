import type { WebGPURenderer } from 'three/webgpu';
import game from '../../../config/game.json';
import { debutsAreSlow } from '../../render/three/firstDraws';
import { shapeVehicles } from '../../vehicles/fleet';
import type { Raised } from './raise';
import { rehearse } from './rehearsal';
import type { Stage } from './stage';

interface Parts {
  city: Raised;
  stage: Stage;
  renderer: WebGPURenderer;
  /** Con el respaldo los programas van de a uno, después. */
  oneByOne: boolean;
  /** Arma la Aerovía, que no necesita las calles. */
  cableway(): Promise<unknown>;
  /** ¿Ya se juega? */
  over(): boolean;
}

const warn = (err: unknown): void => console.warn('[entrada]', err);

/**
 * Mientras llegan las calles se hace todo lo que no las necesita, y se piden los programas de lo que ya está puesto: detrás de la
 * pantalla hacen falta todos. Termina cuando está lo hecho a mano de alrededor de `start`.
 */
export function workEarly(start: { x: number; z: number }, { city, stage, renderer, oneByOne, cableway, over }: Parts): Promise<void> {
  const { heightmap, monuments, groundScene, structures, avenueWalls, avenuePoles, nearFirst } = city;
  const { camera, env, picture, programs } = stage;
  const around = nearFirst.around(start.x, start.z);
  if (!oneByOne) {
    for (const it of [monuments, groundScene, structures, avenueWalls, avenuePoles]) void programs.compile(it.group);
    if (game.prewarm.gate.rehearse && debutsAreSlow()) {
      const height = game.camera.minDistance;
      camera.position.set(start.x, heightmap.sample(start.x, start.z) + height, start.z);
      void rehearse({ renderer, camera, env, picture, height }, over).catch(warn);
    }
  }
  // Las carrocerías las arma un worker: la Aerovía no las espera.
  void around.then(shapeVehicles).catch(warn);
  void around.then(cableway).catch(warn);
  return around;
}
