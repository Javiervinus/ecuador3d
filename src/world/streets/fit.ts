import pavement from '../../../config/pavement.json';
import cfg from '../../../config/streets-fit.json';
import { gunzip } from '../../core/packed';
import { download } from '../../core/retry';
import type { WorldManifest } from '../../core/types';
import { hypot } from '../quick';
import { edgeDistance, insideRing } from '../rings';
import { cornerRadius, Corners } from './corners';
import { SegmentGrid } from './segments';

/** Medidas de una calle en un punto de su eje, por lado (izquierda y derecha del dibujo): circulación, estacionamiento y vereda. */
export const SECTION = { travel: 0, park: 2, walk: 4 } as const;
const PARTS = 6;
/** Un tramo entero de walks.bin o traffic.bin, en `walkAt` y `driveAt`. */
export const LEG = 65535;
/**
 * Del medio de una calzada de `width` m al medio de su carril `lane` (0 = el de la derecha del que avanza), hacia la derecha. En un
 * callejón donde no entran dos carros a la vez los dos sentidos van casi por el mismo medio: se ceden el paso, y ninguno pisa el bordillo.
 */
export function laneOffset(lanes: number, lane: number, laneWidth: number, width: number): number {
  const most = Math.max(0, width / 2 - cfg.passage.kerb);
  return Math.max(-most, Math.min(most, (lanes / 2 - lane - 0.5) * laneWidth));
}
/** Un corrimiento que significa "esto no va". */
export const GONE = -128;

/**
 * Columnas del archivo (`npm run streets` lo arma; ver pipeline/streets/fit_streets_build.ts). Las vías son las que
 * pisa un carro (también las de servicio, que no se ajustan) y los senderos, enteras; `s` es lo recorrido por su eje. Los tamaños van en `cfg.quantum` m y lo demás en cm.
 */
export interface FitColumns {
  priority: Uint8Array;
  /** Puntos del eje de cada vía (vías + 1) y x, z, s de cada uno. */
  start: Int32Array;
  x: Int32Array;
  z: Int32Array;
  s: Int32Array;
  /** Medidas de cada vía si no cambia (PARTS por vía), y dónde empiezan sus muestras (−1 = no cambia; vías + 1 en `count`). */
  full: Uint8Array;
  first: Int32Array;
  count: Int32Array;
  /** Una muestra cada `cfg.step` m desde s = 0, PARTS planos seguidos. */
  samples: Uint8Array;
  /** Pasos cebra (medio largo 0) e intersecciones de cada vía: centro y medio largo. */
  markStart: Int32Array;
  markAt: Int32Array;
  markHalf: Int32Array;
  /** De qué es la pieza de suelo a cada lado (pieces.ts): por vía, dónde empieza cada una y `código · 2 + lado`. */
  pieceStart: Int32Array;
  pieceAt: Int32Array;
  piece: Uint8Array;
  /** Calzadas sin eje (plazoletas, patios): dónde empieza cada anillo (anillos + 1), de qué área es, y sus puntos x, z (cm). */
  ringStart: Int32Array;
  ringArea: Int32Array;
  ringXZ: Int32Array;
  /** Vía de cada fila de roads/{i}_{j}.json (−1 = no es de carros), en el orden de los tramos del manifest. */
  rowStart: Int32Array;
  rowWay: Int32Array;
  /**
   * Por qué vías pasa cada tramo de walks.bin y traffic.bin: dónde empiezan sus trechos (tramos + 1) y, de cada
   * trecho, a qué parte del tramo empieza (de 0 a `LEG`), su vía (−1 = no es de carros) y `s` en sus dos puntas (al
   * revés del dibujo si baja).
   */
  walkFirst: Int32Array;
  walkAt: Int32Array;
  walkWay: Int32Array;
  walkFrom: Int32Array;
  walkTo: Int32Array;
  driveFirst: Int32Array;
  driveAt: Int32Array;
  driveWay: Int32Array;
  driveFrom: Int32Array;
  driveTo: Int32Array;
  /** Tramos de traffic.bin con más carriles de los que entran en su calzada (ver `fitLanes`): tramo · 8 + los que entran por sentido. */
  lanes?: Int32Array;
  /** Cuánto se corre cada auto estacionado, poste y árbol de los datos: x, z en `cfg.nudge` m (GONE = no va). */
  parking: Int8Array;
  lamps: Int8Array;
  trees: Int8Array;
}

/** Las que solo hacen falta ya jugando: publicadas, viajan en otro archivo (server/packWorld.ts). */
export const LATER = ['walkFirst', 'walkAt', 'walkWay', 'walkFrom', 'walkTo', 'driveFirst', 'driveAt', 'driveWay', 'driveFrom', 'driveTo', 'lanes', 'parking'] as const satisfies (keyof FitColumns)[];

const TYPES = { Uint8Array, Int8Array, Int32Array } as const;
type Column = Uint8Array | Int8Array | Int32Array;

/** Cuánto cambia `s` de un punto del eje al siguiente según sus posiciones (cm): lo que los separa, y de vuelta a 0 en el primero de cada vía. */
function* strides({ start, x, z }: Pick<FitColumns, 'start' | 'x' | 'z'>): Generator<number, void> {
  for (let way = 0; way + 1 < start.length; way++) {
    let s = 0;
    for (let k = start[way] + 1; k < start[way + 1]; k++) {
      const [dx, dz] = [x[k] - x[k - 1], z[k] - z[k - 1]];
      // La raíz da lo mismo en cualquier motor; Math.hypot no lo asegura.
      const d = Math.round(Math.sqrt(dx * dx + dz * dz));
      s += d;
      yield d;
    }
    yield -s;
  }
}

/** Suma (`sign` = 1) o resta la muestra anterior. */
function chain(samples: Uint8Array, sign: 1 | -1): Uint8Array {
  const out = samples.slice();
  const from = sign > 0 ? out : samples;
  for (let k = 1; k < out.length; k++) out[k] += sign * from[k - 1];
  return out;
}

/**
 * Los enteros van como diferencias, byte por byte: así gzip los deja en la cuarta parte. `tight`: para el viaje (server/packWorld.ts),
 * también las muestras como diferencias, y de `s` solo lo que no sale de sus puntos.
 */
export function encodeFit(columns: FitColumns, tight = false): Uint8Array<ArrayBuffer> {
  const head: [string, keyof typeof TYPES, number, tight?: boolean][] = [];
  const parts: Uint8Array[] = [];
  for (const [name, data] of Object.entries(columns) as [string, Column][]) {
    const type = data.constructor.name as keyof typeof TYPES;
    const own = tight && (name === 'samples' || name === 's');
    head.push(own ? [name, type, data.length, true] : [name, type, data.length]);
    if (!(data instanceof Int32Array)) {
      parts.push(own ? chain(data as Uint8Array, -1) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      continue;
    }
    const out = new Uint8Array(data.length * 4);
    const known = own ? strides(columns) : null;
    let last = 0;
    data.forEach((v, k) => {
      const d = v - last - ((k && known?.next().value) || 0);
      last = v;
      const zig = ((d << 1) ^ (d >> 31)) >>> 0;
      for (let b = 0; b < 4; b++) out[k + b * data.length] = (zig >>> (b * 8)) & 255;
    });
    parts.push(out);
  }
  const text = new TextEncoder().encode(JSON.stringify(head));
  const all = new Uint8Array(4 + text.length + parts.reduce((sum, p) => sum + p.length, 0));
  new DataView(all.buffer).setUint32(0, text.length, true);
  all.set(text, 4);
  let at = 4 + text.length;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

export function decodeFit(buffer: ArrayBuffer): FitColumns {
  const length = new DataView(buffer).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, length))) as [string, keyof typeof TYPES, number, tight?: boolean][];
  const out: Record<string, Column> = {};
  let at = 4 + length;
  // Las columnas de las que salen otras van antes que ellas.
  const known = out as unknown as FitColumns;
  for (const [name, type, n, tight] of head) {
    if (type !== 'Int32Array') {
      // Copiada: el archivo entero se suelta.
      out[name] = tight ? chain(new Uint8Array(buffer, at, n), 1) : new TYPES[type](buffer, at, n).slice();
      at += n;
      continue;
    }
    const bytes = new Uint8Array(buffer, at, n * 4);
    const data = new Int32Array(n);
    const along = tight ? strides(known) : null;
    let last = 0;
    for (let k = 0; k < n; k++) {
      const zig = bytes[k] | (bytes[k + n] << 8) | (bytes[k + 2 * n] << 16) | (bytes[k + 3 * n] << 24);
      last += ((zig >>> 1) ^ -(zig & 1)) + ((k && along?.next().value) || 0);
      data[k] = last;
    }
    out[name] = data;
    at += n * 4;
  }
  return out as unknown as FitColumns;
}

/** Lo que necesita el worker de calles de un tramo: por fila, dónde empiezan sus muestras en `bytes` (−1 = no cambia), cuántas y desde qué `s`. */
export interface TileFit {
  /** Metros entre muestras. */
  step: number;
  rows: Int32Array;
  bytes: Uint8Array;
  /** De qué es el suelo a cada lado: por fila, dónde empiezan (filas + 1), desde qué `s` (cm) y `código · 2 + lado`. */
  pieceStart: Int32Array;
  pieceAt: Int32Array;
  piece: Uint8Array;
}
export const TILE_ROW = 2;

/** Medidas en `s` de una fila de un tramo (ver `StreetFit.tile`); falso si esa calle no cambia. */
export function tileSection(fit: TileFit, row: number, s: number, out: Float32Array): boolean {
  const first = fit.rows[row * TILE_ROW];
  if (first < 0) return false;
  blend(fit.bytes, first, fit.rows[row * TILE_ROW + 1], fit.rows[row * TILE_ROW + 1], s / fit.step, out);
  return true;
}

/** Lo más que llega una fila entre dos `s`: la calzada a la izquierda y a la derecha, y la vereda (en `out`, con un pelo de más). */
export function widest(fit: TileFit, row: number, from: number, to: number, out: Float32Array): void {
  const [first, count] = [fit.rows[row * TILE_ROW], fit.rows[row * TILE_ROW + 1]];
  const clamp = (k: number): number => Math.min(count - 1, Math.max(0, k));
  const last = clamp(Math.ceil(Math.max(from, to) / fit.step) + 1);
  let [left, right, walk] = [0, 0, 0];
  for (let k = clamp(Math.floor(Math.min(from, to) / fit.step) - 1); k <= last; k++) {
    const o = first + k;
    left = Math.max(left, fit.bytes[o] + fit.bytes[o + 2 * count]);
    right = Math.max(right, fit.bytes[o + count] + fit.bytes[o + 3 * count]);
    walk = Math.max(walk, fit.bytes[o + 4 * count], fit.bytes[o + 5 * count]);
  }
  out[0] = left * cfg.quantum + 1e-4;
  out[1] = right * cfg.quantum + 1e-4;
  out[2] = walk * cfg.quantum + 1e-4;
}

/** Código de la pieza de suelo junto a una fila en `s`, de un lado (0 izquierda, 1 derecha); −1 si no se sabe. */
export function tilePiece(fit: TileFit, row: number, s: number, side: number): number {
  let found = -1;
  for (let k = fit.pieceStart[row]; k < fit.pieceStart[row + 1]; k++) {
    if ((fit.piece[k] & 1) !== side) continue;
    if (found >= 0 && fit.pieceAt[k] > s * 100) break;
    found = fit.piece[k] >> 1;
  }
  return found;
}

function blend(bytes: Uint8Array, first: number, plane: number, count: number, at: number, out: Float32Array): void {
  const t = Math.min(count - 1, Math.max(0, at));
  const k = Math.min(Math.floor(t), count - 1);
  const f = t - k;
  const m = Math.min(k + 1, count - 1);
  for (let p = 0; p < PARTS; p++) {
    const o = first + p * plane;
    out[p] = (bytes[o + k] * (1 - f) + bytes[o + m] * f) * cfg.quantum;
  }
}

/** Un lugar en una vereda: el punto y hacia dónde queda la calle (rad, atan2(z, x)). */
export interface SidewalkSpot {
  x: number;
  z: number;
  toStreet: number;
}

export interface SpotRules {
  /** Del bordillo al centro (m). */
  inset?: number;
  /** Radio de lo que se planta (m). */
  body?: number;
  /** Hasta dónde se puede buscar lugar a lo largo de la vereda (m). */
  slide?: number;
  /** Hasta qué distancia del punto se busca la calle (m, desde su bordillo). */
  reach?: number;
  /** Otra calzada a menos de esto detrás (m) lo descarta: es un parterre angosto, no una vereda. */
  strip?: number;
}

/** De qué lado quedó el último punto de `roadEdge` (0 izquierda, 1 derecha). */
export let lastSide = 0;

/**
 * Distancia con signo (negativa adentro) de un punto al borde de una calzada que llega a `left` y `right` m de
 * su eje. El eje va de 0 a (ex, ez); el punto es (rx, rz) y `u` lo más cercano del eje (0 a 1). Se mide desde
 * el medio de la calzada: con lados distintos, desde el eje daría un salto.
 */
export function roadEdge(ex: number, ez: number, rx: number, rz: number, u: number, left: number, right: number): number {
  const len = hypot(ex, ez);
  // Un tramo de largo cero (dos puntos iguales en los datos) no tiene lados: cuenta como un círculo.
  if (!len) return hypot(rx, rz) - (left + right) / 2;
  return edgeAt(ex * rz - ez * rx, rx * ex + rz * ez, len, u, left, right);
}

/** Lo mismo con lo que no cambia de un punto a otro ya hecho: los productos en cruz y escalar del eje (de largo `len`) y el punto. */
export function edgeAt(cross: number, dot: number, len: number, u: number, left: number, right: number): number {
  const across = cross / len - (right - left) / 2;
  lastSide = across < 0 ? 0 : 1;
  return hypot(across, dot / len - u * len) - (left + right) / 2;
}

const _section = new Float32Array(PARTS);
const _other = new Float32Array(PARTS);
/** La esquina que se está midiendo, y el radio de la que hace cada calle (como en roadWorker.ts). */
const _corner = new Corners(1);
const cornerOf = (priority: number): number => (priority >= pavement.raise.minPriority ? cornerRadius(pavement.raise.corner, priority) : 0);
const _seam = new Float32Array(PARTS);

interface Legs {
  first: Int32Array;
  at: Int32Array;
  way: Int32Array;
  from: Int32Array;
  to: Int32Array;
}

/**
 * El borde de cada calle de carros de la ciudad: la única fuente de dónde terminan la calzada y la vereda.
 * Lo leen el dibujo del suelo (cada tramo, con `tile`), el tráfico, la gente y todo lo que se planta en la
 * vereda, con una sola regla (`spot`).
 */
export class StreetFit {
  private roads: SegmentGrid | null = null;
  private yards: { rings: number[][]; x0: number; x1: number; z0: number; z1: number }[] | null = null;

  private legs: Record<'walk' | 'drive', Legs> | null = null;
  private rest: Promise<void> | null = null;

  /** `load`: baja las columnas de `LATER` si no vienen con las demás. */
  constructor(readonly columns: FitColumns, private readonly load?: () => Promise<FitColumns>) {
    if (columns.walkFirst) this.link();
  }

  private link(): void {
    const c = this.columns;
    this.legs = {
      walk: { first: c.walkFirst, at: c.walkAt, way: c.walkWay, from: c.walkFrom, to: c.walkTo },
      drive: { first: c.driveFirst, at: c.driveAt, way: c.driveWay, from: c.driveFrom, to: c.driveTo },
    };
  }

  static async load(baseUrl: string, manifest: WorldManifest): Promise<StreetFit> {
    const { roads, walks, traffic, parking, lamps, trees } = manifest;
    const read = async (file: string): Promise<FitColumns> => decodeFit(await gunzip(await download(new URL(`../streets/${file}`, baseUrl))));
    // Si public/world se rehízo, las columnas ya no van con sus datos.
    const same = (pairs: [Column | undefined, own: (n: number) => number, number | undefined][]): void => {
      if (pairs.some(([own, count, data]) => !own || count(own.length) !== (data ?? 0))) throw new Error('streets/fit.bin es de otros datos o de un formato anterior');
    };
    const [rows, spots] = [(n: number): number => n - 1, (n: number): number => n / 2];
    const early = (c: FitColumns): void => same([[c.rowStart, rows, roads?.chunks.length], [c.lamps, spots, lamps?.count], [c.trees, spots, trees?.count]]);
    const late = (c: FitColumns): FitColumns => {
      same([[c.walkFirst, rows, walks?.edges], [c.driveFirst, rows, traffic?.edges], [c.parking, spots, parking?.count]]);
      return c;
    };
    const { fit } = manifest;
    const c = await read(fit?.first ?? 'fit.bin');
    early(c);
    return new StreetFit(fit ? c : late(c), fit ? async () => late(await read(fit.rest)) : undefined);
  }

  /** Con las columnas de `LATER` ya puestas: lo esperan el tráfico, la gente y los estacionados, que se arman ya jugando. */
  async whole(): Promise<void> {
    if (this.legs) return;
    this.rest ??= this.load!().then((c) => {
      Object.assign(this.columns, c);
      this.link();
    });
    // Si no llegó, el siguiente que lo necesite lo vuelve a pedir.
    await this.rest.catch((err: unknown) => {
      this.rest = null;
      throw err;
    });
  }

  /** Medidas de una vía en `s` (ver SECTION). */
  section(way: number, s: number, out: Float32Array): void {
    const c = this.columns;
    const first = c.first[way];
    if (first < 0) for (let p = 0; p < PARTS; p++) out[p] = c.full[way * PARTS + p] * cfg.quantum;
    else blend(c.samples, first, c.samples.length / PARTS, c.count[way], s / cfg.step, out);
  }

  /**
   * Medidas de un tramo de walks.bin o traffic.bin a `f` (0 a 1) de su largo, con la izquierda y la derecha
   * de su propio dibujo; falso si no es de una calle de carros.
   */
  edge(net: 'walk' | 'drive', e: number, f: number, out: Float32Array): boolean {
    const legs = this.legs?.[net];
    if (!legs) return false;
    const { first, at, way, from, to } = legs;
    // Los tramos que se sumaron al cargar (los túneles) no están en el archivo.
    if (e + 1 >= first.length) return false;
    const last = first[e + 1] - 1;
    const u = f * LEG;
    let k = first[e];
    while (k < last && at[k + 1] <= u) k++;
    if (way[k] < 0) return false;
    this.leg(legs, k, u, last, out);
    // Donde sigue otra vía de otro ancho, se pasa de una a la otra de a poco.
    const metres = Math.abs(to[k] - from[k]) / 100 / ((k < last ? at[k + 1] : LEG) - at[k] || 1);
    for (let d = -1; d <= 1; d += 2) {
      const other = k + d;
      if (other < first[e] || other > last || way[other] < 0) continue;
      const seam = at[d > 0 ? other : k];
      const share = 0.5 - (Math.abs(seam - u) * metres) / cfg.join;
      if (share <= 0) continue;
      this.leg(legs, other, seam, last, _seam);
      for (let p = 0; p < PARTS; p++) out[p] += (_seam[p] - out[p]) * share;
    }
    return true;
  }

  /** Deja en cada tramo del tráfico los carriles que entran en su calzada: `ways` son los de ida y los de vuelta. */
  fitLanes(ways: readonly Uint8Array[]): void {
    for (const v of this.columns.lanes ?? []) for (const way of ways) way[v >> 3] = Math.min(way[v >> 3], v & 7);
  }

  /** Medidas de un trecho en `u` (de 0 a `LEG`, a lo largo de su tramo), con los lados del tramo. */
  private leg({ at, way, from, to }: Legs, k: number, u: number, last: number, out: Float32Array): void {
    const end = k < last ? at[k + 1] : LEG;
    this.section(way[k], (from[k] + ((to[k] - from[k]) * (u - at[k])) / (end - at[k] || 1)) / 100, out);
    if (to[k] >= from[k]) return;
    for (let p = 0; p < PARTS; p += 2) {
      const swap = out[p];
      out[p] = out[p + 1];
      out[p + 1] = swap;
    }
  }

  /** Las muestras de las calles de un tramo (su lugar en la lista del manifest), para mandarlas al worker. */
  tile(index: number): TileFit {
    const c = this.columns;
    const [a, b] = [c.rowStart[index], c.rowStart[index + 1]];
    const rows = new Int32Array((b - a) * TILE_ROW).fill(-1);
    let total = 0;
    for (let k = a; k < b; k++) if (c.rowWay[k] >= 0 && c.first[c.rowWay[k]] >= 0) total += c.count[c.rowWay[k]] * PARTS;
    const bytes = new Uint8Array(total);
    const plane = c.samples.length / PARTS;
    let at = 0;
    for (let k = a; k < b; k++) {
      const way = c.rowWay[k];
      if (way < 0 || c.first[way] < 0) continue;
      const n = c.count[way];
      rows.set([at, n], (k - a) * TILE_ROW);
      for (let p = 0; p < PARTS; p++) {
        bytes.set(c.samples.subarray(c.first[way] + p * plane, c.first[way] + p * plane + n), at);
        at += n;
      }
    }
    const pieceStart = new Int32Array(b - a + 1);
    for (let k = a; k < b; k++) pieceStart[k - a + 1] = pieceStart[k - a] + (c.rowWay[k] < 0 ? 0 : c.pieceStart[c.rowWay[k] + 1] - c.pieceStart[c.rowWay[k]]);
    const pieceAt = new Int32Array(pieceStart[b - a]);
    const piece = new Uint8Array(pieceStart[b - a]);
    for (let k = a; k < b; k++) {
      const way = c.rowWay[k];
      if (way < 0) continue;
      pieceAt.set(c.pieceAt.subarray(c.pieceStart[way], c.pieceStart[way + 1]), pieceStart[k - a]);
      piece.set(c.piece.subarray(c.pieceStart[way], c.pieceStart[way + 1]), pieceStart[k - a]);
    }
    return { step: cfg.step, rows, bytes, pieceStart, pieceAt, piece };
  }

  private grid(): SegmentGrid {
    if (this.roads) return this.roads;
    const { start, x, z, s } = this.columns;
    const STRIDE = 7;
    let segments = 0;
    for (let way = 0; way + 1 < start.length; way++) segments += Math.max(0, start[way + 1] - start[way] - 1);
    const data = new Float32Array(segments * STRIDE);
    let at = 0;
    for (let way = 0; way + 1 < start.length; way++) {
      for (let k = start[way]; k + 1 < start[way + 1]; k++) {
        data.set([x[k] / 100, z[k] / 100, x[k + 1] / 100, z[k + 1] / 100, way, s[k] / 100, s[k + 1] / 100], at);
        at += STRIDE;
      }
    }
    this.roads = new SegmentGrid(data, STRIDE, 24);
    return this.roads;
  }

  /** ¿Cae (x, z) en una calzada sin eje? */
  private inYard(x: number, z: number, pad: number): boolean {
    if (!this.yards) {
      const { ringStart, ringArea, ringXZ } = this.columns;
      this.yards = [];
      for (let k = 0; k + 1 < ringStart.length; k++) {
        const ring = Array.from(ringXZ.subarray(ringStart[k] * 2, ringStart[k + 1] * 2), (v) => v / 100);
        const area = (this.yards[ringArea[k]] ??= { rings: [], x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity });
        area.rings.push(ring);
        for (let p = 0; p < ring.length; p += 2) {
          area.x0 = Math.min(area.x0, ring[p]);
          area.x1 = Math.max(area.x1, ring[p]);
          area.z0 = Math.min(area.z0, ring[p + 1]);
          area.z1 = Math.max(area.z1, ring[p + 1]);
        }
      }
    }
    return this.yards.some((a) => {
      if (x < a.x0 - pad || x > a.x1 + pad || z < a.z0 - pad || z > a.z1 + pad) return false;
      return a.rings.filter((ring) => insideRing(ring, x, z)).length % 2 === 1 || a.rings.some((ring) => edgeDistance(ring, x, z) < pad);
    });
  }

  /** ¿Cae (x, z), con `pad` m alrededor, en la calzada de alguna calle de carros? */
  roadway(x: number, z: number, pad: number): boolean {
    if (this.inYard(x, z, pad)) return true;
    const grid = this.grid();
    const g = grid.data;
    let hit = false;
    const reach = 14;
    _corner.clear();
    grid.each(x - reach, z - reach, x + reach, z + reach, (o) => {
      if (hit) return;
      const [ex, ez, rx, rz] = [g[o + 2] - g[o], g[o + 3] - g[o + 1], x - g[o], z - g[o + 1]];
      const u = Math.min(1, Math.max(0, (rx * ex + rz * ez) / (ex * ex + ez * ez || 1)));
      const d = Math.hypot(rx - u * ex, rz - u * ez);
      if (d > reach) return;
      this.section(g[o + 4], g[o + 5] + u * (g[o + 6] - g[o + 5]), _other);
      const [left, right] = [_other[0] + _other[2], _other[1] + _other[3]];
      const sd = roadEdge(ex, ez, rx, rz, u, left, right);
      const radius = cornerOf(this.columns.priority[g[o + 4]]);
      if (sd < pad) hit = true;
      else if (sd < radius) _corner.add(0, sd, ex, ez, rx, rz, u, (right - left) / 2, radius);
    });
    if (!hit) _corner.round((_, d) => (hit = d < pad));
    return hit;
  }

  /** ¿Hay una vereda (de calle de carros) a menos de `pad` m de (x, z)? */
  sidewalkNear(x: number, z: number, pad = 1.5): boolean {
    const grid = this.grid();
    const g = grid.data;
    const reach = 18;
    let hit = false;
    grid.each(x - reach, z - reach, x + reach, z + reach, (o) => {
      if (hit) return;
      const [ex, ez, rx, rz] = [g[o + 2] - g[o], g[o + 3] - g[o + 1], x - g[o], z - g[o + 1]];
      const u = Math.min(1, Math.max(0, (rx * ex + rz * ez) / (ex * ex + ez * ez || 1)));
      const d = Math.hypot(rx - u * ex, rz - u * ez);
      if (d > reach || this.columns.priority[g[o + 4]] < cfg.minPriority) return;
      this.section(g[o + 4], g[o + 5] + u * (g[o + 6] - g[o + 5]), _other);
      const sd = roadEdge(ex, ez, rx, rz, u, _other[0] + _other[2], _other[1] + _other[3]);
      const walk = _other[4 + lastSide];
      if (walk > 0.3 && sd < walk + pad) hit = true;
    });
    return hit;
  }

  /**
   * LA regla para plantar algo en la calle (postes, semáforos, árboles, paradas, vendedores): dentro de la
   * vereda más cercana a (x, z), a `inset` m del bordillo, fuera de los pasos cebra y de las esquinas y sin
   * pisar ninguna calzada. Si justo ahí no cabe busca a lo largo de la vereda; si no hay lugar, null: no va.
   */
  spot(x: number, z: number, rules: SpotRules = {}): SidewalkSpot | null {
    const { inset, body, slide, reach, strip } = { ...cfg.placement, ...rules };
    const grid = this.grid();
    const g = grid.data;
    let best = reach;
    let found = -1;
    let at = 0;
    let side = 0;
    const far = 16;
    grid.each(x - far, z - far, x + far, z + far, (o) => {
      const [ex, ez, rx, rz] = [g[o + 2] - g[o], g[o + 3] - g[o + 1], x - g[o], z - g[o + 1]];
      const u = Math.min(1, Math.max(0, (rx * ex + rz * ez) / (ex * ex + ez * ez || 1)));
      const d = Math.hypot(rx - u * ex, rz - u * ez);
      if (d > far || this.columns.priority[g[o + 4]] < cfg.minPriority) return;
      const s = g[o + 5] + u * (g[o + 6] - g[o + 5]);
      this.section(g[o + 4], s, _section);
      const off = Math.abs(roadEdge(ex, ez, rx, rz, u, _section[0] + _section[2], _section[1] + _section[3]) - inset);
      if (off >= best) return;
      [best, found, at, side] = [off, o, s, lastSide];
    });
    if (found < 0) return null;
    const way = g[found + 4];
    for (let k = 0; k * 0.8 <= slide; k++) {
      for (const sign of k ? [1, -1] : [1]) {
        const spot = this.on(way, at + sign * k * 0.8, side, inset, body, strip);
        if (spot) return spot;
      }
    }
    return null;
  }

  /** El punto de la vereda de una vía en `s`, si ahí se puede plantar algo. */
  private on(way: number, at: number, side: number, inset: number, body: number, strip: number): SidewalkSpot | null {
    const c = this.columns;
    const [a, b] = [c.start[way], c.start[way + 1]];
    const cm = at * 100;
    if (cm < c.s[a] || cm > c.s[b - 1]) return null;
    this.section(way, at, _section);
    if (_section[4 + side] < inset + body) return null;
    const { crossing, corner } = cfg.placement;
    for (let m = c.markStart[way]; m < c.markStart[way + 1]; m++) {
      const half = c.markHalf[m];
      if (Math.abs(c.markAt[m] - cm) < (half ? half + corner * 100 : crossing * 100) + body * 100) return null;
    }
    let k = a;
    while (k + 2 < b && c.s[k + 1] < cm) k++;
    const [dx, dz] = [c.x[k + 1] - c.x[k], c.z[k + 1] - c.z[k]];
    const l = Math.hypot(dx, dz) || 1;
    const t = (cm - c.s[k]) / (c.s[k + 1] - c.s[k] || 1);
    // x = este, z = sur: a la derecha del dibujo queda (−dz, dx).
    const way1 = side ? 1 : -1;
    const [nx, nz] = [(-dz / l) * way1, (dx / l) * way1];
    const off = _section[side] + _section[2 + side] + inset;
    const [x, z] = [(c.x[k] + dx * t) / 100 + nx * off, (c.z[k] + dz * t) / 100 + nz * off];
    if (strip && this.roadway(x + nx * strip, z + nz * strip, 0)) return null;
    return this.roadway(x, z, body) ? null : { x, z, toStreet: Math.atan2(-nz, -nx) };
  }
}

/** Corre un punto de los datos (autos, postes, árboles) lo que diga su columna, en pasos de `step` m; falso si no va. */
export function nudge(column: Int8Array, k: number, out: { x: number; z: number }, step = cfg.nudge): boolean {
  if (column[k * 2] === GONE) return false;
  out.x += column[k * 2] * step;
  out.z += column[k * 2 + 1] * step;
  return true;
}
