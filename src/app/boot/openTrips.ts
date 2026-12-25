import type * as THREE from 'three/webgpu';
import game from '../../../config/game.json';
import { Course } from '../../core/course';
import type { Rounds } from '../../core/rounds';
import { Curtain } from '../../ui/curtain';
import type { Hud } from '../../ui/hud';
import { DestinationMarker } from '../../world/marker';
import { bringAround, settleAround } from '../around';
import { Landing } from '../landing';
import { Trips } from '../trips';
import type { City } from './city';
import { nearWhole } from './nearSeen';
import type { Playing } from './openPlayer';
import { openRounds } from './openRounds';
import type { Solid } from './solid';
import type { Tools } from './tools';

interface Parts {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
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
  /** Lo que se revisa cada tanto: qué hace falta cargar. */
  rounds: Rounds;
  /** La marca que queda en el destino. */
  marker: DestinationMarker;
}

export function openTrips({ scene, camera, tools, city, solid, playing, hud, pinned }: Parts): Travel {
  const { player, follow, driving, controls } = playing;
  const marker = new DestinationMarker(game.destinationMarker);
  scene.add(marker.group);
  const course = new Course(game.streaming);
  const inStreet = { built: (x: number, z: number) => !!solid.world.buildingAt(x, z), street: solid.roadway };
  const rounds = openRounds({ tools, city, camera, player: player.position, course, heading: () => trips.heading });
  const trips = new Trips({
    curtain: new Curtain((on) => controls.input.hold(on)),
    leave: () => {
      course.stop();
      rounds.all();
      // Detrás del telón las casas de aquí no tienen que hundirse de a poco: se sueltan ya.
      city.buildings.pump(Infinity);
    },
    bring: bringAround({ ...city, places: city.nearFirst }, game.streaming),
    settle: settleAround({ ...city, ...tools }, course),
    whole: nearWhole({ city, tools, camera }),
    patience: game.streaming.arrivalSeconds,
    longest: game.streaming.longestTripSeconds,
    budget: tools.budget,
    landing: new Landing(player, follow, driving, inStreet, game.arrival),
    hud,
    carNoticeMs: game.arrival.carNoticeMs,
    pin: (x, z) => {
      marker.show(x, solid.ground.topAt(x, z), z);
      pinned(x, z);
    },
  });
  return { course, trips, rounds, marker };
}
