import type { Heightmap } from '../heightmap';
import { type Rgb, type Vec3, lerp, palette, rand } from '../rings';
import { OPENING, PART, type ReliefConfig } from '../../formats/relief';
import type { ReliefMesh } from './build';
import type { Plan, Wall } from './compose';
import type { DistrictStyle } from '../../formats/districts';
import type { FenceBlock } from './fences';
import type { Streets } from './streets';

/**
 * Casas de ladera. En los datos, el pie de una casa es lo más bajo de su terreno; en un barrio de laderas su piso
 * va donde de verdad se entra: cuesta arriba queda sobre un muro de contención, con gradas a la calle; cuesta
 * abajo, a la altura de la vereda, con el muro del sótano hacia atrás. También los pisos a medio hacer.
 */

/** Cuánto sube el primer piso sobre el pie de la huella, cuánto de eso es muro a la vista sobre la calle, y cuánto hay libre delante antes de la vereda (m). */
export interface Lift {
  floor: number;
  wall: number;
  room: number;
}

/** El piso que quedó a medio hacer sobre la losa: su alto, y si tiene paredes de bloque, una losa encima o solo las columnas. */
export interface HalfStorey {
  height: number;
  kind: 'walls' | 'frame' | 'columns';
}

/** Azar de cada decisión (los de compose.ts no pasan de 100 y los de fences.ts empiezan en 201). */
const SALT = { raised: 301, extra: 302, cap: 303, rail: 304, way: 305, half: 311, kind: 312, height: 313, panel: 400, hole: 500, stub: 600 } as const;

/** El muro de la calle donde se entra: el más largo. */
const frontOf = (walls: Wall[]): Wall | null => walls.reduce<Wall | null>((best, w) => (w.side === 'street' && (!best || w.length > best.length) ? w : best), null);

/** Cuánto sube la casa, o null si está en lo plano, no da a una calle o la fachada es una foto. */
export function liftOf(
  { walls, ring, y0, curb, seed }: { walls: Wall[]; ring: number[]; y0: number; curb: number; seed: number },
  raised: NonNullable<DistrictStyle['raised']>,
  terrain: Heightmap,
  streets: Streets | null,
  cfg: ReliefConfig,
): Lift | null {
  const front = frontOf(walls);
  if (!front || front.photo || front.length < cfg.footing.raised.minFront) return null;
  const at = (u: number, d: number): [number, number] => [front.ax + front.tx * u + front.nx * d, front.az + front.tz * u + front.nz * d];
  let high = -Infinity;
  let room = Infinity;
  for (const f of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    const [x, z] = at(front.length * f, cfg.footing.reach);
    high = Math.max(high, terrain.sample(x, z) + curb - y0);
    room = Math.min(room, streets?.room(...at(front.length * f, 0), front.nx, front.nz, 0, cfg.footing.raised.reach) ?? Infinity);
  }
  let top = -Infinity;
  for (let k = 0; k < ring.length; k += 2) top = Math.max(top, terrain.sample(ring[k], ring[k + 1]) - y0);
  const climb = top - high;
  const r = (salt: number): number => rand(seed, salt);
  const wall = climb >= raised.from && r(SALT.raised) < raised.share ? Math.min(raised.height[1], Math.max(raised.height[0], climb + lerp(raised.extra[0], raised.extra[1], r(SALT.extra)))) : 0;
  const floor = Math.floor((high + wall - cfg.sink) * 100) / 100;
  return floor < cfg.footing.raised.least ? null : { floor, wall, room: room === Infinity ? cfg.footing.raised.reach : room };
}

/** Si esta casa quedó con un piso a medio hacer; `height` es el alto de sus muros. */
export function halfStoreyOf(seed: number, height: number, area: number, style: NonNullable<DistrictStyle['half']>, cfg: ReliefConfig): (HalfStorey & { taken: boolean }) | null {
  const h = cfg.halfStorey;
  if (height > h.maxHeight || area > h.maxArea || area < h.minArea) return null;
  const storey = lerp(h.height[0], h.height[1], rand(seed, SALT.height));
  // Con dos pisos, el de arriba es el que falta terminar; con uno, se está agregando.
  const taken = height >= h.least + storey;
  if (rand(seed, SALT.half) >= (taken ? style.upper : style.added)) return null;
  const pick = rand(seed, SALT.kind) * (style.walls + style.frame + style.columns);
  return { height: Math.floor(storey * 100) / 100, kind: pick < style.walls ? 'walls' : pick < style.walls + style.frame ? 'frame' : 'columns', taken };
}

/** Un peldaño (o el descanso): caja pegada al muro, de u0 a u1 y de d0 a d1, con su huella a `top` sobre el pie del edificio. */
interface Tread {
  u0: number;
  u1: number;
  d0: number;
  d1: number;
  top: number;
  foot: number;
}

export interface Flight {
  treads: Tread[];
  /** Hacia dónde baja: de frente (0) o a lo largo del muro. */
  way: -1 | 0 | 1;
  rail: boolean;
}

/** La puerta en alto de una casa subida, con el muro donde está. */
function raisedDoor(plan: Plan, cfg: ReliefConfig): { wall: Wall; u0: number; u1: number; sill: number } | null {
  if (!plan.lift?.wall) return null;
  for (const w of plan.walls) {
    const k = w.cells.slice(0, w.bays).findIndex((c) => c.kind === OPENING.entrance);
    if (k < 0) continue;
    const c = w.cells[k];
    if (c.drop <= cfg.footing.maxDrop) return null;
    const u0 = w.margin + k * w.bay + c.x;
    return { wall: w, u0, u1: u0 + c.w, sill: plan.base + c.y };
  }
  return null;
}

/** Las gradas de esa puerta: de frente si caben antes de la vereda; si no, pegadas al muro desde un descanso. */
export function flightOf(plan: Plan, cfg: ReliefConfig): (Flight & { wall: Wall }) | null {
  const door = raisedDoor(plan, cfg);
  if (!door) return null;
  const s = cfg.footing.raised;
  const { wall: w, sill } = door;
  const face = cfg.depth + s.skin;
  const mid = (door.u0 + door.u1) / 2;
  const half = Math.max((door.u1 - door.u0) / 2 + 0.1, s.width / 2);
  const low = (u0: number, u1: number): number => plan.foot(w, Math.max(0, u0), Math.min(w.length, u1)).low;
  const luck = rand(plan.seed, SALT.way);
  const build = (way: -1 | 0 | 1): Tread[] | null => {
    const start = low(mid - half, mid + half);
    let n = Math.max(1, Math.ceil((sill - start) / s.rise));
    if (way === 0) {
      if (n * s.run > plan.lift!.room - face + s.over) return null;
      const top = (k: number): number => sill - (k * (sill - start)) / n;
      return Array.from({ length: n }, (_, k) => ({ u0: mid - half, u1: mid + half, d0: face - 0.02, d1: face + (k + 1) * s.run, top: top(k), foot: start }));
    }
    const edge = mid + way * half;
    // El suelo donde llega la escalera puede estar más bajo o más alto que al pie de la puerta.
    for (let q = 0; q < 3; q++) n = Math.max(1, Math.ceil((sill - low(edge, edge + way * n * s.run)) / s.rise));
    const end = edge + way * n * s.run;
    if (end < -s.past || end > w.length + s.past) return null;
    const foot = low(Math.min(edge, end), Math.max(edge, end));
    const treads: Tread[] = [{ u0: mid - half, u1: mid + half, d0: face - 0.02, d1: face + s.landing, top: sill, foot: Math.min(foot, start) }];
    for (let k = 1; k < n; k++) {
      const [a, b] = [edge + way * (k - 1) * s.run, edge + way * k * s.run];
      treads.push({ u0: Math.min(a, b), u1: Math.max(a, b), d0: face - 0.02, d1: face + s.landing, top: sill - (k * (sill - foot)) / n, foot });
    }
    return treads;
  };
  const side: -1 | 1 = luck < 0.5 ? -1 : 1;
  for (const way of [0, side, -side as -1 | 1] as const) {
    const treads = build(way);
    if (treads) return { wall: w, treads, way, rail: rand(plan.seed, SALT.rail) < s.rail };
  }
  return null;
}

/** Las gradas como suelo para subir por ellas. `groundAt`: el terreno con su vereda, desde donde se cuentan los altos. */
export function flightBlocks(plan: Plan, cfg: ReliefConfig, groundAt: (x: number, z: number) => number): FenceBlock[] {
  const flight = flightOf(plan, cfg);
  if (!flight) return [];
  const { wall: w, treads } = flight;
  return treads.map((t) => {
    const at = (u: number, d: number): [number, number] => [w.ax + w.tx * u + w.nx * d, w.az + w.tz * u + w.nz * d];
    const [x, z] = at((t.u0 + t.u1) / 2, (t.d0 + t.d1) / 2);
    return { ring: [...at(t.u0, t.d1), ...at(t.u0, 0), ...at(t.u1, 0), ...at(t.u1, t.d1)], bottom: 0, top: plan.y0 + t.top - groundAt(x, z) };
  });
}

type Vertex = Parameters<ReliefMesh['face']>[0][number];
const STILL: Vec3 = [0, 0, 0];

/** Caja en el marco de un muro: u a lo largo, d hacia afuera, v desde el pie del edificio. Nace en su lugar. */
function crate(m: ReliefMesh, y0: number, w: Wall, u0: number, u1: number, d0: number, d1: number, v0: number, v1: number, sky = 1, sides = 'fblrtu'): void {
  const at = (u: number, d: number, v: number, along: number): Vertex => ({ p: [w.ax + w.tx * u + w.nx * d, y0 + v, w.az + w.tz * u + w.nz * d], move: STILL, u: along, v, w: 0, sky });
  const out: Vec3 = [w.nx, 0, w.nz];
  const along: Vec3 = [w.tx, 0, w.tz];
  const back = (k: Vec3): Vec3 => [-k[0], -k[1], -k[2]];
  if (sides.includes('f')) m.face([at(u0, d1, v0, u0), at(u1, d1, v0, u1), at(u1, d1, v1, u1), at(u0, d1, v1, u0)], out);
  if (sides.includes('b')) m.face([at(u0, d0, v0, u0), at(u1, d0, v0, u1), at(u1, d0, v1, u1), at(u0, d0, v1, u0)], back(out));
  if (sides.includes('l')) m.face([at(u0, d0, v0, d0), at(u0, d1, v0, d1), at(u0, d1, v1, d1), at(u0, d0, v1, d0)], back(along));
  if (sides.includes('r')) m.face([at(u1, d0, v0, d0), at(u1, d1, v0, d1), at(u1, d1, v1, d1), at(u1, d0, v1, d0)], along);
  if (sides.includes('t')) m.face([at(u0, d0, v1, u0), at(u1, d0, v1, u1), at(u1, d1, v1, u1), at(u0, d1, v1, u0)], [0, 1, 0]);
  if (sides.includes('u')) m.face([at(u0, d0, v0, u0), at(u1, d0, v0, u1), at(u1, d1, v0, u1), at(u0, d1, v0, u0)], [0, -1, 0]);
}

/** Muro de piedra bajo la casa, con su losa, y las gradas de la puerta. */
export function buildRaised(m: ReliefMesh, plan: Plan, cfg: ReliefConfig): void {
  const { lift, y0 } = plan;
  if (!lift?.wall) return;
  const s = cfg.footing.raised;
  const r = cfg.depth;
  const cement = palette([cfg.party.cement])[0];
  const stone = palette([cfg.party.stone])[0];
  const n = plan.walls.length;
  /** En una esquina hacia afuera, el muro de un lado llega hasta la cara del otro. */
  const past = (w: Wall, q: Wall, reach: number, sign: 1 | -1): number => (q.side === 'street' && !q.photo && sign * (q.tx * w.nx + q.tz * w.nz) < -0.3 ? reach : 0);
  for (const [k, w] of plan.walls.entries()) {
    if (w.side !== 'street' || w.photo) continue;
    m.address = w.address;
    const { low } = plan.foot(w, 0, w.length);
    if (plan.base - low < 0.2) continue;
    const [before, after] = [plan.walls[(k + n - 1) % n], plan.walls[(k + 1) % n]];
    const ends = (d: number): [number, number] => [-past(w, before, d, -1), w.length + past(w, after, d, 1)];
    if (plan.rubble) {
      m.part = PART.rubble;
      m.color = stone;
      crate(m, y0, w, ...ends(r + s.skin), 0, r + s.skin, low - s.under, plan.base - s.slab, 1, 'flr');
    }
    m.part = PART.solid;
    m.color = cement;
    crate(m, y0, w, ...ends(r + s.skin + s.lip), 0, r + s.skin + s.lip, plan.base - s.slab, plan.base, 1);
  }
  const flight = flightOf(plan, cfg);
  if (!flight) return;
  const { wall: w, treads, way, rail } = flight;
  m.address = w.address;
  m.part = PART.solid;
  m.color = palette([cfg.footing.step.color])[0];
  for (const t of treads) crate(m, y0, w, t.u0, t.u1, t.d0, t.d1, t.foot - s.under, t.top, 1, 'flrt');
  if (!rail || !way) return;
  // Baranda de tubo: baja con la escalera por el canto de afuera y rodea el descanso.
  const colors = palette(cfg.fences.colors.metal);
  m.color = colors[Math.floor(rand(plan.seed, SALT.cap) * colors.length)];
  const d = treads[0].d1 - 0.06;
  const [first, last] = [treads[0], treads[treads.length - 1]];
  const [from, turn, to] = way > 0 ? [first.u0, first.u1, last.u1] : [first.u1, first.u0, last.u0];
  const point = (u: number, out: number, v: number): Vec3 => [w.ax + w.tx * u + w.nx * out, y0 + v, w.az + w.tz * u + w.nz * out];
  for (const [h, half] of [[s.bar, 0.022], [s.bar * 0.5, 0.014]]) {
    tube(m, point(from, cfg.depth + s.skin, first.top + h), point(from, d, first.top + h), half);
    tube(m, point(from, d, first.top + h), point(turn, d, first.top + h), half);
    tube(m, point(turn, d, first.top + h), point(to, d, last.top + h), half);
  }
  const posts = Math.max(1, Math.round(Math.abs(to - turn) / 0.9));
  tube(m, point(from, d, first.top), point(from, d, first.top + s.bar), 0.02);
  for (let k = 0; k <= posts; k++) {
    const [u, v] = [lerp(turn, to, k / posts), lerp(first.top, last.top, k / posts)];
    tube(m, point(u, d, v - 0.1), point(u, d, v + s.bar), 0.02);
  }
}

/** Un tubo cuadrado entre dos puntos. */
function tube(m: ReliefMesh, a: Vec3, b: Vec3, half: number): void {
  const e = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const length = Math.hypot(...e) || 1;
  const flat = Math.hypot(e[0], e[2]);
  // Un costado horizontal y el otro a escuadra con el tubo.
  const p: Vec3 = flat > 1e-4 ? [-e[2] / flat, 0, e[0] / flat] : [1, 0, 0];
  const q: Vec3 = [(e[1] * p[2] - e[2] * p[1]) / length, (e[2] * p[0] - e[0] * p[2]) / length, (e[0] * p[1] - e[1] * p[0]) / length];
  const at = (o: Vec3, i: number, j: number): Vertex => ({ p: [0, 1, 2].map((k) => o[k] + (p[k] * i + q[k] * j) * half) as Vec3, move: STILL, u: 0, v: o === a ? 0 : length, w: 0, sky: 1 });
  for (const [n, s, i, j] of [[p, 1, 1, 0], [p, -1, -1, 0], [q, 1, 0, 1], [q, -1, 0, -1]] as [Vec3, number, number, number][]) {
    const [c, d] = i ? [[i, -1], [i, 1]] : [[-1, j], [1, j]];
    m.face([at(a, c[0], c[1]), at(a, d[0], d[1]), at(b, d[0], d[1]), at(b, c[0], c[1])], [n[0] * s, n[1] * s, n[2] * s]);
  }
}

/**
 * El piso a medio hacer, sobre la losa: columnas en cada esquina y cada pocos metros, paredes de bloque a distintas
 * alturas y con el hueco de la ventana, y a veces la losa de encima. `coarse`: de lejos, solo los paños.
 */
export function buildHalfStorey(m: ReliefMesh, plan: Plan, cfg: ReliefConfig, coarse: boolean): void {
  const { half, y0 } = plan;
  if (!half) return;
  const h = cfg.halfStorey;
  const floor = plan.height;
  const top = floor + half.height;
  const cement = palette([cfg.party.cement])[0];
  const block = palette([cfg.party.block])[0];
  const shade = (c: Rgb, k: number): Rgb => c.map((v) => Math.min(255, Math.round(v * k))) as Rgb;
  m.address = plan.walls[0].address;
  let id = 0;
  for (const w of plan.walls) {
    if (w.length < h.thick * 2) continue;
    const bays = Math.max(1, Math.round(w.length / h.spacing));
    // La losa del piso se asoma un poco: es lo que separa lo pintado de lo que falta.
    if (!coarse && w.side !== 'party') {
      m.part = PART.solid;
      m.color = cement;
      crate(m, y0, w, 0, w.length, 0, cfg.depth + h.lip, floor - h.slab, floor + 0.02, 1);
    }
    for (let k = 0; k < bays; k++) {
      const luck = rand(plan.seed, SALT.panel + id);
      const window = rand(plan.seed, SALT.hole + id) < h.window && w.side !== 'party';
      id++;
      const [u0, u1] = [(w.length * k) / bays, (w.length * (k + 1)) / bays];
      if (half.kind !== 'columns') {
        const share = half.kind === 'frame' ? luck * h.open : luck;
        // Cuánto de la pared está levantado: de las hiladas de abajo a completa.
        const built = share < h.none ? 0 : share < h.none + h.partial ? lerp(0.2, 0.75, (share - h.none) / h.partial) : 1;
        if (built) {
          m.part = PART.block;
          m.color = block;
          const courses = (v: number): number => floor + Math.round((v * half.height) / h.course) * h.course;
          const wide = u1 - u0;
          if (built === 1 && window && !coarse && wide > 1.7) {
            const [a, b] = [lerp(u0, u1, 0.5) - wide * h.hole[0] * 0.5, lerp(u0, u1, 0.5) + wide * h.hole[0] * 0.5];
            const [v0, v1] = [courses(h.hole[1]), courses(h.hole[2])];
            crate(m, y0, w, u0, a, -h.thick, 0, floor, top, 1, 'fbrt');
            crate(m, y0, w, b, u1, -h.thick, 0, floor, top, 1, 'fblt');
            crate(m, y0, w, a, b, -h.thick, 0, floor, v0, 0.95, 'fbt');
            crate(m, y0, w, a, b, -h.thick, 0, v1, top, 0.95, 'fbtu');
          } else if (built === 1) crate(m, y0, w, u0, u1, -h.thick, 0, floor, top, 1, coarse ? 'ft' : 'fbt');
          else {
            // Quedó en escalera: más alta de un lado.
            const mid = lerp(u0, u1, 0.35 + 0.3 * rand(plan.seed, SALT.hole + 50 + id));
            const [a, b] = luck * 97 % 1 < 0.5 ? [built, built * 0.55] : [built * 0.55, built];
            crate(m, y0, w, u0, mid, -h.thick, 0, floor, courses(a), 1, coarse ? 'ft' : 'fbrt');
            crate(m, y0, w, mid, u1, -h.thick, 0, floor, courses(b), 1, coarse ? 'ft' : 'fblt');
          }
        }
      }
      if (coarse) continue;
      const c = h.column;
      const u = Math.min(w.length - c, Math.max(0, u0 - c / 2));
      const stub = half.kind === 'frame' ? 0 : lerp(h.stub[0], h.stub[1], rand(plan.seed, SALT.stub + id));
      m.part = PART.solid;
      m.color = shade(cement, 0.92);
      crate(m, y0, w, u, u + c, -c, 0.015, floor, top + stub, 1, 'fblrt');
    }
  }
  if (half.kind !== 'frame') return;
  m.part = PART.solid;
  m.color = shade(cement, 0.95);
  const flat = (y: number, sky: number) => (x: number, z: number): Vertex => ({ p: [x, y0 + y, z], move: STILL, u: x, v: z, w: 0, sky });
  m.cover(plan.ring, flat(top + h.slab, 1), true);
  m.cover(plan.ring, flat(top, 0.5), false);
  for (const w of plan.walls) crate(m, y0, w, 0, w.length, -0.02, 0.02, top - 0.03, top + h.slab, 1, 'f');
}

/** Las varillas que esperan el piso siguiente: cuatro por columna, solo de cerca. */
export function buildRebar(m: ReliefMesh, plan: Plan, cfg: ReliefConfig): void {
  const { half, y0 } = plan;
  if (!half) return;
  const h = cfg.halfStorey;
  m.address = plan.walls[0].address;
  m.part = PART.solid;
  m.color = palette([h.rust])[0];
  let id = 0;
  for (const w of plan.walls) {
    if (w.length < h.thick * 2) continue;
    const bays = Math.max(1, Math.round(w.length / h.spacing));
    for (let k = 0; k < bays; k++) {
      id++;
      const stub = half.kind === 'frame' ? h.slab : lerp(h.stub[0], h.stub[1], rand(plan.seed, SALT.stub + id));
      const c = h.column;
      const u = Math.min(w.length - c, Math.max(0, (w.length * k) / bays - c / 2));
      const from = plan.height + half.height + stub - 0.05;
      for (const [i, j] of [[0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]]) {
        const [a, d] = [u + c * i, -c * j];
        const long = lerp(h.bars[0], h.bars[1], rand(plan.seed, SALT.stub + 100 + id * 4 + i + j));
        // Cada varilla se tuerce un poco para su lado.
        const lean = (rand(plan.seed, SALT.stub + 300 + id * 4 + i * 2 + j) - 0.5) * 0.12;
        const p = (q: number, v: number): Vec3 => [w.ax + w.tx * (a + q) + w.nx * d, y0 + v, w.az + w.tz * (a + q) + w.nz * d];
        tube(m, p(0, from), p(lean, from + long), 0.009);
      }
    }
  }
}
