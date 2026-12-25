import type { GameConfig } from '../../core/types';
import { type Rgb, type Vec3, insideRing, lerp, palette, rand, signedArea } from '../rings';
import { IRON, OPENING, PART, type ReliefConfig } from '../../formats/relief';
import type { ReliefMesh } from './build';
import type { Surroundings, Wall } from './compose';
import type { DistrictStyle } from '../../formats/districts';
import { weighted } from './districts';
import type { IronStyle } from '../../formats/relief';
import { ironFields } from './ironwork';
import type { Streets } from './streets';

/**
 * El cerramiento de las casas retiradas de la calle. En los datos no hay linderos: sale de la huella y de
 * lo que tiene delante. Nunca pisa calzada, vereda, sendero ni la huella del vecino; si no hay lugar para
 * el retiro mínimo, la casa queda sin cerca.
 */

export type FenceConfig = GameConfig['buildings']['relief']['fences'];

/** `wall`: muro enlucido; `bars`: reja sobre un bordillo; `both`: muro bajo con reja encima. */
export type FenceKind = 'wall' | 'bars' | 'both';

/** Un lado recto de la cerca, de a a b, por su eje. La casa queda a la izquierda: hacia afuera es (−dz, dx). */
export interface FenceRun {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  length: number;
  kind: FenceKind;
}

export interface FenceGate {
  /** Lado de la cerca (índice de `runs`), distancia de su centro al comienzo del lado, y ancho libre. */
  run: number;
  at: number;
  width: number;
  /** La peatonal está abierta hacia el patio; la de carros, cerrada. */
  car: boolean;
  /** Plancha entera en vez de barrotes. */
  solid: boolean;
}

export interface Fence {
  /** Pie del edificio; el alto se cuenta desde el terreno (ver `layFences`). */
  y0: number;
  runs: FenceRun[];
  gates: FenceGate[];
  height: number;
  /** Hasta dónde llega lo macizo en un muro con reja y en una reja. */
  low: number;
  curb: number;
  thickness: number;
  /** Fondo libre (m) entre la casa y el frente de la cerca. */
  depth: number;
  /** Muro del color de la casa, y números de 0 a 1 para elegir los demás colores. */
  own: boolean;
  /** Muro sin pintar: de bloque a la vista o enlucido de cemento. */
  finish: 'plaster' | 'block' | 'cement';
  paint: number;
  metal: number;
  /** Dibujo de la reja. */
  iron: IronStyle;
}

export interface FenceInput {
  seed: number;
  y0: number;
  ring: number[];
  /** La huella en los datos del tramo (la que conoce `around`). */
  own: number[];
  walls: Wall[];
  front: DistrictStyle['front'];
  iron: DistrictStyle['dressing']['fence'];
  /** Con portal o locales: nunca lleva cerca. */
  blocked: boolean;
  around: Surroundings;
  streets: Streets;
  cfg: FenceConfig;
  /** Las cercas ya puestas en el tramo: dos nunca se cruzan. */
  laid: FenceLines;
}

/** Por qué una casa quedó sin cerca (para medir). */
export type FenceReason = 'blocked' | 'share' | 'size' | 'noStreet' | 'far' | 'flush' | 'neighbour' | 'narrow' | 'street' | 'crossing';

/** Azar de cada decisión (los de compose.ts terminan en 1000 y más, y no pasan de 100 antes). */
const SALT = { share: 201, kind: 202, height: 203, setback: 204, low: 205, own: 206, paint: 207, metal: 208, car: 209, carWidth: 210, gateWidth: 211, gateAt: 212, solid: 213, sides: 214, order: 215, iron: 216, finish: 217 } as const;

type Point = [number, number];

/** Los ejes de las cercas de un tramo, en una grilla: ¿este lado cruza alguna? */
export class FenceLines {
  private readonly cells = new Map<string, number[][]>();
  private readonly size = 12;

  private *touched(s: number[]): Generator<string> {
    const [ax, az, bx, bz] = s;
    for (let i = Math.floor((Math.min(ax, bx) - 1) / this.size); i <= Math.floor((Math.max(ax, bx) + 1) / this.size); i++) {
      for (let j = Math.floor((Math.min(az, bz) - 1) / this.size); j <= Math.floor((Math.max(az, bz) + 1) / this.size); j++) yield `${i},${j}`;
    }
  }

  add(fence: Fence): void {
    for (const r of fence.runs) {
      const s = [r.ax, r.az, r.bx, r.bz];
      for (const key of this.touched(s)) {
        const list = this.cells.get(key);
        if (list) list.push(s);
        else this.cells.set(key, [s]);
      }
    }
  }

  crosses(ax: number, az: number, bx: number, bz: number): boolean {
    const s = [ax, az, bx, bz];
    for (const key of this.touched(s)) if (this.cells.get(key)?.some((o) => intersects(s, o))) return true;
    return false;
  }
}

function intersects(a: number[], b: number[]): boolean {
  const side = (s: number[], x: number, z: number): number => (s[2] - s[0]) * (z - s[1]) - (s[3] - s[1]) * (x - s[0]);
  return side(a, b[0], b[1]) * side(a, b[2], b[3]) < 0 && side(b, a[0], a[1]) * side(b, a[2], a[3]) < 0;
}

/**
 * Lo que se ve desde un lado de la casa: `p` a lo largo, `q` hacia afuera. Cada muestra dice hasta dónde
 * llega la casa ahí (`house`) y dónde empieza la vereda (`limit`; NaN si antes hay otro edificio o no hay calle).
 */
interface Sample {
  p: number;
  house: number;
  limit: number;
  /** No hay calle tan cerca como para que ese lado sea un frente. */
  far: boolean;
}

/** Marco de un lado: origen, dirección a lo largo y hacia afuera. */
interface Frame {
  x: number;
  z: number;
  px: number;
  pz: number;
  qx: number;
  qz: number;
}

const toWorld = (f: Frame, p: number, q: number): Point => [f.x + f.px * p + f.qx * q, f.z + f.pz * p + f.qz * q];

/** Hasta dónde sale la huella en la recta de `p` constante (−Infinity si no la toca). */
function reachOf(ring: number[], f: Frame, p: number): number {
  let best = -Infinity;
  const n = ring.length / 2;
  for (let k = 0, m = n - 1; k < n; m = k++) {
    const pk = (ring[k * 2] - f.x) * f.px + (ring[k * 2 + 1] - f.z) * f.pz;
    const pm = (ring[m * 2] - f.x) * f.px + (ring[m * 2 + 1] - f.z) * f.pz;
    if (pk > p === pm > p) continue;
    const qk = (ring[k * 2] - f.x) * f.qx + (ring[k * 2 + 1] - f.z) * f.qz;
    const qm = (ring[m * 2] - f.x) * f.qx + (ring[m * 2 + 1] - f.z) * f.qz;
    best = Math.max(best, qk + ((p - pk) / (pm - pk)) * (qm - qk));
  }
  return best;
}

/** Recta q = a + s·p. */
interface Line {
  a: number;
  s: number;
}

/** La recta más afuera que no pasa ningún límite, con la inclinación de la calle si no es mucha. */
function streetLine(samples: Sample[], maxSkew: number): Line {
  const n = samples.length;
  const mp = samples.reduce((sum, s) => sum + s.p, 0) / n;
  const mq = samples.reduce((sum, s) => sum + s.limit, 0) / n;
  const pp = samples.reduce((sum, s) => sum + (s.p - mp) ** 2, 0);
  const pq = samples.reduce((sum, s) => sum + (s.p - mp) * (s.limit - mq), 0);
  const s = pp > 0.5 ? Math.min(maxSkew, Math.max(-maxSkew, pq / pp)) : 0;
  return { a: Math.min(...samples.map((q) => q.limit - s * q.p)), s };
}

/** Decide la cerca de una casa, o null si no lleva. `why` recibe el motivo. */
export function layFence(input: FenceInput, why: (reason: FenceReason) => void = () => {}): Fence | null {
  const { seed, ring, walls, front, around, streets, cfg, laid } = input;
  const no = (reason: FenceReason): null => {
    why(reason);
    return null;
  };
  if (input.blocked) return no('blocked');
  const r = (salt: number): number => rand(seed, salt);
  const total = front.wall + front.fence + front.both;
  if (r(SALT.share) >= Math.min(1, total * cfg.boost)) return no('share');
  if (Math.abs(signedArea(ring)) > cfg.maxArea) return no('size');

  const thickness = cfg.thickness;
  const margin = cfg.clearance + thickness / 2;
  const occupied = (x: number, z: number): boolean => around.occupied(x, z, input.own);

  /** Mira hacia afuera desde la casa en cada `p`. */
  const look = (f: Frame, ps: number[]): Sample[] =>
    ps.map((p) => {
      const house = reachOf(ring, f, p);
      if (house === -Infinity) return { p, house, limit: NaN, far: false };
      const [x, z] = toWorld(f, p, house);
      const room = streets.room(x, z, f.qx, f.qz, margin, cfg.reach);
      let limit = room === Infinity ? NaN : house + room;
      for (let t = 0.15; t < room && !Number.isNaN(limit); t += 0.5) if (occupied(x + f.qx * t, z + f.qz * t)) limit = NaN;
      return { p, house, limit, far: room === Infinity };
    });

  // El frente: un muro a la calle, largo y cerca de ella; si se sabe dónde está la puerta, el de la puerta.
  let main: Wall | null = null;
  let best = -Infinity;
  let flush = false;
  let street = false;
  let covered = false;
  for (const w of walls) {
    if (w.side !== 'street' || w.photo || w.length < cfg.minWall) continue;
    street = true;
    const f: Frame = { x: w.ax, z: w.az, px: w.tx, pz: w.tz, qx: w.nx, qz: w.nz };
    const [mid] = look(f, [w.length / 2]);
    const room = mid.limit - mid.house;
    if (Number.isNaN(room)) {
      covered ||= !mid.far;
      continue;
    }
    if (room < cfg.minSetback) {
      flush = true;
      continue;
    }
    const score = w.length - 2 * room + (doorOf(w) === null ? 0 : 6);
    if (score > best) [main, best] = [w, score];
  }
  if (!main) return no(flush ? 'flush' : covered ? 'neighbour' : street ? 'far' : 'noStreet');

  // Todo el ancho de la casa, no solo ese muro; el origen queda en su esquina.
  const f: Frame = { x: main.ax, z: main.az, px: main.tx, pz: main.tz, qx: main.nx, qz: main.nz };
  const corners: number[] = [];
  let rear = Infinity;
  for (let k = 0; k < ring.length; k += 2) {
    corners.push((ring[k] - f.x) * f.px + (ring[k + 1] - f.z) * f.pz);
    rear = Math.min(rear, (ring[k] - f.x) * f.qx + (ring[k + 1] - f.z) * f.qz);
  }
  const [pMin, pMax] = [Math.min(...corners), Math.max(...corners)];
  const ps = spread(pMin, pMax, corners, cfg.sample);
  const seen = look(f, ps);
  const known = seen.filter((s) => !Number.isNaN(s.limit));
  if (known.length < 2) return no('neighbour');
  const edge = streetLine(known, cfg.maxSkew);

  const setback = lerp(front.setback[0], front.setback[1], r(SALT.setback));
  // Hasta el borde de la vereda si el retiro medido en el barrio da para eso; si no, al retiro que le tocó.
  const at = (l: Line, p: number): number => l.a + l.s * p;
  const facade = Math.max(...seen.filter((s) => s.p >= 0 && s.p <= main.length).map((s) => s.house));
  const free = at(edge, main.length / 2) - facade;
  const line: Line = { ...edge };
  if (free > front.setback[1] * cfg.stretch) line.a -= free - Math.max(setback, cfg.minSetback);

  const why2: { reason: FenceReason } = { reason: 'narrow' };
  // Si algo estorba, se acerca a la casa de a poco.
  for (; ; line.a -= cfg.step) {
    if (at(line, main.length / 2) - facade < cfg.minSetback - 0.01) return no(why2.reason);
    const span = longestSpan(seen, line, cfg);
    if (!span) return no('narrow');
    const path = outline(input, f, line, span, rear, occupied, look, margin, why2);
    if (!path) continue;
    const { points, frontRun } = path;
    if (points.some((p, k) => k > 0 && laid.crosses(points[k - 1][0], points[k - 1][1], p[0], p[1]))) {
      why2.reason = 'crossing';
      continue;
    }
    const fence = furnish(input, points, frontRun, f, main, at(line, main.length / 2) - facade);
    if (!fence) return no('narrow');
    laid.add(fence);
    return fence;
  }
}

/** Dónde mirar: repartido cada `step` m y justo a los lados de cada esquina de la casa. */
function spread(lo: number, hi: number, corners: number[], step: number): number[] {
  const out: number[] = [];
  const n = Math.max(2, Math.ceil((hi - lo) / step));
  for (let k = 0; k <= n; k++) out.push(lerp(lo + 0.05, hi - 0.05, k / n));
  for (const c of corners) for (const e of [c - 0.05, c + 0.05]) if (e > lo + 0.05 && e < hi - 0.05) out.push(e);
  return out.sort((a, b) => a - b).filter((v, k, list) => k === 0 || v - list[k - 1] > 0.02);
}

/** El tramo seguido más largo del frente donde la cerca cabe: ni pegada a la casa ni con un vecino delante. */
function longestSpan(seen: Sample[], line: Line, cfg: FenceConfig): { from: Sample; to: Sample } | null {
  let best: Sample[] = [];
  let run: Sample[] = [];
  for (const s of seen) {
    const depth = line.a + line.s * s.p - s.house;
    if (!Number.isNaN(s.limit) && depth >= cfg.minSetback - 0.02 && line.a + line.s * s.p <= s.limit + 0.02) run.push(s);
    else run = [];
    if (run.length > 1 && (best.length < 2 || run[run.length - 1].p - run[0].p > best[best.length - 1].p - best[0].p)) best = [...run];
  }
  // En la punta de una huella un poco torcida la casa "termina" mucho más atrás: ese filo no cuenta.
  while (best.length > 2 && best[0].house < best[1].house - 0.5 && best[1].p - best[0].p < 1.5) best.shift();
  while (best.length > 2 && best[best.length - 1].house < best[best.length - 2].house - 0.5 && best[best.length - 1].p - best[best.length - 2].p < 1.5) best.pop();
  if (best.length < 2 || best[best.length - 1].p - best[0].p < cfg.minFront) return null;
  return { from: best[0], to: best[best.length - 1] };
}

/** El recorrido de la cerca, de la casa a la casa, o null si algún lado no pasa. */
function outline(
  input: FenceInput,
  f: Frame,
  line: Line,
  span: { from: Sample; to: Sample },
  rear: number,
  occupied: (x: number, z: number) => boolean,
  look: (f: Frame, ps: number[]) => Sample[],
  margin: number,
  why: { reason: FenceReason },
): { points: Point[]; frontRun: number } | null {
  const { streets, cfg, front, ring } = input;
  const face = cfg.thickness / 2;
  const half = face + cfg.neighbour;
  /** Lejos de la calle y con sus dos caras fuera de los edificios vecinos; `open`: tampoco toca la propia casa. */
  const passes = (a: Point, b: Point, open = false): boolean => {
    if (!streets.clear(a[0], a[1], b[0], b[1], margin - 0.03)) {
      why.reason = 'street';
      return false;
    }
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const [dx, dz] = [(b[0] - a[0]) / (length || 1), (b[1] - a[1]) / (length || 1)];
    const n = Math.max(1, Math.ceil(length / 0.2));
    for (let k = 0; k <= n; k++) {
      const [x, z] = [lerp(a[0], b[0], k / n), lerp(a[1], b[1], k / n)];
      if ([0, half, -half, face, -face].some((d) => occupied(x - dz * d, z + dx * d)) || (open && insideRing(ring, x, z))) {
        why.reason = 'neighbour';
        return false;
      }
      if (streets.edge(x - dz * face, z + dx * face) < 0.02 || streets.edge(x + dz * face, z - dx * face) < 0.02) {
        why.reason = 'street';
        return false;
      }
    }
    return true;
  };

  /** Un costado, desde el frente hasta la casa: puntos de afuera hacia adentro del recorrido. */
  const side = (end: Sample, sign: -1 | 1): Point[] | null => {
    // Marco del costado: p hacia la calle, q hacia afuera.
    const g: Frame = { x: f.x, z: f.z, px: f.qx, pz: f.qz, qx: f.px * sign, qz: f.pz * sign };
    const outer = end.p * sign;
    /** La esquina entre el frente y la recta q = a + s·p del costado. */
    const corner = (l: Line): Point => {
      // frente: w = line.a + line.s·u; costado: sign·u = l.a + l.s·w
      const u = (sign * (l.a + l.s * line.a)) / (1 - sign * l.s * line.s);
      return toWorld(f, u, line.a + line.s * u);
    };
    // Casa de esquina: la otra calle también lleva cerca, hasta el fondo de la casa.
    const long = end.house - rear;
    if (long > cfg.minWall && reachOf(ring, g, end.house - 0.1) < outer + 0.6) {
      const n = Math.max(2, Math.ceil(long / cfg.sample / 1.5));
      const seen = look(g, Array.from({ length: n + 1 }, (_, k) => lerp(rear + 0.1, end.house - 0.05, k / n)));
      const known = seen.filter((s) => !Number.isNaN(s.limit) && s.house > outer - 3);
      if (known.length === seen.length) {
        const l = streetLine(seen, cfg.maxSkew);
        const target = lerp(front.setback[0], front.setback[1], rand(input.seed, SALT.sides));
        const room = Math.min(...seen.map((s) => l.a + l.s * s.p - s.house));
        if (room > front.setback[1] * cfg.stretch) l.a -= room - Math.max(target, cfg.minSetback);
        if (room >= cfg.minSetback) {
          const p0 = seen[0].p;
          const back = toWorld(g, p0, seen[0].house - 0.04);
          const turn = toWorld(g, p0, l.a + l.s * p0);
          const c = corner(l);
          if (passes(back, turn) && passes(turn, c, true)) return [c, turn, back];
        }
      }
    }
    // Con un vecino al lado: hasta la mitad del pasillo si es angosto (uno ancho queda abierto); si no, recto a la casa.
    const gap = lateralGap(g, end, outer, occupied, cfg);
    const wide = gap > 0 ? Math.max(0, gap / 2 - half) : 0;
    for (const e of wide > 0.12 ? [wide, 0, ...cfg.inset] : [0, ...cfg.inset]) {
      const c = corner({ a: outer + e, s: 0 });
      if (e > 0) {
        const p = end.house - cfg.thickness;
        const [turn, back] = [toWorld(g, p, outer + e), toWorld(g, p, outer - 0.06)];
        if (passes(c, turn) && passes(turn, back)) return [c, turn, back];
        continue;
      }
      const house = reachOf(ring, f, sign * (outer + e));
      const back = toWorld(g, house - 0.04, outer + e);
      if (house > -Infinity && passes(c, back)) return [c, back];
    }
    return null;
  };

  const left = side(span.from, -1);
  if (!left) return null;
  const right = side(span.to, 1);
  if (!right) return null;
  if (!passes(left[0], right[0], true)) return null;
  return { points: [...left.reverse(), ...right], frontRun: left.length - 1 };
}

/** Ancho del pasillo hasta el vecino junto a la esquina del frente, o 0 si es más ancho que lo que se cierra. */
function lateralGap(g: Frame, end: Sample, outer: number, occupied: (x: number, z: number) => boolean, cfg: FenceConfig): number {
  for (let gap = 0.1; gap <= cfg.alley; gap += 0.1) {
    for (const back of [0.3, 1.5]) if (occupied(...toWorld(g, end.house - back, outer + gap))) return gap;
  }
  return 0;
}

/** Dónde está la puerta de calle en un muro (m desde a), si la tiene. */
function doorOf(w: Wall): number | null {
  const k = w.cells.slice(0, w.bays).findIndex((c) => c.kind === OPENING.entrance);
  return k < 0 ? null : w.margin + k * w.bay + w.cells[k].x + w.cells[k].w / 2;
}

/** Dónde hay un garaje: un vano de carro que llega al piso. */
function garageOf(w: Wall): number | null {
  const k = w.cells.slice(0, w.bays).findIndex((c) => c.kind !== OPENING.none && c.kind !== OPENING.entrance && c.y < 0.1 && c.w >= 2);
  return k < 0 ? null : w.margin + k * w.bay + w.cells[k].x + w.cells[k].w / 2;
}

/** Materiales, alturas y puertas. null si en el frente no cabe la puerta peatonal. */
function furnish(input: FenceInput, points: Point[], frontRun: number, f: Frame, main: Wall, depth: number): Fence | null {
  const { seed, front, cfg } = input;
  const r = (salt: number): number => rand(seed, salt);
  const pick = r(SALT.kind) * (front.wall + front.fence + front.both);
  const kind: FenceKind = pick < front.wall ? 'wall' : pick < front.wall + front.fence ? 'bars' : 'both';
  const sides: FenceKind = kind !== 'wall' && r(SALT.sides) < cfg.wallSides ? 'wall' : kind;
  const runs: FenceRun[] = [];
  for (let k = 0; k + 1 < points.length; k++) {
    const [[ax, az], [bx, bz]] = [points[k], points[k + 1]];
    const length = Math.hypot(bx - ax, bz - az);
    // El costado que da a otra calle es como el frente; el que da al vecino suele ser muro.
    const outside = k === frontRun || Math.abs(k - frontRun) === 1 && points.length > 4;
    runs.push({ ax, az, bx, bz, length, kind: outside ? kind : sides });
  }
  const gates = placeGates(input, runs[frontRun], frontRun, f, main, depth, kind);
  if (!gates) return null;
  return {
    y0: input.y0,
    runs,
    gates,
    height: lerp(front.height[0], front.height[1], r(SALT.height)),
    low: lerp(cfg.low[0], cfg.low[1], r(SALT.low)),
    curb: cfg.curb,
    thickness: cfg.thickness,
    depth,
    own: r(SALT.own) < cfg.own,
    finish: front.finish ? weighted(front.finish, r(SALT.finish)) : 'plaster',
    paint: r(SALT.paint),
    metal: r(SALT.metal),
    iron: weighted(input.iron, r(SALT.iron)),
  };
}

function placeGates(input: FenceInput, run: FenceRun, index: number, f: Frame, main: Wall, depth: number, kind: FenceKind): FenceGate[] | null {
  const { seed, cfg } = input;
  const g = cfg.gate;
  const r = (salt: number): number => rand(seed, salt);
  const post = cfg.post;
  const [dx, dz] = [(run.bx - run.ax) / run.length, (run.bz - run.az) / run.length];
  /** Un punto del muro principal, visto a lo largo del frente. */
  const along = (u: number): number => (f.x + f.px * u - run.ax) * dx + (f.z + f.pz * u - run.az) * dz;
  // Los costados son más gruesos para chocar que a la vista, y pueden abrirse en ángulo: que no tapen el paso.
  const skew = Math.abs(dx * f.qx + dz * f.qz);
  const end = Math.max(post, cfg.block + skew);
  const fit = (centre: number, width: number): number => {
    const lo = end + width / 2;
    return Math.min(run.length - lo, Math.max(lo, centre));
  };
  const width = lerp(g.pedestrian[0], g.pedestrian[1], r(SALT.gateWidth));
  if (run.length < width + 2 * end) return null;
  const sheet = input.front.gate?.solid ?? g.solid;
  const solid = r(SALT.solid) < (kind === 'wall' || input.front.gate ? sheet : sheet / 3);
  const door = doorOf(main);
  const person: FenceGate = { run: index, at: fit(door === null ? run.length * lerp(0.2, 0.8, r(SALT.gateAt)) : along(door), width), width, car: false, solid };
  const wide = lerp(g.car[0], g.car[1], r(SALT.carWidth));
  const garage = garageOf(main);
  if (depth < g.carDepth || run.length < wide + width + post + 2 * end || (garage === null && r(SALT.car) >= (input.front.gate?.cars ?? g.cars))) return [person];
  const car: FenceGate = { run: index, at: 0, width: wide, car: true, solid };
  const apart = (wide + width) / 2 + post;
  const wanted = garage === null ? person.at + (r(SALT.order) < 0.5 ? -1 : 1) * apart : along(garage);
  car.at = fit(wanted, wide);
  if (Math.abs(car.at - person.at) < apart) {
    // Se pisan: la peatonal se corre al lado que tenga lugar.
    const sides = [car.at - apart, car.at + apart].filter((c) => fit(c, width) === c);
    if (sides.length) person.at = sides.reduce((a, b) => (Math.abs(b - person.at) < Math.abs(a - person.at) ? b : a));
    else {
      person.at = fit(0, width);
      car.at = fit(person.at + apart, wide);
      if (car.at - person.at < apart - 1e-6) return [person];
    }
  }
  return [person, car].sort((a, b) => a.at - b.at);
}

type Vertex = Parameters<ReliefMesh['face']>[0][number];

/** Marca, en el dato de la pieza (aFacade.z), de lo macizo de una cerca: su pie va en el terreno. */
const ON_GROUND = -1;

/**
 * Arma la cerca. Todo nace aplastado bajo el suelo y sube al acercarse: cada vértice está en el pie y su
 * altura entera va en `move`. `house` es el color de los muros de la casa. `barred`: solo las rejas (van con
 * los detalles de cerca, que tienen recorte) o solo lo macizo. `own`: el color de las rejas de la casa, si su barrio tiene los suyos.
 */
export function buildFence(m: ReliefMesh, fence: Fence, house: Rgb, cfg: FenceConfig, iron: ReliefConfig['iron'], barred: boolean, own: Rgb | null = null): void {
  const choose = (list: string[], v: number): Rgb => palette(list)[Math.min(list.length - 1, Math.floor(v * list.length))];
  const raw = fence.finish !== 'plaster';
  const wall = raw ? palette([cfg.colors[fence.finish as 'block' | 'cement']])[0] : fence.own ? house : choose(cfg.colors.walls, fence.paint);
  const metal = own ?? choose(cfg.colors.metal, fence.metal);
  const shade = (c: Rgb, k: number): Rgb => c.map((v) => Math.min(255, Math.round(v * k))) as Rgb;
  const half = fence.thickness / 2;
  const foot = fence.y0 - cfg.sink;

  const vertex = (x: number, z: number, u: number, v: number, w: number, sky: number): Vertex => ({ p: [x, foot, z], move: [0, v + cfg.sink, 0], u, v, w, sky });

  /** Caja a lo largo de un lado, de u0 a u1 y del suelo a `top`, con las puntas que se vean. */
  const box = (r: FenceRun, u0: number, u1: number, top: number, reach: number, color: Rgb, ends: boolean, low = -cfg.sink, part: number = PART.solid): void => {
    if (barred) return;
    const [dx, dz] = [(r.bx - r.ax) / r.length, (r.bz - r.az) / r.length];
    const at = (u: number, d: number, v: number): Vertex => vertex(r.ax + dx * u - dz * d, r.az + dz * u + dx * d, u, v, ON_GROUND, v < 0 ? 0.6 : 1);
    m.part = part;
    m.color = color;
    for (const s of [1, -1]) m.face([at(u0, reach * s, low), at(u1, reach * s, low), at(u1, reach * s, top), at(u0, reach * s, top)], [-dz * s, 0, dx * s]);
    m.color = shade(color, 1.06);
    m.face([at(u0, -reach, top), at(u1, -reach, top), at(u1, reach, top), at(u0, reach, top)], [0, 1, 0]);
    m.color = color;
    // La cara de abajo de lo que no llega al suelo.
    if (low > 0) m.face([at(u0, -reach, low), at(u1, -reach, low), at(u1, reach, low), at(u0, reach, low)], [0, -1, 0]);
    if (ends) for (const [u, s] of [[u0, -1], [u1, 1]]) m.face([at(u, -reach, low), at(u, reach, low), at(u, reach, top), at(u, -reach, top)], [dx * s, 0, dz * s]);
  };

  /** Reja entre dos puntos, de `v0` a `v1` sobre el suelo. */
  const bars = (ax: number, az: number, bx: number, bz: number, u0: number, v0: number, v1: number): void => {
    if (!barred) return;
    const run = Math.hypot(bx - ax, bz - az);
    m.color = metal;
    for (const f of ironFields(fence.iron, run, v1 - v0, iron)) {
      const bars = f.motif === 'bars';
      m.part = f.motif === 'bars' ? PART.bars : PART.ironGround + IRON[f.motif];
      const [low, high] = [v0 + f.v0, v0 + f.v1];
      const q = (end: boolean, up: boolean): Vertex =>
        vertex(end ? bx : ax, end ? bz : az, bars ? u0 + (end ? run : 0) : end ? f.cols : 0, up ? high : low, bars ? high : up ? f.rows : 0, 0.95);
      m.face([q(false, false), q(true, false), q(true, true), q(false, true)], [-(bz - az) / run, 0, (bx - ax) / run]);
    }
  };

  /** Hoja de una puerta, de barrotes o de plancha. */
  const leaf = (ax: number, az: number, bx: number, bz: number, solid: boolean, top: number): void => {
    if (!solid) return bars(ax, az, bx, bz, 0, cfg.gate.lift, top);
    if (barred) return;
    const out: Vec3 = [-(bz - az), 0, bx - ax];
    const length = Math.hypot(bx - ax, bz - az);
    m.part = PART.solid;
    // Las dos caras, apenas separadas: también se ve bien con un material de una sola cara.
    const plate = (u0: number, u1: number, v0: number, v1: number, out2: number, color: Rgb): void => {
      m.color = color;
      for (const s of [1, -1]) {
        const d = (out2 * s) / length;
        const q = (u: number, v: number): Vertex => vertex(lerp(ax, bx, u / length) + out[0] * d, lerp(az, bz, u / length) + out[2] * d, u, v, ON_GROUND, 1);
        m.face([q(u0, v0), q(u1, v0), q(u1, v1), q(u0, v1)], [out[0] * s, 0, out[2] * s]);
      }
    };
    const { lift, frame, panel } = cfg.gate;
    plate(0, length, lift, top, 0.02, shade(metal, 0.86));
    const leaves = Math.max(1, Math.round(length / panel));
    for (let k = 0; k <= leaves; k++) {
      const u = lerp(frame / 2, length - frame / 2, k / leaves);
      plate(u - frame / 2, u + frame / 2, lift, top, 0.045, metal);
    }
    for (const v of [lift, lerp(lift, top, 0.62), top - frame]) plate(0, length, v, v + frame, 0.045, metal);
  };

  fence.runs.forEach((r, index) => {
    const [dx, dz] = [(r.bx - r.ax) / r.length, (r.bz - r.az) / r.length];
    const gates = fence.gates.filter((g) => g.run === index);
    const solid = r.kind === 'wall' ? fence.height : r.kind === 'both' ? Math.min(fence.low, fence.height - 0.5) : fence.curb;
    // En las esquinas cada lado llega hasta la cara de afuera del otro.
    const [first, last] = [index > 0 ? -half : 0, r.length + (index + 1 < fence.runs.length ? half : 0)];
    const stretch = (u0: number, u1: number): void => {
      // Cada pocos metros un corte, para que el borde siga al terreno.
      const n = Math.max(1, Math.round((u1 - u0) / cfg.piece));
      for (let k = 0; k < n; k++) {
        const [a, b] = [lerp(u0, u1, k / n), lerp(u0, u1, (k + 1) / n)];
        box(r, a, b, solid, half, wall, false, undefined, fence.finish === 'block' ? PART.block : PART.solid);
        if (r.kind === 'wall') {
          // Albardilla que bota el agua y machones que parten el muro en paños.
          const { height, reach, width, light } = cfg.coping;
          box(r, a, b, solid + height, half + reach, shade(wall, light), k === 0 || k === n - 1, solid);
          const bays = Math.max(1, Math.round((b - a) / cfg.coping.every));
          for (let i = k ? 1 : 0; i <= bays; i++) {
            const mid = Math.min(u1 - width / 2, Math.max(u0 + width / 2, lerp(a, b, i / bays)));
            box(r, mid - width / 2, mid + width / 2, solid, half + reach * 0.7, shade(wall, light), true);
          }
        }
        if (r.kind !== 'wall') bars(r.ax + dx * a, r.az + dz * a, r.ax + dx * b, r.az + dz * b, a, solid, fence.height);
      }
    };
    let from = first;
    const posts: number[] = [];
    for (const g of gates) {
      const [u0, u1] = [g.at - g.width / 2, g.at + g.width / 2];
      const [p0, p1] = [u0 - cfg.post, u1 + cfg.post];
      if (p0 - from > 0.05) stretch(from, p0);
      if (posts[posts.length - 1] === undefined || p0 - posts[posts.length - 1] > 0.05) posts.push(p0);
      posts.push(u1);
      from = p1;
      const top = Math.min(fence.height, cfg.gate.height);
      const hinge: Point = [r.ax + dx * u0, r.az + dz * u0];
      const other: Point = [r.ax + dx * u1, r.az + dz * u1];
      if (g.car) leaf(...hinge, ...other, g.solid, top);
      else {
        // Abierta hacia el patio, lo que el fondo permita.
        const open = Math.asin(Math.min(1, Math.max(0, (fence.depth - 0.25) / g.width))) * 0.95;
        const [c, s] = [Math.cos(open) * g.width, Math.sin(open) * g.width];
        leaf(...hinge, hinge[0] + dx * c + dz * s, hinge[1] + dz * c - dx * s, g.solid, top);
      }
    }
    if (last - from > 0.05) stretch(from, last);
    const post = cfg.post;
    for (const u of posts) box(r, u, u + post, fence.height + cfg.postRise, half + cfg.postReach, wall, true);
  });
}

/**
 * Pone el pie de las cercas en el terreno, que el worker no conoce. Va en el hilo principal, antes de
 * subir la geometría a la GPU, para cada malla donde se llamó a `buildFence` (como `layFloors`).
 */
export function layFences(g: { positions: Float32Array; facade: Float32Array; tint: Uint8Array }, sink: number, groundAt: (x: number, z: number) => number): void {
  for (let k = 0; k < g.tint.length / 4; k++) {
    const part = g.tint[k * 4 + 3];
    if (part !== PART.bars && !(part >= PART.ironGround && part < PART.patch) && !((part === PART.solid || part === PART.block) && g.facade[k * 4 + 2] === ON_GROUND)) continue;
    g.positions[k * 3 + 1] = groundAt(g.positions[k * 3], g.positions[k * 3 + 2]) - sink;
  }
}

/** Un trozo de cerca que ataja el paso: cuatro esquinas (x, z seguidas) y hasta qué altura sobre el terreno. */
export interface FenceBlock {
  ring: number[];
  bottom: number;
  top: number;
}

/**
 * La cerca como obstáculos: un rectángulo por trozo, más grueso que lo que se ve y solo hacia el patio (así
 * nadie la atraviesa corriendo y la vereda queda entera). La puerta peatonal es un hueco: por ahí se entra y se sale.
 */
export function fenceBlocks(fence: Fence, cfg: FenceConfig): FenceBlock[] {
  const out: FenceBlock[] = [];
  const half = fence.thickness / 2;
  fence.runs.forEach((r, index) => {
    const [dx, dz] = [(r.bx - r.ax) / r.length, (r.bz - r.az) / r.length];
    const block = (u0: number, u1: number): void => {
      if (u1 - u0 < 0.05) return;
      const at = (u: number, d: number): Point => [r.ax + dx * u - dz * d, r.az + dz * u + dx * d];
      out.push({ ring: [...at(u0, half), ...at(u0, half - cfg.block), ...at(u1, half - cfg.block), ...at(u1, half)], bottom: 0, top: fence.height });
    };
    let from = index > 0 ? -half : 0;
    for (const g of fence.gates.filter((q) => q.run === index && !q.car)) {
      block(from, g.at - g.width / 2);
      from = g.at + g.width / 2;
    }
    block(from, r.length + (index + 1 < fence.runs.length ? half : 0));
  });
  return out;
}
