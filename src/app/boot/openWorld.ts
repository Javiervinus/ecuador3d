import type { WebGPURenderer } from 'three/webgpu';
import type { WetStreets } from '../../world/wetStreets';
import { Now } from '../play/frame';
import { loadRows, placeRows, skyRows, streetRows, waterRows } from '../play/systems';
import { World } from '../play/world';
import type { City } from './city';
import type { Playing } from './openPlayer';
import type { Travel } from './openTrips';
import type { Stage } from './stage';

interface Parts {
  renderer: WebGPURenderer;
  stage: Stage;
  city: City;
  wetStreets: WetStreets;
  playing: Playing;
  travel: Travel;
}

/** El mundo que se pone al día en cada cuadro. */
export function openWorld(parts: Parts): World {
  const { renderer, stage, city, wetStreets, playing, travel } = parts;
  const { env, camera, daytime } = stage;
  const { player, driving, obstacles, settings } = playing;
  const { trips, rounds, course, marker } = travel;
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
    ...loadRows({ ...city, trips, rounds, velocity: player.velocity }),
  ]);
}
