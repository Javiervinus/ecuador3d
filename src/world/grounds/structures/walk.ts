import kit from '../../../../config/grounds/structures/kit.json';
import type { Pass } from '../../../vehicles/passage';
import type { Solids } from '../../../vehicles/solids';
import { type Point, inRing } from '../format';

/** Un pedazo de piso: su contorno y su altura, que cambia en línea recta. */
export interface DeckPatch {
  ring: readonly Point[];
  /** y = h + gx·x + gz·z */
  h: number;
  gx: number;
  gz: number;
  /** Macizo hasta el suelo: desde abajo es un muro. */
  solid: boolean;
  /** Una gradería: sus filas entre la línea de adelante (a–b) y la de atrás (d–e); `parts`, los peldaños por fila de una escalera. */
  rows?: { a: Point; b: Point; d: Point; e: Point; count: number; rise: number; parts: number };
}

/** Altura de un pedazo de piso en (x, z). */
function heightOf(p: DeckPatch, x: number, z: number): number {
  if (!p.rows) return p.h + p.gx * x + p.gz * z;
  const { a, b, d, e, count, rise, parts } = p.rows;
  // La fila en que cae: la recta que pasa por el punto entre la de adelante y la de atrás, que en las curvas no son paralelas.
  const [ox, oz] = [a[0] - x, a[1] - z];
  const [ux, uz] = [e[0] - a[0], e[1] - a[1]];
  const [vx, vz] = [b[0] - a[0], b[1] - a[1]];
  const [wx, wz] = [d[0] - b[0] - ux, d[1] - b[1] - uz];
  const c0 = ox * vz - oz * vx;
  const c1 = ox * wz - oz * wx + ux * vz - uz * vx;
  const c2 = ux * wz - uz * wx;
  // La raíz que sigue a la del caso paralelo (c2 = 0).
  const f = (-2 * c0) / (c1 + Math.sign(c1) * Math.sqrt(Math.max(0, c1 * c1 - 4 * c2 * c0)) || 1);
  const row = Math.max(0, Math.min(count - 0.01, f * count));
  return p.h + rise * Math.min(count - 1, Math.floor(row * parts) / parts);
}

/** Lo que cierra el paso: de a a b, con su medio grosor, entre dos alturas en cada punta. */
interface Barrier {
  a: Point;
  b: Point;
  half: number;
  low: readonly [number, number];
  top: readonly [number, number];
  /** Un farol o un mueble, no un muro ni una baranda. */
  prop: boolean;
}

const CELL = 8;
const keyOf = (i: number, j: number): number => (i + 4096) * 8192 + (j + 4096);

class Grid<T> {
  private readonly cells = new Map<number, T[]>();

  add(item: T, points: readonly Point[], margin: number): void {
    const xs = points.map((p) => p[0]);
    const zs = points.map((p) => p[1]);
    for (let i = Math.floor((Math.min(...xs) - margin) / CELL); i <= Math.floor((Math.max(...xs) + margin) / CELL); i++) {
      for (let j = Math.floor((Math.min(...zs) - margin) / CELL); j <= Math.floor((Math.max(...zs) + margin) / CELL); j++) {
        const list = this.cells.get(keyOf(i, j));
        if (list) list.push(item);
        else this.cells.set(keyOf(i, j), [item]);
      }
    }
  }

  at(x: number, z: number): readonly T[] | undefined {
    return this.cells.get(keyOf(Math.floor(x / CELL), Math.floor(z / CELL)));
  }
}

/** Por dónde se camina y qué cierra el paso en lo levantado sobre los suelos propios. */
export class Walkable {
  private readonly decks = new Grid<DeckPatch>();
  private readonly barriers = new Grid<Barrier>();
  readonly patches: DeckPatch[] = [];

  /** Un piso por tres puntos con su altura (los demás del contorno caen en el mismo plano). */
  deck(ring: readonly Point[], heights: readonly number[], solid = false): void {
    const [[ax, az], [bx, bz], [cx, cz]] = ring;
    const det = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
    if (Math.abs(det) < 1e-6) return;
    const [db, dc] = [heights[1] - heights[0], heights[2] - heights[0]];
    const gx = (db * (cz - az) - dc * (bz - az)) / det;
    const gz = (dc * (bx - ax) - db * (cx - ax)) / det;
    const patch = { ring, h: heights[0] - gx * ax - gz * az, gx, gz, solid };
    this.patches.push(patch);
    this.decks.add(patch, ring, 0);
  }

  /** Una gradería entre dos líneas: en vez de un piso por fila, uno solo que sabe sus filas. */
  rows(ring: readonly Point[], [a, b, d, e]: readonly Point[], count: number, y: number, rise: number, solid: boolean, parts = 1): void {
    const patch: DeckPatch = { ring, h: y, gx: 0, gz: 0, solid, rows: { a, b, d, e, count, rise, parts } };
    this.patches.push(patch);
    this.decks.add(patch, ring, 0);
  }

  /** Un muro delgado o una baranda. */
  wall(a: Point, b: Point, low: readonly [number, number], height: number, half: number = kit.walk.half, prop = false): void {
    this.barriers.add({ a, b, half, low, top: [low[0] + height, low[1] + height], prop }, [a, b], half);
  }

  /** Un poste, un tacho, un pie de banca. */
  post(at: Point, radius: number, low: number, height: number, prop = false): void {
    this.wall(at, at, [low, low], height, radius, prop);
  }

  /** Piso más alto en (x, z) que no pase de `maxY`. */
  deckAt(x: number, z: number, maxY: number): number {
    let best = -Infinity;
    for (const d of this.decks.at(x, z) ?? []) {
      if (!inRing(d.ring, x, z)) continue;
      const y = heightOf(d, x, z);
      if (y <= maxY && y > best) best = y;
    }
    return best;
  }

  /** Los faroles y muebles cercanos (ver vehicles/passage.ts). */
  solidsNear(x: number, z: number, reach: number, out: Solids): void {
    for (let i = Math.floor((x - reach) / CELL); i <= Math.floor((x + reach) / CELL); i++) {
      for (let j = Math.floor((z - reach) / CELL); j <= Math.floor((z + reach) / CELL); j++) {
        for (const { a, b, half, low, top, prop } of this.barriers.at(i * CELL, j * CELL) ?? []) {
          if (!prop) continue;
          const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const [mx, mz] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
          if (long) out.box('props', mx, mz, (b[0] - a[0]) / long, (b[1] - a[1]) / long, long / 2 + half, half, low[0], top[0]);
          else out.round(mx, mz, half, low[0], top[0]);
        }
      }
    }
  }

  /** Tope de lo que cierra el paso en (x, z) a quien está a la altura y. */
  wallTop(x: number, z: number, y: number, pass: Pass | null = null): number {
    let top = -Infinity;
    for (const w of this.barriers.at(x, z) ?? []) {
      const [dx, dz] = [w.b[0] - w.a[0], w.b[1] - w.a[1]];
      const l2 = dx * dx + dz * dz;
      const t = l2 ? Math.min(1, Math.max(0, ((x - w.a[0]) * dx + (z - w.a[1]) * dz) / l2)) : 0;
      const [ox, oz] = [x - w.a[0] - dx * t, z - w.a[1] - dz * t];
      if (ox * ox + oz * oz > w.half * w.half || (pass && w.prop && pass.lets('props', (w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2))) continue;
      const low = w.low[0] + (w.low[1] - w.low[0]) * t;
      const high = w.top[0] + (w.top[1] - w.top[0]) * t;
      if (y + kit.walk.clearance > low && y < high && high > top) top = high;
    }
    for (const d of this.decks.at(x, z) ?? []) {
      if (!d.solid || !inRing(d.ring, x, z)) continue;
      const deck = heightOf(d, x, z);
      if (y < deck && deck > top) top = deck;
    }
    return top;
  }
}
