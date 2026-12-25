import type { ReliefGeometry } from './build';
import { RELIEF_REACH } from '../../formats/relief';

/** ¿Hay calzada a menos de `pad` m de (x, z)? */
export type RoadwayTest = (x: number, z: number, pad: number) => boolean;

/** Un toldo son 8 vértices, la cara de arriba y la de abajo: los dos del muro y los dos de afuera. */
const OUTER = [2, 3, 6, 7] as const;
/** Cada cuánto se mira la calzada a lo largo del muro, en m, y pasos para hallar el borde (≈ 2 cm). */
const EVERY = 1.5;
const STEPS = 6;

/**
 * Los toldos no llegan a la franja del bordillo, donde se plantan semáforos, postes de luz y señales: se
 * acortan hasta dejarla libre, y donde no queda sitio para uno, no hay. Va en el hilo principal, antes de
 * subir la geometría: el worker no conoce la calzada ajustada. Devuelve cuánto sale cada uno (0 = se quitó).
 */
export function layAwnings(g: Pick<ReliefGeometry, 'positions' | 'relief' | 'awnings'>, rule: { kerb: number; least: number }, roadway: RoadwayTest): number[] {
  const reach = RELIEF_REACH / 0x7fff;
  const { positions: p, relief: r } = g;
  return Array.from(g.awnings, (first) => {
    const [a, b, tip] = [first * 3, (first + 1) * 3, (first + 2) * 4];
    const [ax, az, bx, bz] = [p[a], p[a + 2], p[b], p[b + 2]];
    const inner = Math.hypot(r[first * 4], r[first * 4 + 2]);
    const outer = Math.hypot(r[tip], r[tip + 2]);
    const [nx, nz] = [r[tip] / outer, r[tip + 2] / outer];
    const from = inner * reach;
    const spots = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / EVERY));
    const blocked = (d: number): boolean => {
      for (let k = 0; k <= spots; k++) if (roadway(ax + ((bx - ax) * k) / spots + nx * d, az + ((bz - az) * k) / spots + nz * d, rule.kerb)) return true;
      return false;
    };
    let edge = outer * reach;
    if (blocked(edge)) {
      let clear = from;
      for (let k = 0; k < STEPS; k++) {
        const mid = (clear + edge) / 2;
        if (blocked(mid)) edge = mid;
        else clear = mid;
      }
      edge = clear;
    }
    const kept = edge - from >= rule.least;
    for (const k of OUTER) {
      const at = (first + k) * 4;
      const d = kept ? edge / reach : inner;
      r[at] = Math.round(nx * d);
      r[at + 2] = Math.round(nz * d);
      // Sin sitio, la cara queda sin área: no se dibuja.
      if (!kept) r[at + 1] = r[first * 4 + 1];
    }
    return kept ? edge - from : 0;
  });
}
