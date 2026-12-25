import type * as THREE from 'three/webgpu';
import type { GameConfig } from '../../core/types';
import type { Leds } from '../../render/monumentMaterial';

type FogConfig = GameConfig['render']['fog'];
type Step = (seconds: number, lit: boolean) => void;

/** Las listas del reflejo en el río (world/waterGlints.ts), con un lugar por luz: dónde está (x, y, z del mundo), su color y su fuerza. */
export interface Reflections {
  positions: Float32Array;
  colors: Float32Array;
  powers: Float32Array;
}

/** Lo que cambia en cada cuadro en un lugar que se ve desde toda la ciudad (`PlaceType.landmark`). */
export interface Live {
  fog: FogConfig;
  waterLevel: number;
  /** El material de los lugares con LED que corren por encima. */
  ledMaterial(leds: Leds): THREE.Material;
  /**
   * `parts` se mueve y no puede quedar quieto. `step` corre en cada cuadro: los segundos que lleva andando el mundo
   * (en pausa no corren) y si las luces están prendidas. Con los segundos y no con el paso, dos partidas en el mismo
   * segundo se ven iguales.
   */
  each(parts: THREE.Object3D[], step: Step): void;
  /** Luces que se reflejan en el río: cuántas, y quién las escribe desde el lugar `at` de las listas. */
  reflect(count: number, write: (at: number, to: Reflections) => void): void;
}

/** Junta lo que se mueve y lo que se refleja de todos los lugares. */
export class LiveParts implements Live {
  /** Lo único que hay que volver a ubicar en cada cuadro. */
  readonly moving: THREE.Object3D[] = [];
  reflectedCount = 0;
  private readonly steps: Step[] = [];
  private readonly writers: { at: number; write: (at: number, to: Reflections) => void }[] = [];
  private seconds = 0;

  constructor(
    readonly fog: FogConfig,
    readonly waterLevel: number,
    readonly ledMaterial: Live['ledMaterial'],
  ) {}

  each(parts: THREE.Object3D[], step: Step): void {
    this.moving.push(...parts);
    this.steps.push(step);
  }

  reflect(count: number, write: (at: number, to: Reflections) => void): void {
    this.writers.push({ at: this.reflectedCount, write });
    this.reflectedCount += count;
  }

  advance(dt: number, lit: boolean): void {
    this.seconds += dt;
    for (const step of this.steps) step(this.seconds, lit);
  }

  /** Escribe todas las luces que se reflejan, como están ahora, y dice cuántas son. */
  reflected(to: Reflections): number {
    for (const { at, write } of this.writers) write(at, to);
    return this.reflectedCount;
  }
}
