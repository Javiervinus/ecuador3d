import { type BladesPart, LEAF, type MoundPart, type Palette, type PalmPart, type PlantArrays, type PlantPart, type PlantsConfig, type PotPart, REACH, SMOOTH, type Species, type StalksPart, type TreePart, WOOD } from '../../../formats/plants';
import { type Random, between, randomFrom } from './random';

type V = [number, number, number];
const TAU = Math.PI * 2;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const RAD = Math.PI / 180;

const add = (a: V, b: V, k = 1): V => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const scale = (a: V, k: number): V => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V): V => scale(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1));
const mix = (a: V, b: V, t: number): V => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const clamp = (x: number): number => Math.min(Math.max(x, 0), 1);

function anyDirection(random: Random): V {
  const y = random() * 2 - 1;
  const ring = Math.sqrt(1 - y * y);
  const turn = random() * TAU;
  return [Math.cos(turn) * ring, y, Math.sin(turn) * ring];
}

/** Color en raíz de luz lineal: ocho bits alcanzan también para los oscuros. El shader lo eleva al cuadrado. */
function tint(hex: string): V {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return Math.sqrt(s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4) * 255;
  }) as V;
}

type Paint = [V, V];
const paints = (palette: Palette): ((random: Random) => Paint) => {
  const list = palette.map(([low, high, weight = 1]) => ({ paint: [tint(low), tint(high)] as Paint, weight }));
  const total = list.reduce((sum, p) => sum + p.weight, 0);
  return (random) => {
    let at = random() * total;
    return (list.find((p) => (at -= p.weight) <= 0) ?? list[0]).paint;
  };
};

/** Lo común a los vértices de una pieza. */
interface Piece {
  paint: Paint;
  kind: number;
  /** Orden en que se encoge al alejarse (0…1). */
  turn: number;
  sway: number;
  cluster: number;
  /** Cuánto sube con el alto del tallo. */
  free: number;
}

/** Va juntando los vértices de una planta. */
export class Kit {
  readonly position: number[] = [];
  readonly offset: number[] = [];
  readonly bytes: number[] = [];
  readonly uv: number[] = [];
  readonly index: number[] = [];

  private readonly near: number;
  private readonly range: number;

  constructor(near: number, range: number) {
    [this.near, this.range] = [near, range];
  }

  get count(): number {
    return this.uv.length / 2;
  }

  vertex(center: V, at: V, normal: V, open: number, u: number, v: number, piece: Piece): number {
    const n = unit(normal);
    this.position.push(center[0], center[1], center[2]);
    for (let k = 0; k < 3; k++) this.offset.push(Math.round((Math.min(Math.max((at[k] - center[k]) / REACH, -1), 1)) * 32767));
    this.offset.push(Math.round(clamp(piece.free) * 32767));
    const byte = (x: number): number => Math.round(clamp(x) * 255);
    this.bytes.push(byte(n[0] * 0.5 + 0.5), byte(n[1] * 0.5 + 0.5), byte(n[2] * 0.5 + 0.5), byte(open));
    this.bytes.push(byte(piece.turn), byte(piece.sway), piece.cluster, piece.kind);
    this.bytes.push(...piece.paint[0].map(Math.round), byte(this.near), ...piece.paint[1].map(Math.round), byte(this.range));
    this.uv.push(Math.round(clamp(u) * 65535), Math.round(clamp(v) * 65535));
    return this.count - 1;
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.index.push(a, b, c, a, c, d);
  }

  arrays(): PlantArrays {
    return {
      position: new Float32Array(this.position),
      offset: new Int16Array(this.offset),
      bytes: new Uint8Array(this.bytes),
      uv: new Uint16Array(this.uv),
      index: this.count < 65536 ? new Uint16Array(this.index) : new Uint32Array(this.index),
    };
  }
}

/** Dónde está cada dibujo en la textura: u0, v0, u1, v1 (con un pelo de margen). */
type Rects = Record<string, [number, number, number, number]>;
const rectsOf = (cfg: PlantsConfig): Rects =>
  Object.fromEntries(Object.entries(cfg.sheet.cells).map(([name, { at }]) => [name, [at[0] / 8 + 0.001, at[1] / 8 + 0.001, (at[0] + at[2]) / 8 - 0.001, (at[1] + at[3]) / 8 - 0.001]]));

interface Ring {
  at: V;
  radius: number;
  free: number;
  cluster?: number;
  open?: number;
  /** Relieve del tronco a lo ancho (0 = redondo). */
  flutes?: number;
}

/** Tubo que se afina, del primer aro al último. `ring`: cuánto se notan los anillos de una palma. */
function tube(kit: Kit, rings: Ring[], sides: number, piece: Piece, ring = 0): void {
  let across: V = [1, 0, 0];
  const first = kit.count;
  let run = 0;
  rings.forEach((stop, i) => {
    const axis = unit(add(rings[Math.min(i + 1, rings.length - 1)].at, rings[Math.max(i - 1, 0)].at, -1));
    if (i) run += Math.hypot(...add(stop.at, rings[i - 1].at, -1));
    across = unit(add(across, axis, -dot(across, axis)));
    if (Math.abs(dot(across, axis)) > 0.5) across = unit(cross(axis, [0, 0, 1]));
    const b = cross(axis, across);
    for (let s = 0; s <= sides; s++) {
      const a = (s / sides) * TAU;
      const n = add(scale(across, Math.cos(a)), b, Math.sin(a));
      const wide = stop.radius * (1 + (stop.flutes ?? 0) * Math.cos(a * 5));
      kit.vertex(stop.at, add(stop.at, n, wide), n, stop.open ?? 1, ring, (run / 32) % 1, { ...piece, free: stop.free, cluster: stop.cluster ?? 0 });
      if (!i || s === sides) continue;
      const v = first + i * (sides + 1) + s;
      kit.quad(v - sides - 1, v, v + 1, v - sides);
    }
  });
}

/** Tarjeta con un dibujo de hojas. */
function card(kit: Kit, at: V, face: V, half: number, rect: Rects[string], random: Random, normal: (corner: V) => V, open: (corner: V) => number, piece: Piece): void {
  const side = unit(cross(face, anyDirection(random)));
  const top = cross(face, side);
  const base = kit.count;
  for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
    const corner = add(add(at, side, (u * 2 - 1) * half), top, (v * 2 - 1) * half);
    kit.vertex(at, corner, normal(corner), open(corner), lerp(rect[0], rect[2], u), lerp(rect[1], rect[3], v), { ...piece, sway: piece.sway * (0.6 + 0.4 * random()) });
  }
  kit.quad(base, base + 1, base + 2, base + 3);
}

/** Una masa de hojas de la copa. */
interface Cluster {
  c: V;
  r: number;
}

function clustersOf(part: TreePart, random: Random): Cluster[] {
  const { crown, radius: R, stem } = part;
  const jitter = (): number => (random() - 0.5) * 2 * crown.jitter;
  const out: Cluster[] = [];
  const put = (turn: number, away: number, y: number, r: number): void => void out.push({ c: [Math.cos(turn) * away + jitter(), stem + y + jitter() * 0.5, Math.sin(turn) * away + jitter()], r });
  const first = random() * TAU;
  if (crown.layout === 'tiers') {
    for (const [y, away, count] of crown.tiers ?? []) for (let k = 0; k < count; k++) put(first + y * 3 + (k / count) * TAU, away * R - (away > 0.1 ? 0.5 * crown.size[0] : 0), y * crown.height, between(crown.size, random));
    return out;
  }
  for (let k = 0; k < crown.clusters; k++) {
    const r = between(crown.size, random);
    const t = (k + 0.5) / crown.clusters;
    const turn = first + k * GOLDEN;
    if (crown.layout === 'umbrella') {
      const away = Math.sqrt(t);
      put(turn, away * (R - r * 0.85), crown.height * (1 - away * away) - r * crown.flat * 0.3, r);
    } else if (crown.layout === 'column') put(turn, R * 0.12, crown.height * t, r * (1.05 - 0.6 * t * t));
    else {
      // Más lleno que una elipse y con la base plana.
      const y = 1 - 2 * t;
      const ring = Math.sqrt(1 - y * y);
      const full = Math.pow(Math.pow(ring, 2.6) + Math.pow(Math.abs(y), 2.6), -1 / 2.6);
      put(turn, ring * full * (R - r * 0.85), crown.height * 0.5 * (1 + (y < 0 ? 0.8 : 1) * y * full * 0.75), r);
    }
  }
  if (crown.layout === 'dome') out.push({ c: [0, stem + crown.height * 0.55, 0], r: crown.size[1] * 1.2 });
  return out;
}

/** Cuánta luz del cielo llega a un punto, según las masas de hojas que tiene alrededor. */
function openness(part: TreePart, clusters: Cluster[]): (p: V) => number {
  const { density, flat } = part.crown;
  const rays = Array.from({ length: 20 }, (_, k): V => {
    const y = 1 - (2 * (k + 0.5)) / 20;
    return [Math.cos(GOLDEN * k) * Math.sqrt(1 - y * y), y, Math.sin(GOLDEN * k) * Math.sqrt(1 - y * y)];
  });
  return (p) => {
    let light = 0;
    let total = 0;
    for (const ray of rays) {
      let leaves = 0;
      for (const { c, r } of clusters) {
        const to: V = [c[0] - p[0], (c[1] - p[1]) / flat, c[2] - p[2]];
        const along = dot(to, ray);
        const half2 = r * r - (dot(to, to) - along * along);
        if (half2 <= 0) continue;
        const half = Math.sqrt(half2);
        leaves += Math.max(along + half, 0) - Math.max(along - half, 0);
      }
      const weight = 0.6 + 0.4 * ray[1];
      light += weight * Math.exp(-density * leaves);
      total += weight;
    }
    return light / total;
  };
}

function tree(kit: Kit, part: TreePart, rects: Rects, random: Random, detail: number, far: boolean): void {
  const clusters = clustersOf(part, random);
  const open = openness(part, clusters);
  (part.wood.whorls ? spire : wood)(kit, part, clusters, open, random, far);
  foliage(kit, part, part.leaves, clusters, open, rects, random, detail, false);
  if (part.flowers) foliage(kit, part, part.flowers, clusters, open, rects, random, detail, true);
}

function foliage(kit: Kit, part: TreePart, look: TreePart['leaves'], clusters: Cluster[], open: (p: V) => number, rects: Rects, random: Random, detail: number, top: boolean): void {
  const pick = paints(look.palette);
  const { flat, height } = part.crown;
  const middle: V = [0, part.stem + height * 0.3, 0];
  const total = clusters.reduce((sum, { r }) => sum + r * r, 0);
  clusters.forEach(({ c, r }, k) => {
    const count = Math.max(Math.round((look.cards * detail * r * r) / total), 1);
    for (let i = 0; i < count; i++) {
      const away = unit(add(c, middle, -1));
      let dir = unit(add(add(anyDirection(random), away, look.outward), [0, 1, 0], look.up));
      if (top && dir[1] < 0) dir = [dir[0], -dir[1], dir[2]];
      const reach = r * between(look.place, random);
      const at: V = [c[0] + dir[0] * reach, c[1] + dir[1] * reach * flat, c[2] + dir[2] * reach];
      const face = unit(add(add(dir, [0, 1, 0], look.up), anyDirection(random), look.tumble));
      const normal = (p: V): V => {
        const own = unit([p[0] - c[0], (p[1] - c[1]) / flat, p[2] - c[2]]);
        return add(scale(own, 1 - look.whole), unit(add(p, middle, -1)), look.whole);
      };
      card(kit, at, face, between(look.size, random) / 2, rects[look.cells[Math.floor(random() * look.cells.length)]], random, normal, open, {
        paint: pick(random), kind: LEAF, turn: random(), sway: 0.5, cluster: Math.min(k + 1, 63), free: 1,
      });
    }
  });
}

/** Curva suave de `a` a `c` pasando cerca de `b`. */
const curve = (a: V, b: V, c: V, t: number): V => mix(mix(a, b, t), mix(b, c, t), t);

/** Tronco derecho que se afina hasta la punta, y una rama casi horizontal de él a cada masa de hojas. */
function spire(kit: Kit, part: TreePart, clusters: Cluster[], open: (p: V) => number, random: Random, far: boolean): void {
  const { wood: w, stem, crown } = part;
  const piece: Piece = { paint: paints(w.palette)(random), kind: WOOD, turn: 0, sway: 0, cluster: 0, free: 0 };
  const top = stem + crown.height;
  const steps = far ? [-0.02, 0.06, 1] : [-0.02, 0, 0.03, 0.09, 0.3, 0.55, 0.8, 1];
  tube(
    kit,
    steps.map((t) => ({ at: [0, top * t, 0] as V, radius: w.radius * (1 + (w.flare - 1) * (1 - clamp(t / 0.09)) ** 2) * lerp(1, 0.1, clamp(t)), free: w.fork * clamp(t), flutes: 0, open: far ? 0.6 : open([0, top * t, 0]) })),
    far ? 5 : w.sides,
    piece,
  );
  if (far) return;
  clusters.forEach(({ c }, k) => {
    const away = Math.hypot(c[0], c[2]);
    if (away < 0.2) return;
    const from: V = [0, c[1] - away * 0.12, 0];
    const free = clamp(c[1] / top) * w.fork;
    tube(kit, [0, 0.5, 1].map((t) => ({ at: curve(from, [c[0] * 0.5, c[1] - away * 0.02, c[2] * 0.5], c, t), radius: lerp(0.035, 0.012, t), free, cluster: t === 1 ? Math.min(k + 1, 63) : 0, open: open(curve(from, c, c, t)) })), 3, piece);
  });
}

/** Tronco, ramas gruesas que se abren y ramitas hasta cada masa de hojas. */
function wood(kit: Kit, part: TreePart, clusters: Cluster[], open: (p: V) => number, random: Random, far: boolean): void {
  const { wood: w, stem, radius: R, crown } = part;
  const pick = paints(w.palette);
  const sides = far ? 5 : w.sides;
  for (let n = 0; n < w.trunks; n++) {
    const piece: Piece = { paint: pick(random), kind: WOOD, turn: 0, sway: 0, cluster: 0, free: 0 };
    const mine = clusters.map((cluster, k) => ({ ...cluster, k: Math.min(k + 1, 63) })).filter((_, k) => k % w.trunks === n);
    const thick = w.radius * (w.trunks > 1 ? 0.75 : 1);
    const way = random() * TAU;
    const foot: V = w.trunks > 1 ? [Math.cos((n / w.trunks) * TAU) * thick * 1.3, 0, Math.sin((n / w.trunks) * TAU) * thick * 1.3] : [0, 0, 0];
    const lean = w.lean * (w.trunks > 1 ? 1.6 : 1);
    const forkY = stem * w.fork;
    const trunk = (t: number): V => {
      const out = w.trunks > 1 ? (n / w.trunks) * TAU : way;
      return [foot[0] + Math.cos(out) * lean * t * t + Math.sin(t * 5 + way) * lean * 0.12 * t, forkY * t, foot[2] + Math.sin(out) * lean * t * t + Math.cos(t * 4 + way) * lean * 0.12 * t];
    };
    // El último aro queda dentro de las ramas y las cierra.
    const steps = far ? [-0.1, 0.12, 1, 1.35] : [-0.12, 0, 0.05, 0.14, 0.35, 0.65, 1, 1.12, 1.24, 1.35];
    tube(
      kit,
      steps.map((t) => {
        const swell = 1 + (w.flare - 1) * Math.pow(clamp(1 - Math.max(t, 0) / 0.3), 2.4);
        return { at: trunk(t), radius: thick * swell * lerp(1, 0.84, clamp(t / 0.7)) * (1 + 0.16 * clamp((t - 0.7) / 0.3)) * Math.sqrt(clamp((1.35 - t) / 0.35)), free: w.fork * Math.min(t, 1), flutes: w.flutes * Math.pow(clamp(1 - t / 0.6), 1.5), open: far ? 0.7 : open(trunk(t)) };
      }),
      sides,
      piece,
    );
    const fork = trunk(1);
    const limbs = Math.min(w.limbs, mine.length);
    const slice = (c: V): number => Math.floor((((Math.atan2(c[2] - fork[2], c[0] - fork[0]) + way + TAU) % TAU) / TAU) * limbs) % limbs;
    for (let l = 0; l < limbs; l++) {
      const group = mine.filter(({ c }) => slice(c) === l);
      if (!group.length) continue;
      const mean = scale(group.reduce<V>((sum, { c }) => add(sum, c), [0, 0, 0]), 1 / group.length);
      const end: V = [lerp(fork[0], mean[0], 0.85), Math.max(mean[1] - crown.height * 0.18, forkY + 0.4), lerp(fork[2], mean[2], 0.85)];
      const bend: V = [lerp(fork[0], end[0], 0.32), lerp(forkY, end[1], 0.72), lerp(fork[2], end[2], 0.32)];
      const limb = thick * 0.98 * Math.pow(limbs, -0.36);
      const free = (t: number): number => lerp(w.fork, 1, clamp(t * 1.6));
      const at = (t: number): V => curve(fork, bend, end, t);
      const stops = far ? [0, 0.5, 1] : [0, 0.12, 0.28, 0.5, 0.75, 1];
      const root = Math.min(thick * 1.6, forkY * 0.3);
      tube(kit, [{ at: add(fork, [0, -root, 0]), radius: limb * 0.4, free: w.fork * (1 - root / forkY), open: 0.7 }, ...stops.map((t) => ({ at: at(t), radius: limb * lerp(1, 0.4, Math.pow(t, 0.7)), free: free(t), open: far ? 0.6 : open(at(t)) }))], far ? 3 : 7, piece);
      if (far) continue;
      group.forEach(({ c, r, k }) => {
        const away = Math.hypot(c[0] - fork[0], c[2] - fork[2]) / Math.max(R, 1);
        const from = Math.min(0.35 + away * 0.6, 0.95);
        const start = at(from);
        const tip = add(c, [0, -r * crown.flat * 0.35, 0]);
        const knee = add(mix(start, tip, 0.5), [(random() - 0.5) * r * 0.5, r * 0.12, (random() - 0.5) * r * 0.5]);
        const thin = Math.max(limb * lerp(1, 0.4, from) * 0.62, 0.02);
        tube(kit, [0, 0.35, 0.7, 1].map((t) => ({ at: curve(start, knee, tip, t), radius: thin * lerp(1, 0.35, t), free: free(from + t), cluster: t === 1 ? k : 0, open: open(curve(start, knee, tip, t)) })), 4, piece);
        for (let i = 0; i < w.twigs; i++) {
          const dir = unit(add(anyDirection(random), [0, 0.35, 0]));
          const root = curve(start, knee, tip, 0.55 + 0.4 * random());
          const leaf: V = [c[0] + dir[0] * r * 0.85, c[1] + dir[1] * r * crown.flat * 0.8, c[2] + dir[2] * r * 0.85];
          tube(kit, [{ at: root, radius: thin * 0.4, free: 1, open: 0.5 }, { at: leaf, radius: thin * 0.12, free: 1, cluster: k, open: 0.7 }], 3, piece);
        }
      });
      for (let i = 0; i < Math.round((w.roots ?? 0) / limbs / w.trunks); i++) {
        const from = 0.06 + 0.7 * random() * random();
        const top = at(from);
        const thin = w.radius * (0.03 + 0.09 * random() * random());
        tube(kit, [{ at: top, radius: thin, free: free(from) }, { at: [top[0] + (random() - 0.5) * 0.3, stem * 0.4, top[2] + (random() - 0.5) * 0.3], radius: thin * 0.8, free: 0.4 }, { at: [top[0], -0.2, top[2]], radius: thin * 1.7, free: 0 }].map((s) => ({ ...s, open: 0.5 }) as Ring), 4, piece);
      }
    }
  }
}

/** Una hoja arqueada: puntos a lo largo, con su dirección, su lado y su cara de arriba. */
function arch(from: V, turn: number, rise: number, droop: number, length: number, segments: number, roll: number): { at: V; t: number; along: V; side: V; up: V }[] {
  const out: V = [Math.cos(turn), 0, Math.sin(turn)];
  const flat: V = [-out[2], 0, out[0]];
  let at = from;
  return Array.from({ length: segments + 1 }, (_, i) => {
    const t = i / segments;
    const lean = (rise + droop * Math.pow(t, 1.35)) * RAD;
    const along: V = [out[0] * Math.sin(lean), Math.cos(lean), out[2] * Math.sin(lean)];
    if (i) at = add(at, along, length / segments);
    const up0 = cross(flat, along);
    const [c, s] = [Math.cos(roll * RAD * t), Math.sin(roll * RAD * t)];
    return { at, t, along, side: add(scale(flat, c), up0, s), up: add(scale(up0, c), flat, -s) };
  });
}

function palm(kit: Kit, part: PalmPart, rects: Rects, random: Random, detail: number, far: boolean): void {
  const { trunk, stem, shaft, fronds: f } = part;
  const way = random() * TAU;
  const bend = (t: number): V => [Math.cos(way) * trunk.bend * t * t, stem * t, Math.sin(way) * trunk.bend * t * t];
  const bark: Piece = { paint: paints(trunk.palette)(random), kind: WOOD, turn: 0, sway: 0, cluster: 0, free: 0 };
  const profile = far ? trunk.profile.filter((_, i) => i % 2 === 0 || i === trunk.profile.length - 1) : trunk.profile;
  tube(kit, profile.map(([t, r]) => ({ at: bend(t), radius: r, free: t, open: lerp(0.95, 0.55, clamp(t * 1.4 - 0.6)) })), far ? 5 : trunk.sides, bark, trunk.ring);
  const top = bend(1);
  let crown = top;
  if (shaft) {
    crown = add(top, [0, shaft.length, 0]);
    const green: Piece = { ...bark, paint: paints(shaft.palette)(random), kind: SMOOTH, free: 1 };
    tube(kit, [[0, 1], [0.12, 1.12], [0.55, 1], [1, 0]].map(([t, k]) => ({ at: add(top, [0, shaft.length * t, 0]), radius: lerp(shaft.radius[1], shaft.radius[0], k), free: 1, open: 0.8 })), far ? 4 : trunk.sides, green);
  }
  const pick = paints(f.palette);
  const dry = f.old && paints(f.old);
  const rect = rects[f.cell];
  const count = Math.max(Math.round(f.count * (far ? 1 : Math.max(detail, 0.7))), 5);
  const first = random() * TAU;
  for (let k = 0; k < count; k++) {
    // Las de adentro, nuevas y paradas; las de afuera, viejas y caídas.
    const age = (k + 0.5) / count;
    const length = between(f.length, random) * lerp(0.8, 1, Math.min(age * 3, 1));
    const rise = lerp(f.rise[0], f.rise[1], Math.pow(age, 0.85)) + (random() - 0.5) * 10;
    const turn = first + k * GOLDEN;
    const piece: Piece = { paint: (dry && k >= count - 2 ? dry : pick)(random), kind: LEAF, turn: random(), sway: 0, cluster: 0, free: 1 };
    const light = lerp(1, 0.62, age);
    const start = add(crown, [Math.cos(turn) * 0.05, -age * 0.3 * (shaft?.length ? 0.6 : 1), Math.sin(turn) * 0.05]);
    const line = arch(start, turn, rise, between(f.droop, random), length, f.segments, (random() - 0.5) * 2 * f.roll);
    if (f.fan) fanLeaf(kit, part, line, rect, random, piece, light);
    else frond(kit, f, line, rect, piece, light, crown);
  }
  if (part.skirt) {
    const { count: hanging, from, size, palette } = part.skirt;
    const old = paints(palette);
    const fan = rects[f.cell];
    for (let k = 0; k < hanging; k++) {
      const t = lerp(from, 1, Math.pow((k + 0.5) / hanging, 0.8));
      const turn = k * GOLDEN;
      const out: V = [Math.cos(turn), 0, Math.sin(turn)];
      const at = add(bend(t), out, 0.12);
      const reach = between(size, random);
      const side: V = [-out[2], 0, out[0]];
      const down = unit(add([0, -1, 0], out, 0.22 + 0.25 * random()));
      const piece: Piece = { paint: old(random), kind: LEAF, turn: random(), sway: 0.05, cluster: 0, free: t };
      const base = kit.count;
      for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        const p = add(add(at, side, (u * 2 - 1) * reach * 0.42), down, v * reach);
        kit.vertex(at, p, add(out, [0, 0.3, 0]), lerp(0.75, 0.45, t), lerp(fan[0], fan[2], u), lerp(lerp(fan[1], fan[3], 0.25), fan[3], v), piece);
      }
      kit.quad(base, base + 1, base + 2, base + 3);
    }
  }
  if (part.fruit) {
    const { cell, count: bunches, size, drop, palette } = part.fruit;
    const ripe = paints(palette);
    for (let k = 0; k < bunches; k++) {
      const turn = first + (k / bunches) * TAU;
      const at = add(top, [Math.cos(turn) * size * 0.8, -drop, Math.sin(turn) * size * 0.8]);
      for (let i = 0; i < 2; i++) card(kit, at, unit(add([Math.cos(turn), 0.1, Math.sin(turn)], anyDirection(random), 0.6)), size, rects[cell], random, (p) => add(p, top, -1), () => 0.6, { paint: ripe(random), kind: LEAF, turn: random(), sway: 0.1, cluster: 0, free: 1 });
    }
  }
}

/** Hoja de pluma: el raquis y sus folíolos, en uno o más planos, que cuelgan hacia la punta. */
function frond(kit: Kit, f: PalmPart['fronds'], line: ReturnType<typeof arch>, rect: Rects[string], piece: Piece, light: number, crown: V): void {
  for (const plane of f.planes) {
    const rows = line.map(({ at, t, side, up }) => {
      const u = lerp(rect[0], rect[2], t);
      const leaf = { ...piece, sway: t * t };
      const put = (s: number, across: number): number => {
        const tilt = (plane - f.curl * across) * RAD;
        const mid = (plane - f.curl * 0.25) * RAD;
        const half = f.width / 2;
        // Dos tramos por lado: el de afuera cae más.
        const inner = Math.min(across, 0.5) * half;
        const outer = Math.max(across - 0.5, 0) * half;
        const p = add(add(at, side, s * (Math.cos(mid) * inner + Math.cos(tilt) * outer)), up, Math.sin(mid) * inner + Math.sin(tilt) * outer);
        const normal = add(add(up, side, -s * Math.sin(tilt) * 0.9), unit(add(at, crown, -1)), 0.35);
        return kit.vertex(at, p, normal, light * lerp(0.7, 1, Math.max(across, t)), u, lerp(rect[1], rect[3], 0.5 + s * across * 0.5), leaf);
      };
      return [put(-1, 1), put(-1, 0.5), put(1, 0), put(1, 0.5), put(1, 1)];
    });
    for (let i = 1; i < rows.length; i++) for (let k = 0; k < 4; k++) kit.quad(rows[i - 1][k], rows[i - 1][k + 1], rows[i][k + 1], rows[i][k]);
  }
}

/** Hoja de abanico: el pecíolo y un disco casi entero, acopado y con las puntas caídas. */
function fanLeaf(kit: Kit, part: PalmPart, line: ReturnType<typeof arch>, rect: Rects[string], random: Random, piece: Piece, light: number): void {
  const fan = part.fronds.fan!;
  const stalk: Piece = { ...piece, kind: SMOOTH, turn: 0 };
  tube(kit, line.map(({ at, t }) => ({ at, radius: lerp(0.035, 0.018, t), free: 1, open: light })), 3, stalk);
  const { at: hub, along, side, up } = line[line.length - 1];
  const size = between(fan.size, random);
  const tilt = fan.tilt * RAD * (0.6 + 0.8 * random());
  const ahead = add(scale(along, Math.cos(tilt)), up, -Math.sin(tilt));
  const face = add(scale(up, Math.cos(tilt)), along, Math.sin(tilt));
  const center = kit.vertex(hub, hub, face, light * 0.8, lerp(rect[0], rect[2], 0.5), lerp(rect[1], rect[3], 0.36), piece);
  const rays = 9;
  const rims = [0.55, 1].map((r) =>
    Array.from({ length: rays + 1 }, (_, k) => {
      const a = (k / rays - 0.5) * 5.4;
      const [s, c] = [Math.sin(a), Math.cos(a)];
      const reach = r * Math.min(0.6, 0.495 / Math.max(Math.abs(s), 1e-3), (c > 0 ? 0.635 : 0.355) / Math.max(Math.abs(c), 1e-3));
      const lift = fan.cup * Math.abs(s) * reach - fan.droop * r * r * reach;
      const p = add(add(add(hub, ahead, (c * reach * size) / 0.6), side, (s * reach * size) / 0.6), face, (lift * size) / 0.6);
      const normal = add(add(face, side, -s * fan.cup * 0.8), ahead, c * fan.droop * r * 0.8);
      return kit.vertex(hub, p, normal, light * lerp(0.8, 1, r), lerp(rect[0], rect[2], 0.5 + s * reach), lerp(rect[1], rect[3], 0.36 + c * reach), { ...piece, sway: 0.35 * r });
    }),
  );
  for (let k = 0; k < rays; k++) {
    kit.index.push(center, rims[0][k], rims[0][k + 1]);
    kit.quad(rims[0][k], rims[1][k], rims[1][k + 1], rims[0][k + 1]);
  }
}

/** Mata redonda o seto recortado: hojas sobre su contorno y un cuerpo oscuro que no deja ver a través. */
function mound(kit: Kit, part: MoundPart, rects: Rects, random: Random, detail: number): void {
  const { center: c, radius: r, box } = part;
  const pick = paints(part.palette);
  const count = Math.max(Math.round(part.cards * detail), 3);
  const shell = (d: V): V => scale(d, Math.pow(Math.abs(d[0]) ** box + Math.abs(d[1]) ** box + Math.abs(d[2]) ** box, -1 / box));
  for (let k = 0; k < count; k++) {
    const y = part.stand ? 0 : 1 - (1.7 * (k + 0.5)) / count;
    const turn = k * GOLDEN + random();
    const ring = Math.sqrt(Math.max(1 - y * y, 0));
    // Un seto (`row`) no tiene puntas: sus dos caras y la de arriba, parejas a todo su largo, y unas pocas
    // hojas que cierran las puntas.
    const arc = ((k + 0.5) / count) * Math.PI * 1.56 - Math.PI * 0.28;
    const d = part.row ? shell([0, Math.sin(arc), Math.cos(arc)]) : shell([Math.cos(turn) * ring, y, Math.sin(turn) * ring]);
    const end = part.row && k % 5 === 0;
    if (part.row) d[0] = end ? (k % 2 ? 0.96 : -0.96) : ((k * 0.618) % 1) * 2 - 1;
    if (end) [d[1], d[2]] = [random() * 1.8 - 0.95, random() * 1.7 - 0.85];
    const away = part.stand ? Math.sqrt(random()) : between([0.78, 1], random);
    const at: V = [c[0] + d[0] * r[0] * away, c[1] + d[1] * r[1] * away, c[2] + d[2] * r[2] * away];
    const n: V = unit([part.row && !end ? 0 : d[0] / r[0], d[1] / r[1] + 0.25, d[2] / r[2]]);
    // Con menos hojas, más grandes: tapan lo mismo.
    const half = between(part.size, random) / 2 / Math.sqrt(detail);
    const piece: Piece = { paint: pick(random), kind: LEAF, turn: random(), sway: 0.12, cluster: 0, free: 0 };
    const rect = rects[part.cells[Math.floor(random() * part.cells.length)]];
    if (part.stand) {
      const a = random() * TAU;
      const side: V = [Math.cos(a), 0, Math.sin(a)];
      const base = kit.count;
      for (const [u, v] of [[0, 1], [1, 1], [1, 0], [0, 0]]) {
        const p = add(add(at, side, (u * 2 - 1) * half), [(random() - 0.5) * 0.3 * half, (1 - v) * half * 2 * part.up, (random() - 0.5) * 0.3 * half]);
        kit.vertex(at, p, [side[0] * 0.2, 1, side[2] * 0.2], lerp(1, 0.9, v), lerp(rect[0], rect[2], u), lerp(rect[1], rect[3], v), { ...piece, sway: (1 - v) * 0.15 });
      }
      kit.quad(base, base + 1, base + 2, base + 3);
      continue;
    }
    const face = unit(add(add(n, [0, 1, 0], part.up), anyDirection(random), part.tumble));
    const floor = c[1] - r[1];
    card(kit, at, face, half, rect, random, (p) => add(n, unit([part.row ? 0 : p[0] - c[0], p[1] - c[1] + r[1] * 0.3, p[2] - c[2]]), 0.8), (p) => lerp(0.3, 1, clamp((p[1] - floor) / (2 * r[1])) * 0.75 + 0.25 * clamp(n[1])), piece);
  }
  if (!part.core) return;
  // `turn` 1: al alejarse se encoge antes que sus hojas, que si no lo destapan.
  const inside: Piece = { paint: paints(part.core)(random), kind: SMOOTH, turn: 1, sway: 0, cluster: 0, free: 0 };
  const rows = box > 3 ? [[-1, 1], [0.86, 1], [0.87, 0.02]] : [[-1, 0.75], [-0.2, 1], [0.5, 0.8], [0.9, 0.1]];
  const sides = box > 3 ? 4 : 7;
  const first = kit.count;
  rows.forEach(([y, wide], i) => {
    for (let s = 0; s <= sides; s++) {
      const a = ((s + 0.5) / sides) * TAU;
      const k = box > 3 ? Math.SQRT2 : 1;
      const d: V = [Math.cos(a) * wide * k, y, Math.sin(a) * wide * k];
      // El de un seto llega a sus puntas y se une con el del siguiente.
      const at: V = [c[0], c[1] + y * r[1] * 0.86, c[2]];
      kit.vertex(at, [c[0] + d[0] * r[0] * (box > 3 ? 0.92 : 0.84), at[1], c[2] + d[2] * r[2] * 0.84], [d[0], 0.3 + y, d[2]], lerp(box > 3 ? 0.35 : 0.15, box > 3 ? 0.7 : 0.4, (y + 1) / 2), 0, 0, inside);
      if (!i || s === sides) continue;
      const v = first + i * (sides + 1) + s;
      kit.quad(v - sides - 1, v, v + 1, v - sides);
    }
  });
}

/** Tallo de pie `foot` a `tip`, para matas. */
function stalk(kit: Kit, foot: V, tip: V, thick: number, paint: Paint): void {
  tube(kit, [{ at: add(foot, [0, -0.05, 0]), radius: thick, free: 0, open: 0.45 }, { at: tip, radius: thick * 0.7, free: 0, open: 0.8 }], 3, { paint, kind: SMOOTH, turn: 0, sway: 0, cluster: 0, free: 0 });
}

const standing = (part: { spread: number; lean: number; height: [number, number] }, k: number, count: number, random: Random): [V, V] => {
  const turn = k * GOLDEN + random();
  const away = Math.sqrt((k + 0.5 * random()) / count) * part.spread;
  const foot: V = [Math.cos(turn) * away, 0, Math.sin(turn) * away];
  const high = between(part.height, random);
  const lean = part.lean * (0.4 + 0.6 * random()) * high;
  return [foot, [foot[0] + Math.cos(turn) * lean, high, foot[2] + Math.sin(turn) * lean]];
};

/** Hojas largas y dobladas que salen de tallos (cordyline, ginger, heliconia, palma viajera). */
function blades(kit: Kit, part: BladesPart, rects: Rects, random: Random, detail: number): void {
  const pick = paints(part.palette);
  const stem = paints(part.stalk);
  const rect = rects[part.cell];
  const top = part.height[1] + part.length[1] * 0.5;
  for (let k = 0; k < part.stems; k++) {
    const [foot, tip] = standing(part, k, part.stems, random);
    if (part.thick) stalk(kit, foot, tip, part.thick, stem(random));
    const leaves = Math.max(Math.round(part.leaves * Math.max(detail, 0.6)), 2);
    const first = random() * TAU;
    for (let i = 0; i < leaves; i++) {
      const age = 1 - (i + 0.5) / leaves;
      const from = mix(foot, tip, lerp(part.along[0], part.along[1], 1 - age));
      const turn = part.ranks ? first + (i / part.ranks) * TAU + (random() - 0.5) * 0.25 : first + i * GOLDEN;
      const length = between(part.length, random);
      const width = between(part.width, random);
      const line = arch(from, turn, lerp(part.rise[0], part.rise[1], age) + (random() - 0.5) * 12, between(part.droop, random), length, part.segments, (random() - 0.5) * 50);
      const piece: Piece = { paint: pick(random), kind: LEAF, turn: random(), sway: 0, cluster: 0, free: 0 };
      // De lejos, planas.
      const across = part.segments > 1 ? [-1, 0, 1] : [-1, 1];
      const rows = line.map(({ at, t, side, up }) =>
        across.map((s) => {
          const p = add(add(at, side, (s * width) / 2), up, Math.abs(s) * width * 0.5 * part.fold);
          const light = lerp(0.35, 1, clamp(at[1] / top)) * lerp(0.75, 1, t);
          return kit.vertex(at, p, add(add(up, side, -s * part.fold), [0, 0.4, 0]), light, lerp(rect[0], rect[2], t), lerp(rect[1], rect[3], 0.5 + s * 0.5), { ...piece, sway: t * 0.3 });
        }),
      );
      for (let q = 1; q < rows.length; q++) for (let s = 0; s < across.length - 1; s++) kit.quad(rows[q - 1][s], rows[q - 1][s + 1], rows[q][s + 1], rows[q][s]);
    }
  }
}

/** Tallos con una cabeza: flores de ginger, papiro. */
function stalks(kit: Kit, part: StalksPart, rects: Rects, random: Random): void {
  const pick = paints(part.palette);
  const stem = paints(part.stalk);
  const rect = rects[part.cell];
  for (let k = 0; k < part.count; k++) {
    const [foot, tip] = standing(part, k, part.count, random);
    if (part.thick) stalk(kit, foot, tip, part.thick, stem(random));
    const half = between(part.size, random) / 2;
    const paint = pick(random);
    const a0 = random() * TAU;
    for (let i = 0; i < part.cards; i++) {
      const piece: Piece = { paint, kind: LEAF, turn: random(), sway: 0.25, cluster: 0, free: 0 };
      if (!part.stand) {
        card(kit, tip, unit(add(anyDirection(random), [0, 0.8, 0])), half, rect, random, (p) => add(add(p, tip, -1), [0, half, 0]), () => 0.9, piece);
        continue;
      }
      const a = a0 + (i / part.cards) * Math.PI;
      const side: V = [Math.cos(a), 0, Math.sin(a)];
      const base = kit.count;
      for (const [u, v] of [[0, 1], [1, 1], [1, 0], [0, 0]]) {
        const p = add(add(tip, side, (u * 2 - 1) * half), [0, (1 - v) * half * 2 - half * 0.2, 0]);
        kit.vertex(tip, p, add([0, 0.6, 0], side, u * 2 - 1), 0.95, lerp(rect[0], rect[2], u), lerp(rect[1], rect[3], v), piece);
      }
      kit.quad(base, base + 1, base + 2, base + 3);
    }
  }
}

/** Maceta torneada con su tierra. */
function pot(kit: Kit, part: PotPart, random: Random): void {
  const piece: Piece = { paint: paints(part.palette)(random), kind: SMOOTH, turn: 0, sway: 0, cluster: 0, free: 0 };
  const { profile, sides } = part;
  for (let i = 1; i < profile.length; i++) {
    const [[r0, y0], [r1, y1]] = [profile[i - 1], profile[i]];
    const first = kit.count;
    for (let s = 0; s <= sides; s++) {
      const a = (s / sides) * TAU;
      const [c, d] = [Math.cos(a), Math.sin(a)];
      const n: V = [c * (y1 - y0), r0 - r1, d * (y1 - y0)];
      kit.vertex([0, y0, 0], [c * r0, y0, d * r0], n, lerp(0.7, 1, y0), 0, 0, piece);
      kit.vertex([0, y1, 0], [c * r1, y1, d * r1], n, 1, 0, 0, piece);
      if (s) kit.quad(first + s * 2 - 2, first + s * 2 - 1, first + s * 2 + 1, first + s * 2);
    }
  }
  const [r, y] = profile[profile.length - 1];
  const soil = tint(part.soil);
  const middle = kit.vertex([0, y, 0], [0, y, 0], [0, 1, 0], 0.6, 0, 0, { ...piece, paint: [soil, soil], kind: WOOD });
  for (let s = 0; s <= sides; s++) {
    const a = (s / sides) * TAU;
    const v = kit.vertex([0, y, 0], [Math.cos(a) * r, y, Math.sin(a) * r], [0, 1, 0], 0.4, 0, 0, { ...piece, paint: [soil, soil], kind: WOOD });
    if (s) kit.index.push(middle, v, v - 1);
  }
}

/** Una especie entera, de cerca o de lejos. */
export function buildSpecies(cfg: PlantsConfig, species: Species, variant: number, far: boolean): Kit {
  const kit = new Kit(species.near, species.range);
  const rects = rectsOf(cfg);
  const detail = far ? cfg.view.farDetail : cfg.view.detail;
  species.parts.forEach((given, i) => {
    if (far && given.far === null) return;
    const part = (far ? overlay(given, given.far ?? {}) : given) as PlantPart;
    const random = randomFrom(7919 * (variant + 1) + 131 * i);
    switch (part.kind) {
      case 'tree': return tree(kit, part, rects, random, detail, far);
      case 'palm': return palm(kit, part, rects, random, detail, far);
      case 'mound': return mound(kit, part, rects, random, detail);
      case 'blades': return blades(kit, part, rects, random, detail);
      case 'stalks': return stalks(kit, part, rects, random);
      case 'pot': return pot(kit, part, random);
    }
  });
  return kit;
}

/** Copia de `base` con lo que trae `top` encima (los objetos se mezclan). */
export function overlay<T>(base: T, top: object): T {
  const out = { ...base } as Record<string, unknown>;
  for (const [key, value] of Object.entries(top)) {
    const was = out[key];
    out[key] = value && was && typeof value === 'object' && typeof was === 'object' && !Array.isArray(value) ? overlay(was, value) : value;
  }
  return out as T;
}

/** Alto del tallo que se estira, radio y alto de una especie a tamaño de fábrica. */
export function sizeOf(species: Species, kit: Kit): { radius: number; top: number } {
  let [radius, top] = [0, 0];
  for (let v = 0; v < kit.count; v++) {
    const at = [0, 1, 2].map((k) => kit.position[v * 3 + k] + (kit.offset[v * 4 + k] / 32767) * REACH);
    radius = Math.max(radius, Math.hypot(at[0], at[2]));
    top = Math.max(top, at[1]);
  }
  const main = species.parts.find((p): p is TreePart | PalmPart => p.kind === 'tree' || p.kind === 'palm');
  const row = species.parts.find((p): p is MoundPart => p.kind === 'mound' && !!p.row);
  return { radius: main?.radius ?? row?.radius[0] ?? radius, top };
}
