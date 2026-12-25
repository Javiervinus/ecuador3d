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
 * Dónde aparece y hacia dónde mira quien abre un enlace. Si cae dentro de una casa o apretado contra ella, en la calle más
 * cercana y mirando hacia el punto; si ya está en una calle o tiene espacio alrededor (un parque, una plaza), en el punto
 * exacto. Null si no hay calle a menos de `reach` m. `yaw`: el rumbo que traía la cámara, que se conserva si sirve.
 */
export function streetArrival(x: number, z: number, yaw: number, cfg: GameConfig['arrival'], ground: ArrivalGround): Arrival | null {
  const { step, room } = cfg;
  const apart = (px: number, pz: number, by: number): boolean =>
    SIDES.every(([sx, sz]) => !ground.built(px + sx * by, pz + sz * by));
  if (!ground.built(x, z) && (ground.street(x, z) || apart(x, z, cfg.clear))) {
    return { x, z, yaw: roomyYaw({ x, z }, yaw, Math.PI, cfg.ahead, cfg, ground) };
  }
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
      return { ...at, yaw: roomyYaw(at, Math.atan2(dx, dz), cfg.maxTurn, 0, cfg, ground) };
    }
  }
  return null;
}

/**
 * El rumbo más parecido a `yaw`, a no más de `maxTurn` de él, con `view` m libres atrás para la cámara: en un pasaje angosto
 * quedaba sobre el techo de enfrente y tapaba la vista. Entre los que tienen el mismo lugar atrás, el que más ve hacia
 * adelante (hasta `ahead` m): a lo largo de la calle y no contra una pared.
 */
function roomyYaw(at: { x: number; z: number }, yaw: number, maxTurn: number, ahead: number, cfg: GameConfig['arrival'], ground: ArrivalGround): number {
  /** Metros sin casas hacia (sx, sz), en un abanico que se abre `spread` por metro (el alero de al lado también tapa). */
  const open = (sx: number, sz: number, reach: number, spread: number): number => {
    let d = 0;
    while (d < reach && [0, spread, -spread].every((s) => !ground.built(at.x + (sx + sz * s) * (d + cfg.step), at.z + (sz - sx * s) * (d + cfg.step)))) d += cfg.step;
    return d;
  };
  let best = { yaw, behind: -1, ahead: -1 };
  for (let turn = 0; turn <= maxTurn; turn += cfg.turn) {
    for (const turned of turn ? [yaw + turn, yaw - turn] : [yaw]) {
      const [sx, sz] = [Math.sin(turned), Math.cos(turned)];
      const seen = { yaw: turned, behind: open(sx, sz, cfg.view, cfg.spread), ahead: open(-sx, -sz, ahead, 0) };
      if (seen.behind > best.behind || (seen.behind === best.behind && seen.ahead > best.ahead)) best = seen;
    }
  }
  return best.yaw;
}
