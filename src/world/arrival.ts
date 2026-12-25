import type { GameConfig } from '../core/types';

/** Lo que hay que saber del lugar para llegar a él, con las casas y las calles de alrededor ya puestas. */
export interface ArrivalGround {
  built(x: number, z: number): boolean;
  street(x: number, z: number): boolean;
}

export interface Arrival {
  x: number;
  z: number;
  /** Rumbo hacia el punto pedido (0 = −z, como la cámara). */
  yaw: number;
}

const SIDES = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const;

/**
 * Dónde aparece quien abre un enlace que cae dentro de una casa: en la calle más cercana y mirando hacia el punto,
 * no parado en el techo. Null si el punto está libre, o si no hay calle a menos de `reach` m.
 */
export function streetArrival(x: number, z: number, cfg: GameConfig['arrival'], ground: ArrivalGround): Arrival | null {
  if (!ground.built(x, z)) return null;
  const { step, room } = cfg;
  const free = (px: number, pz: number): boolean =>
    ground.street(px, pz) && SIDES.every(([sx, sz]) => !ground.built(px + sx * room, pz + sz * room));
  for (let r = step; r <= cfg.reach; r += step) {
    const turns = Math.ceil((2 * Math.PI * r) / step);
    for (let k = 0; k < turns; k++) {
      const a = (k / turns) * 2 * Math.PI;
      const [dx, dz] = [Math.sin(a), Math.cos(a)];
      if (!free(x + dx * r, z + dz * r)) continue;
      // Unos pasos más adentro de la calzada: del borde solo se ve la pared.
      let far = r;
      while (far + step <= r + cfg.back && free(x + dx * (far + step), z + dz * (far + step))) far += step;
      return { x: x + dx * far, z: z + dz * far, yaw: Math.atan2(dx, dz) };
    }
  }
  return null;
}
