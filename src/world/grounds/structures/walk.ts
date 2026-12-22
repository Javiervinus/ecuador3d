import kit from '../../../../config/grounds/structures/kit.json';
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
}

/** Lo que cierra el paso: de a a b, con su medio grosor, entre dos alturas en cada punta. */
interface Barrier {
  a: Point;
  b: Point;
  half: number;
  low: readonly [number, number];
  top: readonly [number, number];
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

  /** Un muro delgado o una baranda. */
  wall(a: Point, b: Point, low: readonly [number, number], height: number, half: number = kit.walk.half): void {
    this.barriers.add({ a, b, half, low, top: [low[0] + height, low[1] + height] }, [a, b], half);
  }

  /** Un poste, un tacho, un pie de banca. */
  post(at: Point, radius: number, low: number, height: number): void {
    this.wall(at, at, [low, low], height, radius);
  }

  /** Piso más alto en (x, z) que no pase de `maxY`. */
  deckAt(x: number, z: number, maxY: number): number {
    let best = -Infinity;
    for (const d of this.decks.at(x, z) ?? []) {
      const y = d.h + d.gx * x + d.gz * z;
      if (y <= maxY && y > best && inRing(d.ring, x, z)) best = y;
    }
    return best;
  }

  /** Tope de lo que cierra el paso en (x, z) a quien está a la altura y. */
  wallTop(x: number, z: number, y: number): number {
    let top = -Infinity;
    for (const w of this.barriers.at(x, z) ?? []) {
      const [dx, dz] = [w.b[0] - w.a[0], w.b[1] - w.a[1]];
      const l2 = dx * dx + dz * dz;
      const t = l2 ? Math.min(1, Math.max(0, ((x - w.a[0]) * dx + (z - w.a[1]) * dz) / l2)) : 0;
      const [ox, oz] = [x - w.a[0] - dx * t, z - w.a[1] - dz * t];
      if (ox * ox + oz * oz > w.half * w.half) continue;
      const low = w.low[0] + (w.low[1] - w.low[0]) * t;
      const high = w.top[0] + (w.top[1] - w.top[0]) * t;
      if (y + kit.walk.clearance > low && y < high && high > top) top = high;
    }
    for (const d of this.decks.at(x, z) ?? []) {
      if (!d.solid || !inRing(d.ring, x, z)) continue;
      const deck = d.h + d.gx * x + d.gz * z;
      if (y < deck && deck > top) top = deck;
    }
    return top;
  }
}
