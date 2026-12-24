import { Color } from 'three/webgpu';
import { hypot } from './quick';

/** Cuentas con huellas de edificios (anillos x, z seguidos), en el marco local. */

export type Vec3 = [number, number, number];
export type Rgb = [number, number, number];

/** Colores de la config en bytes de luz lineal (como van en los vértices). */
const paletteCache = new Map<string, Rgb[]>();
export function palette(colors: string[]): Rgb[] {
  const key = colors.join(',');
  let bytes = paletteCache.get(key);
  if (!bytes) {
    bytes = colors.map((hex) => {
      const c = new Color(hex);
      return [Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)] as Rgb;
    });
    paletteCache.set(key, bytes);
  }
  return bytes;
}

export function signedArea(ring: number[]): number {
  let a = 0;
  const n = ring.length / 2;
  for (let k = 0; k < n; k++) {
    const m = (k + 1) % n;
    a += ring[k * 2] * ring[m * 2 + 1] - ring[m * 2] * ring[k * 2 + 1];
  }
  return a / 2;
}

export function reversedRing(ring: number[]): number[] {
  const out: number[] = [];
  for (let k = ring.length / 2 - 1; k >= 0; k--) out.push(ring[k * 2], ring[k * 2 + 1]);
  return out;
}

export function insideRing(ring: number[], x: number, z: number): boolean {
  let hit = false;
  const n = ring.length / 2;
  for (let k = 0, m = n - 1; k < n; m = k++) {
    const xk = ring[k * 2];
    const zk = ring[k * 2 + 1];
    const xm = ring[m * 2];
    const zm = ring[m * 2 + 1];
    if (zk > z !== zm > z && x < ((xm - xk) * (z - zk)) / (zm - zk) + xk) hit = !hit;
  }
  return hit;
}

export function edgeDistance(ring: number[], x: number, z: number): number {
  let best = Infinity;
  const n = ring.length / 2;
  for (let k = 0, m = n - 1; k < n; m = k++) {
    const ax = ring[m * 2];
    const az = ring[m * 2 + 1];
    const ex = ring[k * 2] - ax;
    const ez = ring[k * 2 + 1] - az;
    const len2 = ex * ex + ez * ez;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * ex + (z - az) * ez) / len2)) : 0;
    best = Math.min(best, hypot(x - ax - t * ex, z - az - t * ez));
  }
  return best;
}

/** ¿(x, z) está dentro del polígono? (cruces de un rayo hacia +x). */
export function inPolygon(x: number, z: number, polygon: { x: number; z: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

/** Pseudoaleatorio estable a partir de la semilla del edificio (0..1); cada `salt`, uno distinto. */
export function rand(seed: number, salt: number): number {
  const x = Math.sin(seed * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
