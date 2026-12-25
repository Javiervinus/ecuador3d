import type { PerspectiveCamera, Vector3 } from 'three/webgpu';
import game from '../../../config/game.json';
import type { Course } from '../../core/course';
import { Rounds } from '../../core/rounds';
import type { City } from './city';
import type { Tools } from './tools';

interface Parts {
  tools: Tools;
  city: City;
  camera: PerspectiveCamera;
  player: Vector3;
  course: Course;
  /** A dónde se viaja, si se viaja. */
  heading(): { readonly x: number; readonly z: number } | null;
}

/** Qué hace falta cargar de cada cosa, según dónde está el jugador y hacia dónde va; en un viaje, alrededor del destino. */
export function openRounds({ tools, city, camera, player, course, heading }: Parts): Rounds {
  const { buildings, facades, terrain, trees, roads, heightmap } = city;
  const { sky, imagery } = tools;
  const at = () => heading() ?? player;
  /** A cuánto del suelo está `it`. A un viaje se llega abajo. */
  const above = ({ x, y, z }: Vector3): number => (heading() ? 0 : y - heightmap.sample(x, z));
  return new Rounds(
    [
      () => buildings.update(at().x, at().z, above(player), course),
      () => facades.update(at().x, at().z, course),
      () => terrain.update(at().x, at().z, course),
      () => trees.update(at().x, at().z, course),
      () => roads.update(at().x, at().z, above(player), course),
      () => sky.update(at().x, at().z, course),
      () => {
        const eye = heading() ?? camera.position;
        imagery.update(eye.x, eye.z, above(camera.position), course);
      },
    ],
    game.streaming.updateIntervalSeconds,
  );
}
