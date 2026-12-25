import type { GameConfig } from '../core/types';
import { halfFloats } from '../render/halfFloats';
import type { LampData } from './streetLamps';

type LightsConfig = GameConfig['render']['lighting']['streetLights'];

/** Cuadro en que se buscan los postes que alcanzan un punto del tablero (m). */
const LAMP_CELL = 8;

/** Un poste que alumbra su tablero: dónde está su luz, hacia dónde mira, entre qué alturas y hasta dónde (al cuadrado) llega, y su color. */
export interface DeckLight {
  x: number;
  z: number;
  cos: number;
  sin: number;
  top: number;
  low: number;
  limit2: number;
  power: number;
  /** Medio lado de la caja que alcanza su luz. */
  rx: number;
  rz: number;
  r: number;
  g: number;
  b: number;
}

/** Los postes que alumbran los tableros y los vértices que pueden recibir su luz. */
export interface DeckJob {
  /** x, y, z por vértice y su normal en 8 bits; sin normales, de cara al cielo. */
  parts: { positions: Float32Array; normals: Int8Array | null }[];
  lights: DeckLight[];
  spread: Pick<LightsConfig, 'stretch' | 'minHeight' | 'falloff'>;
}

/** Por cada parte de `DeckJob`, su luz: r, g, b y un hueco por vértice (`halfFloats`). `null`: no le llega ninguna. */
export type DeckLit = (Float32Array | null)[];

/** Los postes sobre tableros, con sus cuentas hechas una vez. */
export function deckLights(lamps: LampData, light: LightsConfig, shadowDepth: number): DeckLight[] {
  const out: DeckLight[] = [];
  for (let k = 0; k < lamps.count; k++) {
    if (!lamps.elevated[k]) continue;
    const h = lamps.h[k];
    const [cos, sin] = [Math.cos(lamps.arm[k]), Math.sin(lamps.arm[k])];
    const [r, g, b] = lamps.tint.subarray(k * 3, k * 3 + 3);
    const across = h * light.reach;
    const along = across * light.stretch;
    out.push({
      x: lamps.x[k] + cos * lamps.reach[k],
      z: lamps.z[k] + sin * lamps.reach[k],
      cos,
      sin,
      top: lamps.y[k] + h,
      low: lamps.y[k] - shadowDepth,
      limit2: across * across,
      power: light.underLamp * h * h,
      rx: Math.hypot(across * cos, along * sin),
      rz: Math.hypot(across * sin, along * cos),
      r,
      g,
      b,
    });
  }
  return out;
}

/**
 * Cuánta luz de los postes le llega a cada vértice de los tableros. Misma distribución que los charcos del suelo
 * (world/lampWorker.ts): E = I·cos^k(θ)·(n·l) / r², estirada a lo largo de la calle, con I = luz bajo el poste · h².
 */
export function lightDecks({ parts, lights, spread }: DeckJob): DeckLit {
  const cellOf = (v: number): number => Math.floor(v / LAMP_CELL);
  const keyOf = (i: number, j: number): number => i * 65536 + j;
  // Qué postes alcanzan cada cuadro de pocos metros.
  const grid = new Map<number, DeckLight[]>();
  for (const lamp of lights) {
    for (let i = cellOf(lamp.x - lamp.rx); i <= cellOf(lamp.x + lamp.rx); i++) {
      for (let j = cellOf(lamp.z - lamp.rz); j <= cellOf(lamp.z + lamp.rz); j++) {
        const key = keyOf(i, j);
        const list = grid.get(key);
        if (list) list.push(lamp);
        else grid.set(key, [lamp]);
      }
    }
  }
  /** Los del cuadro de ahora. Los vértices seguidos caen casi siempre en el mismo. */
  let near: DeckLight[] = [];
  let last = NaN;
  const { minHeight, falloff } = spread;
  const inv = 1 / (spread.stretch * spread.stretch);
  /** Anota en `out`, desde `at`, lo que recibe un punto con su normal, y dice si recibe algo. */
  const lightAt = (out: Float32Array, at: number, px: number, py: number, pz: number, nx: number, ny: number, nz: number): boolean => {
    const key = keyOf(cellOf(px), cellOf(pz));
    if (key !== last) {
      last = key;
      near = grid.get(key) ?? [];
    }
    // Lo que mira derecho hacia abajo no ve ningún poste.
    if (ny < 0 && nx === 0 && nz === 0) return false;
    let r = 0;
    let g = 0;
    let b = 0;
    for (const lamp of near) {
      const dx = px - lamp.x;
      const dz = pz - lamp.z;
      const across = dx * lamp.cos + dz * lamp.sin;
      const along = dz * lamp.cos - dx * lamp.sin;
      const d2 = across * across + along * along * inv;
      if (d2 > lamp.limit2) continue;
      const above = lamp.top - py;
      // Lo que queda bajo el tablero (su canto, la panza, las pilas) no ve el poste.
      if (above < minHeight || py < lamp.low) continue;
      // Coseno con la normal hacia la luz (con las distancias estiradas, como en el suelo).
      const toward = -dx * nx + above * ny - dz * nz;
      if (toward <= 0) continue;
      const q = d2 + above * above;
      const rq = Math.sqrt(q);
      const e = (lamp.power * Math.pow(above / rq, falloff) * (toward / rq)) / q;
      r += lamp.r * e;
      g += lamp.g * e;
      b += lamp.b * e;
    }
    if (r + g + b === 0) return false;
    out[at] = r;
    out[at + 1] = g;
    out[at + 2] = b;
    return true;
  };
  return parts.map(({ positions: p, normals: n }) => {
    const count = p.length / 3;
    const lit = halfFloats(count * 4);
    let any = false;
    for (let v = 0, k = 0; v < count; v++, k += 3) {
      any = (n ? lightAt(lit, v * 4, p[k], p[k + 1], p[k + 2], Math.max(n[k] / 127, -1), Math.max(n[k + 1] / 127, -1), Math.max(n[k + 2] / 127, -1)) : lightAt(lit, v * 4, p[k], p[k + 1], p[k + 2], 0, 1, 0)) || any;
    }
    return any ? lit : null;
  });
}
