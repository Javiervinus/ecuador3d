import type { Vector3, WebGPURenderer } from 'three/webgpu';
import game from '../../../config/game.json';
import { Rounds } from '../../core/rounds';
import type { WetStreets } from '../../world/wetStreets';
import type { City } from '../boot/city';
import type { Playing } from '../boot/openPlayer';
import type { Travel } from '../boot/openTrips';
import type { Stage } from '../boot/stage';
import type { Tools } from '../boot/tools';
import { Now } from './frame';
import { loadRows, placeRows, skyRows, streetRows, waterRows } from './systems';
import { World } from './world';

interface Parts {
  renderer: WebGPURenderer;
  stage: Stage;
  tools: Tools;
  city: City;
  wetStreets: WetStreets;
  playing: Playing;
  travel: Travel;
}

/** Qué hace falta cargar de cada cosa, según dónde está el jugador y hacia dónde va. */
function openRounds({ stage, tools, city, playing, travel }: Parts): Rounds {
  const { buildings, facades, terrain, trees, roads, heightmap } = city;
  const { sky, imagery } = tools;
  const { course } = travel;
  const at = playing.player.position;
  const eye = stage.camera.position;
  const above = ({ x, y, z }: Vector3): number => y - heightmap.sample(x, z);
  return new Rounds(
    [
      () => buildings.update(at.x, at.z, above(at), course),
      () => facades.update(at.x, at.z, course),
      () => terrain.update(at.x, at.z, course),
      () => trees.update(at.x, at.z, course),
      () => roads.update(at.x, at.z, above(at), course),
      () => sky.update(at.x, at.z, course),
      () => imagery.update(eye.x, eye.z, above(eye), course),
    ],
    game.streaming.updateIntervalSeconds,
  );
}

/** El mundo que se pone al día en cada cuadro. */
export function openWorld(parts: Parts): World {
  const { renderer, stage, city, wetStreets, playing, travel } = parts;
  const { env, camera, daytime } = stage;
  const { player, driving, obstacles, settings } = playing;
  const { trips, course, marker } = travel;
  const now = new Now({
    camera,
    player: player.position,
    course,
    floor: (x, z) => city.heightmap.sample(x, z),
    hours: () => daytime.hours,
    blockers: (dt) => obstacles.now(dt),
    peopleStop: () => settings.on('people'),
  });
  return new World(now, [
    ...skyRows({ ...city, env, wetStreets }),
    ...placeRows({ ...city, trips, renderer }),
    ...streetRows({ ...city, driving }),
    ...waterRows({ ...city, marker }),
    ...loadRows({ ...city, trips, rounds: openRounds(parts), velocity: player.velocity }),
  ]);
}
