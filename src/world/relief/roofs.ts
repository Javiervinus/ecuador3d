import type { Rgb } from '../rings';
import { insideRing, reversedRing, signedArea } from '../rings';

/** Techo inclinado sobre un rectángulo: su centro, la dirección de la cumbrera y las medidas del borde del alero. */
export interface PitchedFrame {
  hip: boolean;
  cx: number;
  cz: number;
  /** Dirección de la cumbrera. */
  ax: number;
  az: number;
  halfWidth: number;
  halfLength: number;
  slope: number;
  /** Altura del borde del alero, del encuentro con el muro y de la cumbrera. */
  edge: number;
  eave: number;
  top: number;
  overhang: number;
}

/** Techo de una sola agua sobre cualquier huella: un plano que sube desde el alero. */
export interface ShedFrame {
  /** Un punto del borde bajo, la dirección cuesta arriba, la altura ahí y la pendiente. */
  x: number;
  z: number;
  ux: number;
  uz: number;
  low: number;
  slope: number;
  overhang: number;
}

/** Remate de un edificio. En la losa con alero, `reach` es cuánto sale. */
export type RoofPlan =
  | { kind: 'parapet' }
  | { kind: 'eave'; reach: number }
  | { kind: 'shed'; frame: ShedFrame; color: Rgb }
  | { kind: 'pitched'; frame: PitchedFrame; tiled: boolean; color: Rgb };

/**
 * El techo inclinado de los datos del tramo (ángulo de la cumbrera, pendiente y altura) sobre el rectángulo
 * que envuelve la huella. Los muros quedan metidos bajo el alero, y el techo sube si no dejaba lugar para ellos.
 */
export function pitchedFrame(
  ring: number[],
  y0: number,
  roof: { hip: boolean; angle: number; slope: number; ridge: number },
  cfg: { overhang: number; maxOverhangShare: number; minWall: number },
): PitchedFrame | null {
  const ax = Math.cos(roof.angle);
  const az = Math.sin(roof.angle);
  let [umin, umax, vmin, vmax] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let k = 0; k < ring.length; k += 2) {
    const u = ring[k + 1] * ax - ring[k] * az;
    const v = ring[k] * ax + ring[k + 1] * az;
    umin = Math.min(umin, u);
    umax = Math.max(umax, u);
    vmin = Math.min(vmin, v);
    vmax = Math.max(vmax, v);
  }
  const halfWidth = (umax - umin) / 2;
  const halfLength = (vmax - vmin) / 2;
  if (!(halfWidth > 0 && halfLength > 0)) return null;
  const cu = (umin + umax) / 2;
  const cv = (vmin + vmax) / 2;
  const overhang = Math.min(cfg.overhang, halfWidth * cfg.maxOverhangShare);
  let edge = roof.ridge - roof.slope * halfWidth;
  edge += Math.max(0, y0 + cfg.minWall - (edge + roof.slope * overhang));
  return {
    hip: roof.hip,
    cx: cv * ax - cu * az,
    cz: cu * ax + cv * az,
    ax,
    az,
    halfWidth,
    halfLength,
    slope: roof.slope,
    edge,
    eave: edge + roof.slope * overhang,
    top: edge + roof.slope * halfWidth,
    overhang,
  };
}

/** Del marco del techo (u a través de la cumbrera, v a lo largo) al del tramo. */
export const frameAt = (f: PitchedFrame, u: number, v: number): [number, number] => [f.cx - u * f.az + v * f.ax, f.cz + u * f.ax + v * f.az];

/** Los muros bajo un techo inclinado: su rectángulo, metido bajo el alero, con el afuera a la derecha. */
export function pitchedWalls(f: PitchedFrame): number[] {
  const [w, l] = [f.halfWidth - f.overhang, f.halfLength - f.overhang];
  const ring = [
    [-w, -l],
    [w, -l],
    [w, l],
    [-w, l],
  ].flatMap(([u, v]) => frameAt(f, u, v));
  return signedArea(ring) > 0 ? reversedRing(ring) : ring;
}

/** Altura del plano del techo sobre un punto (el muro llega hasta ahí). */
export function roofHeight(roof: RoofPlan, x: number, z: number): number {
  if (roof.kind === 'shed') {
    const f = roof.frame;
    return f.low + f.slope * ((x - f.x) * f.ux + (z - f.z) * f.uz);
  }
  if (roof.kind === 'pitched') {
    const f = roof.frame;
    const across = f.halfWidth - Math.abs((z - f.cz) * f.ax - (x - f.cx) * f.az);
    return f.edge + f.slope * (f.hip ? Math.min(across, f.halfLength - Math.abs((x - f.cx) * f.ax + (z - f.cz) * f.az)) : across);
  }
  return Infinity;
}

/** La huella corrida hacia afuera `reach[k]` metros en cada lado, o null si se cruza consigo misma. */
export function outset(ring: number[], reach: number[]): number[] | null {
  const n = ring.length / 2;
  const lines = Array.from({ length: n }, (_, k) => {
    const m = (k + 1) % n;
    const dx = ring[m * 2] - ring[k * 2];
    const dz = ring[m * 2 + 1] - ring[k * 2 + 1];
    const len = Math.hypot(dx, dz) || 1;
    const [tx, tz] = [dx / len, dz / len];
    return { x: ring[k * 2] - tz * reach[k], z: ring[k * 2 + 1] + tx * reach[k], tx, tz };
  });
  const out: number[] = [];
  for (let k = 0; k < n; k++) {
    const a = lines[(k + n - 1) % n];
    const b = lines[k];
    const cross = a.tx * b.tz - a.tz * b.tx;
    const s = Math.abs(cross) < 0.05 ? 0 : ((b.x - a.x) * b.tz - (b.z - a.z) * b.tx) / cross;
    const corner = Math.abs(cross) < 0.05 ? [b.x, b.z] : [a.x + a.tx * s, a.z + a.tz * s];
    // Una esquina muy aguda mandaría la punta lejísimos.
    if (Math.hypot(corner[0] - ring[k * 2], corner[1] - ring[k * 2 + 1]) > 2.5 * Math.max(...reach) + 1e-3) return null;
    out.push(corner[0], corner[1]);
  }
  for (let k = 0; k < n; k++) if (reach[k] > 0 && insideRing(ring, (out[k * 2] + out[((k + 1) % n) * 2]) / 2, (out[k * 2 + 1] + out[((k + 1) % n) * 2 + 1]) / 2)) return null;
  return out;
}
