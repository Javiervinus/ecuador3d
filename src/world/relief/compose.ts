import type { GameConfig } from '../../core/types';
import { type Rgb, insideRing, lerp, rand, signedArea } from '../rings';
import { AC_AT, FINISH, FLAG, OPENING, RELIEF_TABLE } from './format';

export type ReliefConfig = GameConfig['buildings']['relief'];
type StyleConfig = ReliefConfig['styles'][number];

/** Lo que el worker recibe para armar el relieve: la config y, en el marco local, dónde se aplica. */
export interface ReliefSetup {
  cfg: ReliefConfig;
  areas: { x: number; z: number }[][];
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
  /** Balcón que sale (m) o que se hunde (negativo); 0 = no hay. */
  balcony: number;
  rail: boolean;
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
}

export interface Arcade {
  /** Cielo raso sobre el pie del edificio. */
  height: number;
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
  height: number;
  ring: number[];
  walls: Wall[];
  arcade: Arcade | null;
  /** Altura del primer piso con ventanas, pisos y alto de cada uno. */
  base: number;
  storeys: number;
  storey: number;
  parapet: number;
  style: StyleConfig;
  /** Cuánto salen las bandas, las pilastras, el alero de las ventanas y la cornisa (0 = no hay). */
  band: number;
  fin: number;
  eyebrow: number;
  cornice: number;
  color: Rgb;
  trim: string;
  plinth: string;
  /** Registro de locales del edificio y si toda la planta baja son locales. */
  shops: number;
  fullShops: boolean;
  /** Toldo sobre los locales sin portal (m que sale; 0 = no hay). */
  awning: number;
}

/** Azar de cada decisión de un edificio: un número distinto por decisión. */
const SALT = {
  style: 21, rhythm: 22, bay: 23, share: 24, height: 25, trim: 26, plinth: 27, band: 28, bandDepth: 29, fin: 30, finDepth: 31,
  eyebrow: 32, eyebrowDepth: 33, cornice: 34, corniceDepth: 35, finish: 36, parapet: 37, arcadeHeight: 38, arcadeDepth: 39,
  arcadeBay: 40, column: 41, round: 42, balcony: 43, balconyDepth: 44, rail: 45, balconyShare: 46, guards: 47, yard: 48,
  partyFinish: 49, storey: 50, awning: 51, awningDepth: 52, cells: 1000,
} as const;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
/** Al centímetro (o a 1/steps m), como queda en la tabla: la geometría y el shader parten de lo mismo. */
const snap = (v: number, steps = 100): number => Math.floor(v * steps + 1e-6) / steps;
const pick = <T>(list: readonly T[], r: number): T => list[Math.min(list.length - 1, Math.floor(r * list.length))];

/** Huellas del tramo en una grilla: "¿hay un edificio en (x, z)?" sin recorrerlas todas. */
export class Surroundings {
  private readonly cells = new Map<string, Footprint[]>();

  constructor(
    footprints: Footprint[],
    private readonly size = 25,
  ) {
    for (const f of footprints) {
      for (let i = Math.floor(f.minX / size); i <= Math.floor(f.maxX / size); i++) {
        for (let j = Math.floor(f.minZ / size); j <= Math.floor(f.maxZ / size); j++) {
          const key = `${i},${j}`;
          const list = this.cells.get(key);
          if (list) list.push(f);
          else this.cells.set(key, [f]);
        }
      }
    }
  }

  occupied(x: number, z: number, own: number[]): boolean {
    const list = this.cells.get(`${Math.floor(x / this.size)},${Math.floor(z / this.size)}`);
    return !!list?.some((f) => f.ring !== own && x >= f.minX && x <= f.maxX && z >= f.minZ && z <= f.maxZ && insideRing(f.ring, x, z));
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

/** Tipo de cada crujía: el ritmo se repite desde los dos extremos, así la fachada queda simétrica. */
function rhythmAt(rhythm: string, bay: number, bays: number): string {
  return rhythm[Math.min(bay, bays - 1 - bay) % rhythm.length];
}

export interface Subject {
  seed: number;
  y0: number;
  height: number;
  ring: number[];
  color: Rgb;
  /** Con portal: alto medido en una foto (m sobre la vereda), 0 si no se midió, o null si no lleva. */
  portal: number | null;
  shops: number;
  fullShops: boolean;
}

/** Decide todo lo que se ve de un edificio. `address` = primer texel libre de la tabla. */
export function compose(subject: Subject, around: Surroundings, setup: ReliefSetup, address: number): { plan: Plan; address: number } {
  const { cfg } = setup;
  const { ring, seed, height } = subject;
  const r = (salt: number): number => rand(seed, salt);
  const range = (list: number[], salt: number): number => lerp(list[0], list[1], r(salt));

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
      address: 0, margin: 0, bay: length, bays: 0, cells: [], flags: 0,
    });
    perimeter += length;
  }
  for (const w of walls) {
    w.side = sideOf(w, ring, around, cfg);
    w.photo = hasPhoto(w, setup);
    if (w.photo) w.side = 'street';
  }

  let arcade: Arcade | null = null;
  if (subject.portal !== null && walls.some((w) => w.side === 'street')) {
    const a = cfg.arcade;
    const tall = snap(cfg.sink + (subject.portal || Math.min(range(a.height, SALT.arcadeHeight), height - cfg.storey[0] - 1)));
    for (let depth = range(a.depth, SALT.arcadeDepth); depth >= a.minDepth && !arcade; depth -= 0.4) {
      const carved = carve(walls, ring, depth, cfg);
      if (carved) {
        arcade = {
          height: tall, depth, bay: range(a.bay, SALT.arcadeBay), column: range(a.column, SALT.column), round: r(SALT.round) < a.round, ...carved,
        };
      }
    }
  }

  const parapet = range(cfg.parapet, SALT.parapet);
  const shopFront = subject.fullShops && !arcade;
  const base = snap(arcade ? arcade.height + cfg.arcade.fascia : cfg.sink + (shopFront ? Math.min(cfg.ground.shop, height * 0.7) : 0));
  const room = height - parapet - base;
  const storeys = Math.max(0, Math.round(room / range(cfg.storey, SALT.storey)));
  const storey = storeys ? snap(room / storeys) : 0;

  const fitting = cfg.styles.filter((s) => storeys >= s.storeys[0] && storeys <= s.storeys[1]);
  const styles = fitting.length ? fitting : [cfg.styles[cfg.styles.length - 1]];
  let left = r(SALT.style) * styles.reduce((sum, s) => sum + s.weight, 0);
  const style = styles.find((s) => (left -= s.weight) < 0) ?? styles[0];
  const some = (o: { probability: number; depth: number[] }, salt: number, depthSalt: number): number =>
    r(salt) < o.probability ? range(o.depth, depthSalt) : 0;

  const plan: Plan = {
    seed, y0: subject.y0, height, ring, walls, arcade, base, storeys, storey, parapet, style,
    band: some(style.band, SALT.band, SALT.bandDepth),
    fin: some(style.fin, SALT.fin, SALT.finDepth),
    eyebrow: some(style.eyebrow, SALT.eyebrow, SALT.eyebrowDepth),
    cornice: some(style.cornice, SALT.cornice, SALT.corniceDepth),
    color: subject.color,
    trim: pick(cfg.trims, r(SALT.trim)),
    plinth: pick(cfg.plinths, r(SALT.plinth)),
    shops: subject.shops,
    fullShops: subject.fullShops,
    awning: shopFront && r(SALT.awning) < cfg.ground.awning.probability ? range(cfg.ground.awning.depth, SALT.awningDepth) : 0,
  };

  const rhythm = pick(style.rhythms, r(SALT.rhythm));
  const finish = FINISH[pick(style.finishes, r(SALT.finish)) as keyof typeof FINISH];
  const guards = r(SALT.guards) < cfg.guards.probability;
  walls.forEach((w, k) => {
    w.address = address;
    const street = w.side === 'street';
    // Un muro con foto lleva ventanas pintadas: es lo que se ve de lejos, antes de que llegue la foto.
    if (w.side === 'party' || !storeys || storey < 2.2) {
      const bare = FINISH[pick(cfg.party.finishes, r(SALT.partyFinish)) as keyof typeof FINISH];
      w.flags = (w.side === 'party' ? bare : finish) << FLAG.finish;
    } else {
      const target = street ? range(style.bay, SALT.bay) : range(cfg.yard.bay, SALT.yard);
      w.bays = Math.max(1, Math.round(w.length / target));
      // Un muro muy corto no lleva ventanas.
      if (w.length < target * 0.45) w.bays = 0;
      w.margin = w.bays ? snap(Math.min(0.35, w.length * 0.04)) : 0;
      w.bay = snap((w.length - 2 * w.margin) / Math.max(1, w.bays));
      w.flags = (finish << FLAG.finish) | FLAG.base;
      if (street && plan.band) w.flags |= FLAG.band;
      if (street && plan.fin) w.flags |= FLAG.fin;
      if (street && style.frame) w.flags |= FLAG.frame;
      if (guards) w.flags |= FLAG.guards;
      // Una crujía tapada por el edificio de al lado no lleva vano, aunque el resto del muro dé a la calle.
      const hidden = Array.from({ length: w.bays }, (_, b) =>
        [0.1, 0.5, 0.9].some((f) => {
          const u = w.margin + (b + f) * w.bay;
          return around.occupied(w.ax + w.tx * u + w.nx * cfg.sides.party, w.az + w.tz * u + w.nz * cfg.sides.party, ring);
        }),
      );
      for (let s = 0; s < storeys; s++) for (let b = 0; b < w.bays; b++) w.cells.push(cellOf(plan, w, k, b, s, rhythm, cfg, r, hidden[b]));
    }
    if (arcade && street) w.flags |= FLAG.arcade;
    address += RELIEF_TABLE.header + w.cells.length;
  });
  return { plan, address };
}

function cellOf(plan: Plan, w: Wall, wall: number, bay: number, storey: number, rhythm: string, cfg: ReliefConfig, r: (salt: number) => number, hidden: boolean): Cell {
  const { style } = plan;
  const own = (k: number): number => rand(plan.seed, SALT.cells + k + 8 * (bay + 64 * (storey + 32 * wall)));
  const street = w.side === 'street';
  const ground = storey === 0 && plan.base <= cfg.sink;
  const cell: Cell = { kind: OPENING.none, x: 0, w: 0, y: 0, h: 0, ac: AC_AT.none, random: Math.floor(own(0) * 0x4000), balcony: 0, rail: false };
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
    place(OPENING.window, w.bay * cfg.yard.share, cfg.yard.sill, cfg.yard.height);
  } else {
    // Planta baja sin portal ni locales: una puerta y las demás crujías con ventana.
    if (ground && bay === Math.floor(r(SALT.yard) * w.bays)) {
      place(OPENING.entrance, cfg.ground.door[0], 0.02, cfg.ground.door[1]);
      return cell;
    }
    const type = ground || w.photo ? 'W' : rhythmAt(rhythm, bay, w.bays);
    if (type === 'V') place(OPENING.vent, cfg.vent[0], plan.storey - 0.5 - cfg.vent[1], cfg.vent[1]);
    else if (type === 'B' && w.bay > 2.2) {
      const b = style.balcony;
      const sunk = r(SALT.balcony) < b.sunk;
      cell.rail = r(SALT.rail) < b.rail;
      const share = lerp(b.share[0], b.share[1], r(SALT.balconyShare));
      if (sunk) {
        const from = cell.rail ? 0.02 : cfg.balcony.parapet;
        place(OPENING.loggia, w.bay * share, from, plan.storey - from - 0.35);
        cell.balcony = -lerp(b.sunkDepth[0], b.sunkDepth[1], r(SALT.balconyDepth));
      } else {
        place(OPENING.door, w.bay * share * 0.72, 0.02, cfg.balcony.door);
        cell.balcony = lerp(b.depth[0], b.depth[1], r(SALT.balconyDepth));
      }
    } else {
      const { share, sill, height } = style.window;
      place(OPENING.window, w.bay * lerp(share[0], share[1], r(SALT.share)), sill, lerp(height[0], height[1], r(SALT.height)));
    }
  }
  if (cell.kind === OPENING.window && own(2) < (street ? style.ac : style.ac * 0.6)) {
    // Debajo de la ventana si cabe; si no, al lado.
    const beside = cell.x > cfg.ac.width + 0.15;
    cell.ac = beside && own(3) < 0.5 ? (own(4) < 0.5 ? AC_AT.left : AC_AT.right) : AC_AT.below;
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

const srgb = (hex: string): number[] => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
const cm = (m: number): number => clamp(Math.round(m * 100), 0, 0xffff);

/** La tabla del tramo (ver RELIEF_TABLE). */
export function packPlans(plans: Plan[], texels: number, cfg: ReliefConfig): Uint16Array {
  const { width, header } = RELIEF_TABLE;
  const data = new Uint16Array(Math.max(1, Math.ceil(texels / width)) * width * 4);
  for (const p of plans) {
    const trim = srgb(p.trim);
    const plinth = srgb(p.plinth);
    p.walls.forEach((w, index) => {
      const a = p.arcade;
      const plinthTop = a && w.side === 'street' ? cfg.arcade.plinth : p.base > cfg.sink ? 0 : 0.7;
      data.set(
        [
          cm(w.margin), w.bays | (p.storeys << 8), cm(w.bay), cm(p.storey),
          cm(p.base), w.side === 'street' ? p.shops : 0, Math.floor(rand(p.seed, 90 + index) * 0xffff), w.flags,
          trim[0] | (trim[1] << 8), trim[2] | (plinth[0] << 8), plinth[1] | (plinth[2] << 8), cm(p.height),
          a ? cm(a.height) : 0, a ? cm(a.depth) : 0, a ? cm(w.length / Math.max(1, Math.round(w.length / a.bay))) : 0, cm(plinthTop),
        ],
        w.address * 4,
      );
      w.cells.forEach((c, k) => {
        data.set(
          [cm(c.x), cm(c.w) | (c.kind << 12), Math.round(c.y * 50) | (Math.round(c.h * 50) << 8), c.random | (c.ac << 14)],
          (w.address + header + k) * 4,
        );
      });
    });
  }
  return data;
}
