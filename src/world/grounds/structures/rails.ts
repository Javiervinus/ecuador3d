import kit from '../../../../config/grounds/structures/kit.json';
import type { LookName, RailName, RailStyle, Vec } from './format';
import { distance, heading, pointAt, turnAt } from './lines';
import type { Shapes } from './shapes';
import type { Walkable } from './walk';

const STYLES = kit.rails as unknown as Record<RailName, RailStyle>;
/** Desde qué giro (rad) una esquina lleva su propio poste. */
const CORNER = 0.2;

const lift = (p: Vec, y: number): Vec => [p[0], p[1] + y, p[2]];
const mix = (a: Vec, b: Vec, t: number): Vec => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Dónde van los postes: en las puntas y las esquinas, y parejos entre ellas. */
function stations(line: readonly Vec[], every: number): Vec[] {
  const marks = [0];
  let s = 0;
  for (let k = 1; k < line.length; k++) {
    s += distance(line[k - 1], line[k]);
    if (Math.abs(turnAt(line, k)) > CORNER || k === line.length - 1) if (s - marks[marks.length - 1] > 0.02) marks.push(s);
  }
  const out: Vec[] = [line[0]];
  for (let k = 0; k + 1 < marks.length; k++) {
    const n = Math.max(1, Math.round((marks[k + 1] - marks[k]) / every));
    for (let i = 1; i <= n; i++) out.push(pointAt(line, marks[k] + ((marks[k + 1] - marks[k]) * i) / n).at);
  }
  return out;
}

export interface RailOptions {
  /** Altura del piso bajo un punto de la línea. */
  foot(p: Vec): number;
  /** Pone un farol sobre un pedestal. */
  lamp?(name: string, at: Vec): void;
}

/** Una baranda de punta a punta: postes sobre el piso y piezas corridas entre ellos. */
export function layRail(shapes: Shapes, walk: Walkable, name: RailName, line: readonly Vec[], options: RailOptions): void {
  const style = STYLES[name];
  if (!style) throw new Error(`config/grounds/structures/kit.json no tiene la baranda "${name}"`);
  const { post, look } = style;
  const spacing = style.pedestal?.every ?? post.every;
  const posts = stations(line, spacing).map((p): Vec => [p[0], options.foot(p), p[2]]);
  // El grupo de tramos rectos seguidos se dibuja de un solo tirón (menos piezas y sin juntas).
  const straight = (k: number): boolean => {
    const [a, b, c] = [posts[k - 1], posts[k], posts[k + 1]];
    const [u, v] = [heading(a, b), heading(b, c)];
    const slope = (p: Vec, q: Vec): number => (q[1] - p[1]) / (distance(p, q) || 1);
    return Math.abs(u[0] * v[1] - u[1] * v[0]) < 0.004 && Math.abs(slope(a, b) - slope(b, c)) < 0.004;
  };
  const runs: [from: Vec, to: Vec, bays: number][] = [];
  let start = 0;
  for (let k = 1; k < posts.length; k++) {
    if (k + 1 < posts.length && straight(k)) continue;
    runs.push([posts[start], posts[k], k - start]);
    start = k;
  }

  for (const [a, b, bays] of runs) {
    shapes.floor = a[1];
    const dir = heading(a, b);
    const turn = Math.atan2(dir[1], dir[0]);
    walk.wall([a[0], a[2]], [b[0], b[2]], [a[1], b[1]], style.height);
    for (const l of style.lines) shapes.tube(lift(a, l.y), lift(b, l.y), l.r, l.look ?? look);
    const base = style.curb?.height ?? 0;
    if (style.curb) curb(shapes, a, b, style.curb);
    if (style.pickets) {
      const { every, size, from, to, short } = style.pickets;
      // Con cortos, un número par entre poste y poste: junto a cada poste queda siempre uno corto.
      const n = short ? bays * 2 * Math.round(distance(a, b) / bays / every / 2) : Math.round(distance(a, b) / every);
      for (let i = 1; i < n; i++) {
        const p = mix(a, b, i / n);
        shapes.bar(lift(p, base + from), lift(p, short && i % 2 ? short : to), size, size, look, turn);
      }
    }
    if (style.balusters) {
      const { rail } = style.balusters;
      const mid = (y: number): [Vec, Vec] => [lift(a, y), lift(b, y)];
      shapes.beam(...mid(style.balusters.to + rail / 2), rail * 1.9, rail, style.balusters.look);
      shapes.beam(...mid(style.balusters.from - rail / 2), rail * 1.7, rail, style.balusters.look);
    }
  }

  let sinceLamp = 0;
  posts.forEach((p, k) => {
    shapes.floor = p[1];
    const next = posts[k + 1];
    const dir = next ? heading(p, next) : heading(posts[k - 1], p);
    const turn = Math.atan2(dir[1], dir[0]);
    const top = post.top ?? style.height;
    if (style.pedestal) pedestal(shapes, p, turn, style.pedestal);
    else if (post.r) shapes.tube(p, lift(p, top - 0.01), post.r, post.look ?? look);
    else if (post.w && post.d) {
      const legs = post.pair ? [-post.pair / 2, post.pair / 2] : [0];
      for (const s of legs) {
        const at: Vec = [p[0] + dir[0] * s, p[1], p[2] + dir[1] * s];
        shapes.bar(at, lift(at, top), post.w, post.d, post.look ?? look, turn);
      }
    }
    if (style.pedestal?.lamp && options.lamp) {
      if (sinceLamp === 0) options.lamp(style.pedestal.lamp, lift(p, style.pedestal.height + style.pedestal.cap));
      sinceLamp = (sinceLamp + 1) % (style.pedestal.lampEvery ?? 1);
    }
    if (style.plate && k % Math.max(1, Math.round(style.plate.every / spacing)) === 0) {
      const { w, d, height, look: tone } = style.plate;
      shapes.box(p, [w, height, d], turn, tone);
    }
    if (!next) return;
    if (style.lattice) lattice(shapes, p, next, style.lattice, look);
    if (style.panels) panels(shapes, p, next, turn, style, look);
    if (style.balusters) balusters(shapes, p, next, style.balusters, style.pedestal?.size ?? 0);
  });
}

function curb(shapes: Shapes, a: Vec, b: Vec, c: NonNullable<RailStyle['curb']>): void {
  shapes.beam(lift(a, c.height / 2 - 0.06), lift(b, c.height / 2 - 0.06), c.width, c.height + 0.12, c.look);
}

function pedestal(shapes: Shapes, p: Vec, turn: number, s: NonNullable<RailStyle['pedestal']>): void {
  shapes.box(lift(p, -0.05), [s.size * 1.18, 0.17, s.size * 1.18], turn, s.look);
  shapes.box(p, [s.size, s.height, s.size], turn, s.look);
  shapes.box(lift(p, s.height), [s.size * 1.25, s.cap, s.size * 1.25], turn, s.look, true);
}

/** Una V con su parante, de poste a poste: las de al lado juntas se leen como una celosía en X. */
function lattice(shapes: Shapes, a: Vec, b: Vec, l: NonNullable<RailStyle['lattice']>, look: LookName): void {
  const middle = mix(a, b, 0.5);
  shapes.tube(lift(a, l.to), lift(middle, l.from), l.r, look);
  shapes.tube(lift(b, l.to), lift(middle, l.from), l.r, look);
  shapes.tube(lift(middle, l.from), lift(middle, l.to), l.r, look);
}

function panels(shapes: Shapes, a: Vec, b: Vec, turn: number, style: RailStyle, look: LookName): void {
  const p = style.panels!;
  const inset = (style.pedestal?.size ?? 0) / 2;
  const base = style.curb?.height ?? 0;
  const l = distance(a, b);
  const at = (s: number, y: number): Vec => lift(mix(a, b, s / l), y);
  const [low, high] = [base + p.heights[0], p.heights[p.heights.length - 1]];
  // Travesaño de arriba y de abajo de pedestal a pedestal.
  shapes.bar(at(inset, high), at(l - inset, high), p.bar * 1.7, p.bar * 1.4, look);
  shapes.bar(at(inset, low), at(l - inset, low), p.bar, p.bar, look);
  const count = Math.max(1, Math.round((l - inset * 2) / 2.4));
  const each = (l - inset * 2) / count;
  for (let k = 0; k < count; k++) {
    const s0 = inset + each * k;
    const [m0, m1] = [s0 + (each - p.middle) / 2, s0 + (each + p.middle) / 2];
    for (const y of p.heights.slice(1, -1)) {
      shapes.bar(at(s0, base + y), at(m0, base + y), p.bar * 0.7, p.bar * 0.7, look);
      shapes.bar(at(m1, base + y), at(s0 + each, base + y), p.bar * 0.7, p.bar * 0.7, look);
    }
    for (let i = 0; i <= p.uprights; i++) {
      const s = m0 + (p.middle * i) / p.uprights;
      const thick = i === 0 || i === p.uprights ? p.bar : p.bar * 0.7;
      shapes.bar(at(s, i ? low : base), at(s, high), thick, thick, look, turn);
    }
    if (k) shapes.bar(at(s0, 0), at(s0, high), p.bar, p.bar, look, turn);
  }
}

function balusters(shapes: Shapes, a: Vec, b: Vec, s: NonNullable<RailStyle['balusters']>, size: number): void {
  const l = distance(a, b);
  const n = Math.max(1, Math.floor((l - size) / s.every));
  const h = s.to - s.from;
  for (let k = 0; k < n; k++) {
    const p = mix(a, b, 0.5 + ((k - (n - 1) / 2) * s.every) / l);
    const profile = kit.draw.baluster.map(([r, y]): [number, number] => [r * s.r, y * h]);
    shapes.turned(lift(p, s.from), lift(p, s.to), profile, kit.draw.balusterSides, s.look);
  }
}
