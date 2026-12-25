import type * as THREE from 'three/webgpu';
import type { GameConfig } from '../../core/types';

/** Lo que cambia en cada cuadro en un lugar que se ve desde toda la ciudad (`PlaceType.landmark`). */
export interface Live {
  fog: GameConfig['render']['fog'];
  /**
   * `parts` se mueve y no puede quedar quieto. `step` corre en cada cuadro: los segundos que lleva andando el mundo
   * (en pausa no corren) y si las luces están prendidas. Con los segundos y no con el paso, dos partidas en el mismo
   * segundo se ven iguales.
   */
  each(parts: THREE.Object3D[], step: (seconds: number, lit: boolean) => void): void;
}

/** Junta lo que se mueve de todos los lugares. */
export class LiveParts implements Live {
  /** Lo único que hay que volver a ubicar en cada cuadro. */
  readonly moving: THREE.Object3D[] = [];
  private readonly steps: Parameters<Live['each']>[1][] = [];
  private seconds = 0;

  constructor(readonly fog: GameConfig['render']['fog']) {}

  each(parts: THREE.Object3D[], step: (seconds: number, lit: boolean) => void): void {
    this.moving.push(...parts);
    this.steps.push(step);
  }

  advance(dt: number, lit: boolean): void {
    this.seconds += dt;
    for (const step of this.steps) step(this.seconds, lit);
  }
}
