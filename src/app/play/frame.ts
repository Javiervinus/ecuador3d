import type { PerspectiveCamera, Vector3 } from 'three/webgpu';
import type { Course } from '../../core/course';
import type { TrafficObstacle } from '../../world/traffic';

/** Lo que el mundo necesita saber de un cuadro. */
export interface Frame {
  /** Cuánto avanza (s). */
  readonly dt: number;
  /** Cuánto lleva andando el mundo (s): en pausa no corre. */
  readonly time: number;
  /** Hora del juego (0…24). */
  readonly hours: number;
  readonly camera: PerspectiveCamera;
  /** Dónde está quien juega (el carro, si maneja). */
  readonly player: Vector3;
  /** A cuánto del suelo está cada uno (m). */
  readonly cameraHeight: number;
  readonly playerHeight: number;
  /** Hacia dónde va, para cargar por delante. */
  readonly course: Course;
  /** Ante qué frenan los carros: quien juega, su carro y la gente que cruza, que se suma en este cuadro. */
  readonly blockers: TrafficObstacle[];
  /** Ante quién se detiene la gente. */
  readonly inTheWay: readonly TrafficObstacle[];
}

interface Sources {
  camera: PerspectiveCamera;
  player: Vector3;
  course: Course;
  /** Altura del suelo en un punto (m). */
  floor(x: number, z: number): number;
  hours(): number;
  blockers(dt: number): TrafficObstacle[];
  /** ¿La gente se detiene ante quien juega? (ver los ajustes). */
  peopleStop(): boolean;
}

const NOTHING: readonly TrafficObstacle[] = [];

/** El cuadro de ahora: siempre el mismo objeto, puesto al día cuando la cámara ya está en su lugar. */
export class Now implements Frame {
  dt = 0;
  time = 0;
  hours = 0;
  cameraHeight = 0;
  playerHeight = 0;
  blockers: TrafficObstacle[] = [];
  inTheWay = NOTHING;
  readonly camera: PerspectiveCamera;
  readonly player: Vector3;
  readonly course: Course;
  private played = 0;

  constructor(private readonly sources: Sources) {
    ({ camera: this.camera, player: this.player, course: this.course } = sources);
  }

  /** Un cuadro jugando. */
  advance(dt: number): this {
    this.played += dt;
    this.time = this.played;
    this.measure(dt);
    this.blockers = this.sources.blockers(dt);
    this.inTheWay = this.sources.peopleStop() ? this.blockers : NOTHING;
    return this;
  }

  /** Un cuadro en pausa: nada avanza. */
  hold(): this {
    this.time = 0;
    this.measure(0);
    return this;
  }

  private measure(dt: number): void {
    const { camera, player, sources } = this;
    this.dt = dt;
    this.hours = sources.hours();
    this.cameraHeight = camera.position.y - sources.floor(camera.position.x, camera.position.z);
    this.playerHeight = player.y - sources.floor(player.x, player.z);
  }
}
