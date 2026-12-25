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
 * Dónde aparece quien abre un enlace que cae dentro de una casa o apretado contra ella: en la calle más cercana y mirando
 * hacia el punto, no en el techo ni con la pared encima. Null si el punto ya está en una calle o tiene espacio alrededor (un
 * parque, una plaza), o si no hay calle a menos de `reach` m.
 */
export function streetArrival(x: number, z: number, cfg: GameConfig['arrival'], ground: ArrivalGround): Arrival | null {
  const { step, room } = cfg;
  const apart = (px: number, pz: number, by: number): boolean =>
    SIDES.every(([sx, sz]) => !ground.built(px + sx * by, pz + sz * by));
  if (!ground.built(x, z) && (ground.street(x, z) || apart(x, z, cfg.clear))) return null;
  const free = (px: number, pz: number): boolean => ground.street(px, pz) && apart(px, pz, room);
  for (let r = step; r <= cfg.reach; r += step) {
    const turns = Math.ceil((2 * Math.PI * r) / step);
    for (let k = 0; k < turns; k++) {
      const a = (k / turns) * 2 * Math.PI;
      const [dx, dz] = [Math.sin(a), Math.cos(a)];
      if (!free(x + dx * r, z + dz * r)) continue;
      // Unos pasos más adentro de la calzada: del borde solo se ve la pared.
      let far = r;
      while (far + step <= r + cfg.back && free(x + dx * (far + step), z + dz * (far + step))) far += step;
      const at = { x: x + dx * far, z: z + dz * far };
      return { ...at, yaw: roomyYaw(at, Math.atan2(dx, dz), cfg, ground) };
    }
  }
  return null;
}

/**
 * El rumbo más parecido a `yaw` con lugar para la cámara, que va detrás: en un pasaje angosto quedaba sobre el techo de
 * enfrente y tapaba la vista. Si ninguno tiene `view` m libres, el que más tenga.
 */
function roomyYaw(at: { x: number; z: number }, yaw: number, cfg: GameConfig['arrival'], ground: ArrivalGround): number {
  const behind = (turned: number): number => {
    const [sx, sz] = [Math.sin(turned), Math.cos(turned)];
    // También a los lados, cada vez más hacia la cámara: el alero de la casa de al lado tapaba media vista.
    const open = (d: number): boolean =>
      [0, d * cfg.spread, -d * cfg.spread].every((side) => !ground.built(at.x + sx * d + sz * side, at.z + sz * d - sx * side));
    let d = 0;
    while (d < cfg.view && open(d + cfg.step)) d += cfg.step;
    return d;
  };
  let best = { yaw, room: behind(yaw) };
  for (let turn = cfg.turn; turn <= cfg.maxTurn && best.room < cfg.view; turn += cfg.turn) {
    for (const side of [turn, -turn]) {
      const room = behind(yaw + side);
      if (room > best.room) best = { yaw: yaw + side, room };
    }
  }
  return best.yaw;
}
