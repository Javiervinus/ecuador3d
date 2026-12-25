import type { GameConfig } from '../../core/types';
import type { Heightmap } from '../heightmap';
import { type Rgb, insideRing, lerp, palette, rand, signedArea } from '../rings';
import { type DistrictStyle, type Face, type FaceOpening, type WeightedColor, weighted } from './districts';
import { AC_AT, ARCH_BIT, CORNER, FINISH, FLAG, GUARD_BIT, OPENING, PANE, RAIL, RELIEF_TABLE, SKIRT } from '../../formats/relief';
import type { HalfStorey, Lift } from './hillside';
import type { IronStyle } from './ironwork';
import type { RoofPlan } from './roofs';

export type ReliefConfig = GameConfig['buildings']['relief'];
type StyleConfig = ReliefConfig['styles'][number];

/** Lo que el worker recibe para armar el relieve: la config y lo que ya está en el marco local. */
export interface ReliefSetup {
  cfg: ReliefConfig;
  tanks: GameConfig['buildings']['waterTanks'];
  /** Muros con foto (world/photoFacades.ts): extremos y alturas; ahí el relieve lo pone la foto. */
  photos: { ax: number; az: number; bx: number; bz: number }[];
}

/** Una huella del tramo, para saber qué hay delante de cada muro. */
export interface Footprint {
  ring: number[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Un piso de una crujía: su vano, medido desde el borde de la crujía y desde el piso. */
export interface Cell {
  kind: number;
  x: number;
  w: number;
  y: number;
  h: number;
  ac: number;
  random: number;
  guard: boolean;
  /** Balcón que sale (m) o que se hunde (negativo), y su ancho; 0 = no hay. */
  balcony: number;
  span: number;
  rail: boolean;
  /** Cuánto baja la vereda desde el umbral de una puerta que quedó en alto: lo que cubren sus gradas. */
  drop: number;
}

/** `street`: da a la calle; `yard`: a un patio o pasaje; `party`: pegado al vecino. */
export type Side = 'street' | 'yard' | 'party';

/** Un muro de la huella, de a a b visto desde afuera (t a lo largo, n hacia afuera). */
export interface Wall {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  length: number;
  tx: number;
  tz: number;
  nx: number;
  nz: number;
  side: Side;
  photo: boolean;
  /** Perímetro acumulado hasta a: la u de los locales. */
  perimeter: number;
  /** Primer texel del muro en la tabla del tramo. */
  address: number;
  margin: number;
  bay: number;
  bays: number;
  cells: Cell[];
  flags: number;
  /** ¿Hay otro edificio pasando la punta a, y la punta b? Ahí termina lo que sale del muro. */
  shut: [boolean, boolean];
}

export interface Arcade {
  /** Cielo raso sobre el pie del edificio. */
  height: number;
  /** Hasta dónde sube el pie pintado de sus columnas, desde su piso. */
  plinth: number;
  depth: number;
  bay: number;
  column: number;
  round: boolean;
  /** Por muro: dónde empieza y termina el muro del fondo (o el tramo de planta baja que queda). */
  inner: { ax: number; az: number; bx: number; bz: number }[];
  /** Huella de la planta baja. */
  ring: number[];
}

/** Todo lo que se decide de un edificio con volumen, antes de armar un solo triángulo. */
export interface Plan {
  seed: number;
  y0: number;
  /** Alto de los muros (hasta el alero, si el techo es inclinado). */
  height: number;
  ring: number[];
  walls: Wall[];
  arcade: Arcade | null;
  roof: RoofPlan;
  /** Alto libre del techo de zinc sobre la azotea (0 = no hay), y si las columnas siguen hacia arriba. */
  terrace: number;
  unfinished: boolean;
  /** Casa de ladera subida a la altura de su calle o sobre un muro (de piedra, si `rubble`), y el piso a medio hacer sobre `height`. */
  lift: Lift | null;
  rubble: boolean;
  half: HalfStorey | null;
  /** Casa de barrio (y no edificio de varios pisos). */
  house: boolean;
  /** Altura del primer piso con ventanas, pisos y alto de cada uno. */
  base: number;
  storeys: number;
  storey: number;
  /** Cuánto baja la losa del borde del muro (0 si el techo cubre los muros). */
  parapet: number;
  /** Cuánto se retira la planta baja bajo el piso de arriba, sin columnas (0 = nada). */
  jut: number;
  /** Cuánto salen las bandas, las pilastras, el alero de las ventanas y la cornisa (0 = no hay). */
  band: number;
  fin: number;
  eyebrow: number;
  cornice: number;
  color: Rgb;
  trim: Rgb;
  /** Alféizares y marcos: del color de los remates en unos pocos, si no como el muro. */
  sill: Rgb;
  plinth: Rgb;
  /** Ventanas (PANE) y barandas (RAIL) del edificio. */
  pane: number;
  rail: number;
  wear: number;
  /** Registro de locales del edificio, si toda la planta baja son locales y, si no, hasta qué altura llegan. */
  shops: number;
  fullShops: boolean;
  shopTop: number;
  /** Toldo sobre los locales sin portal (m que sale; 0 = no hay). */
  awning: number;
  /** Color de todas sus rejas. */
  metal: Rgb;
  /** Dibujo de las rejas, alto del zócalo pintado y lo que cuelga de los muros según el barrio. */
  iron: IronStyle;
  /** Ventanas y puerta de calle terminadas en arco. */
  arch: boolean;
  skirt: number;
  dressing: DistrictStyle['dressing'];
  /** Los muros medidos de una casa que se reconoce. */
  faces: Map<Wall, Face>;
  /** Dónde pasa el suelo al pie de un muro entre u0 y u1, desde el pie del edificio: lo más bajo y lo más alto. */
  foot: (w: Wall, u0: number, u1: number) => { low: number; high: number };
  /** El farol de la fachada: en qué muro, dónde va su luz y cuánto sale el muro ahí (una pilastra). */
  lantern: { wall: Wall; u: number; v: number; d: number } | null;
}

/** Azar de cada decisión de un edificio: un número distinto por decisión. */
const SALT = {
  style: 21, rhythm: 22, bay: 23, share: 24, height: 25, trim: 26, plinth: 27, band: 28, bandDepth: 29, fin: 30, finDepth: 31,
  eyebrow: 32, eyebrowDepth: 33, cornice: 34, corniceDepth: 35, finish: 36, parapet: 37, arcadeHeight: 38, arcadeDepth: 39,
  arcadeBay: 40, column: 41, round: 42, balcony: 43, balconyDepth: 44, rail: 45, balconyShare: 46, guards: 47, yard: 48,
  side: 49, storey: 50, awning: 51, awningDepth: 52, trimmed: 53, plinthed: 54, pane: 55, jut: 57, jutDepth: 58,
  guardWhere: 59, balconyFrom: 60, garage: 64, door: 65, sill: 67, terrace: 68, terraceHeight: 69, unfinished: 70, plinthMatch: 71, framed: 72, pilaster: 73, iron: 74, skirt: 75, skirtHeight: 76, arch: 77, lantern: 79, arcadePaint: 62, arcadePlinth: 63,
  rubble: 84, metal: 66, porch: 80, porchShare: 81, porchDepth: 82, porchBay: 83, shutters: 85, cells: 1000,
} as const;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
/** Al centímetro (o a 1/steps m), como queda en la tabla: la geometría y el shader parten de lo mismo. */
const snap = (v: number, steps = 100): number => Math.floor(v * steps + 1e-6) / steps;
const pick = <T>(list: readonly T[], r: number): T => list[Math.min(list.length - 1, Math.floor(r * list.length))];

/** Huellas del tramo en una grilla: "¿hay un edificio en (x, z)?" sin recorrerlas todas. */
export class Surroundings {
  private readonly cells = new Map<number, Footprint[]>();

  constructor(
    footprints: Footprint[],
    private readonly size = 25,
  ) {
    for (const f of footprints) {
      for (let i = Math.floor(f.minX / size); i <= Math.floor(f.maxX / size); i++) {
        for (let j = Math.floor(f.minZ / size); j <= Math.floor(f.maxZ / size); j++) {
          const key = this.key(i, j);
          const list = this.cells.get(key);
          if (list) list.push(f);
          else this.cells.set(key, [f]);
        }
      }
    }
  }

  private key(i: number, j: number): number {
    return (i + 2048) * 4096 + j + 2048;
  }

  occupied(x: number, z: number, own: number[]): boolean {
    const list = this.cells.get(this.key(Math.floor(x / this.size), Math.floor(z / this.size)));
    if (!list) return false;
    for (const f of list) if (x >= f.minX && x <= f.maxX && z >= f.minZ && z <= f.maxZ && f.ring !== own && insideRing(f.ring, x, z)) return true;
    return false;
  }
}

function sideOf(wall: Wall, ring: number[], around: Surroundings, cfg: ReliefConfig): Side {
  const near = [0.25, 0.5, 0.75];
  const blocked = (d: number): number =>
    near.filter((s) => {
      const u = s * wall.length;
      return around.occupied(wall.ax + wall.tx * u + wall.nx * d, wall.az + wall.tz * u + wall.nz * d, ring);
    }).length;
  if (blocked(cfg.sides.party) >= 2) return 'party';
  return cfg.sides.yard.some((d) => blocked(d) >= 2) ? 'yard' : 'street';
}

/** Un muro lleva foto si es el que la foto cubre: paralelo, pegado y del mismo tramo de calle. */
function hasPhoto(wall: Wall, setup: ReliefSetup): boolean {
  return setup.photos.some((p) => {
    const along = (x: number, z: number): number => (x - wall.ax) * wall.tx + (z - wall.az) * wall.tz;
    const off = (x: number, z: number): number => Math.abs((x - wall.ax) * wall.nx + (z - wall.az) * wall.nz);
    if (off(p.ax, p.az) > 0.6 || off(p.bx, p.bz) > 0.6) return false;
    const a = along(p.ax, p.az);
    const b = along(p.bx, p.bz);
    return Math.min(wall.length, Math.max(a, b)) - Math.max(0, Math.min(a, b)) > wall.length * 0.6;
  });
}

/** Donde se cruzan las rectas de dos muros, corridas hacia adentro. */
function corner(a: Wall, da: number, b: Wall, db: number): [number, number] | null {
  const cross = a.tx * b.tz - a.tz * b.tx;
  if (Math.abs(cross) < 0.08) return null;
  const px = a.ax - a.nx * da;
  const pz = a.az - a.nz * da;
  const qx = b.ax - b.nx * db;
  const qz = b.az - b.nz * db;
  const s = ((qx - px) * b.tz - (qz - pz) * b.tx) / cross;
  return [px + a.tx * s, pz + a.tz * s];
}

/**
 * La planta baja con portal: los muros que dan a la calle, corridos hacia adentro; los demás quedan
 * donde están y se acortan solos. null si la huella no da para eso.
 */
function carve(walls: Wall[], ring: number[], depth: number, cfg: ReliefConfig): Pick<Arcade, 'inner' | 'ring'> | null {
  const n = walls.length;
  const offset = walls.map((w) => (w.side === 'street' ? depth : 0));
  const starts: [number, number][] = [];
  const ends: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const w = walls[i];
    const prev = (i + n - 1) % n;
    const shared = corner(walls[prev], offset[prev], w, offset[i]);
    if (shared) {
      ends[prev] = shared;
      starts[i] = shared;
    } else {
      // Muros casi alineados: cada uno llega hasta su propia recta (queda un escalón si no son iguales).
      ends[prev] = [w.ax - walls[prev].nx * offset[prev], w.az - walls[prev].nz * offset[prev]];
      starts[i] = [w.ax - w.nx * offset[i], w.az - w.nz * offset[i]];
    }
  }
  const inner = walls.map((_, i) => ({ ax: starts[i][0], az: starts[i][1], bx: ends[i][0], bz: ends[i][1] }));
  // Ningún muro puede darse vuelta.
  if (inner.some((s, i) => (s.bx - s.ax) * walls[i].tx + (s.bz - s.az) * walls[i].tz < -0.01)) return null;
  const out: number[] = [];
  for (const s of inner) {
    for (const [x, z] of [[s.ax, s.az], [s.bx, s.bz]]) {
      const k = out.length;
      if (k < 2 || Math.hypot(out[k - 2] - x, out[k - 1] - z) > 1e-3) out.push(x, z);
    }
  }
  if (out.length < 6 || signedArea(out) / signedArea(ring) < cfg.arcade.minArea) return null;
  return { inner, ring: out };
}

export interface Subject {
  seed: number;
  y0: number;
  height: number;
  /** Huella de los muros; la normal hacia afuera queda a la derecha de cada lado. */
  ring: number[];
  /** La huella en los datos del tramo. */
  own: number[];
  color: Rgb;
  wear: number;
  roof: RoofPlan;
  district: DistrictStyle;
  /** Con portal: alto medido en una foto (m sobre la vereda), 0 si no se midió, o null si no lleva. */
  portal: number | null;
  shops: number;
  fullShops: boolean;
  /** Tramos del perímetro con un local de los datos (de u0 a u1, seguidos), si no son todos. */
  shopSpans: number[];
  /** El terreno del tramo (sin veredas) y cuánto sube la vereda frente a este edificio. */
  terrain: Heightmap | null;
  curb: number;
  lift: Lift | null;
  half: HalfStorey | null;
}

/** Los muros de una huella y qué tiene cada uno delante (`own`: la huella del propio edificio en los datos, que no cuenta). */
export function wallsOf(ring: number[], own: number[], around: Surroundings, setup: ReliefSetup): Wall[] {
  const walls: Wall[] = [];
  let perimeter = 0;
  const n = ring.length / 2;
  for (let k = 0; k < n; k++) {
    const m = (k + 1) % n;
    const [ax, az, bx, bz] = [ring[k * 2], ring[k * 2 + 1], ring[m * 2], ring[m * 2 + 1]];
    const length = Math.hypot(bx - ax, bz - az);
    if (length < 0.05) continue;
    const tx = (bx - ax) / length;
    const tz = (bz - az) / length;
    walls.push({
      ax, az, bx, bz, length, tx, tz, nx: -tz, nz: tx, side: 'street', photo: false, perimeter,
      address: 0, margin: 0, bay: length, bays: 0, cells: [], flags: 0, shut: [false, false],
    });
    perimeter += length;
  }
  for (const w of walls) {
    w.side = sideOf(w, own, around, setup.cfg);
    w.photo = hasPhoto(w, setup);
    if (w.photo) w.side = 'street';
    // Justo pasando la punta, delante y detrás de la línea de la fachada.
    const beyond = (x: number, z: number, along: number): boolean =>
      setup.cfg.sides.corner.some((d) => around.occupied(x + w.tx * along + w.nx * d, z + w.tz * along + w.nz * d, own));
    w.shut = [beyond(w.ax, w.az, -setup.cfg.sides.party), beyond(w.bx, w.bz, setup.cfg.sides.party)];
  }
  return walls;
}

/** Cómo se reparten los vanos de un edificio: lo mismo para todos sus muros a la calle. */
interface Look {
  bay: number;
  sill: number;
  /** Ancho y alto de una ventana (m). */
  width: (bay: number) => number;
  height: number;
  /** ¿La crujía `bay` de `bays` lleva ventana (W), balcón (B) o respiradero (V) en los pisos de arriba? */
  kind: (bay: number, bays: number) => string;
  balcony: { depth: number; share: number; sunk: boolean };
  frame: boolean;
  /** En qué pisos lleva rejas. */
  guards: (storey: number) => boolean;
  ac: number;
  /** Alto de la puerta de calle, y si hay un garaje. */
  garage: boolean;
  /** Toda la planta baja con cortinas metálicas, una por crujía. */
  shutters: boolean;
  /** Porche enrejado: alto de su muro bajo, fondo y en qué parte de las crujías de la planta baja va. */
  porch: { low: number; depth: number; share: number } | null;
}

/** El suelo al pie de un muro, justo delante y a medio paso. Sin terreno conocido, el del pie del edificio. */
function footing({ terrain, y0, curb }: Subject, cfg: ReliefConfig): Plan['foot'] {
  return (w, u0, u1) => {
    if (!terrain) return { low: cfg.sink, high: cfg.sink };
    let [low, high] = [Infinity, -Infinity];
    for (const u of [u0, (u0 + u1) / 2, u1]) {
      for (const d of [cfg.depth, cfg.footing.reach]) {
        const y = terrain.sample(w.ax + w.tx * u + w.nx * d, w.az + w.tz * u + w.nz * d) + curb - y0;
        low = Math.min(low, y);
        high = Math.max(high, y);
      }
    }
    return { low, high };
  };
}

/**
 * Un vano empieza sobre el punto más alto de la vereda en todo su ancho. Una ventana sube su antepecho; una
 * puerta sube entera, con gradas hasta el punto más bajo. Falso si así no cabe en su piso: ahí no hay vano.
 */
function clearGround(plan: Plan, w: Wall, u: number, v: number, cell: Cell, cfg: ReliefConfig): boolean {
  const f = cfg.footing;
  const { low, high } = plan.foot(w, u + cell.x, u + cell.x + cell.w);
  const up = (y: number): number => Math.ceil(y * 50 - 1e-6) / 50;
  // El piso de un porche no se ve desde la calle: basta con que su muro bajo salga del suelo.
  if (cell.guard && cell.kind === OPENING.loggia) return high <= v + cell.y - f.window;
  if (cell.balcony || cell.kind === OPENING.vent) return high <= v + (cell.balcony ? 0 : cell.y);
  const top = cell.y + cell.h;
  if (cell.kind === OPENING.window) {
    const from = high - v + f.window;
    if (cell.y < from) {
      cell.y = up(from);
      cell.h = snap(top - cell.y, 50);
    }
    // El aire que cuelga debajo tampoco se entierra.
    if (cell.ac !== AC_AT.none && acRect(cell, cfg).y < high - v) cell.ac = AC_AT.none;
    return cell.h >= f.minWindow;
  }
  const from = high - v + f.door;
  if (cell.y < from) {
    cell.y = up(from);
    cell.h = snap(Math.min(cell.h, plan.storey - cell.y - 0.3), 50);
    if (cell.h < f.minDoor) return false;
  }
  cell.drop = v + cell.y - low;
  return cell.drop <= (cell.kind === OPENING.garage ? f.garage : plan.lift ? f.raised.maxDrop : f.maxDrop);
}

/** Los remates sin color propio: el del muro, un poco más claro. */
const lighter = (c: Rgb): Rgb => c.map((v) => Math.min(255, Math.round(v * 1.12 + 6))) as Rgb;

/** Cuánto se distinguen dos colores a la vista (0 a 1, en sRGB). */
const apart = (a: Rgb, b: Rgb): number => Math.hypot(...a.map((v, k) => srgb(v) - srgb(b[k]))) / 441;

const darker = (c: Rgb): Rgb => c.map((v) => Math.round(v * 0.62)) as Rgb;

/** Decide todo lo que se ve de un edificio. `address` = primer texel libre de la tabla. */
export function compose(subject: Subject, walls: Wall[], around: Surroundings, setup: ReliefSetup, address: number): { plan: Plan; address: number } {
  const { cfg } = setup;
  const { ring, seed, height, district } = subject;
  const r = (salt: number): number => rand(seed, salt);
  const range = (list: readonly number[], salt: number): number => lerp(list[0], list[1], r(salt));
  const faces = new Map((district.faces ?? []).flatMap((f) => facing(walls, f.turn).map((w): [Wall, Face] => [w, f])));
  const [measured = null, face = null] = [...faces][0] ?? [];
  if (measured) for (const w of walls) if (w.side !== 'party') w.side = faces.has(w) ? 'street' : 'yard';

  let arcade: Arcade | null = null;
  if (subject.portal !== null && walls.some((w) => w.side === 'street')) {
    const a = cfg.arcade;
    const tall = snap(cfg.sink + (subject.portal || Math.min(range(district.arcade.height, SALT.arcadeHeight), height - district.storey[0] - 1)));
    for (let depth = range(a.depth, SALT.arcadeDepth); depth >= a.minDepth && !arcade; depth -= 0.4) {
      const carved = carve(walls, ring, depth, cfg);
      if (carved) {
        arcade = {
          height: tall, plinth: snap(Math.min(range(a.plinth, SALT.arcadePlinth), tall * 0.5)), depth, bay: range(district.arcade.bay, SALT.arcadeBay), column: range(a.column, SALT.column), round: r(SALT.round) < a.round, ...carved,
        };
      }
    }
  }

  const { lift, half } = subject;
  const parapet = subject.roof.kind === 'parapet' && !half ? (face?.parapet ?? Math.min(range(cfg.parapet, SALT.parapet), height * 0.2)) : 0;
  const shopFront = subject.fullShops && !arcade;
  const base = snap(arcade ? arcade.height + cfg.arcade.fascia : cfg.sink + (shopFront ? Math.min(district.shopHeight ?? cfg.ground.shop, height * 0.7) : (lift?.floor ?? 0)));
  const room = height - parapet - base;
  const storeys = face ? face.rows.length : Math.max(0, Math.min(31, Math.round(room / range(district.storey, SALT.storey))));
  const storey = storeys ? snap(room / storeys) : 0;
  const house = height - (lift?.floor ?? 0) <= cfg.house.maxHeight && storeys <= cfg.house.maxStoreys;

  const some = (probability: number, depth: readonly number[], salt: number, depthSalt: number): number => (r(salt) < probability ? range(depth, depthSalt) : 0);
  const tint = (list: WeightedColor[], salt: number): Rgb => {
    let left = r(salt) * list.reduce((sum, c) => sum + c.weight, 0);
    return palette([(list.find((c) => (left -= c.weight) < 0) ?? list[0]).color])[0];
  };
  const trim = r(SALT.trimmed) < district.trimmed ? tint(district.trims, SALT.trim) : lighter(subject.color);
  const jut = face ? (face.jut ?? 0) : house && !arcade && !shopFront && !lift && storeys > 1 && !subject.shopSpans.length ? some(district.overhang, cfg.house.jut, SALT.jut, SALT.jutDepth) : 0;
  const plan: Plan = {
    seed, y0: subject.y0, height, ring, walls, arcade, roof: subject.roof, house, base, storeys, storey, parapet, jut,
    band: 0, fin: 0, eyebrow: 0, cornice: 0, terrace: 0, unfinished: false, lift, half,
    rubble: !!lift?.wall && r(SALT.rubble) < (district.raised?.stone ?? 0),
    color: subject.color,
    trim,
    sill: lighter(subject.color),
    // El zócalo suele ir del color de los remates, más oscuro; el pie de las columnas de un portal, casi siempre de otro color.
    plinth: arcade && r(SALT.arcadePaint) < cfg.arcade.paint.share
      ? tint(cfg.arcade.paint.colors.filter((c) => apart(palette([c.color])[0], subject.color) > cfg.arcade.paint.apart), SALT.plinth)
      : r(SALT.plinthMatch) < (district.plinthMatch ?? cfg.plinthMatch) ? darker(trim) : tint(district.plinths, SALT.plinth),
    pane: PANE[weighted(district.window.kind, r(SALT.pane)) as keyof typeof PANE],
    rail: RAIL[weighted(district.balcony.rail, r(SALT.rail)) as keyof typeof RAIL],
    wear: subject.wear,
    shops: subject.shops,
    fullShops: subject.fullShops,
    shopTop: arcade || shopFront || !subject.shopSpans.length ? 0 : cfg.sink + Math.min(cfg.ground.shop, storeys ? storey - 0.1 : height * 0.7),
    awning: shopFront ? some(district.awning * cfg.ground.awning.shops, cfg.ground.awning.depth, SALT.awning, SALT.awningDepth) : 0,
    arch: house && r(SALT.arch) < district.dressing.arch,
    metal: district.metals ? tint(district.metals, SALT.metal) : pick(palette(cfg.guards.colors), r(SALT.metal)),
    iron: weighted(district.dressing.iron, r(SALT.iron)),
    skirt: lift?.wall ? base - cfg.sink : (face?.skirt ?? snap(range(cfg.ground.plinth, SALT.skirtHeight))),
    dressing: district.dressing,
    faces,
    foot: footing(subject, cfg),
    lantern: null,
  };

  /** ¿La planta baja se entra desde la calle? (con portal o locales de lado a lado, `base` es el techo de ellos). */
  const grounded = plan.base <= cfg.sink || !!lift;
  // El muro que sube la casa no lleva la pintura de los remates.
  if (lift?.wall) plan.plinth = palette([plan.rubble ? cfg.party.stone : cfg.party.cement])[0];
  const top = cfg.terrace;
  if (parapet && storeys >= top.minStoreys && height <= top.maxHeight && ring.length / 2 <= top.maxSides && Math.abs(signedArea(ring)) <= top.maxArea) {
    if (r(SALT.terrace) < district.terrace) plan.terrace = range(top.height, SALT.terraceHeight);
    else plan.unfinished = r(SALT.unfinished) < district.unfinished;
  }
  const framed = house && r(SALT.framed) < (district.frame ?? 0);
  if (framed || r(SALT.sill) < cfg.sill.painted) plan.sill = plan.trim;
  const { none, out } = district.balcony;
  const drawn = r(SALT.balcony);
  const balcony = drawn < none ? null : { sunk: drawn >= none + out, share: range(district.balcony.share, SALT.balconyShare) };
  const guards = r(SALT.guards) < district.guards.probability ? weighted(district.guards.where, r(SALT.guardWhere)) : 'none';
  const guarded = (s: number): boolean => guards === 'all' || (guards === 'ground' ? s === 0 && !arcade && !shopFront : guards === 'upper' && (s > 0 || !grounded));
  let look: Look;
  if (house) {
    const h = cfg.house;
    const width = range(district.window.width, SALT.share);
    const from = Math.floor(r(SALT.balconyFrom) * 3);
    const open = district.porch && !lift?.wall && !arcade && !shopFront && r(SALT.porch) < district.porch.probability ? district.porch : null;
    if (open) plan.skirt = snap(range(open.low, SALT.skirtHeight));
    plan.eyebrow = some(district.eyebrow, h.eyebrow, SALT.eyebrow, SALT.eyebrowDepth);
    plan.band = r(SALT.band) < district.ledge ? range(h.ledge, SALT.bandDepth) : r(SALT.band) < district.ledge + h.painted ? 0.02 : 0;
    plan.fin = r(SALT.pilaster) < (district.pilaster ?? 0) ? h.pilaster : 0;
    look = {
      bay: open ? range(open.bay, SALT.porchBay) : clamp(width / range(district.window.share, SALT.bay), h.bay[0], h.bay[1]),
      sill: h.sill,
      width: () => width,
      height: range(district.window.height, SALT.height),
      kind: (bay, bays) => {
        if (!balcony) return 'W';
        const count = Math.max(1, Math.round(balcony.share * bays));
        const first = from === 0 ? 0 : from === 1 ? bays - count : Math.floor((bays - count) / 2);
        return bay >= first && bay < first + count ? 'B' : 'W';
      },
      balcony: { sunk: !!balcony?.sunk, share: 0.96, depth: range(balcony?.sunk ? h.sunk : h.out, SALT.balconyDepth) },
      frame: framed,
      guards: guarded,
      ac: district.ac,
      garage: r(SALT.garage) < district.garage && !lift?.wall,
      shutters: r(SALT.shutters) < (district.shutters ?? 0) && !lift?.wall,
      porch: open && { low: plan.skirt, depth: range(open.depth, SALT.porchDepth), share: range(open.share, SALT.porchShare) },
    };
  } else {
    const fitting = cfg.styles.filter((s) => storeys >= s.storeys[0] && storeys <= s.storeys[1] && (district.blocks[s.id] ?? 0) > 0);
    const styles = fitting.length ? fitting : [cfg.styles[cfg.styles.length - 1]];
    const weight = (s: StyleConfig): number => district.blocks[s.id] ?? 1;
    let left = r(SALT.style) * styles.reduce((sum, s) => sum + weight(s), 0);
    const style = styles.find((s) => (left -= weight(s)) < 0) ?? styles[0];
    plan.band = some(style.band.probability, style.band.depth, SALT.band, SALT.bandDepth);
    plan.fin = some(style.fin.probability, style.fin.depth, SALT.fin, SALT.finDepth);
    plan.eyebrow = some(style.eyebrow.probability, style.eyebrow.depth, SALT.eyebrow, SALT.eyebrowDepth);
    plan.cornice = plan.roof.kind === 'parapet' ? some(style.cornice.probability, style.cornice.depth, SALT.cornice, SALT.corniceDepth) : 0;
    const rhythm = pick(style.rhythms, r(SALT.rhythm));
    const share = range(style.window.share, SALT.share);
    const b = style.balcony;
    look = {
      bay: range(style.bay, SALT.bay),
      sill: style.window.sill,
      width: (bay) => bay * share,
      height: range(style.window.height, SALT.height),
      // El ritmo se repite desde los dos extremos, así la fachada queda simétrica.
      kind: (bay, bays) => {
        const k = rhythm[Math.min(bay, bays - 1 - bay) % rhythm.length];
        return k === 'B' && !balcony ? 'W' : k === 'W' && balcony && !rhythm.includes('B') && Math.min(bay, bays - 1 - bay) % 2 === 0 && share < 0.8 ? 'B' : k;
      },
      balcony: { sunk: !!balcony?.sunk, share: range(b.share, SALT.balconyShare), depth: range(balcony?.sunk ? b.sunkDepth : b.depth, SALT.balconyDepth) },
      frame: style.frame > 0,
      guards: guarded,
      ac: district.ac,
      garage: false,
      shutters: false,
      porch: null,
    };
  }

  const finish = FINISH[weighted(district.finish, r(SALT.finish)) as keyof typeof FINISH];
  // Una fachada sin revestir tampoco lo está a los costados.
  const bare = finish === FINISH.block || finish === FINISH.brick || finish === FINISH.cement;
  const side = bare ? finish : FINISH[weighted(district.side, r(SALT.side)) as keyof typeof FINISH];
  const plinth = r(SALT.plinthed) < district.plinth ? FLAG.base | (SKIRT[weighted(district.dressing.skirt, r(SALT.skirt))] << FLAG.skirt) : 0;
  const raisedOn = lift?.wall ? FLAG.base | ((plan.rubble ? SKIRT.stone : SKIRT.paint) << FLAG.skirt) : 0;
  const entrance = (w: Wall, hidden: boolean[]): number => {
    // En una calle empinada la puerta va en la crujía más cercana a la suya donde quepa sobre la vereda.
    const own = Math.floor(r(SALT.door) * w.bays);
    if (hidden[own]) return own;
    const near = hidden.map((_, b) => b).filter((b) => !hidden[b]).sort((a, b) => Math.abs(a - own) - Math.abs(b - own));
    return near.find((b) => cellOf(plan, look, w, 0, b, 0, cfg, false, b).kind === OPENING.entrance) ?? -1;
  };
  const front = measured ?? walls.reduce<Wall | null>((best, w) => (w.side === 'street' && (!best || w.length > best.length) ? w : best), null);
  walls.forEach((w, k) => {
    w.address = address;
    const street = w.side === 'street';
    w.flags = ((street ? finish : side) << FLAG.finish) | (Math.round(clamp(plan.wear, 0, 1) * 31) << FLAG.wear);
    if (w.side !== 'party') w.flags |= raisedOn;
    // Un muro con foto lleva ventanas pintadas: es lo que se ve de lejos, antes de que llegue la foto.
    if (w.side !== 'party' && storeys && storey >= 2.2) {
      const target = street ? look.bay : range(cfg.yard.bay, SALT.yard);
      w.bays = Math.min(250, Math.max(1, Math.round(w.length / target)));
      // Un muro muy corto no lleva ventanas.
      if (w.length < Math.max(1.2, target * 0.45)) w.bays = 0;
      w.margin = w.bays ? snap(Math.min(0.35, w.length * 0.04)) : 0;
      w.bay = snap((w.length - 2 * w.margin) / Math.max(1, w.bays));
      if (street && !raisedOn) w.flags |= plinth;
      if (street && plan.band) w.flags |= FLAG.band;
      if (street && plan.fin) w.flags |= FLAG.fin;
      if (street && look.frame) w.flags |= FLAG.frame;
      if (street && jut) w.flags |= FLAG.jut;
      const own = faces.get(w);
      if (own) {
        const rows = splitMeasured(w, own);
        for (let s = 0; s < storeys; s++) for (let b = 0; b < w.bays; b++) w.cells.push(measuredCell(plan, w, rows[s], b, s, cfg));
        address += RELIEF_TABLE.header + w.cells.length;
        return;
      }
      // Una crujía tapada por el edificio de al lado no lleva vano, aunque el resto del muro dé a la calle.
      const hidden = Array.from({ length: w.bays }, (_, b) =>
        [0.1, 0.5, 0.9].some((f) => {
          const u = w.margin + (b + f) * w.bay;
          return around.occupied(w.ax + w.tx * u + w.nx * cfg.sides.party, w.az + w.tz * u + w.nz * cfg.sides.party, subject.own);
        }),
      );
      // Planta baja sin portal ni locales: una puerta (y a veces un garaje) y las demás crujías con ventana.
      const door = w === front && w.bays && grounded && !w.photo ? entrance(w, hidden) : -1;
      for (let s = 0; s < storeys; s++) for (let b = 0; b < w.bays; b++) w.cells.push(cellOf(plan, look, w, k, b, s, cfg, hidden[b], door));
    }
    if (arcade && street) w.flags |= FLAG.arcade;
    // Los locales de los datos ocupan su tramo de la planta baja.
    if (plan.shopTop && storeys) {
      for (let q = 0; q < subject.shopSpans.length; q += 2) {
        const [u0, u1] = [subject.shopSpans[q] - w.perimeter, subject.shopSpans[q + 1] - w.perimeter];
        for (let b = 0; b < w.bays; b++) {
          const at = w.margin + b * w.bay;
          if (at < u1 - 0.05 && at + w.bay > u0 + 0.05) Object.assign(w.cells[b], { kind: OPENING.shop, ac: AC_AT.none, balcony: 0, guard: false, drop: 0 });
        }
      }
    }
    address += RELIEF_TABLE.header + w.cells.length;
  });
  if (front && r(SALT.lantern) < (district.dressing.lantern ?? 0)) plan.lantern = lanternOn(plan, front, cfg);
  return { plan, address };
}

/** Dónde cabe un farol en la planta baja: junto a la puerta o entre dos vanos, sobre la cabeza de la gente. */
function lanternOn(plan: Plan, w: Wall, cfg: ReliefConfig): Plan['lantern'] {
  const f = cfg.fittings.lantern;
  // Con portal o locales de lado a lado no hay muro a esa altura.
  if (plan.base > cfg.sink || !w.bays || w.photo) return null;
  const ground = w.cells.slice(0, w.bays).flatMap((c, b) => {
    const u = w.margin + b * w.bay;
    if (c.kind === OPENING.none) return [];
    return c.kind === OPENING.shop ? [{ u0: u, u1: u + w.bay, top: plan.shopTop, door: false }] : [{ u0: u + c.x, u1: u + c.x + c.w, top: c.y + c.h + plan.base + (plan.eyebrow ? 0.3 : 0), door: c.kind === OPENING.entrance }];
  });
  const door = ground.find((o) => o.door);
  const mid = door ? (door.u0 + door.u1) / 2 : w.length / 2;
  const posts = Array.from({ length: w.bays + 1 }, (_, i) => w.margin + i * w.bay);
  const spots = [...posts, ...ground.flatMap((o) => [o.u0 - f.side, o.u1 + f.side])].sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid));
  const ceiling = plan.storeys > 1 ? plan.base + plan.storey - (plan.band ? cfg.band : 0) : plan.height - plan.parapet;
  for (const u of spots) {
    if (u < f.side || u > w.length - f.side) continue;
    const post = plan.fin ? Math.min(...posts.map((p) => Math.abs(p - u))) : Infinity;
    if (post > 0.05 && post < cfg.fin / 2 + f.clear / 2) continue;
    const v = Math.min(plan.foot(w, u, u).high + f.y, ceiling - f.over);
    if (v < plan.foot(w, u, u).high + f.y * 0.75) continue;
    if (ground.some((o) => u > o.u0 - f.clear && u < o.u1 + f.clear && o.top > v - f.under)) continue;
    return { wall: w, u, v, d: post <= 0.05 ? plan.fin : 0 };
  }
  return null;
}

/** La luz de un farol en el mundo: posición, hacia dónde mira el muro, alto sobre la vereda, cuánto muro tiene a cada lado y cuánto sale de él (LANTERN_STRIDE valores). */
export function lanternLight(plan: Plan, cfg: ReliefConfig): number[] {
  const l = plan.lantern;
  if (!l) return [];
  const { wall: w, u, v } = l;
  const d = cfg.depth + cfg.fittings.lantern.reach - plan.jut;
  return [w.ax + w.tx * u + w.nx * d, plan.y0 + v, w.az + w.tz * u + w.nz * d, w.nx, w.nz, v - plan.foot(w, u, u).high, u, w.length - u, cfg.fittings.lantern.reach];
}

/** El muro más largo que mira hacia `turn` (grados), si alguno no está pegado al vecino. */
function facing(walls: Wall[], turn: number): Wall[] {
  const [x, z] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  return walls.filter((w) => w.side !== 'party' && w.nx * x + w.nz * z > 0.9).sort((a, b) => b.length - a.length).slice(0, 1);
}

/**
 * Parte un muro medido en crujías y devuelve sus vanos. Todas las crujías miden igual, así que si la ficha no dice
 * cuántas son, busca las que, con su margen, corren menos los vanos de su sitio.
 */
function splitMeasured(w: Wall, { bays: given, rows }: Face): FaceOpening[][] {
  w.margin = 0;
  w.bays = given ?? 0;
  if (given) w.bay = snap(w.length / given);
  if (given !== undefined) return rows;
  const gap = 0.05;
  const kept = rows.map((row) => row.filter(({ u }) => u[1] + gap <= w.length));
  const widest = Math.max(...kept.flat().map(({ u }) => u[1] - u[0]));
  const put = ({ u }: FaceOpening, bays: number, margin: number, bay: number): { at: number; off: number } => {
    const at = clamp(Math.floor(((u[0] + u[1]) / 2 - margin) / bay), 0, bays - 1);
    const from = margin + at * bay;
    return { at, off: clamp(u[0], from + gap, from + bay - gap - (u[1] - u[0])) - u[0] };
  };
  let least = Infinity;
  for (let bays = 1; bays <= w.length / (widest + 2 * gap); bays++) {
    for (let margin = 0; margin <= 1.5 && (w.length - 2 * margin) / bays >= widest + 2 * gap; margin += 0.1) {
      const spots = kept.map((row) => row.map((o) => put(o, bays, margin, (w.length - 2 * margin) / bays)));
      const shared = spots.reduce((n, row) => n + row.length - new Set(row.map(({ at }) => at)).size, 0);
      const off = spots.flat().reduce((sum, o) => sum + Math.abs(o.off), 100 * shared);
      if (off >= least - 1e-6) continue;
      least = off;
      w.bays = bays;
      w.margin = snap(margin);
    }
  }
  if (!w.bays) return kept;
  w.bay = snap((w.length - 2 * w.margin) / w.bays);
  return kept.map((row) => row.map((o) => {
    const { off } = put(o, w.bays, w.margin, w.bay);
    return { ...o, u: [o.u[0] + off, o.u[1] + off] };
  }));
}

/** Una crujía de una fachada medida: el vano que tiene ahí su centro, o ninguno. */
function measuredCell(plan: Plan, w: Wall, row: FaceOpening[], bay: number, storey: number, cfg: ReliefConfig): Cell {
  const random = Math.floor(rand(plan.seed, SALT.cells + 8 * (bay + 64 * storey)) * (1 << GUARD_BIT));
  const none: Cell = { kind: OPENING.none, x: 0, w: 0, y: 0, h: 0, ac: AC_AT.none, random, guard: false, balcony: 0, span: 0, rail: false, drop: 0 };
  const from = w.margin + bay * w.bay;
  const o = row.find(({ u }) => (u[0] + u[1]) / 2 >= from && (u[0] + u[1]) / 2 < from + w.bay);
  if (!o) return none;
  const x = snap(Math.max(0, o.u[0] - from));
  const y = snap(o.v[0], 50);
  const cell: Cell = {
    ...none, kind: OPENING[o.kind], x, w: snap(Math.min(o.u[1] - from, w.bay) - x), y, h: snap(Math.min(o.v[1], plan.storey - 0.05) - y, 50),
    ac: AC_AT[o.ac ?? 'none'], guard: !!o.guard, balcony: o.balcony ?? 0, rail: !!o.rail, span: o.span ?? w.bay * 0.96,
  };
  return clearGround(plan, w, from, plan.base + storey * plan.storey, cell, cfg) ? cell : none;
}

/** Lo que lleva una crujía en un piso. `door` = la crujía de la puerta de calle (-1 si este muro no la tiene). */
function cellOf(plan: Plan, look: Look, w: Wall, wall: number, bay: number, storey: number, cfg: ReliefConfig, hidden: boolean, door: number): Cell {
  const cell = drawCell(plan, look, w, wall, bay, storey, cfg, hidden, door);
  if (cell.kind === OPENING.none || clearGround(plan, w, w.margin + bay * w.bay, plan.base + storey * plan.storey, cell, cfg)) return cell;
  return { ...cell, kind: OPENING.none, w: 0, h: 0, ac: AC_AT.none, guard: false, balcony: 0, rail: false, drop: 0 };
}

function drawCell(plan: Plan, look: Look, w: Wall, wall: number, bay: number, storey: number, cfg: ReliefConfig, hidden: boolean, front: number): Cell {
  const own = (k: number): number => rand(plan.seed, SALT.cells + k + 8 * (bay + 64 * (storey + 32 * wall)));
  const street = w.side === 'street';
  const ground = storey === 0 && (plan.base <= cfg.sink || !!plan.lift);
  const cell: Cell = {
    kind: OPENING.none, x: 0, w: 0, y: 0, h: 0, ac: AC_AT.none, random: Math.floor(own(0) * (1 << GUARD_BIT)), guard: false, balcony: 0, span: 0, rail: false, drop: 0,
  };
  if (hidden) return cell;
  const place = (kind: number, width: number, y: number, height: number): void => {
    cell.kind = kind;
    cell.w = snap(clamp(width, 0.4, w.bay - 0.3));
    cell.x = snap((w.bay - cell.w) / 2);
    cell.y = snap(y, 50);
    cell.h = snap(Math.min(height, plan.storey - y - 0.3), 50);
  };
  if (!street) {
    if (own(1) < cfg.yard.missing) return cell;
    place(OPENING.window, Math.min(w.bay * cfg.yard.share, cfg.yard.width), cfg.yard.sill, cfg.yard.height);
  } else {
    const door = ground ? front : -1;
    if (bay === door) {
      place(OPENING.entrance, cfg.ground.door[0], 0.02, cfg.ground.door[1]);
      cell.guard = look.guards(0);
      return cell;
    }
    if ((ground && look.shutters) || (door >= 0 && look.garage && w.bay >= cfg.ground.garage[0] && bay === (door + 1) % w.bays)) {
      place(OPENING.garage, cfg.ground.garage[1], 0.02, cfg.ground.garage[2]);
      return cell;
    }
    // Solo en el muro de la puerta: dos porches que doblan la esquina se cruzarían por dentro.
    if (door >= 0 && look.porch && w.bay > 1.8 && own(5) < look.porch.share) {
      const { low, depth } = look.porch;
      place(OPENING.loggia, w.bay * 0.94, low, plan.storey);
      cell.span = cell.w;
      cell.balcony = -depth;
      cell.guard = true;
      return cell;
    }
    const type = ground || w.photo ? 'W' : look.kind(bay, w.bays);
    if (type === 'V') place(OPENING.vent, cfg.vent[0], plan.storey - 0.5 - cfg.vent[1], cfg.vent[1]);
    else if (type === 'B' && w.bay > 1.8) {
      const { sunk, share, depth } = look.balcony;
      cell.rail = plan.rail !== RAIL.solid;
      cell.span = w.bay * share;
      if (sunk) {
        const from = cell.rail ? 0.02 : cfg.balcony.parapet;
        place(OPENING.loggia, cell.span, from, plan.storey - from - 0.35);
        cell.balcony = -depth;
      } else {
        place(cell.rail ? OPENING.door : OPENING.parapetDoor, Math.min(cell.span * 0.72, 2.6), 0.02, cfg.balcony.door);
        cell.balcony = depth;
      }
      return cell;
    } else place(OPENING.window, look.width(w.bay), look.sill, look.height);
  }
  if (cell.kind === OPENING.window) {
    cell.guard = look.guards(storey);
    if (own(2) < (street ? look.ac : look.ac * 0.6)) {
      // Debajo de la ventana si cabe; si no, al lado.
      const beside = cell.x > cfg.ac.width + 0.15;
      cell.ac = beside && own(3) < 0.5 ? (own(4) < 0.5 ? AC_AT.left : AC_AT.right) : AC_AT.below;
    }
  }
  return cell;
}

/** Dónde cuelga el aire de una celda (desde el borde de la crujía y desde el piso). El shader usa la misma cuenta. */
export function acRect(cell: Cell, cfg: ReliefConfig): { x: number; y: number } {
  const { width, height } = cfg.ac;
  const y = cell.ac === AC_AT.below ? cell.y - height - 0.1 : cell.y;
  const x = cell.ac === AC_AT.below ? cell.x + (cell.w - width) / 2 : cell.ac === AC_AT.left ? cell.x - width - 0.12 : cell.x + cell.w + 0.12;
  return { x, y };
}

/** Cuánto sube el arco de un vano de `w` × `h` m sobre su arranque (0 = es recto). El shader usa la misma cuenta. */
export function archRise(plan: Plan, wall: Wall, cell: Cell, cfg: ReliefConfig): number {
  if (!plan.arch || wall.side !== 'street' || (cell.kind !== OPENING.window && cell.kind !== OPENING.entrance)) return 0;
  return Math.min(cell.w / 2, cfg.arch.rise, cell.h * cfg.arch.share);
}

/** Un canal de luz lineal (byte) en sRGB (byte). */
const srgb = (v: number): number => {
  const l = v / 255;
  return Math.round(255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055));
};
const cm = (m: number): number => clamp(Math.round(m * 100), 0, 0xffff);

/** Una medida (cm) y, en los bits de arriba, lo que se come la esquina (ver CORNER). */
const withCorner = (size: number, inset: number): number => Math.min(size, (1 << CORNER.shift) - 1) | (clamp(Math.ceil(inset / CORNER.step - 0.01), 0, 63) << CORNER.shift);

/** Escribe un edificio en la tabla del tramo (ver RELIEF_TABLE). */
export function packPlan(data: Uint16Array, p: Plan, cfg: ReliefConfig): void {
  const trim = p.trim.map(srgb);
  const plinth = p.plinth.map(srgb);
  p.walls.forEach((w, index) => {
    const a = p.arcade;
    const street = w.side === 'street';
    const s = a?.inner[index];
    const from = s ? (s.ax - w.ax) * w.tx + (s.az - w.az) * w.tz : 0;
    const to = s ? w.length - (s.bx - w.ax) * w.tx - (s.bz - w.az) * w.tz : 0;
    const plinthTop = a && street ? cfg.arcade.floorLift + a.plinth : p.base > cfg.sink && !p.lift?.wall ? 0 : p.skirt;
    data.set(
      [
        cm(w.margin) | (p.pane << 8) | (p.rail << 10) | (p.arch && street ? 1 << ARCH_BIT : 0), w.bays | (p.storeys << 8), cm(w.bay), cm(p.storey),
        cm(p.base), street ? p.shops : 0, Math.floor(rand(p.seed, 90 + index) * 0xffff), w.flags,
        trim[0] | (trim[1] << 8), trim[2] | (plinth[0] << 8), plinth[1] | (plinth[2] << 8), cm(p.height),
        a ? cm(a.height) : street ? cm(p.shopTop) : 0, a ? withCorner(cm(a.depth), from) : 0, a ? withCorner(cm(w.length / Math.max(1, Math.round(w.length / a.bay))), to) : 0, cm(plinthTop),
      ],
      w.address * 4,
    );
    w.cells.forEach((c, k) => {
      data.set(
        [cm(c.x), cm(c.w) | (c.kind << 12), Math.round(c.y * 50) | (Math.round(c.h * 50) << 8), c.random | (c.guard ? 1 << GUARD_BIT : 0) | (c.ac << 14)],
        (w.address + RELIEF_TABLE.header + k) * 4,
      );
    });
  });
}
