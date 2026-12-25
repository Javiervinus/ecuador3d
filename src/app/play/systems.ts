import type { Vector3, WebGPURenderer } from 'three/webgpu';
import type { NearFirst } from '../../core/nearFirst';
import type { Rounds } from '../../core/rounds';
import type { Environment } from '../../render/environment';
import type { Driving } from '../../vehicles/driving';
import type { Buildings } from '../../world/buildings';
import type { Plants } from '../../world/grounds/plants/plants';
import type { GroundScene } from '../../world/grounds/scene';
import type { Structures } from '../../world/grounds/structures/scene';
import type { DestinationMarker } from '../../world/marker';
import type { Monuments } from '../../world/monuments';
import type { OverheadWires } from '../../world/overheadWires';
import type { Palms } from '../../world/palms';
import type { StreetCharacter } from '../../world/streetCharacter';
import type { StreetClutter } from '../../world/streetClutter';
import type { StreetLamps } from '../../world/streetLamps';
import type { Terrain } from '../../world/terrain';
import type { Trees } from '../../world/trees';
import type { Tunnels } from '../../world/tunnels/tunnels';
import type { Water } from '../../world/water';
import type { WaterGlints } from '../../world/waterGlints';
import type { WetStreets } from '../../world/wetStreets';
import type { Late } from './late';
import type { Row } from './world';

/*
 * Una fila por sistema del mundo, por grupos, con lo que hace en cada cuadro. Para sumar un sistema se agrega su fila.
 * Van en el orden en que se ponen al día: donde el orden importa, la fila lo dice. `null`: este mapa no lo trae.
 */

interface SkyParts {
  env: Environment;
  tunnels: Tunnels;
  lamps: StreetLamps | null;
  wetStreets: WetStreets;
  wires: OverheadWires | null;
}

/** El cielo y lo que alumbra. Va primero: de aquí sale si los faroles y los LED están prendidos. */
export const skyRows = ({ env, tunnels, lamps, wetStreets, wires }: SkyParts): Row[] => [
  {
    name: 'sky',
    paused: true,
    update: ({ dt, camera, cameraHeight }) => {
      const { x, y, z } = camera.position;
      env.indoors = tunnels.shade(x, z, y);
      env.update(dt, camera, cameraHeight);
    },
  },
  { name: 'lamps', paused: true, update: ({ player }) => lamps?.update(player.x, player.z) },
  { name: 'wet streets', paused: true, update: ({ dt, camera }) => wetStreets.update(dt, camera) },
  { name: 'wires', paused: true, update: ({ player, playerHeight }) => wires?.update(player.x, player.z, playerHeight) },
];

interface PlaceParts {
  trips: { readonly heading: object | null };
  nearFirst: NearFirst;
  monuments: Monuments;
  palms: Palms | null;
  structures: Structures;
  plants: Plants;
  glints: WaterGlints | null;
  renderer: WebGPURenderer;
}

/** Los lugares hechos a mano y lo que crece en ellos. */
export const placeRows = ({ trips, nearFirst, monuments, palms, structures, plants, glints, renderer }: PlaceParts): Row[] => [
  // Arma o quita lo de cerca antes de decidir qué se ve.
  {
    name: 'near first',
    update: ({ camera, course }) => {
      if (!trips.heading) nearFirst.pump(camera.position.x, camera.position.z, course);
    },
  },
  { name: 'monuments', paused: true, update: ({ dt, hours, camera }) => monuments.update(dt, hours, camera) },
  { name: 'palms', update: ({ dt, camera }) => palms?.update(dt, camera) },
  { name: 'structures', update: ({ camera }) => structures.update(camera) },
  { name: 'plants', update: ({ dt, camera }) => plants.update(dt, camera) },
  // Refleja los LED de la rueda, que ya giró con los monumentos.
  {
    name: 'glints',
    paused: true,
    update: ({ time, camera }) => {
      if (!glints) return;
      const { head, tint, power } = glints.movingBuffers;
      glints.commitMoving(monuments.reflectedLights(head, tint, power));
      glints.update(time, camera, renderer);
    },
  },
];

interface StreetParts {
  late: Late;
  driving: Driving;
  clutter: StreetClutter;
  character: StreetCharacter | null;
  trees: Trees;
}

/** La vida de la calle. */
export const streetRows = ({ late, driving, clutter, character, trees }: StreetParts): Row[] => [
  // La gente se detiene ante quien juega y su carro. Los carros, además, ante quien cruza: van después.
  {
    name: 'pedestrians',
    update: ({ dt, player, hours, camera, blockers, inTheWay }) => {
      const { pedestrians, traffic } = late;
      pedestrians?.update(dt, player.x, player.z, hours, camera, traffic, inTheWay);
      pedestrians?.obstacles(blockers);
    },
  },
  { name: 'traffic', update: ({ dt, player, camera, blockers, hours }) => late.traffic?.update(dt, player.x, player.z, camera, blockers, hours) },
  { name: 'parked cars', update: ({ camera }) => late.parkedCars?.update(camera, driving.car?.shape) },
  { name: 'aerialways', paused: true, update: ({ dt, hours, camera }) => late.aerialways?.update(dt, hours, camera) },
  { name: 'guide', update: ({ dt, player, camera }) => late.guide?.update(dt, player, camera) },
  {
    name: 'clutter',
    update: ({ dt, camera, cameraHeight }) => {
      if (driving.active && driving.car) clutter.knock(driving.car.shape);
      clutter.update(camera, cameraHeight, dt);
    },
  },
  { name: 'street character', update: ({ camera, cameraHeight }) => character?.update(camera, cameraHeight) },
  { name: 'trees', update: ({ camera }) => trees.draw(camera) },
];

interface WaterParts {
  water: Water;
  groundScene: GroundScene;
  marker: DestinationMarker;
}

/** Lo que se mueve con el tiempo del mundo. */
export const waterRows = ({ water, groundScene, marker }: WaterParts): Row[] => [
  { name: 'water', update: ({ time, camera }) => water.update(time, camera) },
  {
    name: 'ponds',
    update: ({ time }) => {
      groundScene.water.time.value = time;
    },
  },
  { name: 'marker', update: ({ time }) => marker.update(time) },
];

interface LoadParts {
  trips: { readonly heading: object | null };
  /** Lo que se revisa por turnos: qué hace falta cargar de cada cosa. */
  rounds: Rounds;
  terrain: Terrain;
  buildings: Buildings;
  /** Velocidad de quien juega (m/s). */
  velocity: Vector3;
}

/** Lo que se carga alrededor y por delante. Al final: con todo lo demás ya en su lugar. */
export const loadRows = ({ trips, rounds, terrain, buildings, velocity }: LoadParts): Row[] => [
  {
    name: 'rounds',
    update: ({ dt, camera, cameraHeight, course }) => {
      if (!trips.heading) course.advance(dt, velocity.x, velocity.z);
      rounds.tick(dt);
      // Las veredas van por donde está la cámara: las de allá, al llegar.
      if (trips.heading) return;
      terrain.updateCurbs(camera.position.x, camera.position.z, cameraHeight, course);
    },
  },
  { name: 'terrain', update: ({ dt }) => terrain.fade(dt) },
  { name: 'buildings', update: ({ dt }) => buildings.pump(dt) },
];
