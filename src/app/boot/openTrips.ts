import type * as THREE from 'three/webgpu';
import game from '../../../config/game.json';
import { Course } from '../../core/course';
import type { Hud } from '../../ui/hud';
import { DestinationMarker } from '../../world/marker';
import { bringAround, settleAround } from '../around';
import { Landing } from '../landing';
import { Trips } from '../trips';
import type { City } from './city';
import type { Playing } from './openPlayer';
import type { Solid } from './solid';
import type { Tools } from './tools';

interface Parts {
  scene: THREE.Scene;
  tools: Tools;
  city: City;
  solid: Solid;
  playing: Playing;
  hud: Hud;
  /** Se buscó este punto y se llegó: queda marcado también en los mapas. */
  pinned(x: number, z: number): void;
}

/** Hacia dónde va quien juega, y cómo llega a otra parte. */
export interface Travel {
  course: Course;
  trips: Trips;
  /** La marca que queda en el destino. */
  marker: DestinationMarker;
}

export function openTrips({ scene, tools, city, solid, playing, hud, pinned }: Parts): Travel {
  const { player, follow, driving } = playing;
  const marker = new DestinationMarker(game.destinationMarker);
  scene.add(marker.group);
  const course = new Course(game.streaming);
  const inStreet = { built: (x: number, z: number) => !!solid.world.buildingAt(x, z), street: solid.roadway };
  const trips = new Trips({
    bring: bringAround({ ...city, places: city.nearFirst }, game.streaming),
    settle: settleAround({ ...city, ...tools }, course),
    budget: tools.budget,
    landing: new Landing(player, follow, driving, hud, inStreet, game.arrival),
    hud,
    pin: (x, z) => {
      marker.show(x, solid.ground.topAt(x, z), z);
      pinned(x, z);
    },
  });
  return { course, trips, marker };
}
