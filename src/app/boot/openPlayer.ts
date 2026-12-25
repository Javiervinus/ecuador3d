import type * as THREE from 'three/webgpu';
import carConfig from '../../../config/car.json';
import game from '../../../config/game.json';
import trafficConfig from '../../../config/traffic.json';
import { Controls } from '../../core/controls';
import { Input } from '../../core/input';
import { Settings } from '../../core/settings';
import type { Avatar } from '../../player/avatar';
import { FollowCamera } from '../../player/camera';
import type { Character } from '../../player/characters';
import { PlayerController, type WorldQuery } from '../../player/controller';
import { element } from '../../ui/element';
import type { Hud } from '../../ui/hud';
import { TouchControls } from '../../ui/touch';
import { Driving } from '../../vehicles/driving';
import { Surroundings } from '../../vehicles/solids';
import { Boarding } from '../boarding';
import { Collisions } from '../collisions';
import { Figure } from '../figure';
import { KeyHints } from '../keyHints';
import { TrafficObstacles } from '../trafficObstacles';
import type { City } from './city';
import type { Solid } from './solid';

interface Parts {
  container: HTMLElement;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  hud: Hud;
  city: City;
  solid: Solid;
  /** Con quién se empieza. */
  character: Character;
  avatar: Avatar;
}

/** Quien juega: cómo se maneja, su cuerpo, su carro y la cámara que lo sigue. */
export interface Playing {
  controls: Controls;
  touch: TouchControls;
  settings: Settings;
  player: PlayerController;
  driving: Driving;
  collisions: Collisions;
  /** Ante qué frenan los carros y se detiene la gente. */
  obstacles: TrafficObstacles;
  figure: Figure;
  hints: KeyHints;
  follow: FollowCamera;
  boarding: Boarding;
}

/** `canSwitch`: hay más de un personaje. */
export function openPlayer({ container, scene, camera, hud, city, solid, character, avatar }: Parts, canSwitch: boolean): Playing {
  const { late, tunnels } = city;
  const { crash } = carConfig.car;
  const settings = new Settings(game.settings);
  const collisions = new Collisions(game.player);
  const walked: WorldQuery = { ...solid.world, wallTop: (x, z, y) => solid.world.wallTop(x, z, y, collisions.onFoot.now) };
  const player = new PlayerController(walked, game.player, game.glider, character);
  const controls = new Controls(new Input(container), game.controls);
  const touch = new TouchControls(game.touch, controls, container, element('touch'));
  const around = new Surroundings(
    crash.solids,
    () => [city.trees, city.lamps, city.avenuePoles, city.wires?.line ?? null, city.character, city.palms, late.parkedCars, late.traffic?.posts ?? null],
    () => [late.traffic],
  );
  const driving = new Driving(carConfig.car, walked, scene, {
    // Los estacionados van con su forma exacta: no se preguntan otra vez punto por punto.
    world: { ...solid.world, wallTop: solid.built },
    around,
    passage: collisions.byCar,
    street: (x, z, reach) => {
      const { traffic } = late;
      return traffic ? traffic.lanesNear(x, z, reach).filter((p) => !traffic.busy(p.x, p.z, crash.rescue.apart)) : [];
    },
    rescued: () => {
      follow.snap();
      hud.toast('De vuelta a la calle');
    },
    dark: (x, z, y) => tunnels.shade(x, z, y),
  });
  const obstacles = new TrafficObstacles(player, driving, settings, trafficConfig.obstacles);
  const more = [city.monuments, city.structures.walk, city.plants];
  collisions.follow({ settings, player, driving, around, more, notice: () => late.pedestrians?.notice(obstacles.now(0)) });
  const figure = new Figure(avatar, scene, player, driving, game.glider);
  const hints = new KeyHints(hud, controls, touch, player, driving, canSwitch);
  const follow = new FollowCamera(camera, game.camera, solid.ground.topAt, solid.ground.screenAt, (at, target) => tunnels.keepClear(at, target));
  const boarding = new Boarding({ controls, player, driving, figure, follow, hud });
  return { controls, touch, settings, player, driving, collisions, obstacles, figure, hints, follow, boarding };
}
