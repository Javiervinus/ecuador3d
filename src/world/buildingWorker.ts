import { ShapeUtils, Vector2 } from 'three/webgpu';
import {
  BUILDING_STYLE,
  META_STRIDE,
  PORTAL_FLAG,
  ROOF_KIND,
  SEED_SPAN,
  SEED_STEPS,
  SHOP_FIELDS,
  SHOP_NAMED_FIELDS,
  SHOP_RECORDS,
  SHOP_TABLE,
  SURFACE,
  packShopMix,
} from '../formats/buildings';
import { RELIEF_TABLE, SHELL_STRIDE } from '../formats/relief';
import { type CityBlocks, splitBlocks } from './cityBlocks';
import { borrow } from '../core/ahead';
import { download } from '../core/retry';
import { type Rgb, type Vec3, edgeDistance, inPolygon, insideRing, lerp, palette, rand, reversedRing, signedArea } from './rings';
import pavement from '../../config/pavement.json';
import { Heightmap, type HeightPatch } from './heightmap';
import { type ReliefGeometry, ReliefMesh, buildDetail, buildShell, buildVolume, columns } from './relief/build';
import { flightBlocks, halfStoreyOf, liftOf } from './relief/hillside';
import { type Fence, type FenceBlock, FenceLines, buildFence, fenceBlocks, layFence } from './relief/fences';
import { type Bounds, type StreetSources, type Streets, loadStreets } from './relief/streets';
import { type Footprint, type ReliefSetup, type Subject, Surroundings, type Wall, compose, lanternLight, packPlan, wallsOf } from './relief/compose';
import type { DistrictStyle } from '../formats/districts';
import { type DistrictSetup, type FindDistrict, districtFinder, weighted } from './relief/districts';
import { type PitchedFrame, type RoofPlan, frameAt, pitchedFrame, pitchedWalls } from './relief/roofs';
import { type SkylinePart, splitByChunk } from './skylineParts';

/** Lo mínimo del ámbito de un worker (el proyecto compila con la lib DOM, no WebWorker). */
interface WorkerScope {
  onmessage: ((event: MessageEvent<BuildRequest>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}
const scope = self as unknown as WorkerScope;

/**
 * Worker: descarga un chunk de edificios (JSON del pipeline) y arma la geometría
 * (muros, losas planas con tanque de agua o techos de teja con alero) y los datos
 * de colisión, sin trabar el hilo principal.
 */

export interface BuildingStyle {
  highRiseThreshold: number;
  glassMinHeight: number;
  glassProbability: number;
  lowRisePalette: string[];
  highRisePalette: string[];
  /** Galpones: huella grande y baja (bodegas, fábricas, supermercados). */
  industrial: { minArea: number; maxHeight: number; palette: string[] };
  /** Filas de gradería de los estadios (lista "g" del chunk): color del concreto. */
  stands: { color: string };
  pitchedRoofs: { overhang: number; maxOverhangShare: number; thickness: number; minWall: number };
  waterTanks: {
    probability: number;
    maxBuildingHeight: number;
    minArea: number;
    radius: number[];
    height: number[];
    segments: number;
    margin: number;
    colors: string[];
  };
  /** Alto mínimo (m) para proyectar sombra en la cascada lejana (ver CityShadow.limitFar). */
  farShadowMinHeight: number;
  /** Barrios con su propia paleta (p. ej. Las Peñas), en el marco local. */
  zones: { x: number; z: number; radius: number; palette: string[] }[];
  /** Donde un monumento reemplaza al edificio de los datos (no se dibuja ni choca). */
  exclude: { x: number; z: number; radius: number }[];
  /** Lo mismo, en polígonos: una calle modelada con sus edificios (el centro de la huella adentro). */
  excludeAreas: { x: number; z: number }[][];
  /** Casas que se apoyan en un suelo propio (world/grounds/): un punto de adentro, la altura de ese suelo y, si solo espera al edificio de verdad, 1. */
  seats: number[][];
  /** Zonas sin tiendas ni letreros de barrio: el contorno de cada nivel y hasta cuántos metros de él. */
  quiet: { ring: [number, number][]; reach: number }[];
  /** Manzanas de edificios que los datos traen como una sola planta: ni galpón ni un solo muro. */
  blocks: CityBlocks | null;
  /**
   * Portales (galería en la planta baja): los edificios de al menos `minHeight` m y `minArea`
   * m² cuyo centro cae en el polígono (marco local), con esa probabilidad.
   */
  portales: { polygon: { x: number; z: number }[]; minHeight: number; minArea: number; probability: number };
  /**
   * Edificios medidos en fotos de la calle (world/photoFacades.ts): el de la huella que contiene el
   * punto (marco local) toma ese alto y ese color de muros, con techo plano y portal.
   */
  measured: { x: number; z: number; height: number; color: string; portal?: number }[];
  /** Edificios con volumen (portal, balcones, ventanas hundidas); null = ninguno. */
  relief: ReliefSetup | null;
  /** Cómo se construye en cada barrio; null = la paleta de la ciudad en todas partes. */
  districts: DistrictSetup | null;
  /**
   * Locales comerciales (listas "s" y "sn" del chunk, paso `shops`): ancho mínimo y máximo de una
   * crujía (m), cuántas crujías puede correrse un letrero si la suya ya está ocupada, letras de la
   * fuente de los letreros (en el orden de sus índices), tipo de la config del juego de cada tipo
   * del pipeline (el mismo índice que en manifest.shops.kinds; -1 si no está) y tipos de los
   * locales de los portales sin datos (empacados como en la tabla). `scarce`: qué parte de los locales
   * sin nombre puede ser de cada uno de estos tipos (uno de verdad no llena la cuadra); el resto, `filler`.
   */
  shops: { width: number[]; maxShift: number; letters: string[]; longest: number; kinds: number[]; fallback: number; scarce: Record<number, number>; filler: number };
}

/** Lo primero que recibe un worker: el estilo de toda la ciudad (una sola vez, que es grande). */
export interface SetupRequest {
  setup: BuildingStyle;
  /** La grilla de los tramos. */
  grid: Grid;
}

export interface Grid {
  size: number;
  xmin: number;
  zmin: number;
}

export interface BuildRequest {
  id: number;
  url: string;
  /** Archivos de los tramos vecinos: sin ellos, un muro del borde no sabe qué tiene enfrente. */
  beside?: string[];
  /** Por dónde pasan calles, veredas y puentes: las cercas no los pisan. */
  streets?: StreetSources;
  /** Alturas del terreno del tramo y sus bordes: puertas y ventanas nacen sobre la vereda. */
  terrain?: HeightPatch;
}

/** Las piezas de los edificios de una celda ("i,j") de un tramo ya armado por este mismo worker. */
export interface DetailRequest {
  id: number;
  url: string;
  cell: string;
  level: 'volume' | 'near';
}

/** El tramo se fue: el worker olvida cómo eran sus edificios con volumen. */
export interface ForgetRequest {
  forget: string;
}

/** Portal de un edificio, para las colisiones: hasta qué altura está abierto, su planta baja y sus columnas. */
export interface ArcadeShape {
  building: number;
  top: number;
  ring: number[];
  /** x, z y medio ancho de cada columna. */
  columns: number[];
}

/** Lo que un tramo trae de sus edificios con volumen. */
export interface ReliefResult {
  /** Los edificios lisos: primero los que dan sombra de lejos, y los de cada celda seguidos. */
  shell: ReliefGeometry;
  /** Por tanda de `shell`: primer índice, su celda en `far` y si da sombra de lejos (SHELL_STRIDE valores), con centinela final. */
  shells: Uint32Array;
  table: Uint16Array;
  /** Celdas ("i,j") de relief.far.cell y de relief.near.cell metros que tienen edificios. */
  far: string[];
  near: string[];
  arcades: ArcadeShape[];
  /** Las cercas, como obstáculos. */
  blocks: FenceBlock[];
  /** Faroles de las fachadas, LANTERN_STRIDE valores cada uno. */
  lanterns: number[];
}

export interface BuildResult {
  id: number;
  ok: true;
  positions: Float32Array;
  facade: Float32Array;
  tint: Uint8Array;
  index: Uint32Array;
  /** Por edificio, META_STRIDE floats (ver formats/buildings.ts). */
  meta: Float32Array;
  /** Coordenadas x,z de todos los anillos de colisión, concatenadas. */
  ringCoords: Float32Array;
  /** Inicio (en floats) de cada anillo dentro de ringCoords, con centinela final. */
  ringStarts: Uint32Array;
  /** Primer anillo de cada edificio, con centinela final. */
  buildingRings: Uint32Array;
  /**
   * La geometría va de los edificios más altos a los más bajos: los primeros `farShadowCount`
   * índices son los de al menos `farShadowMinHeight` m (los que hacen sombra de lejos).
   */
  farShadowCount: number;
  /** Tabla de locales (RGBA16UI de SHOP_TABLE.width texels de ancho) o null si no hay locales. */
  shops: Uint16Array | null;
  /** Edificios con locales, con letrero y los que se quedaron sin lugar en la tabla (para el banco). */
  shopStats: { records: number; named: number; dropped: number };
  relief: ReliefResult | null;
}

/** Un grupo del horizonte lejano, ya separado por tramo y nivel. */
export interface SkylineResult {
  id: number;
  ok: true;
  parts: SkylinePart[];
  shops: Uint16Array | null;
}

export interface DetailResult {
  id: number;
  ok: true;
  detail: ReliefGeometry;
  /** Primeros índices que proyectan sombra de lejos (ver BuildResult.farShadowCount). */
  farShadowCount: number;
}


export interface BuildError {
  id: number;
  ok: false;
  error: string;
}

type RawBuilding = [number, number, number, number[], ...number[][]];
/** Índice del edificio en el chunk, tipo (ROOF_KIND), ángulo de la cumbrera, pendiente (tangente), altura de la cumbrera. */
type RawRoof = [number, number, number, number, number];
const UP: Vec3 = [0, 1, 0];
const DOWN: Vec3 = [0, -1, 0];

/** Salt de rand() para el ancho de las crujías de locales de un edificio. */
const SHOP_WIDTH_SALT = 12;
const SHOP_SHARE_SALT = 13;
/** A qué distancia (m) del primer vértice de su huella puede quedar el punto de un edificio medido. */
const MEASURED_REACH = 150;

/** Array que crece sin copiar en cada push (se recorta al final). */
class Grow<T extends Float32Array | Uint32Array | Uint16Array | Uint8Array> {
  data: T;
  length = 0;
  constructor(private readonly make: (n: number) => T) {
    this.data = make(4096);
  }
  push(...values: number[]): void {
    if (this.length + values.length > this.data.length) {
      const next = this.make(Math.max(this.data.length * 2, this.length + values.length));
      next.set(this.data);
      this.data = next;
    }
    for (const v of values) this.data[this.length++] = v;
  }
  trimmed(): T {
    return this.data.slice(0, this.length) as T;
  }
}

/** Geometría del chunk: vértices con atributos de fachada y tinte de la pieza en curso. */
class MeshBuilder {
  readonly positions = new Grow((n) => new Float32Array(n));
  readonly facade = new Grow((n) => new Float32Array(n));
  readonly tint = new Grow((n) => new Uint8Array(n));
  readonly index = new Grow((n) => new Uint32Array(n));
  private count = 0;
  color: Rgb = [0, 0, 0];
  style = 0;
  /** Alto del muro de la pieza en curso (aFacade.z): las ventanas se dibujan solo debajo. */
  height = 0;
  /** Azar del edificio en curso, en [0, SEED_SPAN): va en la parte fraccionaria de aFacade.w. */
  seed = 0;
  /** Horizonte lejano: "c" del edificio en curso (2·chunk + nivel), en cada vértice (null = no se anota). */
  readonly chunks: Grow<Uint16Array> | null;
  chunk = 0;
  /** Muros exteriores del edificio en curso, con su u (para ubicar los locales); null = no se anotan. */
  segments: WallSegment[] | null = null;

  constructor(trackChunks: boolean) {
    this.chunks = trackChunks ? new Grow((n) => new Uint16Array(n)) : null;
  }

  vertex(x: number, y: number, z: number, u: number, v: number, surface: number): number {
    this.positions.push(x, y, z);
    this.facade.push(u, v, this.height, surface + this.seed);
    this.tint.push(this.color[0], this.color[1], this.color[2], this.style);
    this.chunks?.push(this.chunk);
    return this.count++;
  }

  /** Triángulo con la cara visible hacia `out` (se invierte el orden si hace falta). */
  tri(a: number, b: number, c: number, out: Vec3): void {
    const p = this.positions.data;
    const ux = p[b * 3] - p[a * 3];
    const uy = p[b * 3 + 1] - p[a * 3 + 1];
    const uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3];
    const vy = p[c * 3 + 1] - p[a * 3 + 1];
    const vz = p[c * 3 + 2] - p[a * 3 + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    if (nx * out[0] + ny * out[1] + nz * out[2] >= 0) this.index.push(a, b, c);
    else this.index.push(a, c, b);
  }

  /** Polígono convexo plano (en abanico) mirando hacia `out`. */
  polygon(points: Vec3[], surface: number, out: Vec3): void {
    const ids = points.map(([x, y, z]) => this.vertex(x, y, z, 0, 0, surface));
    for (let k = 1; k + 1 < ids.length; k++) this.tri(ids[0], ids[k], ids[k + 1], out);
  }

  /** Muro vertical de A a B, desde y0 hasta un tope que puede variar (hastial). */
  wall(a: [number, number], b: [number, number], y0: number, topA: number, topB: number, u0: number, u1: number, out: Vec3): void {
    this.segments?.push({ ax: a[0], az: a[1], bx: b[0], bz: b[1], u0, u1 });
    const a0 = this.vertex(a[0], y0, a[1], u0, 0, SURFACE.wall);
    const b0 = this.vertex(b[0], y0, b[1], u1, 0, SURFACE.wall);
    const b1 = this.vertex(b[0], topB, b[1], u1, topB - y0, SURFACE.wall);
    const a1 = this.vertex(a[0], topA, a[1], u0, topA - y0, SURFACE.wall);
    this.tri(a0, b0, b1, out);
    this.tri(a0, b1, a1, out);
  }
}

/** Un muro exterior del edificio en curso, de a a b, con la u (perímetro) de sus extremos. */
interface WallSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  u0: number;
  u1: number;
}

/** Muros seguidos que casi no doblan: un letrero cabe entre las crujías `lo` y `hi`. */
interface Plane {
  parts: WallSegment[];
  lo: number;
  hi: number;
}

/** Hasta cuánto (coseno) pueden doblar dos muros para contar como el mismo plano. */
const SAME_PLANE = Math.cos((10 * Math.PI) / 180);

function planesOf(segments: WallSegment[], width: number): Plane[] {
  const planes: Plane[] = [];
  let last: WallSegment | null = null;
  for (const s of segments) {
    const [x0, z0, x1, z1] = last ? [last.bx - last.ax, last.bz - last.az, s.bx - s.ax, s.bz - s.az] : [0, 0, 0, 0];
    const straight = last && Math.abs(s.u0 - last.u1) < 1e-3 && x0 * x1 + z0 * z1 > SAME_PLANE * Math.hypot(x0, z0) * Math.hypot(x1, z1);
    if (straight) planes[planes.length - 1].parts.push(s);
    else planes.push({ parts: [s], lo: 0, hi: -1 });
    last = s;
  }
  for (const p of planes) {
    p.lo = Math.max(0, Math.ceil(p.parts[0].u0 / width - 1e-6));
    p.hi = Math.floor(p.parts[p.parts.length - 1].u1 / width + 1e-6) - 1;
  }
  return planes;
}

/**
 * Un edificio con locales, antes de empacar la tabla: ancho de sus crujías (cm), si todas son
 * locales, tipos de los genéricos (empacados) y sus crujías (4 valores cada una: código, índice
 * del letrero en "sn", 0 y variante), o null si todas son genéricas.
 */
interface ShopRecord {
  width: number;
  full: boolean;
  mix: number;
  bays: Uint16Array | null;
}

/** Variante de un letrero (16 bits, FNV-1a): el mismo nombre, el mismo color en toda la ciudad. */
function signVariant(text: string): number {
  let h = 0x811c9dc5;
  for (let k = 0; k < text.length; k++) {
    h ^= text.charCodeAt(k);
    h = Math.imul(h, 0x01000193);
  }
  return (h ^ (h >>> 16)) & 0xffff;
}

/**
 * Parte fraccionaria de aFacade.w de un edificio: su registro en la tabla de locales y su azar en
 * pasos de 1/SEED_STEPS (ver SURFACE en formats/buildings.ts: exacto en un float32).
 */
function facadeSeed(record: number, random: number): number {
  const q = Math.min(SEED_STEPS - 1, Math.floor(random * SEED_STEPS));
  return (SEED_SPAN * (record * SEED_STEPS + q)) / (SHOP_RECORDS * SEED_STEPS);
}

/** Índices de 16 bits de la tabla: hasta aquí llegan los texels que se pueden nombrar. */
const SHOP_TABLE_TEXELS = 1 << 16;

/** Tabla de locales de un chunk (formato en formats/buildings.ts → SHOP_TABLE). */
class ShopTable {
  private readonly records: ShopRecord[] = [];
  private readonly glyphOf: Map<string, number>;
  private readonly space: number;
  /** Negocios con letrero ubicados y edificios que se quedaron sin locales por falta de lugar. */
  named = 0;
  dropped = 0;

  constructor(
    private readonly style: BuildingStyle['shops'],
    private readonly signs: string[],
  ) {
    this.glyphOf = new Map(style.letters.map((ch, k) => [ch, k]));
    this.space = this.glyphOf.get(' ') ?? 0;
  }

  get size(): number {
    return this.records.length;
  }

  /** Registro para el próximo edificio con locales (0 si ya no caben: queda sin locales). */
  reserve(): number {
    if (this.records.length + 1 >= SHOP_RECORDS) {
      this.dropped++;
      return 0;
    }
    this.records.push({ width: 0, full: false, mix: 0, bays: null });
    return this.records.length;
  }

  /**
   * Llena el registro `record`: crujías de `width` m a lo largo de los muros (`perimeter` m en
   * total, u continua); cada negocio de `entry` (lista "s") en la crujía más cercana a su punto
   * sobre `segments` (sus muros exteriores), entera en ese muro (hasta `maxShift` crujías más allá
   * si ya está ocupada) o en el más largo; el que no cabe no se pone; el resto, locales genéricos si `full` o sin local.
   * Devuelve los tramos del perímetro (u0, u1 seguidos) de los que ubicó, si no son todos locales.
   */
  fill(
    record: number,
    width: number,
    perimeter: number,
    full: boolean,
    mix: number,
    entry: number[] | undefined,
    segments: WallSegment[],
  ): number[] {
    const spans: number[] = [];
    const r = this.records[record - 1];
    r.width = Math.round(width * 100);
    r.full = full;
    r.mix = mix;
    // El mismo ancho (redondeado a cm) que usa el shader.
    const w = r.width / 100;
    const count = Math.max(1, Math.ceil(perimeter / w));
    const named = entry ? (entry.length - SHOP_FIELDS) / SHOP_NAMED_FIELDS : 0;
    const planes = planesOf(segments, w);
    // Las crujías que doblan una esquina no llevan local: su letrero saldría partido.
    const whole = new Uint8Array(count);
    for (const { lo, hi } of planes) whole.fill(1, lo, Math.max(lo, Math.min(count, hi + 1)));
    if (named === 0 && full && whole.every((v) => v === 1)) return spans;
    if (count >= SHOP_TABLE.full) {
      this.dropped++;
      return spans;
    }
    const bays = new Uint16Array(count * 4);
    if (full) for (let b = 0; b < count; b++) if (whole[b]) bays[b * 4] = SHOP_TABLE.bay.generic;
    const free = (b: number): boolean => bays[b * 4] < SHOP_TABLE.bay.named;
    const shift = this.style.maxShift;
    const search = (start: number, lo: number, hi: number): number => {
      for (let d = 0; d <= shift; d++) {
        if (start + d <= hi && free(start + d)) return start + d;
        if (d > 0 && start - d >= lo && free(start - d)) return start - d;
      }
      return -1;
    };
    for (let k = 0; entry && k < named; k++) {
      const f = SHOP_FIELDS + k * SHOP_NAMED_FIELDS;
      const kind = this.style.kinds[entry[f + 2]] ?? -1;
      const text = this.signs[entry[f + 3]];
      if (kind < 0 || !text) continue;
      // El muro más cercano al negocio y dónde cae sobre él.
      let best: Plane | null = null;
      let bestD = Infinity;
      let bestU = 0;
      for (const s of planes) {
        for (const part of s.parts) {
          const ex = part.bx - part.ax;
          const ez = part.bz - part.az;
          const len2 = ex * ex + ez * ez;
          const t = len2 > 0 ? Math.min(1, Math.max(0, ((entry[f] - part.ax) * ex + (entry[f + 1] - part.az) * ez) / len2)) : 0;
          const d = Math.hypot(entry[f] - part.ax - t * ex, entry[f + 1] - part.az - t * ez);
          if (d < bestD) {
            bestD = d;
            best = s;
            bestU = part.u0 + t * (part.u1 - part.u0);
          }
        }
      }
      if (!best) continue;
      const { lo, hi } = best;
      let bay = lo <= hi ? search(Math.min(hi, Math.max(lo, Math.floor(bestU / w))), lo, hi) : -1;
      // Un letrero vive en un solo plano: si en su muro no cabe entero, pasa al más largo.
      if (bay < 0) {
        const longest = planes.reduce((a, b) => (b.hi - b.lo > a.hi - a.lo ? b : a));
        if (longest.lo <= longest.hi) bay = search(longest.lo, longest.lo, longest.hi);
      }
      if (bay < 0) continue;
      bays.set([SHOP_TABLE.bay.named + kind, entry[f + 3], 0, signVariant(text)], bay * 4);
      if (!full) spans.push(bay * w, (bay + 1) * w);
      this.named++;
    }
    r.bays = bays;
    return spans;
  }

  /** Letras de un letrero como índices de la fuente (lo que no está, espacio). */
  private glyphs(text: string): number[] {
    return [...text].map((ch) => this.glyphOf.get(ch) ?? this.space);
  }

  /**
   * La tabla como datos de una textura RGBA16UI (null si no hay locales). Si los índices de 16
   * bits no alcanzan, los edificios que ya no caben se quedan sin locales.
   */
  pack(): Uint16Array | null {
    if (!this.records.length) return null;
    const names = new Map<number, number>();
    const start: number[] = [];
    let texel = 1 + this.records.length;
    for (const r of this.records) {
      if (!r.bays) {
        start.push(0);
        continue;
      }
      const count = r.bays.length / 4;
      const fresh = new Map<number, number>();
      let need = count;
      for (let b = 0; b < count; b++) {
        const sign = r.bays[b * 4 + 1];
        if (r.bays[b * 4] >= SHOP_TABLE.bay.named && !names.has(sign) && !fresh.has(sign)) {
          const size = Math.ceil(this.glyphs(this.signs[sign]).length / SHOP_TABLE.glyphs);
          fresh.set(sign, need);
          need += size;
        }
      }
      if (texel + need > SHOP_TABLE_TEXELS) {
        // Sin lugar: una sola crujía, el texel 0 (sin local).
        r.bays = null;
        start.push(-1);
        this.dropped++;
        continue;
      }
      start.push(texel);
      for (const [sign, offset] of fresh) names.set(sign, texel + offset);
      texel += need;
    }
    const width = SHOP_TABLE.width;
    const data = new Uint16Array(Math.ceil(texel / width) * width * 4);
    this.records.forEach((r, i) => {
      const header = (1 + i) * 4;
      if (start[i] < 0) {
        data.set([0, 1, r.width, r.mix], header);
        return;
      }
      const count = r.bays ? r.bays.length / 4 : 0;
      data.set([start[i], count | (r.full && count ? SHOP_TABLE.full : 0), r.width, r.mix], header);
      for (let b = 0; r.bays && b < count; b++) {
        const o = (start[i] + b) * 4;
        const code = r.bays[b * 4];
        data[o] = code;
        if (code < SHOP_TABLE.bay.named) continue;
        const sign = r.bays[b * 4 + 1];
        data[o + 1] = names.get(sign) ?? 0;
        data[o + 2] = [...this.signs[sign]].length;
        data[o + 3] = r.bays[b * 4 + 3];
      }
    });
    // Letreros: SHOP_TABLE.glyphs letras por texel, dos por canal (la primera en el byte bajo).
    for (const [sign, first] of names) {
      const glyphs = this.glyphs(this.signs[sign]);
      if (glyphs.length > this.style.longest) console.warn('[buildings] letrero cortado: pasa de facade.shops.lettering.longest (config/buildings.json)', this.signs[sign]);
      glyphs.forEach((g, k) => {
        const channel = (first + Math.floor(k / SHOP_TABLE.glyphs)) * 4 + ((k % SHOP_TABLE.glyphs) >> 1);
        data[channel] |= g << (8 * (k & 1));
      });
    }
    return data;
  }
}

interface Collision {
  rings: number[][];
  meta: number[];
}

/**
 * Casa con techo de teja: muros en un rectángulo metido bajo el alero y techo a dos
 * aguas (hastiales en los extremos) o a cuatro aguas, con canto y cara inferior.
 * El rectángulo sale de proyectar la huella sobre la dirección de la cumbrera.
 */
function pitchedHouse(m: MeshBuilder, y0: number, f: PitchedFrame, color: Rgb, style: BuildingStyle): Collision {
  const { cx, cz, ax, az, hip, slope, edge, eave, overhang, halfWidth: W, halfLength: L } = f;
  const pr = style.pitchedRoofs;
  const nx = -az;
  const nz = ax;
  const halfRidge = hip ? Math.max(0, L - W) : L;
  const roofY = (u: number, v: number): number =>
    edge + slope * (hip ? Math.min(W - Math.abs(u), L - Math.abs(v)) : W - Math.abs(u));
  const world = (u: number, v: number): [number, number] => frameAt(f, u, v);
  const at = (u: number, v: number, y: number): Vec3 => [cx + u * nx + v * ax, y, cz + u * nz + v * az];
  const dir = (u: number, v: number): Vec3 => [u * nx + v * ax, 0, u * nz + v * az];

  m.color = color;
  m.style = BUILDING_STYLE.house;
  m.height = eave - y0;

  // Muros: rectángulo metido bajo el alero; en los testeros de dos aguas el tope sube hasta la cumbrera.
  const wi = W - overhang;
  const li = L - overhang;
  const corners: [number, number][] = [
    [-wi, -li],
    [wi, -li],
    [wi, li],
    [-wi, li],
  ];
  let perimeter = 0;
  for (let k = 0; k < 4; k++) {
    const [u0, v0] = corners[k];
    const [u1, v1] = corners[(k + 1) % 4];
    const pts: [number, number][] = !hip && v0 === v1 ? [[u0, v0], [0, v0], [u1, v1]] : [[u0, v0], [u1, v1]];
    const out = dir((u0 + u1) / 2, (v0 + v1) / 2);
    for (let s = 0; s + 1 < pts.length; s++) {
      const [pu, pv] = pts[s];
      const [qu, qv] = pts[s + 1];
      const len = Math.hypot(qu - pu, qv - pv);
      m.wall(world(pu, pv), world(qu, qv), y0, roofY(pu, pv), roofY(qu, qv), perimeter, perimeter + len, out);
      perimeter += len;
    }
  }

  // Techo: las aguas miran hacia arriba (foto satelital); la cara inferior, un poco más abajo.
  const faces: [number, number][][] = [
    [
      [0, -halfRidge],
      [0, halfRidge],
      [W, L],
      [W, -L],
    ],
    [
      [0, halfRidge],
      [0, -halfRidge],
      [-W, -L],
      [-W, L],
    ],
  ];
  if (hip) {
    faces.push(
      [
        [0, halfRidge],
        [-W, L],
        [W, L],
      ],
      [
        [0, -halfRidge],
        [W, -L],
        [-W, -L],
      ],
    );
  }
  for (const face of faces) {
    m.polygon(
      face.map(([u, v]) => at(u, v, roofY(u, v))),
      SURFACE.roof,
      UP,
    );
    m.polygon(
      face.map(([u, v]) => at(u, v, roofY(u, v) - pr.thickness)),
      SURFACE.trim,
      DOWN,
    );
  }

  // Canto del techo alrededor del borde (en dos aguas sigue la pendiente del testero).
  const outline: [number, number][] = hip
    ? [
        [-W, -L],
        [W, -L],
        [W, L],
        [-W, L],
      ]
    : [
        [-W, -L],
        [0, -L],
        [W, -L],
        [W, L],
        [0, L],
        [-W, L],
      ];
  for (let k = 0; k < outline.length; k++) {
    const [pu, pv] = outline[k];
    const [qu, qv] = outline[(k + 1) % outline.length];
    const yp = roofY(pu, pv);
    const yq = roofY(qu, qv);
    m.polygon(
      [at(pu, pv, yp), at(qu, qv, yq), at(qu, qv, yq - pr.thickness), at(pu, pv, yp - pr.thickness)],
      SURFACE.trim,
      dir((pu + qu) / 2, (pv + qv) / 2),
    );
  }

  return pitchedCollision(y0, f);
}

/** Un techo inclinado para las colisiones: sus muros, y sus aguas para caminarlo. */
function pitchedCollision(y0: number, f: PitchedFrame): Collision {
  const ring = pitchedWalls(f);
  const { minX, maxX, minZ, maxZ } = boundsOf(ring);
  const kind = f.hip ? ROOF_KIND.hip : ROOF_KIND.gable;
  return { rings: [ring], meta: [y0, f.top, minX, maxX, minZ, maxZ, kind, f.cx, f.cz, f.ax, f.az, f.halfWidth, f.halfLength, f.slope, f.edge] };
}

/** Tanque de agua sobre una losa: cerca de una esquina, donde quepa entero. */
function waterTank(m: MeshBuilder, ring: number[], y1: number, seed: number, area: number, style: BuildingStyle): void {
  const t = style.waterTanks;
  if (area < t.minArea || rand(seed, 7) >= t.probability) return;
  const radius = lerp(t.radius[0], t.radius[1], rand(seed, 8));
  const height = lerp(t.height[0], t.height[1], rand(seed, 9));
  const n = ring.length / 2;
  const clear = radius + t.margin;
  const first = Math.floor(rand(seed, 10) * n);
  for (let k = 0; k < n; k++) {
    const i = (first + k) % n;
    const prev = (i + n - 1) % n;
    const next = (i + 1) % n;
    const vx = ring[i * 2];
    const vz = ring[i * 2 + 1];
    const ax = ring[prev * 2] - vx;
    const az = ring[prev * 2 + 1] - vz;
    const bx = ring[next * 2] - vx;
    const bz = ring[next * 2 + 1] - vz;
    const la = Math.hypot(ax, az);
    const lb = Math.hypot(bx, bz);
    // Sobre la bisectriz de la esquina, a `clear` de los dos muros que la forman: t = clear / sen(ángulo).
    const sin = Math.abs(ax * bz - az * bx) / (la * lb);
    if (!(sin > 0)) continue;
    const step = clear / sin;
    const px = vx + (ax / la + bx / lb) * step;
    const pz = vz + (az / la + bz / lb) * step;
    if (!insideRing(ring, px, pz) || edgeDistance(ring, px, pz) < clear) continue;
    const colors = palette(t.colors);
    m.color = colors[seed % colors.length];
    m.style = BUILDING_STYLE.fixture;
    m.height = height;
    const rim: [number, number][] = [];
    for (let s = 0; s < t.segments; s++) {
      const a = (s / t.segments) * Math.PI * 2;
      rim.push([px + Math.cos(a) * radius, pz + Math.sin(a) * radius]);
    }
    for (let s = 0; s < t.segments; s++) {
      const a = rim[s];
      const b = rim[(s + 1) % t.segments];
      m.wall(a, b, y1, y1 + height, y1 + height, 0, 0, [(a[0] + b[0]) / 2 - px, 0, (a[1] + b[1]) / 2 - pz]);
    }
    m.polygon(
      rim.map(([x, z]) => [x, y1 + height, z]),
      SURFACE.wall,
      UP,
    );
    return;
  }
}

function boundsOf(ring: number[]): Omit<Footprint, 'ring'> {
  const out = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (let k = 0; k < ring.length; k += 2) {
    out.minX = Math.min(out.minX, ring[k]);
    out.maxX = Math.max(out.maxX, ring[k]);
    out.minZ = Math.min(out.minZ, ring[k + 1]);
    out.maxZ = Math.max(out.maxZ, ring[k + 1]);
  }
  return out;
}

const footprints = (raw: RawBuilding[]): Footprint[] => raw.map((b) => ({ ring: b[3], ...boundsOf(b[3]) }));

/** Tramos ya leídos, por archivo: cada uno sirve para sí mismo y para sus ocho vecinos. */
const seen = new Map<string, Footprint[]>();
const SEEN_FILES = 64;

/** Cuánto afuera de un tramo se buscan edificios que tapen sus muros (m). */
const BESIDE_REACH = 10;

/** Recuerda de un tramo solo las huellas del borde: es lo que un vecino puede necesitar. */
function remember(url: string, own: Footprint[], { size, xmin, zmin }: Grid): Footprint[] {
  const r = BESIDE_REACH;
  const edge = own.filter((f) => {
    const x = xmin + Math.floor(((f.minX + f.maxX) / 2 - xmin) / size) * size;
    const z = zmin + Math.floor(((f.minZ + f.maxZ) / 2 - zmin) / size) * size;
    return f.minX < x + r || f.maxX > x + size - r || f.minZ < z + r || f.maxZ > z + size - r;
  });
  seen.delete(url);
  seen.set(url, edge);
  if (seen.size > SEEN_FILES) seen.delete(seen.keys().next().value!);
  return edge;
}

/** Las huellas de los tramos vecinos que están cerca del borde de éste. Un vecino que no se pudo bajar cuenta como vacío. */
async function footprintsBeside(raw: RawBuilding[], urls: string[], grid: Grid): Promise<Footprint[]> {
  const own = boundsOf(footprints(raw).flatMap((f) => [f.minX, f.minZ, f.maxX, f.maxZ]));
  const files = await Promise.all(
    urls.map(async (url) => {
      const known = seen.get(url);
      if (known) return known;
      try {
        const res = await download(url);
        return remember(url, footprints(((await res.json()) as { b: RawBuilding[] }).b), grid);
      } catch (err) {
        console.warn('[buildings] tramo vecino', url, err);
        return [];
      }
    }),
  );
  const r = BESIDE_REACH;
  return files.flatMap((list) => list.filter((f) => f.maxX > own.minX - r && f.minX < own.maxX + r && f.maxZ > own.minZ - r && f.minZ < own.maxZ + r));
}

/** El pedazo de un polígono convexo entre `from` y `to` metros a lo largo de (tx, tz). */
function slice(ring: number[], tx: number, tz: number, from: number, to: number): number[] {
  const cut = (input: number[], sign: number, limit: number): number[] => {
    const out: number[] = [];
    const n = input.length / 2;
    const side = (k: number): number => sign * (input[k * 2] * tx + input[k * 2 + 1] * tz - limit);
    for (let k = 0; k < n; k++) {
      const j = (k + 1) % n;
      const [a, b] = [side(k), side(j)];
      if (a >= 0) out.push(input[k * 2], input[k * 2 + 1]);
      if (a >= 0 !== b >= 0) {
        const t = a / (a - b);
        out.push(lerp(input[k * 2], input[j * 2], t), lerp(input[k * 2 + 1], input[j * 2 + 1], t));
      }
    }
    return out;
  };
  return cut(cut(ring, 1, from), -1, to);
}

const isConvex = (ring: number[]): boolean => {
  const n = ring.length / 2;
  const turn = Math.sign(signedArea(ring));
  for (let k = 0; k < n; k++) {
    const [i, j] = [((k + 1) % n) * 2, ((k + 2) % n) * 2];
    const cross = (ring[i] - ring[k * 2]) * (ring[j + 1] - ring[i + 1]) - (ring[i + 1] - ring[k * 2 + 1]) * (ring[j] - ring[i]);
    if (cross * turn < -0.5) return false;
  }
  return true;
};

const ROW_SALT = { split: 81, lot: 82, step: 83 } as const;

/**
 * Los datos traen muchas filas de casas pegadas como una sola huella ancha y baja: la parte en lotes, cada uno
 * con su propio azar (color, techo, ventanas) y un alto apenas distinto. Los lotes nuevos van al final de `raw`:
 * los índices de las demás listas del tramo siguen valiendo.
 */
function splitRows(
  raw: RawBuilding[],
  taken: Set<number>,
  measured: unknown[],
  cfg: ReliefSetup['cfg']['rows'],
  find: FindDistrict,
): void {
  const count = raw.length;
  for (let b = 0; b < count; b++) {
    const [y0, y1, seed, ring, ...holes] = raw[b];
    if (taken.has(b) || measured[b] || holes.length || y1 - y0 > cfg.maxHeight || ring.length > 16) continue;
    let [best, tx, tz] = [0, 1, 0];
    for (let k = 0; k < ring.length; k += 2) {
      const m = (k + 2) % ring.length;
      const len = Math.hypot(ring[m] - ring[k], ring[m + 1] - ring[k + 1]);
      if (len > best) [best, tx, tz] = [len, (ring[m] - ring[k]) / len, (ring[m + 1] - ring[k + 1]) / len];
    }
    if (best < cfg.front || Math.abs(signedArea(ring)) > cfg.maxArea || !isConvex(ring)) continue;
    const { style } = find(ring[0], ring[1], seed);
    if (rand(seed, ROW_SALT.split) >= style.rows) continue;
    let [lo, hi, near, far] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let k = 0; k < ring.length; k += 2) {
      const [u, v] = [ring[k] * tx + ring[k + 1] * tz, ring[k + 1] * tx - ring[k] * tz];
      [lo, hi, near, far] = [Math.min(lo, u), Math.max(hi, u), Math.min(near, v), Math.max(far, v)];
    }
    if (far - near < cfg.depth) continue;
    const lots = Math.round((hi - lo) / lerp(cfg.lot[0], cfg.lot[1], rand(seed, ROW_SALT.lot)));
    if (lots < 2) continue;
    // Los lotes no son todos iguales: cada corte se corre un poco.
    const cuts = Array.from({ length: lots + 1 }, (_, k) =>
      lo + ((hi - lo) * (k + (k > 0 && k < lots ? (rand(seed, 200 + k) - 0.5) * 0.3 : 0))) / lots);
    for (let k = 0; k < lots; k++) {
      const part = slice(ring, tx, tz, cuts[k], cuts[k + 1]);
      if (part.length < 6) continue;
      const own = k ? (seed + k * 7919) % 1000003 : seed;
      const lot: RawBuilding = [y0, y1 + (rand(own, ROW_SALT.step) - 0.5) * cfg.step, own, part];
      if (k) raw.push(lot);
      else raw[b] = lot;
    }
  }
}

/** Datos de colisión de un edificio de losa plana (ver META_STRIDE). */
function flatMeta(ring: number[], y0: number, y1: number): number[] {
  const { minX, maxX, minZ, maxZ } = boundsOf(ring);
  const meta = new Array<number>(META_STRIDE).fill(0);
  meta.splice(0, 7, y0, y1, minX, maxX, minZ, maxZ, ROOF_KIND.flat);
  return meta;
}

/** El edificio medido en fotos que corresponde a una huella (ver BuildingStyle.measured). */
function measuredFor(ring: number[], style: BuildingStyle): BuildingStyle['measured'][number] | undefined {
  // Primero de lejos: casi ningún edificio de la ciudad tiene uno cerca.
  return style.measured.find((p) => Math.hypot(p.x - ring[0], p.z - ring[1]) < MEASURED_REACH && insideRing(ring, p.x, p.z));
}

/**
 * `chunks`: el "c" de cada edificio (solo en los grupos del horizonte lejano); `shops` y `signs`:
 * listas "s" y "sn" del chunk (locales comerciales, ver formats/buildings.ts).
 */
function build(
  data: RawBuilding[],
  roofs: RawRoof[],
  style: BuildingStyle,
  chunks?: number[],
  stands: number[] = [],
  shops: number[][] = [],
  signs: string[] = [],
  beside: Footprint[] = [],
  streets: Streets | null = null,
  terrain: Heightmap | null = null,
): Omit<BuildResult, 'id' | 'ok'> & { memory: Remembered | null; chunk?: Uint16Array } {
  // De lejos (los grupos del horizonte) no hay volumen que se note.
  const relief = chunks === undefined ? style.relief : null;
  const measured = data.map((b) => measuredFor(b[3], style));
  const raw = data.map((b, k): RawBuilding => {
    const own = measured[k];
    return own ? ([b[0], b[0] + (relief?.cfg.sink ?? 0) + own.height, ...b.slice(2)] as RawBuilding) : b;
  });
  if (relief && findDistrict) {
    const taken = new Set([...roofs.map((r) => r[0]), ...stands, ...measured.flatMap((own, b) => (own ? [b] : []))]);
    if (style.blocks) shops = splitBlocks(raw, shops, style.blocks, taken, findDistrict);
    splitRows(raw, new Set([...taken, ...shops.map((s) => s[0])]), measured, relief.cfg.rows, findDistrict);
  }
  const m = new MeshBuilder(chunks !== undefined);
  const shopOf = new Map(shops.map((s) => [s[0], s]));
  const table = new ShopTable(style.shops, signs);
  const kindOf = (k: number): number => style.shops.kinds[k] ?? -1;
  /** Tipos de los locales sin nombre de un edificio, según los que sí tienen. */
  const neighbours = (a: number, b: number, share: number): number => {
    const { scarce, filler } = style.shops;
    const [most, least] = [scarce[a] ?? 1, scarce[b] ?? 1];
    if (most === 1 && least === 1) return packShopMix(a, b, share);
    if (most < 1 && least < 1) return packShopMix(filler, a, 1 - most);
    return most < 1 ? packShopMix(a, a === b ? filler : b, Math.min(share, most)) : packShopMix(a, b, Math.max(share, 1 - least));
  };
  const standRows = new Set(stands);
  const concrete = palette([style.stands.color]);
  const meta = new Float32Array(raw.length * META_STRIDE);
  const ringCoords = new Grow((n) => new Float32Array(n));
  const ringStarts = new Grow((n) => new Uint32Array(n));
  const buildingRings = new Uint32Array(raw.length + 1);
  const low = palette(style.lowRisePalette);
  const high = palette(style.highRisePalette);
  const shed = palette(style.industrial.palette);
  const zonePalettes = style.zones.map((zone) => palette(zone.palette));
  const roofOf = new Map(roofs.map((r) => [r[0], r]));
  const areas = style.excludeAreas.map((polygon) => ({
    polygon,
    minX: Math.min(...polygon.map((p) => p.x)),
    maxX: Math.max(...polygon.map((p) => p.x)),
    minZ: Math.min(...polygon.map((p) => p.z)),
    maxZ: Math.max(...polygon.map((p) => p.z)),
  }));
  const collisions: Collision[] = new Array(raw.length);
  // Geometría de los más altos a los más bajos (sombra lejana solo de los altos); los datos
  // de colisión siguen el orden original (los techos inclinados se refieren a ese índice).
  const order = raw.map((_, b) => b).sort((a, b) => raw[b][1] - raw[b][0] - (raw[a][1] - raw[a][0]));
  let farShadowCount = -1;
  const subjects: Remembered['subjects'] = [];
  const shell = new ReliefMesh();
  const shells: number[] = [];
  const farCells = new Map<string, number>();
  const nearCells = new Set<string>();
  let wallTable = new Uint16Array(RELIEF_TABLE.width * 4 * 16);
  let texels = 1;
  const around = relief ? new Surroundings([...footprints(raw), ...beside]) : null;
  const arcades: ArcadeShape[] = [];
  const blocks: FenceBlock[] = [];
  const laid = new FenceLines();
  const lanterns: number[] = [];

  for (const b of order) {
    const [y0, y1, seed, ...rawRings] = raw[b];
    if (chunks) m.chunk = chunks[b];
    // Centro de la huella: para las zonas de paleta y los monumentos que lo reemplazan.
    const outer = rawRings[0];
    let cx = 0;
    let cz = 0;
    for (let k = 0; k < outer.length; k += 2) {
      cx += outer[k];
      cz += outer[k + 1];
    }
    cx /= outer.length / 2;
    cz /= outer.length / 2;
    if (
      style.exclude.some((e) => Math.hypot(cx - e.x, cz - e.z) <= e.radius) ||
      (!seated.has(raw[b]) && areas.some((a) => cx >= a.minX && cx <= a.maxX && cz >= a.minZ && cz <= a.maxZ && inPolygon(cx, cz, a.polygon)))
    ) {
      // Sin geometría ni colisión: un recuadro vacío no entra en el índice.
      const empty = new Array<number>(META_STRIDE).fill(0);
      empty[2] = 1;
      empty[4] = 1;
      collisions[b] = { rings: [], meta: empty };
      continue;
    }
    if (farShadowCount < 0 && y1 - y0 < style.farShadowMinHeight) farShadowCount = m.index.length;
    // Muros hacia afuera: anillo exterior horario y huecos antihorarios (en el plano x-z).
    const rings = rawRings.map((ring, k) => ((k === 0 ? signedArea(ring) > 0 : signedArea(ring) < 0) ? reversedRing(ring) : ring));
    const height = y1 - y0;
    const area = Math.abs(signedArea(rings[0]));
    const stand = standRows.has(b);
    const big = height <= style.industrial.maxHeight && (area >= style.industrial.minArea || !!style.blocks?.sheds.some((p) => insideRing(rings[0], p.x, p.z)));
    const kind = stand
      ? BUILDING_STYLE.stand
      : big && !style.blocks?.places.some((p) => insideRing(rings[0], p.x, p.z))
        ? BUILDING_STYLE.industrial
        : height >= style.glassMinHeight && rand(seed, 1) < style.glassProbability
          ? BUILDING_STYLE.glass
          : height >= style.highRiseThreshold
            ? BUILDING_STYLE.high
            : BUILDING_STYLE.low;
    const district = findDistrict?.(cx, cz, seed);
    const pz = style.portales;
    const own = measured[b];
    const portal =
      (kind === BUILDING_STYLE.low || kind === BUILDING_STYLE.high) &&
      (own !== undefined ||
        (area >= pz.minArea &&
          (inPolygon(cx, cz, pz.polygon)
            ? height >= pz.minHeight && rand(seed, 11) < pz.probability
            : !!district && !roofOf.has(b) && height >= district.style.arcade.minHeight && rand(seed, 11) < district.style.arcade.probability)));
    const zone = style.zones.findIndex((z) => Math.hypot(cx - z.x, cz - z.z) <= z.radius);
    const colors = stand
      ? concrete
      : zone >= 0 && kind !== BUILDING_STYLE.industrial
        ? zonePalettes[zone]
        : kind === BUILDING_STYLE.low
          ? low
          : kind === BUILDING_STYLE.industrial
            ? shed
            : high;
    const ordinary = kind === BUILDING_STYLE.low || kind === BUILDING_STYLE.high;
    const color = own ? palette([own.color])[0] : district && ordinary ? district.wall : colors[seed % colors.length];
    const roof = rings.length === 1 && !stand && !own ? roofOf.get(b) : undefined;

    // Locales (paso `shops`): los negocios con letrero de la lista "s" en cualquier edificio que no
    // sea galpón ni gradería; los genéricos (todas las crujías locales) solo en edificios bajos o
    // altos de una zona o calle comercial y en los portales, donde el centro siempre tiene tiendas.
    const quiet = waiting.has(raw[b]) || district?.style.named === false;
    const entry = quiet ? undefined : shopOf.get(b);
    const named = entry ? (entry.length - SHOP_FIELDS) / SHOP_NAMED_FIELDS : 0;
    const street = !roof && (kind === BUILDING_STYLE.low || kind === BUILDING_STYLE.high);
    const full = street && !quiet && rand(seed, SHOP_SHARE_SALT) < ((entry ? entry[1] === 1 : portal) ? (district?.style.shops ?? 1) : (district?.style.stores ?? 0));
    const record = kind !== BUILDING_STYLE.industrial && !stand && (full || named > 0) ? table.reserve() : 0;
    m.seed = facadeSeed(record, rand(seed, 7));
    const segments: WallSegment[] = [];
    m.segments = record ? segments : null;
    let perimeter = 0;

    const frame = roof ? pitchedFrame(rings[0], y0, { hip: roof[1] === ROOF_KIND.hip, angle: roof[2], slope: roof[3], ridge: roof[4] }, style.pitchedRoofs) : null;
    let collision: Collision;
    let spans: number[] | null = null;
    const fill = (): number[] => {
      const first = entry ? kindOf(entry[2]) : -1;
      const mix = entry && first >= 0 ? neighbours(first, Math.max(kindOf(entry[3]), 0), entry[4] / 100) : style.shops.fallback;
      const width = lerp(style.shops.width[0], style.shops.width[1], rand(seed, SHOP_WIDTH_SALT));
      return table.fill(record, width, perimeter, full, mix, entry, segments);
    };
    if (relief && district && ordinary && rings.length === 1 && (!roof || frame)) {
      const ring = frame ? pitchedWalls(frame) : rings[0];
      const walls = wallsOf(ring, raw[b][3], around!, relief);
      const last = walls[walls.length - 1];
      perimeter = last.perimeter + last.length;
      const open = walls.filter((w) => w.side === 'street');
      for (const w of open.length ? open : walls) segments.push({ ax: w.ax, az: w.az, bx: w.bx, bz: w.bz, u0: w.perimeter, u1: w.perimeter + w.length });
      spans = record ? fill() : [];
      const curb = curbOf(walls, streets, relief.cfg);
      const { raised, half: rough } = district.style;
      const low = !frame && height <= relief.cfg.house.maxHeight;
      const lift = raised && terrain && low && !portal && !record ? liftOf({ walls, ring, y0, curb, seed }, raised, terrain, streets, relief.cfg) : null;
      // El alto de los datos se cuenta desde el medio de la casa: de lo que sube su piso, solo una parte alza el techo.
      const { grow, storey } = relief.cfg.footing.raised;
      const above = lift ? Math.max(height - lift.floor * (1 - grow), relief.cfg.sink + storey) : height;
      const half = rough && low && !portal ? halfStoreyOf(seed, above, area, rough, relief.cfg) : null;
      const tallness = (lift?.floor ?? 0) + above - (half?.taken ? half.height : 0);
      const top: ReturnType<typeof roofFor> = half ? { roof: { kind: 'parapet' }, height: tallness } : roofFor(seed, y0, tallness, ring, walls, frame, district.style, relief, lift?.floor);
      const subject: Subject = {
        seed, y0, height: top.height, lift, half, ring, own: raw[b][3], color, wear: district.wear, roof: top.roof, district: district.style,
        portal: portal ? (own?.portal ?? 0) : null, shops: record, fullShops: full, shopSpans: spans,
        terrain, curb,
      };
      const { plan, address } = compose(subject, walls, around!, relief, texels);
      if (address * 4 > wallTable.length) {
        const grown = new Uint16Array(Math.max(wallTable.length * 2, address * 4));
        grown.set(wallTable);
        wallTable = grown;
      }
      packPlan(wallTable, plan, relief.cfg);
      lanterns.push(...lanternLight(plan, relief.cfg));
      const far = cellOf(ring, relief.cfg.far.cell);
      const near = cellOf(ring, relief.cfg.near.cell);
      if (!farCells.has(far)) farCells.set(far, farCells.size);
      nearCells.add(near);
      const tall = height >= style.farShadowMinHeight;
      shells.push(shell.indices, farCells.get(far)!, tall ? 1 : 0);
      buildShell(shell, plan, relief);
      const fence =
        streets && plan.house
          ? layFence({
              seed, y0, ring, own: subject.own, walls: plan.walls, front: district.style.front, iron: district.style.dressing.fence, blocked: !!plan.arcade || record > 0 || plan.jut > 0 || !!lift?.wall,
              around: around!, streets, cfg: relief.cfg.fences, laid,
            })
          : null;
      if (fence) blocks.push(...fenceBlocks(fence, relief.cfg.fences));
      if (lift?.wall) blocks.push(...flightBlocks(plan, relief.cfg, (x, z) => terrain!.sample(x, z) + (streets?.at(x, z) === 'sidewalk' ? pavement.raise.height : 0)));
      subjects.push({ subject, address: texels, far, near, tall, fence });
      texels = address;
      if (plan.arcade) {
        arcades.push({
          building: b,
          top: y0 + plan.arcade.height,
          ring: plan.arcade.ring,
          columns: columns(plan, relief.cfg).flatMap((c) => [c.x, c.z, c.half]),
        });
      }
      collision = top.collision ?? { rings, meta: flatMeta(ring, y0, y0 + plan.height - plan.parapet + (top.roof.kind === 'eave' ? relief.cfg.eave.slab : 0)) };
    } else if (frame) {
      collision = pitchedHouse(m, y0, frame, color, style);
      perimeter = segments.length ? segments[segments.length - 1].u1 : 0;
    } else {
      m.color = color;
      m.style = kind + (portal ? PORTAL_FLAG : 0);
      m.height = height;
      // u sigue de un anillo al siguiente: cada crujía de locales tiene una sola u en el edificio.
      rings.forEach((ring, r) => {
        const n = ring.length / 2;
        // Los locales con nombre van en el anillo exterior (los huecos son patios).
        if (r > 0) m.segments = null;
        for (let k = 0; k < n; k++) {
          const next = (k + 1) % n;
          const a: [number, number] = [ring[k * 2], ring[k * 2 + 1]];
          const c: [number, number] = [ring[next * 2], ring[next * 2 + 1]];
          const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
          if (len < 1e-3) continue;
          // Exterior de área negativa y huecos al revés: la normal hacia afuera es (za − zc, 0, xc − xa).
          m.wall(a, c, y0, y1, y1, perimeter, perimeter + len, [a[1] - c[1], 0, c[0] - a[0]]);
          perimeter += len;
        }
      });
      m.segments = null;

      const toPoints = (ring: number[]): Vector2[] => {
        const pts: Vector2[] = [];
        for (let k = 0; k < ring.length; k += 2) pts.push(new Vector2(ring[k], ring[k + 1]));
        return pts;
      };
      const contour = toPoints(rings[0]);
      const holes = rings.slice(1).map(toPoints);
      const all = [contour, ...holes].flat();
      const ids = all.map((p) => m.vertex(p.x, y1, p.y, 0, 0, SURFACE.roof));
      for (const [a, bb, c] of ShapeUtils.triangulateShape(contour, holes)) m.tri(ids[a], ids[bb], ids[c], UP);

      if (kind === BUILDING_STYLE.low && height <= style.waterTanks.maxBuildingHeight) {
        waterTank(m, rings[0], y1, seed, area, style);
      }

      collision = { rings, meta: flatMeta(rings[0], y0, y1) };
    }
    collisions[b] = collision;
    m.segments = null;
    if (record && !spans) fill();
  }
  if (farShadowCount < 0) farShadowCount = m.index.length;

  collisions.forEach((collision, b) => {
    meta.set(collision.meta, b * META_STRIDE);
    buildingRings[b] = ringStarts.length;
    for (const ring of collision.rings) {
      ringStarts.push(ringCoords.length);
      ringCoords.push(...ring);
    }
  });
  buildingRings[raw.length] = ringStarts.length;
  ringStarts.push(ringCoords.length);

  return {
    positions: m.positions.trimmed(),
    facade: m.facade.trimmed(),
    tint: m.tint.trimmed(),
    index: m.index.trimmed(),
    meta,
    ringCoords: ringCoords.trimmed(),
    ringStarts: ringStarts.trimmed(),
    buildingRings,
    farShadowCount,
    chunk: m.chunks?.trimmed(),
    shops: table.pack(),
    shopStats: { records: table.size, named: table.named, dropped: table.dropped },
    relief: relief && subjects.length
      ? {
          ...byCell(shell.finish(), shells),
          table: wallTable.slice(0, Math.ceil(texels / RELIEF_TABLE.width) * RELIEF_TABLE.width * 4),
          far: [...farCells.keys()],
          near: [...nearCells],
          arcades,
          blocks,
          lanterns,
        }
      : null,
    memory: around && subjects.length ? { subjects, around } : null,
  };
}

/**
 * Pone seguidos los índices de los edificios lisos de una misma celda, los altos primero: al llegar o irse su volumen
 * se apagan o se prenden de una vez, sin volver a escribir los demás. `shells`: por edificio, primer índice, celda y si es alto.
 */
function byCell(shell: ReliefGeometry, shells: readonly number[]): Pick<ReliefResult, 'shell' | 'shells'> {
  const index = new Uint32Array(shell.index.length);
  const runs: number[] = [];
  let filled = 0;
  const each = Array.from({ length: shells.length / SHELL_STRIDE }, (_, k) => {
    const [from, cell, tall, to = shell.index.length] = shells.slice(k * SHELL_STRIDE, (k + 1) * SHELL_STRIDE + 1);
    return { from, to, cell, tall };
  });
  for (const { from, to, cell, tall } of each.sort((a, b) => b.tall - a.tall || a.cell - b.cell)) {
    if (runs.at(-2) !== cell || runs.at(-1) !== tall) runs.push(filled, cell, tall);
    index.set(shell.index.subarray(from, to), filled);
    filled += to - from;
  }
  return { shell: { ...shell, index }, shells: new Uint32Array([...runs, filled, 0, 0]) };
}

/** Lo que el worker recuerda de un tramo para armar sus piezas cuando alguien se acerca. */
interface Remembered {
  /** Del más alto al más bajo, con su lugar en la tabla, sus celdas y si dan sombra de lejos. */
  subjects: { subject: Subject; address: number; far: string; near: string; tall: boolean; fence: Fence | null }[];
  around: Surroundings;
}

/** Hasta dónde (m) más allá de los edificios del tramo se miran las calles: lo que alcanza una cerca. */
const STREET_MARGIN = 12;

/** Cuánto sube la vereda al pie de los muros de un edificio (0 si da a la calzada, a un sendero o a su terreno). */
function curbOf(walls: Wall[], streets: Streets | null, cfg: ReliefSetup['cfg']): number {
  const d = cfg.footing.reach;
  const paved = (w: Wall): boolean => streets!.at((w.ax + w.bx) / 2 + w.nx * d, (w.az + w.bz) / 2 + w.nz * d) === 'sidewalk';
  return streets && walls.some((w) => w.side === 'street' && paved(w)) ? pavement.raise.height : 0;
}

/** El rectángulo que envuelve unas huellas, con un margen. */
function around(raw: RawBuilding[], margin: number): Bounds {
  const all = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const b of raw) {
    const f = boundsOf(b[3]);
    all.minX = Math.min(all.minX, f.minX - margin);
    all.maxX = Math.max(all.maxX, f.maxX + margin);
    all.minZ = Math.min(all.minZ, f.minZ - margin);
    all.maxZ = Math.max(all.maxZ, f.maxZ + margin);
  }
  return all;
}

/** Los tramos que armó este worker y siguen cargados. */
const remembered = new Map<string, Remembered>();

/** Celda donde cae un edificio (por el centro de su huella). */
function cellOf(ring: number[], size: number): string {
  const { minX, maxX, minZ, maxZ } = boundsOf(ring);
  return `${Math.floor((minX + maxX) / 2 / size)},${Math.floor((minZ + maxZ) / 2 / size)}`;
}

const ROOF_SALT = { kind: 71, slope: 72, back: 73, overhang: 74, color: 75, tile: 76 } as const;

/** El remate de un edificio según su barrio, hasta dónde llegan entonces sus muros, y su forma para caminarlo. */
function roofFor(
  seed: number,
  y0: number,
  height: number,
  ring: number[],
  walls: Wall[],
  frame: PitchedFrame | null,
  district: DistrictStyle,
  { cfg }: ReliefSetup,
  /** Cuánto subió su piso (casas de ladera). */
  lift = 0,
): { roof: RoofPlan; height: number; collision?: Collision } {
  const tone = (list: string[]): Rgb => palette(list)[Math.floor(rand(seed, ROOF_SALT.color) * list.length)];
  if (frame) {
    const { tile = 0, zinc = 0 } = district.roof;
    const tiled = rand(seed, ROOF_SALT.tile) * (tile + zinc) < tile;
    const roof: RoofPlan = { kind: 'pitched', frame, tiled, color: tone(tiled ? cfg.sheet.tileColors : cfg.sheet.zincColors) };
    return { roof, height: frame.eave - y0, collision: pitchedCollision(y0, frame) };
  }
  const kind = weighted(district.roof, rand(seed, ROOF_SALT.kind));
  const s = cfg.shed;
  if (kind === 'zinc' && height - lift <= cfg.house.maxHeight && ring.length / 2 <= s.maxSides && Math.abs(signedArea(ring)) <= s.maxArea) {
    const longest = (list: Wall[]): Wall | null => list.reduce<Wall | null>((a, w) => (!a || w.length > a.length ? w : a), null);
    const front = longest(walls.filter((w) => w.side === 'street')) ?? longest(walls)!;
    // El agua cae a la calle, o hacia el fondo detrás de un frente más alto.
    const sign = rand(seed, ROOF_SALT.back) < s.back ? 1 : -1;
    const [ux, uz] = [front.nx * sign, front.nz * sign];
    let [lo, hi] = [Infinity, -Infinity];
    let foot = 0;
    for (let k = 0; k < ring.length; k += 2) {
      const d = ring[k] * ux + ring[k + 1] * uz;
      if (d < lo) [lo, foot] = [d, k];
      hi = Math.max(hi, d);
    }
    const depth = hi - lo;
    const rise = Math.min(depth * lerp(s.slope[0], s.slope[1], rand(seed, ROOF_SALT.slope)), s.maxRise);
    const low = Math.max(height - rise, Math.min(height, cfg.sink + lift + (lift ? cfg.footing.raised.storey : s.minWall)));
    const slope = rise / depth;
    const [x, z] = [ring[foot], ring[foot + 1]];
    const overhang = lerp(s.overhang[0], s.overhang[1], rand(seed, ROOF_SALT.overhang));
    const roof: RoofPlan = { kind: 'shed', frame: { x, z, ux, uz, low: y0 + low, slope, overhang }, color: tone(cfg.sheet.zincColors) };
    // Para caminarlo: la mitad baja de un techo a dos aguas con la cumbrera en el borde alto.
    const { minX, maxX, minZ, maxZ } = boundsOf(ring);
    const meta = [y0, y0 + low + rise, minX, maxX, minZ, maxZ, ROOF_KIND.gable, x + ux * depth, z + uz * depth, -uz, ux, depth, Math.hypot(maxX - minX, maxZ - minZ), slope, y0 + low];
    return { roof, height: low, collision: { rings: [ring], meta } };
  }
  if (kind === 'eave' || kind === 'tile') {
    const e = cfg.eave;
    return { roof: { kind: 'eave', reach: lerp(e.reach[0], e.reach[1], rand(seed, ROOF_SALT.overhang)) }, height: height - e.slab };
  }
  return { roof: { kind: 'parapet' }, height };
}

function buffersOf(g: ReliefGeometry): Transferable[] {
  return [g.positions.buffer, g.facade.buffer, g.tint.buffer, g.relief.buffer, g.index.buffer];
}

let city: { style: BuildingStyle; grid: Grid } | null = null;
let findDistrict: FindDistrict | null = null;

/** Las piezas de una celda: se componen de nuevo (sale lo mismo) en vez de guardar cada plano. */
function buildCell({ id, url, cell, level }: DetailRequest, relief: ReliefSetup): DetailResult {
  const mesh = new ReliefMesh();
  const known = remembered.get(url);
  let farShadowCount = 0;
  for (const { subject, address, far, near, tall, fence } of known?.subjects ?? []) {
    if ((level === 'near' ? near : far) !== cell) continue;
    const { plan } = compose(subject, wallsOf(subject.ring, subject.own, known!.around, relief), known!.around, relief, address);
    if (level === 'near') buildDetail(mesh, plan, relief.cfg);
    else buildVolume(mesh, plan, relief);
    if (fence) buildFence(mesh, fence, plan.color, relief.cfg.fences, relief.cfg.iron, level === 'near', subject.district.metals ? plan.metal : null);
    if (tall) farShadowCount = mesh.indices;
  }
  return { id, ok: true, detail: mesh.finish(), farShadowCount };
}

/** Casas de `seats`: se quedan aunque su centro caiga en `excludeAreas`. */
const seated = new WeakSet<RawBuilding>();
/** Las que van sin tiendas: esperan al edificio de verdad, o están en una zona `quiet`. */
const waiting = new WeakSet<RawBuilding>();
/** Baja o sube cada casa de `seats` hasta su suelo, con el mismo alto. */
function reseat(raw: RawBuilding[], seats: number[][]): void {
  if (!seats.length) return;
  const all = around(raw, 0);
  const here = seats.filter(([x, z]) => x > all.minX && x < all.maxX && z > all.minZ && z < all.maxZ);
  if (!here.length) return;
  for (const b of raw) {
    const box = boundsOf(b[3]);
    const seat = here.find(([x, z]) => x > box.minX && x < box.maxX && z > box.minZ && z < box.maxZ && insideRing(b[3], x, z));
    if (!seat) continue;
    seated.add(b);
    if (seat[3]) waiting.add(b);
    const drop = seat[2] - SEAT_SINK - b[0];
    b[0] += drop;
    b[1] += drop;
  }
}
/** Cuánto entra la base en el suelo, como en los datos (m). */
const SEAT_SINK = 0.4;

/** Deja sin tiendas las casas que pisan una zona `quiet` o están a menos de `reach` m. */
function hush(raw: RawBuilding[], quiet: BuildingStyle['quiet']): void {
  const all = around(raw, 0);
  const here = quiet
    .map(({ ring, reach }) => ({ flat: ring.flat(), reach, box: boundsOf(ring.flat()) }))
    .filter(({ box, reach }) => box.minX - reach < all.maxX && box.maxX + reach > all.minX && box.minZ - reach < all.maxZ && box.maxZ + reach > all.minZ);
  if (!here.length) return;
  const away = (ring: number[], x: number, z: number): number => {
    let best = insideRing(ring, x, z) ? 0 : Infinity;
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
      const [ux, uz] = [ring[i] - ring[j], ring[i + 1] - ring[j + 1]];
      const t = Math.min(1, Math.max(0, ((x - ring[j]) * ux + (z - ring[j + 1]) * uz) / (ux * ux + uz * uz || 1)));
      best = Math.min(best, Math.hypot(x - ring[j] - ux * t, z - ring[j + 1] - uz * t));
    }
    return best;
  };
  for (const b of raw) {
    const box = boundsOf(b[3]);
    const close = here.filter((q) => q.box.minX - q.reach < box.maxX && q.box.maxX + q.reach > box.minX && q.box.minZ - q.reach < box.maxZ && q.box.maxZ + q.reach > box.minZ);
    // Las esquinas de cada uno contra los lados del otro.
    const touches = (from: number[], to: number[], reach: number): boolean => from.some((_, k) => k % 2 === 0 && away(to, from[k], from[k + 1]) <= reach);
    if (close.some((q) => touches(b[3], q.flat, q.reach) || touches(q.flat, b[3], q.reach))) waiting.add(b);
  }
}

scope.onmessage = async (event: MessageEvent<SetupRequest | BuildRequest | DetailRequest | ForgetRequest>) => {
  const { data: message } = event;
  if (borrow(message)) return;
  if ('setup' in message) {
    city = { style: message.setup, grid: message.grid };
    findDistrict = message.setup.districts && districtFinder(message.setup.districts);
    return;
  }
  if ('forget' in message) {
    remembered.delete(message.forget);
    return;
  }
  const { style, grid } = city!;
  if ('cell' in message) {
    const result = buildCell(message, style.relief!);
    scope.postMessage(result, buffersOf(result.detail));
    return;
  }
  const { id, url } = message;
  try {
    const res = await download(url);
    // `c`: 2·chunk + nivel de cada edificio, solo en los grupos del horizonte lejano; `g`: filas
    // de gradería de los estadios; `s` y `sn`: locales comerciales y sus letreros.
    const data = (await res.json()) as {
      b: RawBuilding[];
      r?: RawRoof[];
      c?: number[];
      g?: number[];
      s?: number[][];
      sn?: string[];
    };
    reseat(data.b, style.seats);
    hush(data.b, style.quiet);
    if (message.beside) remember(url, footprints(data.b), grid);
    const beside = message.beside ? await footprintsBeside(data.b, message.beside, grid) : [];
    const streets = message.streets ? await loadStreets(message.streets, around(data.b, STREET_MARGIN)) : null;
    const { memory, chunk, ...built } = build(data.b, data.r ?? [], style, data.c, data.g, data.s, data.sn, beside, streets, message.terrain ? new Heightmap(message.terrain.grid, message.terrain.data) : null);
    if (chunk) {
      const { shops } = built;
      const parts = splitByChunk(built, chunk);
      scope.postMessage({ id, ok: true, parts, shops } satisfies SkylineResult, [...parts.flatMap((p) => [p.positions.buffer, p.facade.buffer, p.tint.buffer, p.index.buffer]), ...(shops ? [shops.buffer] : [])]);
      return;
    }
    if (memory) remembered.set(url, memory);
    const result: BuildResult = { id, ok: true, ...built };
    const transfer: Transferable[] = [
      result.positions.buffer,
      result.facade.buffer,
      result.tint.buffer,
      result.index.buffer,
      result.meta.buffer,
      result.ringCoords.buffer,
      result.ringStarts.buffer,
      result.buildingRings.buffer,
    ];
    if (result.shops) transfer.push(result.shops.buffer);
    if (result.relief) transfer.push(...buffersOf(result.relief.shell), result.relief.shells.buffer, result.relief.table.buffer);
    scope.postMessage(result, transfer);
  } catch (err) {
    const error: BuildError = { id, ok: false, error: err instanceof Error ? err.message : String(err) };
    scope.postMessage(error);
  }
};
