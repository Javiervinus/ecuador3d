import { contentOf } from '../../core/packed';
import { download } from '../../core/retry';
import type { WorldManifest } from '../../core/types';
import { hypot } from '../quick';
import { edgeDistance, insideRing } from '../rings';

type WalksInfo = NonNullable<WorldManifest['walks']>;
type LampsInfo = NonNullable<WorldManifest['lamps']>;

/** De dónde sale lo que no se puede tapar alrededor de un tramo. */
export interface StreetSources {
  /** Archivos de calles del tramo y de sus vecinos (roads/{i}_{j}.json). */
  roads: string[];
  walks: { url: string; info: Pick<WalksInfo, 'packed' | 'edges' | 'points' | 'unit' | 'widthUnit'> } | null;
  bridges: string | null;
  lamps: { url: string; info: Pick<LampsInfo, 'packed' | 'count' | 'stride' | 'unit'> } | null;
  /** Lugares hechos a mano (marco local): polígonos y círculos. */
  areas: { x: number; z: number }[][];
  circles: { x: number; z: number; radius: number }[];
}

export interface Bounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export type Ground = 'free' | 'street' | 'sidewalk' | 'path' | 'place';

/**
 * Franjas a lo largo de un eje, `STRIP` números cada una: extremos a y b, y del eje hacia la izquierda y
 * la derecha (del dibujo) hasta dónde llegan la calzada y la vereda, y banderas (KIND).
 */
const STRIP = 9;
/** Un sendero; y si en a o en b se acaba la vía: alrededor de esa punta manda el lado más ancho. */
const KIND = { path: 1, start: 2, end: 4 };
/** Hasta dónde (m) es exacta la distancia que da `Streets.edge`. */
const FAR = 4;
const CELL = 16;
/** Una calle de carros sin vereda (de más de este medio ancho): se camina por su orilla, que también queda libre. */
const VERGE = { half: 1.6, width: 0.7 };
/** El suelo se dibuja con texturas de más de 1 m por punto: en la esquina entre dos calles la vereda sale redondeada hasta esto (m), y se nota mientras las dos queden a distancias parecidas. */
const ROUND = { depth: 0.42, reach: 1.25, turn: 0.25 };
/** Vereda (m) que se le supone por lo menos a una calzada sin eje: el suelo le pone la de alguna calle cercana. */
const PLAZA = 4.6;
/** Lo que ocupa una persona a cada lado de su camino, y un poste. */
const BODY = 0.3;
const POLE = 0.15;

const NONE: readonly number[] = [];

interface Polygon extends Bounds {
  rings: number[][];
  /** Una calzada sin eje (plazoletas, redondeles rellenos): alrededor puede llevar vereda. */
  paved: boolean;
}

/** Las calles de un archivo, listas para buscar en ellas. */
interface RoadFile {
  strips: Float32Array;
  polygons: Polygon[];
}

/** Fila de `r` en roads/{i}_{j}.json, hasta donde interesa (el formato entero está en roadWorker.ts). */
type RoadRow = [prio: number, half: number, left: number, right: number, mat: number, lanes: number, oneway: number, tone: number, xz: number[], ...rest: unknown[]];

function polygonOf(rings: number[][], paved: boolean): Polygon {
  const out: Polygon = { rings, paved, minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (let k = 0; k < rings[0].length; k += 2) {
    out.minX = Math.min(out.minX, rings[0][k]);
    out.maxX = Math.max(out.maxX, rings[0][k]);
    out.minZ = Math.min(out.minZ, rings[0][k + 1]);
    out.maxZ = Math.max(out.maxZ, rings[0][k + 1]);
  }
  return out;
}

/** Distancia con signo (negativa adentro) al borde de un polígono con huecos. */
function polygonDistance(p: Polygon, x: number, z: number): number {
  let inside = false;
  let d = Infinity;
  for (const ring of p.rings) {
    if (insideRing(ring, x, z)) inside = !inside;
    d = Math.min(d, edgeDistance(ring, x, z));
  }
  return inside ? -d : d;
}

function parseRoads(data: { r: RoadRow[]; a?: [number, ...number[][]][]; p?: number[][][]; f?: unknown[][] }): RoadFile {
  const strips: number[] = [];
  for (const row of data.r) {
    const [, half, left, right] = row;
    const xz = row[8];
    // Los datos viejos no traen estacionamiento.
    const curbL = half + ((row[12] as number | undefined) ?? 0);
    const curbR = half + ((row[13] as number | undefined) ?? 0);
    const verge = half > VERGE.half ? VERGE.width : 0;
    for (let k = 0; k + 3 < xz.length; k += 2) {
      strips.push(xz[k], xz[k + 1], xz[k + 2], xz[k + 3], curbL, curbR, curbL + (left || verge), curbR + (right || verge), (k === 0 ? KIND.start : 0) | (k + 5 > xz.length ? KIND.end : 0));
    }
  }
  const polygons = [
    ...(data.a ?? []).map(([, ...rings]) => polygonOf(rings, true)),
    ...(data.p ?? []).map((rings) => polygonOf(rings, false)),
    // Canchas: ocho números de su marco y después los anillos.
    ...(data.f ?? []).map((row) => polygonOf(row.slice(8) as number[][], false)),
  ];
  return { strips: new Float32Array(strips), polygons };
}

/** La red peatonal (walks.bin, formato en pedestrians.ts → WalkNetwork), sin armar el grafo. */
interface Walks {
  from: Uint32Array;
  to: Uint32Array;
  start: Uint32Array;
  points: Int16Array;
  /**
   * De a un byte por tramo: medio ancho, veredas y estacionamientos (izquierda y derecha), y cuánto antes
   * de cada punta se deja de caminar por él (inicio izquierda y derecha, final izquierda y derecha).
   */
  widths: Uint8Array;
  /** Recuadro de cada tramo, en las unidades de `points`: minX, maxX, minZ, maxZ. */
  boxes: Int16Array;
  edges: number;
  unit: number;
  widthUnit: number;
}

function parseWalks(buffer: ArrayBuffer, info: NonNullable<StreetSources['walks']>['info']): Walks {
  const { edges, points } = info;
  const at = (edges * 2 + edges + 1) * 4;
  const start = new Uint32Array(buffer, edges * 8, edges + 1);
  const p = new Int16Array(buffer, at, points * 2);
  const boxes = new Int16Array(edges * 4);
  for (let e = 0; e < edges; e++) {
    let [minX, maxX, minZ, maxZ] = [32767, -32768, 32767, -32768];
    for (let k = start[e]; k < start[e + 1]; k++) {
      const x = p[k * 2];
      const z = p[k * 2 + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    boxes[e * 4] = minX;
    boxes[e * 4 + 1] = maxX;
    boxes[e * 4 + 2] = minZ;
    boxes[e * 4 + 3] = maxZ;
  }
  return {
    from: new Uint32Array(buffer, 0, edges),
    to: new Uint32Array(buffer, edges * 4, edges),
    start,
    points: p,
    boxes,
    widths: new Uint8Array(buffer, at + points * 4, edges * 9),
    edges,
    unit: info.unit,
    widthUnit: info.widthUnit,
  };
}

/** Punta de un tramo de la red: por dónde llega o sale la gente en cada lado (x, z, junto a la calzada y junto a la pared). */
interface Tip {
  edge: number;
  sides: [number, number, number, number][];
}

/** Las franjas de la red peatonal dentro de un recuadro, y las puntas de sus tramos por nodo. */
function walkStrips(w: Walks, box: Bounds): { strips: number[]; nodes: Map<number, Tip[]> } {
  const strips: number[] = [];
  const nodes = new Map<number, Tip[]>();
  const { points: p, start, widths, boxes, edges, unit } = w;
  const [x0, x1, z0, z1] = [box.minX / unit, box.maxX / unit, box.minZ / unit, box.maxZ / unit];
  for (let e = 0; e < edges; e++) {
    // Casi toda la ciudad queda lejos.
    if (boxes[e * 4 + 1] < x0 || boxes[e * 4] > x1 || boxes[e * 4 + 3] < z0 || boxes[e * 4 + 2] > z1) continue;
    const width = (column: number): number => widths[column * edges + e] * w.widthUnit;
    let touched = false;
    for (let k = start[e]; k + 1 < start[e + 1]; k++) {
      const [ax, az, bx, bz] = [p[k * 2], p[k * 2 + 1], p[k * 2 + 2], p[k * 2 + 3]];
      if ((ax < x0 && bx < x0) || (ax > x1 && bx > x1) || (az < z0 && bz < z0) || (az > z1 && bz > z1)) continue;
      touched = true;
      const half = width(0);
      const path = width(1) + width(2) === 0;
      const [curbL, curbR] = [half + width(3), half + width(4)];
      strips.push(ax * unit, az * unit, bx * unit, bz * unit, curbL, curbR, curbL + width(1), curbR + width(2), path ? KIND.path : 0);
    }
    if (!touched) continue;
    for (const end of [0, 1] as const) {
      const node = end ? w.to[e] : w.from[e];
      const list = nodes.get(node);
      const tip = tipOf(w, e, end, width);
      if (list) list.push(tip);
      else nodes.set(node, [tip]);
    }
  }
  return { strips, nodes };
}

/** Dónde queda quien llega a la punta de un tramo (la cuenta de pedestrians.ts → entry). */
function tipOf(w: Walks, e: number, end: 0 | 1, width: (column: number) => number): Tip {
  const { points: p, unit } = w;
  const [k0, k1] = [w.start[e], w.start[e + 1] - 1];
  const leg = (k: number): [number, number, number] => {
    const [dx, dz] = [(p[k * 2 + 2] - p[k * 2]) * unit, (p[k * 2 + 3] - p[k * 2 + 1]) * unit];
    const length = Math.hypot(dx, dz);
    return [dx / (length || 1), dz / (length || 1), length];
  };
  let total = 0;
  for (let k = k0; k < k1; k++) total += leg(k)[2];
  /** Punto a `s` m del inicio, corrido `offset` m a la derecha; la normal se suaviza en los quiebres. */
  const at = (s: number, offset: number): [number, number] => {
    let k = k0;
    let left = s;
    while (k + 1 < k1 && left >= leg(k)[2]) left -= leg(k++)[2];
    const own = leg(k);
    const f = Math.min(1, Math.max(0, left / (own[2] || 1)));
    const mean = (q: number): [number, number] => {
      const other = q < k0 || q >= k1 ? own : leg(q);
      return [-(own[1] + other[1]) / 2, (own[0] + other[0]) / 2];
    };
    const [a, b] = [mean(k - 1), mean(k + 1)];
    const [nx, nz] = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    const n = offset / (Math.hypot(nx, nz) || 1);
    return [p[k * 2] * unit + own[0] * own[2] * f + nx * n, p[k * 2 + 1] * unit + own[1] * own[2] * f + nz * n];
  };
  const stop = (side: number, from: 0 | 1): number => {
    const [l, r] = [width(5 + from * 2), width(6 + from * 2)];
    return side < 0 ? l : side > 0 ? r : Math.max(l, r);
  };
  const sides: Tip['sides'] = [];
  const add = (side: number, near: number, far: number): void => {
    const [first, last] = [stop(side, 0), stop(side, 1)];
    const s = first + last <= total ? (end ? total - last : first) : (total * first) / Math.max(first + last, 1e-6);
    sides.push([...at(s, near), ...at(s, far)]);
  };
  const [half, left, right] = [width(0), width(1), width(2)];
  if (left + right === 0) add(0, -half, half);
  if (left > 0) add(-1, -(half + width(3)), -(half + width(3) + left));
  if (right > 0) add(1, half + width(4), half + width(4) + right);
  return { edge: e, sides };
}

/** Los pasos de un tramo al siguiente en cada nodo (doblar una esquina, cruzar), que pueden salirse de las veredas. */
function* hops(nodes: Map<number, Tip[]>): Generator<[number, number, number, number]> {
  for (const tips of nodes.values()) {
    for (const from of tips) {
      for (const to of tips) {
        if (from === to) continue;
        for (const a of from.sides) {
          // Cada quien va al lado que le queda más cerca, según por qué parte de la vereda venga.
          for (const o of [0, 2] as const) {
            const near = (b: Tip['sides'][number]): number => hypot(b[o] - a[o], b[o + 1] - a[o + 1]);
            const b = to.sides.reduce((x, y) => (near(y) < near(x) ? y : x));
            yield [a[o], a[o + 1], b[o], b[o + 1]];
          }
        }
      }
    }
  }
}

function parseLamps(buffer: ArrayBuffer, info: NonNullable<StreetSources['lamps']>['info']): Float32Array {
  const view = new DataView(buffer);
  const out = new Float32Array(info.count * 2);
  for (let k = 0; k < info.count; k++) {
    out[k * 2] = view.getInt16(k * info.stride, true) * info.unit;
    out[k * 2 + 1] = view.getInt16(k * info.stride + 2, true) * info.unit;
  }
  return out;
}

/** Los tableros y rampas de los puentes, que no están en las calles: x, z, y… por el eje. */
function parseBridges(data: { bridges: { width: number; margin: number; pts: number[] }[] }): Float32Array {
  const out: number[] = [];
  for (const { width, margin, pts } of data.bridges) {
    const reach = width / 2 + margin;
    for (let k = 0; k + 5 < pts.length; k += 3) out.push(pts[k], pts[k + 1], pts[k + 3], pts[k + 4], reach, reach, reach, reach, 0);
  }
  return new Float32Array(out);
}

/**
 * Lo que es de todos alrededor de un tramo: calzadas, veredas, senderos, puentes, parques, canchas y los
 * lugares hechos a mano. Contesta qué hay en un punto y a cuánto queda el borde de afuera de la vereda.
 */
export class Streets {
  private readonly cells = new Map<number, number[]>();
  private strips: Float32Array;
  private used = 0;
  private lane = 0;
  private walk = 0;
  /** La última franja que tapó un punto en `covered`. */
  private last = -1;

  constructor(
    strips: Float32Array[],
    private readonly polygons: Polygon[],
    private readonly circles: StreetSources['circles'],
    /** Fuera de aquí no se sabe qué hay. */
    readonly bounds: Bounds,
  ) {
    this.strips = new Float32Array(strips.reduce((sum, list) => sum + list.length, 0) + STRIP * 512);
    for (const list of strips) for (let o = 0; o < list.length; o += STRIP) this.add(list, o);
  }

  /** Suma una franja (en `o`), si llega a este tramo. */
  private add(list: ArrayLike<number>, o: number): void {
    if (this.used + STRIP > this.strips.length) {
      const next = new Float32Array(this.strips.length * 2);
      next.set(this.strips);
      this.strips = next;
    }
    for (let k = 0; k < STRIP; k++) this.strips[this.used + k] = list[o + k];
    this.place(this.used);
    this.used += STRIP;
  }

  /** Un camino recto de una persona: solo se anota lo que no va ya por una vereda, un sendero o la calzada. */
  addWalk(ax: number, az: number, bx: number, bz: number): void {
    const n = Math.ceil(Math.hypot(bx - ax, bz - az) / 0.4);
    for (let k = 0; k <= n; k++) {
      const f = n ? k / n : 0;
      if (this.covered(ax + (bx - ax) * f, az + (bz - az) * f, -BODY / 3)) continue;
      return this.add([ax, az, bx, bz, BODY, BODY, BODY, BODY, KIND.path], 0);
    }
  }

  addPole(x: number, z: number): void {
    this.add([x, z, x, z, POLE, POLE, POLE, POLE, 0], 0);
  }

  private key(i: number, j: number): number {
    return (i + 4096) * 8192 + j + 4096;
  }

  /** Anota una franja en las celdas a las que llega (con `FAR` alrededor). */
  private place(o: number): void {
    const s = this.strips;
    const [ax, az, bx, bz] = [s[o], s[o + 1], s[o + 2], s[o + 3]];
    const reach = Math.max(s[o + 6], s[o + 7]) + FAR;
    const b = this.bounds;
    const i0 = Math.floor(Math.max(b.minX, Math.min(ax, bx) - reach) / CELL);
    const i1 = Math.floor(Math.min(b.maxX, Math.max(ax, bx) + reach) / CELL);
    const j0 = Math.floor(Math.max(b.minZ, Math.min(az, bz) - reach) / CELL);
    const j1 = Math.floor(Math.min(b.maxZ, Math.max(az, bz) + reach) / CELL);
    const wide = reach + (CELL * Math.SQRT2) / 2;
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        if (segmentDistance((i + 0.5) * CELL, (j + 0.5) * CELL, ax, az, bx, bz) > wide) continue;
        const key = this.key(i, j);
        const list = this.cells.get(key);
        if (list) list.push(o);
        else this.cells.set(key, [o]);
      }
    }
  }

  /** Distancia de (x, z) al eje de una franja; deja en `lane` y `walk` hasta dónde llegan ahí su calzada y su vereda. */
  private reach(o: number, x: number, z: number): number {
    const s = this.strips;
    const ax = s[o];
    const az = s[o + 1];
    const ex = s[o + 2] - ax;
    const ez = s[o + 3] - az;
    const len2 = ex * ex + ez * ez;
    const along = len2 > 0 ? ((x - ax) * ex + (z - az) * ez) / len2 : 0;
    const t = Math.min(1, Math.max(0, along));
    const d = hypot(x - ax - t * ex, z - az - t * ez);
    const length = Math.sqrt(len2);
    // Pasada la punta (en una curva cerrada, o donde la vía se acaba) no hay izquierda ni derecha.
    const past = Math.abs(along - t) * length > d / 2;
    if (past || (s[o + 8] & KIND.start && along * length < ROUND.reach) || (s[o + 8] & KIND.end && (1 - along) * length < ROUND.reach)) {
      this.lane = Math.max(s[o + 4], s[o + 5]);
      this.walk = Math.max(s[o + 6], s[o + 7]);
    } else {
      const right = ex * (z - az) - ez * (x - ax) >= 0 ? 1 : 0;
      this.lane = s[o + 4 + right];
      this.walk = s[o + 6 + right];
    }
    return d;
  }

  /**
   * Distancia (m) de (x, z) al borde de afuera de la vereda más cercana, o de la calzada, el sendero o el
   * lugar si no hay vereda. Negativa = encima. Más allá de `FAR` m devuelve `FAR`: no hay nada tan cerca.
   * Fuera de `bounds`, donde no se sabe, cuenta como calle.
   */
  edge(x: number, z: number): number {
    const b = this.bounds;
    if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) return -FAR;
    const list = this.cells.get(this.key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? NONE;
    let best = FAR;
    let nearest = -1;
    let curb = Infinity;
    let sidewalk = 0;
    for (const o of list) {
      const d = this.reach(o, x, z);
      if (d - this.walk < best) {
        best = d - this.walk;
        nearest = o;
      }
      if (d - this.lane < curb) {
        curb = d - this.lane;
        sidewalk = this.walk - this.lane;
      }
    }
    if (nearest >= 0 && best > 0 && best < ROUND.depth + 0.6) best -= this.rounding(list, nearest, best, x, z);
    const plaza = Math.max(PLAZA, sidewalk);
    for (const p of this.polygons) {
      const reach = best + (p.paved ? plaza : 0);
      if (x < p.minX - reach || x > p.maxX + reach || z < p.minZ - reach || z > p.maxZ + reach) continue;
      // El suelo dibuja la vereda de la calle más cercana también alrededor de estas calzadas.
      best = Math.min(best, polygonDistance(p, x, z) - (p.paved ? plaza : 0));
    }
    for (const c of this.circles) best = Math.min(best, Math.hypot(x - c.x, z - c.z) - c.radius);
    return best;
  }

  /** ¿`edge` da `depth` (negativo) o menos? Basta una franja que llegue: no hace falta mirar las demás. */
  private covered(x: number, z: number, depth: number): boolean {
    const b = this.bounds;
    if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) return true;
    // La que tapaba el punto anterior casi siempre tapa también éste.
    if (this.last >= 0 && this.reach(this.last, x, z) - this.walk <= depth) return true;
    for (const o of this.cells.get(this.key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? NONE) {
      if (this.reach(o, x, z) - this.walk > depth) continue;
      this.last = o;
      return true;
    }
    return this.edge(x, z) <= depth;
  }

  /** Cuánto se come el redondeo del suelo en la esquina entre la calle más cercana y otra que la cruza. */
  private rounding(list: readonly number[], nearest: number, best: number, x: number, z: number): number {
    const s = this.strips;
    const [ex, ez] = [s[nearest + 2] - s[nearest], s[nearest + 3] - s[nearest + 1]];
    const own = hypot(ex, ez);
    let other = Infinity;
    for (const o of list) {
      const [fx, fz] = [s[o + 2] - s[o], s[o + 3] - s[o + 1]];
      if (Math.abs(ex * fz - ez * fx) <= ROUND.turn * own * hypot(fx, fz)) continue;
      const d = this.reach(o, x, z);
      other = Math.min(other, d - this.walk);
    }
    return ROUND.depth * Math.max(0, 1 - (other - best) / ROUND.reach);
  }

  /** Qué hay en (x, z). */
  at(x: number, z: number): Ground {
    let found: Ground = 'free';
    for (const o of this.cells.get(this.key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []) {
      const d = this.reach(o, x, z);
      if (d < this.lane) return this.strips[o + 8] & KIND.path ? 'path' : 'street';
      if (d < this.walk) found = 'sidewalk';
    }
    if (found !== 'free' || this.edge(x, z) >= 0) return found;
    return this.polygons.some((p) => p.paved && polygonDistance(p, x, z) < 0) ? 'street' : 'place';
  }

  /**
   * ¿El tramo de a a b queda siempre a `margin` m o más del borde de la vereda? Avanza de a lo que la
   * distancia permite, sin saltarse nada de más de `step` m.
   */
  clear(ax: number, az: number, bx: number, bz: number, margin: number, step = 0.1): boolean {
    const length = Math.hypot(bx - ax, bz - az);
    for (let t = 0; ; ) {
      const f = length > 0 ? Math.min(1, t / length) : 1;
      const d = this.edge(ax + (bx - ax) * f, az + (bz - az) * f) - margin;
      if (d < 0) return false;
      if (f >= 1) return true;
      t += Math.max(step, d);
    }
  }

  /** Cuántos metros se puede avanzar desde (x, z) hacia (dx, dz) hasta quedar a `margin` de la vereda (Infinity: no hay calle en `reach` m). */
  room(x: number, z: number, dx: number, dz: number, margin: number, reach: number): number {
    let t = 0;
    let free = 0;
    for (;;) {
      const d = this.edge(x + dx * t, z + dz * t) - margin;
      if (d < 0) break;
      free = t;
      if (t >= reach) return Infinity;
      t = Math.min(reach, t + Math.max(0.25, d));
    }
    if (t === 0) return 0;
    for (let k = 0; k < 4; k++) {
      const mid = (free + t) / 2;
      if (this.edge(x + dx * mid, z + dz * mid) >= margin) free = mid;
      else t = mid;
    }
    return free;
  }
}

function segmentDistance(x: number, z: number, ax: number, az: number, bx: number, bz: number): number {
  const ex = bx - ax;
  const ez = bz - az;
  const len2 = ex * ex + ez * ez;
  const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * ex + (z - az) * ez) / len2)) : 0;
  return hypot(x - ax - t * ex, z - az - t * ez);
}

/** Lo bajado y leído, por URL; los archivos de calles que hace más que no se usan se sueltan. */
const files = new Map<string, Promise<unknown>>();
const KEPT = 48;

function cached<T>(url: string, read: (res: Response) => Promise<T>): Promise<T> {
  const known = files.get(url) as Promise<T> | undefined;
  files.delete(url);
  const job =
    known ??
    download(url).then(read);
  files.set(url, job);
  // Un fallo no se recuerda: la próxima vez se vuelve a pedir.
  job.catch(() => files.delete(url));
  for (const old of files.keys()) {
    if (files.size <= KEPT) break;
    files.delete(old);
  }
  return job;
}

/**
 * Las calles que rodean el recuadro `bounds`. Si algo no se pudo bajar falla entera: sin saber dónde están
 * la vereda y los senderos no se puede poner nada.
 */
export async function loadStreets(sources: StreetSources, bounds: Bounds): Promise<Streets> {
  const [roads, walks, bridges, lamps] = await Promise.all([
    Promise.all(sources.roads.map((url) => cached(url, async (res) => parseRoads(await res.json())))),
    sources.walks && cached(sources.walks.url, async (res) => parseWalks(await contentOf(res, sources.walks!.info.packed), sources.walks!.info)),
    sources.bridges && cached(sources.bridges, async (res) => parseBridges(await res.json())),
    sources.lamps && cached(sources.lamps.url, async (res) => parseLamps(await contentOf(res, sources.lamps!.info.packed), sources.lamps!.info)),
  ]);
  const rim = 40;
  const box: Bounds = { minX: bounds.minX - rim, maxX: bounds.maxX + rim, minZ: bounds.minZ - rim, maxZ: bounds.maxZ + rim };
  const network = walks ? walkStrips(walks, box) : { strips: [], nodes: new Map<number, Tip[]>() };
  const strips = [...roads.map((r) => r.strips), new Float32Array(network.strips), ...(bridges ? [bridges] : [])];
  const near = (p: Polygon): boolean => p.maxX > box.minX && p.minX < box.maxX && p.maxZ > box.minZ && p.minZ < box.maxZ;
  const polygons = [...roads.flatMap((r) => r.polygons), ...sources.areas.map((ring) => polygonOf([ring.flatMap((p) => [p.x, p.z])], false))].filter(near);
  const streets = new Streets(strips, polygons, sources.circles, bounds);
  for (const hop of hops(network.nodes)) streets.addWalk(...hop);
  for (let k = 0; lamps && k < lamps.length; k += 2) {
    if (lamps[k] > bounds.minX && lamps[k] < bounds.maxX && lamps[k + 1] > bounds.minZ && lamps[k + 1] < bounds.maxZ) streets.addPole(lamps[k], lamps[k + 1]);
  }
  return streets;
}
