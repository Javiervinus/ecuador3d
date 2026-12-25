import { ShapeUtils, Vector2 } from 'three/webgpu';
import { type Rgb, type Vec3, edgeDistance, insideRing, lerp, palette, rand, signedArea } from '../rings';
import { AC_AT, FLAG, IRON, ONE_SIDED, OPENING, PART, RAIL, RELIEF_REACH, type ReliefConfig } from '../../formats/relief';
import { type Cell, type Plan, type ReliefSetup, type Wall, acRect, archRise } from './compose';
import type { Face } from '../../formats/districts';
import { buildHalfStorey, buildRaised, buildRebar } from './hillside';
import type { IronStyle } from '../../formats/relief';
import { ironFields } from './ironwork';
import { type PitchedFrame, type ShedFrame, frameAt, outset, roofHeight } from './roofs';

/** Geometría con volumen lista para la GPU (atributos en formats/relief.ts). */
export interface ReliefGeometry {
  positions: Float32Array;
  facade: Float32Array;
  tint: Uint8Array;
  relief: Int16Array;
  index: Uint32Array;
  /** Primer vértice de cada toldo: se acortan al llegar, donde se conoce la calzada (awnings.ts). */
  awnings: Uint32Array;
  /** Centro y radio de la esfera que lo envuelve. */
  sphere: [number, number, number, number];
}

type Point2 = [number, number];

/** Un vértice: dónde está, cuánto se corre con el relieve completo y lo que lee el shader. */
export interface Vertex {
  p: Vec3;
  move: Vec3;
  u: number;
  v: number;
  /** Dato de la pieza (fondo del portal, ancho de la baranda…). */
  w: number;
  /** Cielo que ve (1 = al aire libre). */
  sky: number;
}

/** Junta piezas en una sola malla. */
export class ReliefMesh {
  private positions = new Float32Array(3072);
  private facades = new Float32Array(4096);
  private tints = new Uint8Array(4096);
  private reliefs = new Int16Array(4096);
  private index = new Uint32Array(6144);
  private count = 0;
  private used = 0;
  private readonly awnings: number[] = [];
  color: Rgb = [0, 0, 0];
  part: number = PART.wall;
  address = 0;
  /** Hacia dónde mira lo que solo se ve por delante (ángulo / π). */
  facing: number | null = null;

  private vertex(q: Vertex): number {
    const n = this.count++;
    if (n * 4 >= this.facades.length) {
      const grown = <T extends Float32Array | Uint8Array | Int16Array>(old: T): T => {
        const next = new (old.constructor as new (length: number) => T)(old.length * 2);
        next.set(old);
        return next;
      };
      this.positions = grown(this.positions);
      this.facades = grown(this.facades);
      this.tints = grown(this.tints);
      this.reliefs = grown(this.reliefs);
    }
    for (let k = 0; k < 3; k++) {
      this.positions[n * 3 + k] = q.p[k];
      this.tints[n * 4 + k] = this.color[k];
      this.reliefs[n * 4 + k] = Math.round((q.move[k] / RELIEF_REACH) * 0x7fff);
    }
    this.tints[n * 4 + 3] = this.facing === null ? this.part : this.part + ONE_SIDED;
    this.reliefs[n * 4 + 3] = Math.round((this.facing ?? q.sky) * 0x7fff);
    this.facades[n * 4] = q.u;
    this.facades[n * 4 + 1] = q.v;
    this.facades[n * 4 + 2] = q.w;
    this.facades[n * 4 + 3] = this.address;
    return n;
  }

  private triangle(a: number, b: number, c: number): void {
    if (this.used + 3 > this.index.length) {
      const next = new Uint32Array(this.index.length * 2);
      next.set(this.index);
      this.index = next;
    }
    this.index[this.used++] = a;
    this.index[this.used++] = b;
    this.index[this.used++] = c;
  }

  /** Polígono convexo mirando hacia `out` (con el relieve completo). */
  face(corners: Vertex[], out: Vec3): void {
    const at = (q: Vertex, k: number): number => q.p[k] + q.move[k];
    const [a, b, c] = corners;
    const e = [0, 1, 2].map((k) => at(b, k) - at(a, k));
    const f = [0, 1, 2].map((k) => at(c, k) - at(a, k));
    const facing = (e[1] * f[2] - e[2] * f[1]) * out[0] + (e[2] * f[0] - e[0] * f[2]) * out[1] + (e[0] * f[1] - e[1] * f[0]) * out[2];
    const ids = corners.map((q) => this.vertex(q));
    for (let k = 1; k + 1 < ids.length; k++) {
      if (facing >= 0) this.triangle(ids[0], ids[k], ids[k + 1]);
      else this.triangle(ids[0], ids[k + 1], ids[k]);
    }
  }

  /** Superficie casi horizontal sobre un anillo, triangulada: mira hacia arriba o hacia abajo. */
  cover(ring: number[], at: (x: number, z: number) => Vertex, up: boolean): void {
    const points: Vector2[] = [];
    for (let k = 0; k < ring.length; k += 2) points.push(new Vector2(ring[k], ring[k + 1]));
    const ids = points.map((q) => this.vertex(at(q.x, q.y)));
    for (const [a, b, c] of ShapeUtils.triangulateShape(points, [])) {
      const [p, q, s] = [points[a], points[b], points[c]];
      const faces = (q.y - p.y) * (s.x - p.x) - (q.x - p.x) * (s.y - p.y) >= 0;
      if (faces === up) this.triangle(ids[a], ids[b], ids[c]);
      else this.triangle(ids[a], ids[c], ids[b]);
    }
  }

  /** Los próximos vértices son de un toldo. */
  awning(): void {
    this.awnings.push(this.count);
  }

  get indices(): number {
    return this.used;
  }

  get empty(): boolean {
    return this.count === 0;
  }

  finish(): ReliefGeometry {
    return {
      positions: this.positions.slice(0, this.count * 3),
      facade: this.facades.slice(0, this.count * 4),
      tint: this.tints.slice(0, this.count * 4),
      relief: this.reliefs.slice(0, this.count * 4),
      index: this.index.slice(0, this.used),
      awnings: Uint32Array.from(this.awnings),
      sphere: this.sphere(),
    };
  }

  /** Con el relieve puesto y sin él; el margen es para lo que después se apoya en el terreno. */
  private sphere(): [number, number, number, number] {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    const reach = RELIEF_REACH / 0x7fff;
    for (let k = 0; k < this.count; k++) {
      for (let a = 0; a < 3; a++) {
        const p = this.positions[k * 3 + a];
        const q = p + this.reliefs[k * 4 + a] * reach;
        if (p < lo[a]) lo[a] = p;
        if (q < lo[a]) lo[a] = q;
        if (p > hi[a]) hi[a] = p;
        if (q > hi[a]) hi[a] = q;
      }
    }
    if (!this.count) return [0, 0, 0, 0];
    return [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2 + 3];
  }
}

interface Rect {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

const NONE: Vec3 = [0, 0, 0];
const FACES = { front: 1, top: 2, bottom: 4, left: 8, right: 16, back: 32 } as const;
const ALL = FACES.front | FACES.top | FACES.bottom | FACES.left | FACES.right;

/**
 * Un muro como marco de trabajo: u a lo largo, v hacia arriba desde el pie del edificio, d hacia afuera. Todo
 * nace pegado al muro (`p`) y se corre a su lugar al acercarse (`move`): de lejos queda el muro liso.
 */
class Bench {
  /** Cuánto se corren los extremos por metro de saliente, para que dos muros de una esquina se junten. */
  readonly startShift: number;
  readonly endShift: number;
  /** Cuánto se retira lo que se está armando (la planta baja metida bajo el piso de arriba). */
  back = 0;

  constructor(
    readonly plan: Plan,
    readonly wall: Wall,
    private readonly prev: Wall,
    private readonly next: Wall,
    private readonly mesh: ReliefMesh,
    /** Espesor del muro: hasta ahí llega su esquina. */
    private readonly skin: number,
  ) {
    const miter = (a: Wall, b: Wall): number => {
      if (!detailed(a) || !detailed(b)) return NaN;
      const k = 1 + a.nx * b.nx + a.nz * b.nz;
      return k < 0.35 ? NaN : ((a.nx + b.nx) * wall.tx + (a.nz + b.nz) * wall.tz) / k;
    };
    this.startShift = miter(prev, wall);
    this.endShift = miter(wall, next);
  }

  point(u: number, v: number, d: number): Vec3 {
    const { wall: w, plan } = this;
    return [w.ax + w.tx * u + w.nx * d, plan.y0 + v, w.az + w.tz * u + w.nz * d];
  }

  /** Un punto que sale `d` del muro y baja `drop`; en la cara, u y v siguen siendo las del muro. */
  at(u: number, v: number, d: number, sky = 1, w = this.wall.perimeter, shift = 0, drop = 0): Vertex {
    const { tx, tz, nx, nz } = this.wall;
    const out = d - this.back;
    return { p: this.point(u, v, 0), move: [nx * out + tx * shift, -drop, nz * out + tz * shift], u, v, w, sky };
  }

  /** Corrimiento de un extremo del muro a `d` de profundidad (0 si ahí no hay esquina que cerrar). */
  shift(u: number, d: number): number {
    const side = u <= 1e-3 ? this.prev : u >= this.wall.length - 1e-3 ? this.next : null;
    if (!side) return 0;
    const slope = (side === this.prev && u <= 1e-3 ? this.startShift : this.endShift) || 0;
    // La planta baja retirada solo dobla la esquina con otra que también lo esté.
    return this.back ? (side.side === 'street' ? slope * (d - this.back) : 0) : slope * d;
  }

  quad(corners: Vertex[], out: Vec3): void {
    this.mesh.face(corners, out);
  }

  get out(): Vec3 {
    return [this.wall.nx, 0, this.wall.nz];
  }

  /** Dirección a lo largo del muro. */
  along(sign: number): Vec3 {
    return [this.wall.tx * sign, 0, this.wall.tz * sign];
  }

  /** Paño del muro a `d` de profundidad. */
  sheet({ u0, u1, v0, v1 }: Rect, d: number, sky = 1): void {
    if (u1 - u0 < 1e-3 || v1 - v0 < 1e-3) return;
    const a = this.shift(u0, d);
    const b = this.shift(u1, d);
    this.quad([this.at(u0, v0, d, sky, undefined, a), this.at(u1, v0, d, sky, undefined, b), this.at(u1, v1, d, sky, undefined, b), this.at(u0, v1, d, sky, undefined, a)], this.out);
  }

  /** Paño con huecos: los de un mismo piso no se pisan entre sí. */
  panel(area: Rect, holes: Rect[], d: number): void {
    const rows = [...new Set(holes.map((h) => this.floorOf(h.v0)))].sort((a, b) => a - b);
    let from = area.v0;
    for (const row of rows) {
      const v0 = Math.max(area.v0, this.plan.base + row * this.plan.storey);
      const v1 = Math.min(area.v1, v0 + this.plan.storey);
      if (v0 > from) this.sheet({ ...area, v0: from, v1: v0 }, d);
      let u = area.u0;
      for (const h of holes.filter((o) => this.floorOf(o.v0) === row).sort((a, b) => a.u0 - b.u0)) {
        this.sheet({ u0: u, u1: h.u0, v0, v1 }, d);
        this.sheet({ u0: h.u0, u1: h.u1, v0, v1: h.v0 }, d);
        this.sheet({ u0: h.u0, u1: h.u1, v0: h.v1, v1 }, d);
        u = h.u1;
      }
      this.sheet({ u0: u, u1: area.u1, v0, v1 }, d);
      from = v1;
    }
    this.sheet({ ...area, v0: from }, d);
  }

  private floorOf(v: number): number {
    return Math.floor((v - this.plan.base) / this.plan.storey + 1e-6);
  }

  /** Las cuatro caras de un hueco, de `d0` (adentro) a `d1` (afuera). */
  reveal({ u0, u1, v0, v1 }: Rect, d0: number, d1: number, skyIn: number, skyOut: number, sides = ALL): void {
    const edge = (ua: number, va: number, ub: number, vb: number, out: Vec3): void =>
      this.quad([this.at(ua, va, d1, skyOut), this.at(ub, vb, d1, skyOut), this.at(ub, vb, d0, skyIn), this.at(ua, va, d0, skyIn)], out);
    if (sides & FACES.bottom) edge(u0, v0, u1, v0, [0, 1, 0]);
    if (sides & FACES.top) edge(u0, v1, u1, v1, [0, -1, 0]);
    if (sides & FACES.left) edge(u0, v0, u0, v1, this.along(1));
    if (sides & FACES.right) edge(u1, v0, u1, v1, this.along(-1));
  }

  /** ¿Cierra el paño sus dos esquinas? Junto a un muro sin paño queda una aleta al aire, que se ve por los dos lados. */
  turns(): boolean {
    const { prev, wall, next } = this;
    return closes(prev, wall) && closes(wall, next) && [prev, next].every((w) => paneled(w) || !detailed(w));
  }

  /** ¿Sigue otro edificio pasando la punta a (0) o la b (1)? */
  shut(end: 0 | 1): boolean {
    return this.wall.shut[end] || (end ? this.next : this.prev).side === 'party';
  }

  /**
   * Cómo termina en la punta `u` lo que sale del muro: 0 = sigue en el muro que dobla la esquina; 1 = cortado en
   * su esquina (`lone`: algo que solo llevan los muros de la calle, y el otro no lo es); 2 = vuelve en diagonal
   * hacia su muro, para no quedar delante del edificio de al lado.
   */
  private ending(u: number, lone: boolean): 0 | 1 | 2 {
    const end = u <= 1e-3 ? 0 : u >= this.wall.length - 1e-3 ? 1 : null;
    if (end === null) return 0;
    if (this.shut(end)) return 2;
    return lone && (end ? this.next : this.prev).side !== 'street' ? 1 : 0;
  }

  /** Caja que sale del muro, de `d0` a `d1`. En los extremos del muro se junta con la del muro vecino, o termina en su esquina. */
  box({ u0, u1, v0, v1 }: Rect, d0: number, d1: number, faces: number = ALL, sky = 1, lone = false): void {
    const [endA, endB] = [this.ending(u0, lone), this.ending(u1, lone)];
    const slide = (u: number, d: number): number => {
      const end = u === u0 ? endA : endB;
      const past = d - this.skin;
      if (!end || past <= 0) return this.shift(u, d);
      return this.shift(u, this.skin) + (end === 2 ? (u === u0 ? past : -past) : 0);
    };
    const v = (u: number, y: number, d: number, s = sky): Vertex => this.at(u, y, d, s, undefined, slide(u, d));
    // Una cara que mira hacia abajo ve la mitad del cielo.
    const under = sky * 0.55;
    if (faces & FACES.front) this.quad([v(u0, v0, d1), v(u1, v0, d1), v(u1, v1, d1), v(u0, v1, d1)], this.out);
    if (faces & FACES.top) this.quad([v(u0, v1, d0), v(u1, v1, d0), v(u1, v1, d1), v(u0, v1, d1)], [0, 1, 0]);
    if (faces & FACES.bottom) this.quad([v(u0, v0, d0, under), v(u1, v0, d0, under), v(u1, v0, d1, under), v(u0, v0, d1, under)], [0, -1, 0]);
    const closed = (u: number, shift: number): boolean => (u > 1e-3 && u < this.wall.length - 1e-3) || Number.isNaN(shift);
    if (faces & FACES.left && (endA || closed(u0, this.startShift))) this.quad([v(u0, v0, d0), v(u0, v0, d1), v(u0, v1, d1), v(u0, v1, d0)], this.along(-1));
    if (faces & FACES.right && (endB || closed(u1, this.endShift))) this.quad([v(u1, v0, d0), v(u1, v0, d1), v(u1, v1, d1), v(u1, v1, d0)], this.along(1));
    if (faces & FACES.back) this.quad([v(u0, v0, d0), v(u1, v0, d0), v(u1, v1, d0), v(u0, v1, d0)], [-this.wall.nx, 0, -this.wall.nz]);
  }

  /** Los vanos del muro, con su lugar en él. */
  *openings(): Generator<{ cell: Cell; rect: Rect; u: number; v: number }> {
    const { wall: w, plan } = this;
    for (let k = 0; k < w.cells.length; k++) {
      const cell = w.cells[k];
      if (cell.kind === OPENING.none) continue;
      const u = w.margin + (k % w.bays) * w.bay;
      const v = plan.base + Math.floor(k / w.bays) * plan.storey;
      yield { cell, u, v, rect: { u0: u + cell.x, u1: u + cell.x + cell.w, v0: v + cell.y, v1: v + cell.y + cell.h } };
    }
  }
}

/** Muros con ventanas propias: ni medianeras ni los que cubre una foto. */
const detailed = (w: Wall): boolean => w.side !== 'party' && !w.photo;

/** Si de cerca lleva su propio paño, con el relieve de sus vanos. */
const paneled = (w: Wall): boolean => detailed(w) && w.cells.length > 0;

/** ¿Siguen de un muro al otro sin hueco? Donde la casa entra, su antepecho se abre por dentro; y un tramo cortísimo no es muro. */
const closes = (a: Wall, b: Wall): boolean =>
  Math.hypot(a.bx - b.ax, a.bz - b.az) < 0.05 && a.nx * b.tx + a.nz * b.tz < 0.05;

const scale = (c: Rgb, k: number): Rgb => c.map((v) => Math.min(255, Math.round(v * k))) as Rgb;

function benches(plan: Plan, mesh: ReliefMesh, cfg: ReliefConfig): Bench[] {
  const n = plan.walls.length;
  return plan.walls.map((w, k) => new Bench(plan, w, plan.walls[(k + n - 1) % n], plan.walls[(k + 1) % n], mesh, cfg.depth));
}

const DOWN: Vec3 = [0, -1, 0];
const UP: Vec3 = [0, 1, 0];

/** Hasta dónde llega lo que va a `d` de un muro sin asomar sobre un techo inclinado, que baja hacia el alero. */
function roofline(b: Bench, d: number): (u: number) => number {
  const { plan, wall: w } = b;
  return (u) => {
    const along = u + b.shift(u, d);
    return roofHeight(plan.roof, w.ax + w.tx * along + w.nx * d, w.az + w.tz * along + w.nz * d) - plan.y0 - 0.02;
  };
}

/** Alto del paño a `d` del muro: el de la casa, o menos si ahí el techo ya va más abajo. */
function brim(b: Bench, d: number): number {
  const top = roofline(b, d);
  return Math.min(b.plan.height, top(0), top(b.wall.length));
}

/** Lo que un muro sube desde `foot` hasta un techo inclinado (el hastial). */
function crown(b: Bench, d: number, foot = b.plan.height): void {
  const { plan, wall: w } = b;
  const { roof } = plan;
  if (roof.kind !== 'pitched' && roof.kind !== 'shed') return;
  const top = roofline(b, d);
  const ends = [top(0), top(w.length)];
  const peak = roof.kind === 'pitched' && !roof.frame.hip && Math.abs(w.tx * roof.frame.ax + w.tz * roof.frame.az) < 0.5 ? top(w.length / 2) : -1;
  if (Math.max(...ends, peak) < foot + 0.03) return;
  const v = (u: number, y: number): Vertex => b.at(u, Math.max(foot, y), d, 1, undefined, b.shift(u, d));
  const corners = [v(0, foot), v(w.length, foot), v(w.length, ends[1])];
  if (peak > 0) corners.push(v(w.length / 2, peak));
  corners.push(v(0, ends[0]));
  // El primer triángulo no puede ser una línea: es el que dice hacia dónde mira la cara.
  if (ends[1] < foot + 0.01) corners.splice(2, 1);
  b.quad(corners, b.out);
}

/** De lejos: los muros lisos, con todo pintado, y el techo. */
export function buildShell(m: ReliefMesh, plan: Plan, setup: ReliefSetup): void {
  const { arcade, height } = plan;
  for (const b of benches(plan, m, setup.cfg)) {
    const w = b.wall;
    m.address = w.address;
    m.color = plan.color;
    m.part = PART.wall;
    let from = 0;
    if (w.photo) {
      // La foto no llega al portal: esa parte se queda.
      if (arcade) b.sheet({ u0: 0, u1: w.length, v0: 0, v1: (from = arcade.height) }, 0);
      m.part = PART.photo;
    }
    b.sheet({ u0: 0, u1: w.length, v0: from, v1: height }, 0);
    m.part = PART.wall;
    crown(b, 0);
  }
  buildPieces(m, plan, setup.cfg, 0.05);
  buildRoof(m, plan, setup, 0);
  buildHalfStorey(m, plan, setup.cfg, true);
}

/** Lo pegado a una fachada medida: cajas y paños pintados que rodean los vanos, desde la cara del muro (`skin`). */
function buildPieces(m: ReliefMesh, plan: Plan, cfg: ReliefConfig, skin: number): void {
  if (!plan.faces.size) return;
  for (const b of benches(plan, m, cfg)) {
    const face = plan.faces.get(b.wall);
    if (face) hang(m, b, face, plan, cfg, skin);
  }
}

function hang(m: ReliefMesh, b: Bench, { pieces = [] }: Face, plan: Plan, cfg: ReliefConfig, skin: number): void {
  m.address = b.wall.address;
  m.part = PART.solid;
  const holes = [...b.openings()].map((o) => o.rect);
  for (const { kind = 'box', u, v, d = [0, 0.05], color } of pieces) {
    if (kind !== 'box' && kind !== 'paint') continue;
    b.back = lowered(plan, v[1]);
    m.color = palette([color])[0];
    const q: Rect = { u0: u[0], u1: Math.min(u[1], b.wall.length), v0: cfg.sink + v[0], v1: cfg.sink + v[1] };
    if (kind === 'box') {
      b.box(q, d[0] ? skin + d[0] : 0, skin + d[1], ALL | FACES.back);
      continue;
    }
    const near = holes.filter((h) => h.u1 > q.u0 && h.u0 < q.u1 && h.v1 > q.v0 && h.v0 < q.v1);
    const cuts = [...new Set([q.u0, q.u1, ...near.flatMap((h) => [h.u0, h.u1])])].filter((c) => c >= q.u0 && c <= q.u1).sort((a, c) => a - c);
    for (let k = 1; k < cuts.length; k++) {
      const [u0, u1] = [cuts[k - 1], cuts[k]];
      let from = q.v0;
      for (const h of near.filter((o) => o.u0 < u1 - 1e-3 && o.u1 > u0 + 1e-3).sort((a, c) => a.v0 - c.v0)) {
        b.sheet({ u0, u1, v0: from, v1: h.v0 }, skin + 0.012);
        from = Math.max(from, h.v1);
      }
      b.sheet({ u0, u1, v0: from, v1: q.v1 }, skin + 0.012);
    }
  }
  b.back = 0;
}

/** Lo calado de una fachada medida: rejas, remiendos y chorreados. Su dibujo solo existe de cerca. */
function pierced(m: ReliefMesh, b: Bench, plan: Plan, r: number, cfg: ReliefConfig): void {
  for (const { kind, u, v, d = [0, 0.05], color, iron } of plan.faces.get(b.wall)?.pieces ?? []) {
    if (kind !== 'iron' && kind !== 'patch' && kind !== 'drip') continue;
    b.back = lowered(plan, v[1]);
    const tone = palette([color])[0];
    const q: Rect = { u0: u[0], u1: Math.min(u[1], b.wall.length), v0: cfg.sink + v[0], v1: cfg.sink + v[1] };
    if (kind === 'iron') ironwork(m, b, q, r + d[1], iron ?? plan.iron, tone, cfg);
    else {
      const at = (end: boolean, top: boolean): Vertex => ({ ...b.at(end ? q.u1 : q.u0, top ? q.v1 : q.v0, r + d[1]), u: end ? 1 : 0, w: top ? 1 : 0 });
      m.color = tone;
      m.part = PART[kind];
      b.quad([at(false, false), at(true, false), at(true, true), at(false, true)], b.out);
      m.part = PART.solid;
    }
  }
  b.back = 0;
}

/** Cuánto se retira algo que llega hasta `top` m sobre la vereda: lo de la planta baja, lo que vuela el piso de arriba. */
const lowered = (plan: Plan, top: number): number => (top < plan.storey - 0.01 ? plan.jut : 0);

/**
 * Lo que cambia la silueta o da sombra propia: portal, balcones, losas y cornisas anchas, antepecho y
 * planta baja retirada. Nace de los muros lisos y crece al acercarse.
 */
export function buildVolume(m: ReliefMesh, plan: Plan, setup: ReliefSetup): void {
  const { cfg } = setup;
  const { arcade, height, trim } = plan;
  const slab = height - plan.parapet;

  benches(plan, m, cfg).forEach((b, k) => {
    const w = b.wall;
    m.address = w.address;
    m.color = plan.color;
    m.part = w.photo ? PART.photo : PART.wall;
    const street = w.side === 'street';
    const holes = [...b.openings()].filter((o) => o.cell.kind === OPENING.loggia).map((o) => o.rect);
    let from = arcade ? arcade.height : 0;
    if (plan.jut && street) {
      from = plan.base + plan.storey;
      b.back = plan.jut;
      b.sheet({ u0: 0, u1: w.length, v0: 0, v1: from }, 0);
      b.back = 0;
      m.part = PART.solid;
      const [c, d] = [-plan.jut, 0];
      b.quad([b.at(0, from, c, 0.35), b.at(w.length, from, c, 0.35), b.at(w.length, from, d, 0.5), b.at(0, from, d, 0.5)], DOWN);
      m.part = w.photo ? PART.photo : PART.wall;
    }
    b.panel({ u0: 0, u1: w.length, v0: from, v1: height }, holes, 0);
    m.part = PART.wall;
    crown(b, 0);
    if (arcade && !street) {
      // La planta baja de una medianera termina donde empieza el portal: así se pasa al del vecino.
      const s = arcade.inner[k];
      const u0 = (s.ax - w.ax) * w.tx + (s.az - w.az) * w.tz;
      const u1 = (s.bx - w.ax) * w.tx + (s.bz - w.az) * w.tz;
      b.sheet({ u0, u1, v0: 0, v1: arcade.height }, 0, 0.8);
    }

    if (plan.parapet) {
      // Antepecho del techo: la losa queda más abajo que el borde.
      m.part = PART.solid;
      m.color = scale(plan.color, 0.86);
      const inner = -cfg.coping.wall;
      const low = (u: number): Vertex => b.at(u, height, inner, 1, undefined, 0, plan.parapet);
      b.quad([low(0), low(w.length), b.at(w.length, height, inner), b.at(0, height, inner)], [-w.nx, 0, -w.nz]);
      b.quad([b.at(0, height, inner), b.at(w.length, height, inner), b.at(w.length, height, 0), b.at(0, height, 0)], UP);
    }

    if (!street || w.photo) return;
    m.part = PART.solid;
    m.color = trim;
    if (plan.cornice) b.box({ u0: 0, u1: w.length, v0: slab - 0.06, v1: slab + 0.16 }, 0, plan.cornice, ALL, 1, true);
    if (plan.awning) {
      const a = cfg.ground.awning;
      const v = plan.base - a.below;
      const [i, o] = [cfg.depth, cfg.depth + plan.awning];
      m.color = plan.plinth;
      m.awning();
      for (const s of [1, -1]) b.quad([b.at(0.2, v, i), b.at(w.length - 0.2, v, i), b.at(w.length - 0.2, v - a.drop, o), b.at(0.2, v - a.drop, o)], [w.nx * 0.2 * s, s, w.nz * 0.2 * s]);
    }
    for (const o of b.openings()) balcony(m, b, o, plan, cfg, trim);
  });

  buildPieces(m, plan, cfg, cfg.depth);
  buildRoof(m, plan, setup, plan.parapet);
  roofPosts(m, plan, cfg);
  buildHalfStorey(m, plan, cfg, false);
  if (arcade) buildArcade(m, plan, cfg);
}

/** El remate: losa (con antepecho o con alero) y lo que lleva encima, o techo inclinado de zinc o teja. */
function buildRoof(m: ReliefMesh, plan: Plan, setup: ReliefSetup, drop: number): void {
  const { cfg } = setup;
  const { roof, y0, height, ring } = plan;
  m.address = plan.walls[0].address;
  m.color = plan.color;
  if (roof.kind === 'parapet' || roof.kind === 'eave') {
    let top = height;
    let edge: number[] | null = null;
    if (roof.kind === 'eave') {
      edge = outset(ring, reachOf(plan, roof.reach));
      if (edge) top += cfg.eave.slab;
    }
    const flat = (y: number, sky: number) => (x: number, z: number): Vertex => ({ p: [x, y0 + y, z], move: [0, -drop, 0], u: 0, v: y, w: 0, sky });
    m.part = PART.roof;
    m.cover(edge ?? ring, flat(top, 1), true);
    if (edge) {
      m.part = PART.solid;
      m.color = plan.trim;
      rim(m, edge, () => y0 + height, () => y0 + top);
      m.color = scale(plan.color, 0.95);
      m.cover(edge, flat(height, 0.6), false);
    }
    const slab = height - plan.parapet + (edge ? cfg.eave.slab : 0);
    if (plan.half) return;
    if (plan.terrace) terraceRoof(m, plan, cfg);
    else if (!stairHouse(m, plan, cfg, slab)) waterTank(m, plan, setup, slab);
    return;
  }
  const tiled = roof.kind === 'pitched' && roof.tiled;
  const thick = tiled ? cfg.sheet.tile : cfg.sheet.zinc;
  m.color = roof.color;
  m.part = tiled ? PART.tile : PART.zinc;
  if (roof.kind === 'shed') {
    sheetRoof(m, outset(ring, reachOf(plan, roof.frame.overhang)) ?? ring, roof.frame, (x, z) => roofHeight(roof, x, z), thick, roof.color);
    return;
  }
  pitchedRoof(m, roof.frame, thick, roof.color);
}

/** Un solo plano de zinc sobre `edge`, con su canto y su cara de abajo. */
function sheetRoof(m: ReliefMesh, edge: number[], f: Pick<ShedFrame, 'x' | 'z' | 'ux' | 'uz'>, y: (x: number, z: number) => number, thick: number, color: Rgb): void {
  const at = (lift: number, sky: number) => (x: number, z: number): Vertex => ({
    p: [x, y(x, z) + lift, z], move: NONE, u: -(x - f.x) * f.uz + (z - f.z) * f.ux, v: (x - f.x) * f.ux + (z - f.z) * f.uz, w: 0, sky,
  });
  m.part = PART.zinc;
  m.color = color;
  m.cover(edge, at(0, 1), true);
  m.part = PART.solid;
  m.color = scale(color, 0.5);
  m.cover(edge, at(-thick, 0.5), false);
  m.color = scale(color, 0.85);
  rim(m, edge, (x, z) => y(x, z) - thick, y);
}

/** El techo de la azotea: cae hacia la calle desde el fondo. */
function terraceSlope(plan: Plan, cfg: ReliefConfig): { edge: number[]; frame: Pick<ShedFrame, 'x' | 'z' | 'ux' | 'uz'>; y: (x: number, z: number) => number } {
  const t = cfg.terrace;
  const { ring } = plan;
  const front = plan.walls.reduce((a, b) => (b.side === 'street' && (a.side !== 'street' || b.length > a.length) ? b : a));
  const [ux, uz] = [-front.nx, -front.nz];
  const low = plan.y0 + plan.height + plan.terrace;
  const y = (x: number, z: number): number => low + ((x - front.ax) * ux + (z - front.az) * uz) * t.slope;
  return { edge: outset(ring, reachOf(plan, t.overhang)) ?? ring, frame: { x: front.ax, z: front.az, ux, uz }, y };
}

function terraceRoof(m: ReliefMesh, plan: Plan, cfg: ReliefConfig): void {
  const colors = palette(cfg.sheet.zincColors);
  const { edge, frame, y } = terraceSlope(plan, cfg);
  sheetRoof(m, edge, frame, y, cfg.sheet.zinc, colors[Math.floor(rand(plan.seed, 71) * colors.length)]);
}

/** Postes del techo de la azotea, o las columnas que esperan otro piso con sus varillas. */
function roofPosts(m: ReliefMesh, plan: Plan, cfg: ReliefConfig): void {
  if (!plan.terrace && !plan.unfinished) return;
  const t = cfg.terrace;
  const slope = plan.terrace ? terraceSlope(plan, cfg) : null;
  m.address = plan.walls[0].address;
  m.part = PART.solid;
  const post = (w: Wall, u: number, half: number, v0: number, top: (x: number, z: number) => number, inset: number): void => {
    const [x, z] = [w.ax + w.tx * u - w.nx * inset, w.az + w.tz * u - w.nz * inset];
    const q = (i: number, j: number, high: boolean): Vertex => {
      const [px, pz] = [x + w.tx * half * i + w.nx * half * j, z + w.tz * half * i + w.nz * half * j];
      return { p: [px, high ? top(px, pz) : plan.y0 + v0, pz], move: NONE, u: 0, v: high ? 1 : 0, w: 0, sky: 0.9 };
    };
    for (const [i, j] of [[1, 0], [0, 1], [-1, 0], [0, -1]] as const) {
      const [a, b] = i ? [[i, -1], [i, 1]] : [[-1, j], [1, j]];
      m.face([q(a[0], a[1], false), q(b[0], b[1], false), q(b[0], b[1], true), q(a[0], a[1], true)], [w.tx * i + w.nx * j, 0, w.tz * i + w.nz * j]);
    }
  };
  for (const w of plan.walls) {
    if (w.length < 1.5) continue;
    const steps = Math.max(1, Math.round(w.length / t.spacing));
    for (let k = 0; k < steps; k++) {
      const u = Math.max(t.inset, (w.length * k) / steps);
      if (slope) {
        m.color = palette(t.colors)[plan.seed % t.colors.length];
        post(w, u, t.post, plan.height, (x, z) => slope.y(x, z) - cfg.sheet.zinc, t.inset);
        continue;
      }
      const top = plan.height + lerp(t.stub[0], t.stub[1], rand(plan.seed, 72 + k));
      m.color = [150, 146, 138];
      post(w, u, t.column, plan.height - plan.parapet, () => plan.y0 + top, t.column);
      m.color = [70, 44, 32];
      for (const s of [-1, 1]) post(w, u + s * t.column * 0.6, 0.012, top, () => plan.y0 + top + t.bars, t.column);
    }
  }
}

/** Cuánto sale el techo de un muro: nada sobre el vecino. */
const overhang = (w: Wall | undefined, reach: number): number => (w && w.side !== 'party' ? (w.side === 'street' ? reach : reach * 0.4) : 0);

/**
 * Qué muros llevan un paño (a `d` del muro liso) que solo se puede ver por delante: los de una casa que apoya en el
 * suelo y donde el antepecho o el alero tapan por arriba el hueco entre los dos. Su reverso no hace falta pintarlo.
 */
function lids(plan: Plan, d: number): (w: Wall) => boolean {
  const { roof } = plan;
  if (plan.arcade || plan.lift) return () => false;
  // La cornisa de la calle va al pie del antepecho: su borde queda abierto.
  if (roof.kind === 'parapet') return (w) => plan.parapet > 0 && !(plan.cornice && w.side === 'street');
  if (roof.kind === 'pitched') return () => roof.frame.overhang >= d;
  const reach = roof.kind === 'eave' ? roof.reach : roof.frame.overhang;
  const whole = outset(plan.ring, reachOf(plan, reach)) !== null;
  return (w) => whole && overhang(w, reach) >= d;
}

/** Cuánto sale el techo, lado por lado de la huella. */
const reachOf = (plan: Plan, reach: number): number[] => {
  // Un muro cortísimo no está en `walls`, pero sí en la huella.
  const { ring, walls } = plan;
  const n = ring.length / 2;
  return Array.from({ length: n }, (_, k) => {
    const w = walls.find((q) => q.ax === ring[k * 2] && q.az === ring[k * 2 + 1]);
    return overhang(w, reach);
  });
};

/** El canto de un techo todo alrededor. */
function rim(m: ReliefMesh, ring: number[], low: (x: number, z: number) => number, high: (x: number, z: number) => number): void {
  const n = ring.length / 2;
  for (let k = 0; k < n; k++) {
    const [ax, az] = [ring[k * 2], ring[k * 2 + 1]];
    const [bx, bz] = [ring[((k + 1) % n) * 2], ring[((k + 1) % n) * 2 + 1]];
    const q = (x: number, z: number, y: number, u: number): Vertex => ({ p: [x, y, z], move: NONE, u, v: y, w: 0, sky: 1 });
    const run = Math.hypot(bx - ax, bz - az);
    if (run < 1e-2) continue;
    m.face([q(ax, az, low(ax, az), 0), q(bx, bz, low(bx, bz), run), q(bx, bz, high(bx, bz), run), q(ax, az, high(ax, az), 0)], [-(bz - az), 0, bx - ax]);
  }
}

/** Techo a dos o cuatro aguas, con canto y cara inferior. */
function pitchedRoof(m: ReliefMesh, f: PitchedFrame, thick: number, color: Rgb): void {
  const { halfWidth: W, halfLength: L, hip } = f;
  const part = m.part;
  const half = hip ? Math.max(0, L - W) : L;
  const y = (u: number, v: number): number => f.edge + f.slope * (hip ? Math.min(W - Math.abs(u), L - Math.abs(v)) : W - Math.abs(u));
  // La dirección cuesta arriba de cada agua, para las hiladas de tejas o la onda del zinc.
  const planes: { corners: Point2[]; up: Point2 }[] = [
    { corners: [[0, -half], [0, half], [W, L], [W, -L]], up: [-1, 0] },
    { corners: [[0, half], [0, -half], [-W, -L], [-W, L]], up: [1, 0] },
  ];
  if (hip) planes.push({ corners: [[0, half], [-W, L], [W, L]], up: [0, -1] }, { corners: [[0, -half], [W, -L], [-W, -L]], up: [0, 1] });
  for (const { corners, up } of planes) {
    const at = (lift: number, sky: number) => ([u, v]: Point2): Vertex => {
      const [x, z] = frameAt(f, u, v);
      return { p: [x, y(u, v) + lift, z], move: NONE, u: up[0] ? v : u, v: up[0] ? W - Math.abs(u) : L - Math.abs(v), w: 0, sky };
    };
    m.part = part;
    m.color = color;
    m.face(corners.map(at(0, 1)), UP);
    m.part = PART.solid;
    m.color = scale(color, 0.5);
    m.face(corners.map(at(-thick, 0.5)), DOWN);
  }
  m.color = scale(color, 0.85);
  const outline: Point2[] = hip ? [[-W, -L], [W, -L], [W, L], [-W, L]] : [[-W, -L], [0, -L], [W, -L], [W, L], [0, L], [-W, L]];
  outline.forEach((p, k) => {
    const q = outline[(k + 1) % outline.length];
    const at = ([u, v]: Point2, lift: number): Vertex => {
      const [x, z] = frameAt(f, u, v);
      return { p: [x, y(u, v) + lift, z], move: NONE, u, v: lift, w: 0, sky: 1 };
    };
    const [mx, mz] = frameAt(f, (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
    m.face([at(p, -thick), at(q, -thick), at(q, 0), at(p, 0)], [mx - f.cx, 0, mz - f.cz]);
  });
}

/** Un balcón que sale (losa y pretil) o que se hunde en el edificio (el cuarto abierto detrás del hueco). */
function balcony(m: ReliefMesh, b: Bench, o: { cell: Cell; rect: Rect; u: number; v: number }, plan: Plan, cfg: ReliefConfig, trim: Rgb): void {
  const { cell, rect, u, v } = o;
  if (!cell.balcony) return;
  const c = cfg.balcony;
  const wall = plan.color;
  if (cell.balcony > 0) {
    const half = cell.span / 2;
    const mid = u + b.wall.bay / 2;
    const slab: Rect = { u0: mid - half, u1: mid + half, v0: v - c.slab, v1: v };
    const d = cell.balcony;
    m.part = PART.solid;
    m.color = trim;
    b.box(slab, 0, d);
    if (!cell.rail) {
      m.color = wall;
      const top = v + c.parapet;
      const t = c.wall;
      const shade = 0.75;
      b.box({ ...slab, v0: v, v1: top }, d - t, d, FACES.front | FACES.top | FACES.left | FACES.right);
      b.quad([b.at(slab.u0, v, d - t, 0.5), b.at(slab.u1, v, d - t, 0.5), b.at(slab.u1, top, d - t, shade), b.at(slab.u0, top, d - t, shade)], [-b.wall.nx, 0, -b.wall.nz]);
      for (const [s, u0] of [[-1, slab.u0], [1, slab.u1 - t]] as const) {
        b.box({ u0, u1: u0 + t, v0: v, v1: top }, 0, d - t, FACES.top | FACES.left | FACES.right, s < 0 ? 0.9 : 0.9);
      }
    }
    return;
  }
  if (cell.kind !== OPENING.loggia) return;
  // El cuarto del balcón: piso, cielo, costados y el muro del fondo con su puerta.
  const deep = cell.balcony;
  const room: Rect = { u0: rect.u0, u1: rect.u1, v0: v + 0.02, v1: rect.v1 };
  m.part = PART.loggia;
  m.color = wall;
  const back = (uu: number, vv: number, s: number) => b.at(uu, vv, deep, s);
  b.quad([back(room.u0, room.v0, 0.3), back(room.u1, room.v0, 0.3), back(room.u1, room.v1, 0.22), back(room.u0, room.v1, 0.22)], b.out);
  m.part = PART.solid;
  m.color = scale(wall, 0.95);
  b.reveal({ ...room, v0: rect.v0 }, deep, 0, 0.24, 0.6, FACES.top | FACES.left | FACES.right);
  if (rect.v0 > room.v0 + 0.05) {
    // Pretil: su cara de adentro, su canto y lo que queda de los costados.
    const t = c.wall;
    b.reveal({ ...room, v1: rect.v0 }, deep, -t, 0.2, 0.35, FACES.left | FACES.right);
    b.quad([b.at(rect.u0, room.v0, -t, 0.25), b.at(rect.u1, room.v0, -t, 0.25), b.at(rect.u1, rect.v0, -t, 0.5), b.at(rect.u0, rect.v0, -t, 0.5)], [-b.wall.nx, 0, -b.wall.nz]);
    b.quad([b.at(rect.u0, rect.v0, -t, 0.8), b.at(rect.u1, rect.v0, -t, 0.8), b.at(rect.u1, rect.v0, 0, 0.9), b.at(rect.u0, rect.v0, 0, 0.9)], [0, 1, 0]);
  }
  m.color = [92, 88, 80];
  b.quad([b.at(room.u0, room.v0, deep, 0.25), b.at(room.u1, room.v0, deep, 0.25), b.at(room.u1, room.v0, 0, 0.55), b.at(room.u0, room.v0, 0, 0.55)], [0, 1, 0]);
}

export interface Column {
  x: number;
  z: number;
  half: number;
  wall: Wall;
}

/** Columna de `half` de medio ancho, con el pie pintado de otro color. */
function column(m: ReliefMesh, c: Column, round: boolean, y0: number, top: number, plinth: number, color: Rgb, base: Rgb): void {
  const { x, z, half } = c;
  const { ax: x0, az: z0, tx, tz, nx, nz } = c.wall;
  const rim: Point2[] = [];
  const sides = round ? 10 : 4;
  for (let s = 0; s < sides; s++) {
    const a = ((s + 0.5) / sides) * Math.PI * 2;
    const reach = round ? half : half * Math.SQRT2;
    const [i, j] = [Math.cos(a) * reach, Math.sin(a) * reach];
    rim.push([x + tx * i - tz * j, z + tz * i + tx * j]);
  }
  rim.forEach(([ax, az], s) => {
    const [bx, bz] = rim[(s + 1) % sides];
    const out: Vec3 = [(ax + bx) / 2 - x, 0, (az + bz) / 2 - z];
    // La cara que mira a la calle ve más cielo que la de adentro.
    for (const [v0, v1, paint] of [[0, plinth, base], [plinth, top, color]] as const) {
      m.color = paint;
      const q = (px: number, pz: number, v: number): Vertex => {
        const deep = (x0 - px) * nx + (z0 - pz) * nz;
        return { p: [px + nx * deep, y0 + v, pz + nz * deep], move: [-nx * deep, 0, -nz * deep], u: (px - x0) * tx + (pz - z0) * tz, v, w: deep, sky: lerp(0.75, 0.4, v / top) };
      };
      m.face([q(ax, az, v0), q(bx, bz, v0), q(bx, bz, v1), q(ax, az, v1)], out);
    }
  });
}

/** Portal: piso, cielo raso con lámparas, locales al fondo y columnas a la calle. */
function buildArcade(m: ReliefMesh, plan: Plan, cfg: ReliefConfig): void {
  const a = plan.arcade!;
  const { y0, walls } = plan;
  const base = plan.plinth;
  const lift = cfg.sink + cfg.arcade.floorLift;
  walls.forEach((w, k) => {
    if (w.side !== 'street') return;
    m.address = w.address;
    const s = a.inner[k];
    const across = (u: number, t: number): Point2 => {
      // De la línea de la calle (t = 0) al muro del fondo (t = 1); en las esquinas el fondo es más corto.
      const f = u / w.length;
      return [lerp(w.ax + w.tx * u, lerp(s.ax, s.bx, f), t), lerp(w.az + w.tz * u, lerp(s.az, s.bz, f), t)];
    };
    const vertex = (u: number, t: number, v: number, sky: number): Vertex => {
      const [x0, z0] = across(u, 0);
      const [x, z] = across(u, t);
      return { p: [x0, y0 + v, z0], move: [x - x0, 0, z - z0], u: (x - w.ax) * w.tx + (z - w.az) * w.tz, v, w: a.depth * t, sky };
    };
    const steps = Math.max(1, Math.round(w.length / a.bay));
    for (let i = 0; i < steps; i++) {
      const [u0, u1] = [(w.length * i) / steps, (w.length * (i + 1)) / steps];
      m.color = plan.color;
      m.part = PART.floor;
      m.face([vertex(u0, 0, lift, 0.8), vertex(u1, 0, lift, 0.8), vertex(u1, 1, lift, 0.35), vertex(u0, 1, lift, 0.35)], [0, 1, 0]);
      m.part = PART.ceiling;
      m.face([vertex(u0, 0, a.height, 0.42), vertex(u1, 0, a.height, 0.42), vertex(u1, 1, a.height, 0.22), vertex(u0, 1, a.height, 0.22)], [0, -1, 0]);
    }
    // Los locales siguen el perímetro del edificio: cada negocio queda frente a su punto.
    m.part = PART.shop;
    const shop = (x: number, z: number, v: number, sky: number): Vertex => {
      const u = (x - w.ax) * w.tx + (z - w.az) * w.tz;
      const deep = (w.ax - x) * w.nx + (w.az - z) * w.nz;
      return { p: [x + w.nx * deep, y0 + v, z + w.nz * deep], move: [-w.nx * deep, 0, -w.nz * deep], u: w.perimeter + u, v, w: u, sky };
    };
    m.face([shop(s.ax, s.az, 0, 0.45), shop(s.bx, s.bz, 0, 0.45), shop(s.bx, s.bz, a.height, 0.24), shop(s.ax, s.az, a.height, 0.24)], [w.nx, 0, w.nz]);
  });

  m.part = PART.column;
  for (const c of columns(plan, cfg)) {
    m.address = c.wall.address;
    column(m, c, a.round, y0, a.height, lift + a.plinth, plan.color, base);
  }
}

/** Columnas del portal: en cada vano y una sola en cada esquina. También son lo que ataja el paso. */
export function columns(plan: Plan, cfg: ReliefConfig): Column[] {
  const a = plan.arcade;
  if (!a) return [];
  const half = a.column / 2;
  const inset = cfg.arcade.setback + half;
  const out: Column[] = [];
  const add = (x: number, z: number, wall: Wall): void => {
    if (!insideRing(plan.ring, x, z) || out.some((c) => Math.hypot(c.x - x, c.z - z) < a.column * 1.6)) return;
    out.push({ x, z, half, wall });
  };
  const n = plan.walls.length;
  // Primero las esquinas entre dos muros con portal, corridas hacia adentro de los dos.
  plan.walls.forEach((w, k) => {
    const next = plan.walls[(k + 1) % n];
    if (w.side !== 'street' || next.side !== 'street') return;
    const kk = 1 + w.nx * next.nx + w.nz * next.nz;
    if (kk < 0.35 || kk > 1.97) return;
    add(w.bx - ((w.nx + next.nx) / kk) * inset, w.bz - ((w.nz + next.nz) / kk) * inset, w);
  });
  for (const w of plan.walls) {
    if (w.side !== 'street' || w.length < 1.5) continue;
    const steps = Math.max(1, Math.round(w.length / a.bay));
    for (let i = 0; i <= steps; i++) {
      const u = Math.min(w.length - inset, Math.max(inset, (w.length * i) / steps));
      add(w.ax + w.tx * u - w.nx * inset, w.az + w.tz * u - w.nz * inset, w);
    }
  }
  return out;
}

/** Casa de la escalera sobre la losa, con su tapa, su puerta y a veces el tanque encima. */
function stairHouse(m: ReliefMesh, plan: Plan, cfg: ReliefConfig, slab: number): boolean {
  const c = cfg.stairHouse;
  const { ring, seed } = plan;
  if (Math.abs(signedArea(ring)) < c.minArea || rand(seed, 61) >= (plan.house ? c.house : c.probability)) return false;
  const long = plan.walls.reduce((a, b) => (b.length > a.length ? b : a));
  const [hw, hd, tall] = [c.size[1] / 2, c.size[0] / 2, c.size[2]];
  // Lejos de la calle: pegada al fondo del edificio si cabe.
  const spots: Point2[] = [];
  for (const s of [0.3, 0.7, 0.5, 0.2, 0.8]) for (const d of [0.7, 0.5, 0.3]) spots.push([s, d]);
  const first = Math.floor(rand(seed, 62) * 3);
  let reach = 0;
  for (let k = 0; k < ring.length; k += 2) reach = Math.max(reach, -((ring[k] - long.ax) * long.nx + (ring[k + 1] - long.az) * long.nz));
  for (let i = 0; i < spots.length; i++) {
    const [s, d] = spots[(i + first) % spots.length];
    const cx = long.ax + long.tx * long.length * s - long.nx * reach * d;
    const cz = long.az + long.tz * long.length * s - long.nz * reach * d;
    const corners = ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([i1, j]): Point2 => [cx + long.tx * hw * i1 + long.nx * hd * j, cz + long.tz * hw * i1 + long.nz * hd * j]);
    if (corners.some(([x, z]) => !insideRing(ring, x, z) || edgeDistance(ring, x, z) < c.clearance)) continue;
    const box = (rim: Point2[], v0: number, v1: number, color: Rgb, lid: boolean): void => {
      m.color = color;
      rim.forEach(([ax, az], k) => {
        const [bx, bz] = rim[(k + 1) % rim.length];
        const q = (x: number, z: number, v: number): Vertex => ({ p: [x, plan.y0 + v, z], move: NONE, u: 0, v, w: 0, sky: 1 });
        m.face([q(ax, az, v0), q(bx, bz, v0), q(bx, bz, v1), q(ax, az, v1)], [(ax + bx) / 2 - cx, 0, (az + bz) / 2 - cz]);
      });
      if (lid) for (const [v, up] of [[v1, 1], [v0, -1]] as const) m.face(rim.map(([x, z]) => ({ p: [x, plan.y0 + v, z] as Vec3, move: NONE, u: 0, v, w: 0, sky: up > 0 ? 1 : 0.5 })), [0, up, 0]);
    };
    const grown = (k: number): Point2[] => corners.map(([x, z]) => [cx + (x - cx) * k, cz + (z - cz) * k]);
    m.part = PART.solid;
    box(corners, slab, slab + tall, scale(plan.color, 0.94), false);
    box(grown(1.12), slab + tall, slab + tall + 0.16, scale(plan.color, 0.8), true);
    // La puerta, apenas delante de su muro.
    m.color = [48, 40, 34];
    const door = (i1: number, v: number): Vertex => ({
      p: [cx + long.tx * i1 + long.nx * (hd + 0.02), plan.y0 + v, cz + long.tz * i1 + long.nz * (hd + 0.02)], move: NONE, u: 0, v, w: 0, sky: 0.8,
    });
    m.face([door(-0.45, slab + 0.1), door(0.45, slab + 0.1), door(0.45, slab + 2.05), door(-0.45, slab + 2.05)], [long.nx, 0, long.nz]);
    if (rand(seed, 63) < c.tank) {
      const rim: Point2[] = [];
      for (let k = 0; k < 10; k++) rim.push([cx + Math.cos((k / 10) * Math.PI * 2) * 0.65, cz + Math.sin((k / 10) * Math.PI * 2) * 0.65]);
      box(rim, slab + tall + 0.16, slab + tall + 1.5, [18, 22, 26], true);
    }
    return true;
  }
  return false;
}

/** Tanque de agua sobre una losa: cerca de una esquina, donde quepa entero. */
function waterTank(m: ReliefMesh, plan: Plan, { tanks: t }: ReliefSetup, slab: number): void {
  const { ring, seed, y0 } = plan;
  if (plan.height > t.maxBuildingHeight || Math.abs(signedArea(ring)) < t.minArea || rand(seed, 7) >= t.probability) return;
  const radius = lerp(t.radius[0], t.radius[1], rand(seed, 8));
  const height = lerp(t.height[0], t.height[1], rand(seed, 9));
  const n = ring.length / 2;
  const clear = radius + t.margin;
  const first = Math.floor(rand(seed, 10) * n);
  for (let k = 0; k < n; k++) {
    const i = (first + k) % n;
    const to = (j: number): Point2 => [ring[j * 2] - ring[i * 2], ring[j * 2 + 1] - ring[i * 2 + 1]];
    const [ax, az] = to((i + n - 1) % n);
    const [bx, bz] = to((i + 1) % n);
    const la = Math.hypot(ax, az);
    const lb = Math.hypot(bx, bz);
    // Sobre la bisectriz de la esquina, a `clear` de los dos muros que la forman.
    const sin = Math.abs(ax * bz - az * bx) / (la * lb);
    if (!(sin > 0)) continue;
    const x = ring[i * 2] + ((ax / la + bx / lb) * clear) / sin;
    const z = ring[i * 2 + 1] + ((az / la + bz / lb) * clear) / sin;
    if (!insideRing(ring, x, z) || edgeDistance(ring, x, z) < clear) continue;
    const colors = palette(t.colors);
    m.part = PART.solid;
    m.color = colors[seed % colors.length];
    const rim = Array.from({ length: 8 }, (_, s): Point2 => [x + Math.cos((s / 8) * Math.PI * 2) * radius, z + Math.sin((s / 8) * Math.PI * 2) * radius]);
    const q = ([px, pz]: Point2, v: number): Vertex => ({ p: [px, y0 + slab + v, pz], move: NONE, u: 0, v: slab + v, w: 0, sky: 1 });
    rim.forEach((a, s) => {
      const b = rim[(s + 1) % 8];
      m.face([q(a, 0), q(b, 0), q(b, height), q(a, height)], [(a[0] + b[0]) / 2 - x, 0, (a[1] + b[1]) / 2 - z]);
    });
    m.face(rim.map((a) => q(a, height)), UP);
    return;
  }
}

/**
 * Lo que solo se nota de cerca: el espesor del muro alrededor de las ventanas, alféizares, marcos,
 * bandas, aires y barandas. Nace pegado al muro y crece al acercarse (ver aRelief).
 */
export function buildDetail(m: ReliefMesh, plan: Plan, cfg: ReliefConfig): void {
  const r = cfg.depth;
  const { trim } = plan;
  const ripple = plan.roof.kind === 'shed' || (plan.roof.kind === 'pitched' && !plan.roof.tiled);
  if (ripple) buildRipple(m, plan, cfg);
  buildRaised(m, plan, cfg);
  buildRebar(m, plan, cfg);
  const lidded = lids(plan, r);
  for (const b of benches(plan, m, cfg)) {
    const w = b.wall;
    if (!paneled(w)) continue;
    m.address = w.address;
    const street = w.side === 'street';
    const openings = [...b.openings()];
    const from = plan.base <= cfg.sink || plan.lift ? 0 : plan.base;
    const area: Rect = { u0: 0, u1: w.length, v0: from, v1: brim(b, r) };
    m.part = PART.wall;
    m.color = plan.color;
    const facing = lidded(w) && b.turns() ? Math.atan2(w.nz, w.nx) / Math.PI : null;
    // Donde la planta baja se retira de la calle, su paño y los de al lado asoman por la esquina.
    m.facing = plan.jut ? null : facing;
    const holes = openings.map((o) => o.rect);
    if (plan.jut && street) {
      const v = plan.base + plan.storey;
      b.back = plan.jut;
      b.panel({ ...area, v1: v }, holes.filter((h) => h.v0 < v - 0.01), r);
      b.back = 0;
      m.facing = facing;
      b.panel({ ...area, v0: v }, holes.filter((h) => h.v0 >= v - 0.01), r);
      m.facing = null;
      m.part = PART.solid;
      b.box({ ...area, v0: v }, 0, r, FACES.bottom, 0.6);
      m.part = PART.wall;
    } else b.panel(area, holes, r);
    m.facing = null;
    crown(b, r, area.v1);
    m.part = PART.solid;
    // Canto del paño abajo, y a los lados donde no sigue en otro muro.
    if (from > 0) b.box({ ...area, v1: from }, 0, r, FACES.bottom, 0.8);
    b.box(area, 0, r, FACES.left | FACES.right);

    for (const { cell, rect, u, v } of openings) {
      b.back = plan.jut && street && v < plan.base + plan.storey - 0.01 ? plan.jut : 0;
      m.part = PART.solid;
      m.color = scale(plan.color, 0.92);
      const rise = archRise(plan, w, cell, cfg);
      if (rise) vault(m, b, rect, rise, r, plan, cfg);
      else b.reveal(rect, 0, r, 0.55, 0.85, cell.kind === OPENING.loggia && cell.rail ? ALL & ~FACES.bottom : ALL);
      m.color = plan.sill;
      if (cell.kind === OPENING.window) {
        const s = cfg.sill;
        b.box({ u0: rect.u0 - s.overhang, u1: rect.u1 + s.overhang, v0: rect.v0 - s.height, v1: rect.v0 }, r, r + s.depth);
        if (street && w.flags & FLAG.frame) {
          const f = cfg.frame;
          const side = FACES.front | FACES.left | FACES.right;
          const top = rect.v1 - rise;
          b.box({ u0: rect.u0 - f.width, u1: rect.u0, v0: rect.v0, v1: top }, r, r + f.depth, side);
          b.box({ u0: rect.u1, u1: rect.u1 + f.width, v0: rect.v0, v1: top }, r, r + f.depth, side);
          if (rise) hood(b, rect, rise, f.width, r, r + f.depth, cfg);
          else b.box({ u0: rect.u0 - f.width, u1: rect.u1 + f.width, v0: rect.v1, v1: rect.v1 + f.width }, r, r + f.depth);
        }
      }
      if (cell.drop > cfg.footing.step.from && !(plan.lift?.wall && cell.drop > cfg.footing.maxDrop)) steps(b, rect, cell.drop, r, cfg, m);
      if (cell.guard && cell.kind === OPENING.window) grille(m, b, rect, r, plan, cfg);
      if (cell.guard && cell.kind === OPENING.entrance) doorGate(m, b, rect, r, plan, cfg);
      // El porche: la reja va entre el muro bajo y el dintel, a medio muro.
      if (cell.guard && cell.kind === OPENING.loggia) ironwork(m, b, rect, r / 2, plan.iron, plan.metal, cfg);
      m.part = PART.solid;
      m.color = trim;
      if (street && plan.eyebrow && !rise && (cell.kind === OPENING.window || cell.kind === OPENING.door)) {
        const top = Math.min(rect.v1 + 0.16, v + plan.storey - 0.12);
        b.box({ u0: Math.max(0.02, rect.u0 - 0.2), u1: Math.min(w.length - 0.02, rect.u1 + 0.2), v0: top, v1: top + 0.09 }, r, r + plan.eyebrow);
      }
      if (cell.rail && cell.balcony) rail(m, b, cell, rect, u, v, plan, cfg);
      if (cell.ac !== AC_AT.none) {
        const at = acRect(cell, cfg);
        const [u0, v0] = [u + at.x, v + at.y];
        if (v0 > v + 0.05) {
          m.part = PART.ac;
          m.color = [165, 167, 160];
          airUnit(b, { u0, u1: u0 + cfg.ac.width, v0, v1: v0 + cfg.ac.height }, r, r + cfg.ac.depth);
        }
      }
      b.back = 0;
    }
    m.part = PART.solid;
    m.color = trim;
    if (street && plan.band) {
      const h = cfg.band;
      const reach = b.shut(0) || b.shut(1) ? Math.min(plan.band, cfg.rowBand) : plan.band;
      for (let s = plan.base > cfg.sink ? 0 : 1; s < plan.storeys; s++) {
        const v = plan.base + s * plan.storey;
        for (const span of clear(w.length, v, h, openings)) b.box({ ...span, v0: v - h, v1: v }, r, r + reach, ALL, 1, true);
      }
    }
    if (street && plan.fin) {
      for (let i = 0; i <= w.bays; i++) {
        const mid = Math.min(w.length - cfg.fin / 2, Math.max(cfg.fin / 2, w.margin + i * w.bay));
        b.box({ u0: mid - cfg.fin / 2, u1: mid + cfg.fin / 2, v0: from, v1: brim(b, r + plan.fin) }, r, r + plan.fin, FACES.front | FACES.left | FACES.right | FACES.bottom, 1, true);
      }
    }
    if (plan.parapet && (!plan.cornice || !street)) {
      const c = cfg.coping;
      b.box({ u0: 0, u1: w.length, v0: plan.height - c.height, v1: plan.height + 0.01 }, 0, r + c.depth);
    }
    if (plan.lantern?.wall === w) lantern(m, b, plan.lantern, cfg);
    pierced(m, b, plan, r, cfg);
    if (street) fittings(m, b, openings, from, cfg);
  }
}

/** Farol de hierro colgado de un brazo: placa, brazo, sombrerete y el vidrio, más angosto abajo. */
function lantern(m: ReliefMesh, b: Bench, { u, v, d }: NonNullable<Plan['lantern']>, cfg: ReliefConfig): void {
  const f = cfg.fittings.lantern;
  const r = cfg.depth;
  b.back = b.plan.jut;
  m.part = PART.solid;
  m.color = palette([f.color])[0];
  const bar = (half: number, v0: number, v1: number, d0: number, d1: number): void => b.box({ u0: u - half, u1: u + half, v0: v + v0, v1: v + v1 }, d0, d1);
  const mid = r + f.reach;
  bar(0.05, 0.06, 0.36, r, r + d + 0.03);
  bar(0.014, 0.26, 0.29, r + d, mid + 0.02);
  bar(0.01, 0.2, 0.26, mid - 0.01, mid + 0.01);
  bar(0.06, 0.17, 0.2, mid - 0.06, mid + 0.06);
  bar(0.125, 0.13, 0.17, mid - 0.125, mid + 0.125);
  bar(0.065, -0.17, -0.14, mid - 0.065, mid + 0.065);
  // El vidrio lleva el dato en negativo: el shader lo enciende siempre.
  m.part = PART.bulb;
  m.color = [214, 206, 180];
  const [top, low] = [0.1, 0.06];
  const glass = (i: number, j: number, high: boolean): Vertex => {
    const half = high ? top : low;
    return b.at(u + i * half, v + (high ? 0.13 : -0.14), mid + j * half, 1, -1);
  };
  const { nx, nz } = b.wall;
  for (const [p, q, out] of [[[-1, 1], [1, 1], b.out], [[1, -1], [-1, -1], [-nx, 0, -nz]], [[-1, -1], [-1, 1], b.along(-1)], [[1, 1], [1, -1], b.along(1)]] as [Point2, Point2, Vec3][]) {
    b.quad([glass(p[0], p[1], false), glass(q[0], q[1], false), glass(q[0], q[1], true), glass(p[0], p[1], true)], out);
  }
  m.part = PART.solid;
  b.back = 0;
}

/** Las gradas de una puerta en alto: de su umbral hasta el punto más bajo de la vereda, cada una más salida. */
function steps(b: Bench, rect: Rect, drop: number, r: number, cfg: ReliefConfig, m: ReliefMesh): void {
  const s = cfg.footing.step;
  const n = Math.ceil(drop / s.rise);
  m.part = PART.solid;
  m.color = palette([s.color])[0];
  const foot = rect.v0 - drop;
  for (let k = 0; k < n; k++) {
    const side = s.side + (k * s.depth) / 2;
    const [u0, u1] = [Math.max(0.01, rect.u0 - side), Math.min(b.wall.length - 0.01, rect.u1 + side)];
    b.box({ u0, u1, v0: foot - s.from, v1: rect.v0 - (k * drop) / n }, r, r + s.depth * (k + 1), ALL & ~FACES.bottom);
  }
}

/** Los siete palitos de un número: x, y de cada punta en un cuadro de 1 × 2. */
const STROKES = [[0, 2, 1, 2], [1, 1, 1, 2], [1, 0, 1, 1], [0, 0, 1, 0], [0, 0, 0, 1], [0, 1, 0, 2], [0, 1, 1, 1]] as const;
/** Qué palitos lleva cada cifra (un bit por palito, en ese orden). */
const DIGITS = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f];

/**
 * Lo que la gente le va colgando a su casa: bajante de agua, medidores de luz con su tubo y su cable, desagües,
 * bloque calado, número, remiendos, antena de televisión y ropa secándose en el balcón. Las partes son
 * supuestas (style.json de cada barrio → dressing); nada tapa un vano, un local ni otra pieza.
 */
function fittings(m: ReliefMesh, b: Bench, openings: { cell: Cell; rect: Rect; u: number; v: number }[], from: number, cfg: ReliefConfig): void {
  const { plan, wall: w } = b;
  const f = cfg.fittings;
  const has = plan.dressing;
  const r = cfg.depth;
  const luck = (salt: number): number => rand(plan.seed, salt);
  // Cada casa pone lo suyo en un solo muro de la calle: el de la puerta, si tiene.
  const own = plan.walls.filter((q) => q.side === 'street' && q.cells.length && !q.photo);
  const first = (own.find((q) => q.cells.some((c) => c.kind === OPENING.entrance)) ?? own[0]) === w;
  // Un local ocupa toda su crujía, con su letrero, y un aire tapa el muro como una ventana.
  const taken: Rect[] = openings.map(({ cell, rect, u, v }) =>
    cell.kind === OPENING.shop ? { u0: u, u1: u + w.bay, v0: 0, v1: Math.max(plan.shopTop, rect.v1) } : cell.kind === OPENING.window && cell.guard ? around(rect, cfg.guards.margin) : { ...rect, v0: v },
  );
  for (const { cell, u, v } of openings) {
    if (cell.ac === AC_AT.none) continue;
    const at = acRect(cell, cfg);
    taken.push({ u0: u + at.x, u1: u + at.x + cfg.ac.width, v0: v + at.y, v1: v + at.y + cfg.ac.height });
  }
  for (const { u, v } of plan.faces.get(w)?.pieces ?? []) taken.push({ u0: u[0], u1: u[1], v0: cfg.sink + v[0], v1: cfg.sink + v[1] });
  if (plan.fin) for (let i = 0; i <= w.bays; i++) taken.push({ u0: w.margin + i * w.bay - cfg.fin / 2, u1: w.margin + i * w.bay + cfg.fin / 2, v0: from, v1: plan.height });
  const hung = plan.lantern;
  if (hung?.wall === w) taken.push({ u0: hung.u - 0.15, u1: hung.u + 0.15, v0: hung.v - 0.25, v1: hung.v + 0.4 });
  const free = (q: Rect): boolean =>
    q.u0 > 0.04 && q.u1 < w.length - 0.04 && taken.every((o) => o.u1 < q.u0 - 0.03 || o.u0 > q.u1 + 0.03 || o.v1 < q.v0 || o.v0 > q.v1);
  const claim = (q: Rect): boolean => free(q) && !!taken.push(q);
  const tone = (list: string[], salt: number): Rgb => {
    const colors = palette(list);
    return colors[Math.floor(luck(salt) * colors.length)];
  };
  const mural = !plan.fin && plan.house;
  /** Cara plana sobre el muro, con su dibujo: u y dato de 0 a `across` y a `up`. */
  const face = (part: number, q: Rect, d: number, across = 1, up = 1): void => {
    m.part = part;
    const at = (end: boolean, top: boolean): Vertex => ({ ...b.at(end ? q.u1 : q.u0, top ? q.v1 : q.v0, d), u: end ? across : 0, w: top ? up : 0 });
    b.quad([at(false, false), at(true, false), at(true, true), at(false, true)], b.out);
    m.part = PART.solid;
  };
  const drip = (u0: number, u1: number, v0: number, v1: number): void => {
    m.color = scale(plan.color, f.drip.shade);
    face(PART.drip, { u0, u1, v0, v1 }, r + 0.004);
  };
  const roof = plan.height - plan.parapet;
  /** Hasta dónde sube lo que se pone a la altura de la calle. */
  const ledge = plan.band && plan.storeys > 1 ? cfg.band : 0;
  const ceiling = plan.jut || ledge ? plan.base + plan.storey - ledge : roof;
  const SIDES = FACES.front | FACES.left | FACES.right;
  m.part = PART.solid;

  /** El suelo en un tramo del muro: lo que va a la altura de la gente se mide desde ahí. */
  const level = (u0: number, u1: number): number => Math.max(plan.lift ? plan.base : cfg.sink, plan.foot(w, u0, u1).high);

  const streetLevel = (): void => {
    const door = openings.find((o) => (o.cell.kind === OPENING.entrance || o.cell.kind === OPENING.door) && o.v <= plan.base + 0.01);
    /** De qué lado de la puerta va el medidor: la lámpara va del otro. */
    const flip = luck(431) < 0.5;
    if (plan.house && door) {
      const { rect } = door;
      if (luck(420) < has.number) {
        const g = f.number;
        const digits = g.digits[0] + Math.floor(luck(421) * (g.digits[1] - g.digits[0] + 1));
        const [tall, step] = [g.height, g.height * 0.78];
        const half = (digits * step) / 2 + 0.03;
        const over = rect.v1 + 0.24;
        const beside = rect.u1 + 0.08;
        for (const [mid, v] of [[(rect.u0 + rect.u1) / 2, over], [beside + half, g.y + rect.v0], [rect.u0 - 0.08 - half, g.y + rect.v0]]) {
          const plate: Rect = { u0: mid - half, u1: mid + half, v0: v - tall / 2 - 0.03, v1: v + tall / 2 + 0.03 };
          if (!claim(plate)) continue;
          const kind = Math.floor(luck(422) * g.plates.length);
          m.color = palette(g.plates)[kind];
          b.box(plate, r, r + 0.012);
          m.color = palette(g.inks)[kind];
          for (let k = 0; k < digits; k++) {
            const mask = DIGITS[Math.floor(rand(plan.seed, 423 + k) * (k ? 10 : 9)) + (k ? 0 : 1)];
            const [x0, y0, s] = [plate.u0 + 0.03 + step * (k + 0.17), v - tall / 2, tall / 2];
            STROKES.forEach(([ax, ay, bx, by], i) => {
              if (!(mask & (1 << i))) return;
              const t = 0.0065;
              b.box({ u0: x0 + ax * s - t, u1: x0 + bx * s + t, v0: y0 + ay * s - t, v1: y0 + by * s + t }, r + 0.012, r + 0.015, FACES.front);
            });
          }
          break;
        }
      }
      if (luck(430) < has.lamp) {
        // Del lado de la puerta donde no va el medidor.
        const mid = flip ? rect.u1 + 0.2 : rect.u0 - 0.2;
        const v = f.lamp.y + rect.v0;
        const box: Rect = { u0: mid - 0.06, u1: mid + 0.06, v0: v - 0.12, v1: v + 0.1 };
        if (claim(box)) {
          const metal = tone(f.lamp.colors, 432);
          m.color = metal;
          b.box({ u0: mid - 0.03, u1: mid + 0.03, v0: v + 0.1, v1: v + 0.16 }, r, r + 0.1);
          b.box({ u0: mid - 0.075, u1: mid + 0.075, v0: v + 0.07, v1: v + 0.1 }, r + 0.02, r + 0.18);
          m.part = PART.bulb;
          m.color = [205, 200, 180];
          b.box({ ...box, v1: v + 0.07 }, r + 0.035, r + 0.165);
          m.part = PART.solid;
        }
      }
    }
    if (plan.house && luck(404) < has.meters) {
      const { width, height, depth, gap, beside, count } = f.meter;
      let left = luck(440);
      const n = 1 + Math.max(0, count.findIndex((share) => (left -= share) < 0));
      const cols = Math.min(2, n);
      const rows = Math.ceil(n / 2);
      const [wide, high] = [cols * (width + gap) - gap, rows * (height + gap) - gap];
      // Junto a la puerta, o en una punta del muro.
      const spots = [...(door ? (flip ? [door.rect.u0 - beside - wide, door.rect.u1 + beside] : [door.rect.u1 + beside, door.rect.u0 - beside - wide]) : []), 0.4, w.length - 0.4 - wide];
      for (const u0 of spots) {
        const foot = level(u0, u0 + wide);
        const v0 = foot + f.meter.y - (rows - 1) * height * 0.5;
        if (!claim({ u0: u0 - 0.03, u1: u0 + wide + 0.03, v0, v1: v0 + high })) continue;
        const paint = tone(f.meter.colors, 405);
        if (n > 1) {
          m.color = scale(paint, 0.7);
          b.box({ u0: u0 - 0.03, u1: u0 + wide + 0.03, v0: v0 - 0.03, v1: v0 + high + 0.03 }, r, r + 0.03);
        }
        for (let k = 0; k < n; k++) {
          const u = u0 + (k % 2) * (width + gap);
          const v = v0 + Math.floor(k / 2) * (height + gap);
          m.color = paint;
          b.box({ u0: u, u1: u + width, v0: v, v1: v + height }, r, r + depth);
          disc(m, b, u + width / 2, v + height - 0.125, 0.09, r + depth + 0.004, scale(paint, 0.55));
          disc(m, b, u + width / 2, v + height - 0.125, 0.072, r + depth + 0.03, [44, 52, 56]);
          m.color = [196, 194, 186];
          b.box({ u0: u + width / 2 - 0.045, u1: u + width / 2 + 0.045, v0: v + height - 0.13, v1: v + height - 0.095 }, r + depth + 0.03, r + depth + 0.032, FACES.front);
        }
        // El tubo por donde bajan los cables, con su codo mirando a la calle.
        const mid = u0 + wide / 2;
        const top = Math.min(ceiling - 0.12, foot + f.meter.tube);
        const tube: Rect = { u0: mid - 0.022, u1: mid + 0.022, v0: v0 + high, v1: top };
        if (top < tube.v0 + 0.1 || !free({ ...tube, v0: tube.v0 + 0.01 })) break;
        taken.push(tube);
        m.color = [138, 139, 136];
        b.box(tube, r, r + 0.045, SIDES);
        b.box({ u0: mid - 0.035, u1: mid + 0.035, v0: top - 0.02, v1: top + 0.06 }, r, r + 0.12);
        if (luck(441) < has.wire && !plan.shops) wire(m, b, mid, top + 0.02, r, free, cfg);
        break;
      }
    }
    if (mural && luck(450) < has.celosia) {
      const [cols, rows] = f.celosia.tiles[Math.floor(luck(451) * f.celosia.tiles.length)];
      const t = cfg.iron.tiles.block;
      for (const share of [0.5, 0.2, 0.8, 0.35, 0.65]) {
        const u0 = share * (w.length - cols * t);
        const v0 = level(u0, u0 + cols * t) + f.celosia.y - (rows * t) / 2;
        if (v0 + rows * t > ceiling - 0.1) continue;
        const q: Rect = { u0, u1: u0 + cols * t, v0, v1: v0 + rows * t };
        if (!claim(around(q, 0.06))) continue;
        m.color = [20, 18, 16];
        face(PART.solid, q, r + 0.004);
        m.color = tone(f.celosia.colors, 452);
        face(PART.iron + IRON.block, q, r + 0.045, cols, rows);
        frame(b, q, 0.05, r, r + 0.055);
        break;
      }
    }
    if (plan.house && luck(455) < has.vent) {
      const { size, y } = f.vent;
      for (const share of [0.3, 0.7, 0.15, 0.85, 0.5]) {
        const u0 = share * (w.length - size);
        const v0 = level(u0, u0 + size) + y;
        const q: Rect = { u0, u1: u0 + size, v0, v1: v0 + size };
        if (q.v1 > ceiling - 0.1 || !claim(around(q, 0.04))) continue;
        m.color = [16, 15, 14];
        face(PART.solid, q, r + 0.004);
        m.color = scale(plan.color, 0.9);
        face(PART.iron + IRON.block, q, r + 0.02, 2, 2);
        drip(u0, u0 + size, q.v0 - 0.45, q.v0);
        break;
      }
    }
    if (mural && luck(460) < has.patch) {
      const g = f.patch;
      for (let k = 0; k < g.count; k++) {
        const [wide, high] = [lerp(g.width[0], g.width[1], luck(461 + k)), lerp(g.height[0], g.height[1], luck(464 + k))];
        const u0 = lerp(0.06, Math.max(0.06, w.length - wide - 0.06), luck(467 + k));
        // Uno abajo, por la humedad del piso, y el otro donde caiga.
        const foot = level(u0, u0 + wide);
        const v0 = k ? lerp(foot + 0.5, Math.max(foot + 0.5, ceiling - high - 0.1), luck(470)) : foot - high * 0.15;
        const q: Rect = { u0, u1: u0 + wide, v0, v1: v0 + high };
        if (!claim(q)) continue;
        m.color = luck(473 + k) < g.bare ? palette([g.cement])[0] : lighter(plan.color, luck(476 + k));
        face(PART.patch, q, r + 0.003);
      }
    }
  };

  if (luck(401) < has.pipe) {
    const { width, clamp } = f.pipe;
    const at = luck(402) < 0.5 ? 0.22 : w.length - 0.22;
    const foot = plan.jut ? plan.base + plan.storey : from;
    const pipe: Rect = { u0: at - width / 2, u1: at + width / 2, v0: foot, v1: roof - 0.05 };
    if (claim(pipe)) {
      m.color = tone(f.pipe.colors, 403);
      b.box(pipe, r, r + width, SIDES);
      // Abrazaderas, y al pie la boca que tira el agua a la vereda.
      for (let v = foot + 0.7; v < pipe.v1 - 0.3; v += clamp) b.box({ u0: pipe.u0 - 0.02, u1: pipe.u1 + 0.02, v0: v, v1: v + 0.05 }, r, r + width + 0.015);
      if (foot === 0) {
        const mouth = level(pipe.u0, pipe.u1);
        b.box({ ...around(pipe, 0.012), v0: mouth + 0.05, v1: mouth + 0.2 }, r, r + width + 0.07);
        drip(at - 0.28, at + 0.28, mouth, mouth + 0.9);
      }
    }
  }
  if (plan.parapet && plan.house && luck(410) < has.spouts) {
    const s = f.spout;
    const n = Math.max(1, Math.round(w.length / s.every));
    for (let k = 0; k < n; k++) {
      const mid = ((k + 0.5) / n) * w.length;
      const long = lerp(s.stain[0], s.stain[1], rand(plan.seed, 411 + k));
      const top = roof - s.below;
      const box: Rect = { u0: mid - s.size / 2, u1: mid + s.size / 2, v0: top - s.size, v1: top };
      if (!claim({ ...around(box, 0.1), v0: top - long })) continue;
      m.color = palette([s.color])[0];
      b.box(box, r, r + s.reach);
      m.color = [16, 15, 14];
      b.box(around(box, -0.014), r + s.reach, r + s.reach + 0.002, FACES.front);
      drip(mid - 0.14, mid + 0.14, top - long, top - s.size / 2);
    }
  }
  if (!first) return;
  // Con portal o con locales de lado a lado no hay muro a la altura de la gente.
  if (from === 0) {
    // La banda de la losa y los aleritos salen más que lo que se cuelga: lo taparían.
    if (ledge) taken.push({ u0: 0, u1: w.length, v0: ceiling, v1: ceiling + ledge });
    if (plan.eyebrow) for (const { cell, rect } of openings) if (cell.kind === OPENING.window) taken.push({ u0: rect.u0 - 0.2, u1: rect.u1 + 0.2, v0: rect.v1, v1: rect.v1 + 0.26 });
    b.back = plan.jut;
    streetLevel();
    b.back = 0;
  }
  if (luck(406) < f.dish.share && plan.height < f.dish.below) dish(m, b, r, claim, cfg);
  for (const { cell, rect } of openings) {
    if (cell.kind !== OPENING.door && cell.kind !== OPENING.window) continue;
    if (cell.balcony <= 0 || !cell.rail || rand(plan.seed, 420 + rect.v0 * 7 + rect.u0) > f.laundry.share) continue;
    // La ropa cuelga por fuera de la baranda.
    const reach = cell.balcony + 0.03;
    const span = Math.min(cell.span - 0.3, 2.6);
    const mid = (rect.u0 + rect.u1) / 2;
    const top = plan.base + Math.floor((rect.v0 - plan.base) / plan.storey + 1e-6) * plan.storey + cfg.balcony.parapet;
    let u = mid - span / 2;
    for (let k = 0; u < mid + span / 2 - 0.3; k++) {
      const wide = 0.32 + 0.4 * rand(plan.seed, 430 + k);
      const long = 0.4 + 0.45 * rand(plan.seed, 450 + k);
      m.color = palette(f.laundry.colors)[Math.floor(rand(plan.seed, 470 + k + rect.v0) * f.laundry.colors.length)];
      const cloth: Rect = { u0: u, u1: Math.min(u + wide, mid + span / 2), v0: top - long, v1: top + 0.02 };
      b.sheet(cloth, reach);
      u += wide + 0.06 + 0.3 * rand(plan.seed, 490 + k);
    }
  }
}

const around = ({ u0, u1, v0, v1 }: Rect, by: number): Rect => ({ u0: u0 - by, u1: u1 + by, v0: v0 - by, v1: v1 + by });

/** Un retoque con pintura parecida: algo más claro o más oscuro que el muro. */
const lighter = (c: Rgb, r: number): Rgb => scale(c, r < 0.5 ? 0.84 : 1.14);

/** Marco de `t` m alrededor de un rectángulo. */
function frame(b: Bench, q: Rect, t: number, d0: number, d1: number): void {
  const { u0, u1, v0, v1 } = q;
  b.box({ u0: u0 - t, u1: u1 + t, v0: v0 - t, v1: v0 }, d0, d1);
  b.box({ u0: u0 - t, u1: u1 + t, v0: v1, v1: v1 + t }, d0, d1);
  b.box({ u0: u0 - t, u1: u0, v0, v1 }, d0, d1, FACES.front | FACES.left | FACES.right);
  b.box({ u0: u1, u1: u1 + t, v0, v1 }, d0, d1, FACES.front | FACES.left | FACES.right);
}

/** Disco de ocho lados paralelo al muro: la ventanita de un medidor. */
function disc(m: ReliefMesh, b: Bench, u: number, v: number, radius: number, d: number, color: Rgb): void {
  m.color = color;
  b.quad(Array.from({ length: 8 }, (_, k) => b.at(u + Math.cos(((k + 0.5) / 4) * Math.PI) * radius, v + Math.sin(((k + 0.5) / 4) * Math.PI) * radius, d)), b.out);
}

/** El cable que sigue por la pared desde el tubo del medidor hasta la punta del muro, colgando entre grapas. */
function wire(m: ReliefMesh, b: Bench, u: number, v: number, r: number, free: (q: Rect) => boolean, cfg: ReliefConfig): void {
  const { sag, width, span, colors } = cfg.fittings.wire;
  const to = rand(b.plan.seed, 442) < 0.5 ? 0.06 : b.wall.length - 0.06;
  const way = Math.sign(to - u);
  const n = Math.max(1, Math.round(Math.abs(to - u) / span));
  m.color = palette(colors)[Math.floor(rand(b.plan.seed, 443) * colors.length)];
  const d = r + 0.02;
  for (let k = 0; k < n; k++) {
    const [a, c] = [lerp(u, to, k / n), lerp(u, to, (k + 1) / n)];
    // Si algo le tapa el paso, ahí se mete a la casa.
    if (!free({ u0: Math.min(a, c) + 0.05, u1: Math.max(a, c) - 0.05, v0: v - sag, v1: v + 0.02 })) return;
    const low = sag * (0.5 + rand(b.plan.seed, 444 + k));
    const points = [a, lerp(a, c, 0.25), lerp(a, c, 0.75), c].map((x, i): Point2 => [x, i % 3 ? v - low * 0.75 : v]);
    for (let i = 0; i < 3; i++) {
      const [[x0, y0], [x1, y1]] = [points[i], points[i + 1]];
      b.quad([b.at(x0, y0 - width / 2, d), b.at(x1, y1 - width / 2, d), b.at(x1, y1 + width / 2, d), b.at(x0, y0 + width / 2, d)], b.out);
    }
    b.box({ u0: c - 0.02 - 0.02 * way, u1: c + 0.02 - 0.02 * way, v0: v - 0.025, v1: v + 0.025 }, r, d + 0.012);
  }
}

/** Plato de televisión satelital en lo alto del muro, mirando afuera y hacia arriba. */
function dish(m: ReliefMesh, b: Bench, r: number, claim: (q: Rect) => boolean, cfg: ReliefConfig): void {
  const { plan, wall: w } = b;
  const { radius, tilt } = cfg.fittings.dish;
  const u = radius + 0.3 + rand(plan.seed, 407) * Math.max(0, w.length - 2 * radius - 0.6);
  const v = plan.height - plan.parapet - radius - 0.35;
  // En una casa baja puede no quedar muro sobre la puerta: ahí no se pone.
  if (!claim({ u0: u - radius, u1: u + radius, v0: v - radius, v1: v + radius })) return;
  m.color = [92, 94, 95];
  b.box({ u0: u - 0.02, u1: u + 0.02, v0: v - 0.18, v1: v - 0.14 }, r, r + 0.34, FACES.front | FACES.top | FACES.left | FACES.right);
  const lean = Math.sin(tilt);
  const stand = Math.cos(tilt);
  const rim = (k: number, deep: number): Vertex => {
    const a = (k / 10) * Math.PI * 2;
    const h = Math.sin(a) * radius;
    return b.at(u + Math.cos(a) * radius, v + h * stand, r + 0.38 - h * lean + deep);
  };
  const ring = Array.from({ length: 10 }, (_, k) => k);
  const out: Vec3 = [w.nx * stand, lean, w.nz * stand];
  m.color = palette(cfg.fittings.dish.colors)[Math.floor(rand(plan.seed, 408) * cfg.fittings.dish.colors.length)];
  m.face(ring.map((k) => rim(k, 0)), out);
  m.color = scale(m.color, 0.6);
  m.face(ring.map((k) => rim(k, -0.02)), [-out[0], -out[1], -out[2]]);
}

/** Los tramos de una banda que no tapa un balcón que sale a esa altura. */
function clear(length: number, v: number, height: number, openings: { cell: Cell; rect: Rect; v: number }[]): { u0: number; u1: number }[] {
  const spans: { u0: number; u1: number }[] = [];
  let u = 0;
  for (const o of openings.filter((q) => q.rect.v0 < v - 0.01 && q.rect.v1 > v - height).sort((a, b) => a.rect.u0 - b.rect.u0)) {
    if (o.rect.u0 > u) spans.push({ u0: u, u1: o.rect.u0 });
    u = o.rect.u1;
  }
  if (u < length) spans.push({ u0: u, u1: length });
  return spans;
}

/** Baranda de barrotes: al frente y a los costados de un balcón que sale, o en el hueco de uno hundido. */
function rail(m: ReliefMesh, b: Bench, cell: Cell, rect: Rect, u: number, v: number, plan: Plan, cfg: ReliefConfig): void {
  const c = cfg.balcony;
  const w = b.wall;
  m.part = PART.rail;
  m.address = w.address;
  // De hierro, de balaustres de cemento o de vidrio: el dibujo lo dice la tabla.
  m.color = plan.rail === RAIL.balusters ? scale(plan.trim, 0.95) : plan.rail === RAIL.glass ? [150, 175, 180] : [22, 24, 26];
  // La baranda no nace pegada al muro: ya está en su lugar y aparece (la corta el shader con la distancia).
  const pane = (ua: number, da: number, ub: number, db: number): void => {
    const q = (uu: number, d: number, up: number, along: number): Vertex => ({ p: b.point(uu, v + up * c.parapet, d), move: NONE, u: along, v: v + up * c.parapet, w: up * c.parapet, sky: 0.9 });
    const run = Math.hypot(ub - ua, db - da);
    b.quad([q(ua, da, 0, 0), q(ub, db, 0, run), q(ub, db, 1, run), q(ua, da, 1, 0)], [w.nx + 1e-4, 0, w.nz]);
  };
  if (cell.balcony < 0) {
    pane(rect.u0, 0.04, rect.u1, 0.04);
    return;
  }
  const half = cell.span / 2;
  const mid = u + w.bay / 2;
  const d = cell.balcony - 0.05;
  pane(mid - half + 0.05, d, mid + half - 0.05, d);
  pane(mid - half + 0.05, 0, mid - half + 0.05, d);
  pane(mid + half - 0.05, 0, mid + half - 0.05, d);
}

/** Aire acondicionado: el frente lleva la rejilla y el ventilador (u, v en metros desde su esquina). */
function airUnit(b: Bench, rect: Rect, d0: number, d1: number): void {
  const { nx, nz } = b.wall;
  const front = (u: number, v: number): Vertex => ({ ...b.at(u, v, d1), u: u - rect.u0, w: v - rect.v0 });
  b.quad([front(rect.u0, rect.v0), front(rect.u1, rect.v0), front(rect.u1, rect.v1), front(rect.u0, rect.v1)], [nx, 0, nz]);
  // Los costados no llevan dibujo: u fuera del frente.
  const side = (u: number, v: number, d: number, sky: number): Vertex => ({ ...b.at(u, v, d, sky), u: -1, w: 0 });
  const { u0, u1, v0, v1 } = rect;
  b.quad([side(u0, v1, d0, 1), side(u1, v1, d0, 1), side(u1, v1, d1, 1), side(u0, v1, d1, 1)], [0, 1, 0]);
  b.quad([side(u0, v0, d0, 0.5), side(u1, v0, d0, 0.5), side(u1, v0, d1, 0.5), side(u0, v0, d1, 0.5)], [0, -1, 0]);
  b.quad([side(u0, v0, d0, 0.8), side(u0, v0, d1, 0.8), side(u0, v1, d1, 0.8), side(u0, v1, d0, 0.8)], b.along(-1));
  b.quad([side(u1, v0, d0, 0.8), side(u1, v0, d1, 0.8), side(u1, v1, d1, 0.8), side(u1, v1, d0, 0.8)], b.along(1));
}

/** El arco de un vano, de izquierda a derecha, crecido `by` m: puntos y hacia dónde mira cada uno desde su centro. */
const arcOf = (rect: Rect, rise: number, by: number, steps: number): { u: number; v: number; out: Point2 }[] =>
  Array.from({ length: steps + 1 }, (_, k) => {
    const a = Math.PI * (1 - k / steps);
    const half = (rect.u1 - rect.u0) / 2;
    return { u: rect.u0 + half + Math.cos(a) * (half + by), v: rect.v1 - rise + Math.sin(a) * (rise + by), out: [Math.cos(a), Math.sin(a)] };
  });

/** Vano en arco: el muro que cierra las dos esquinas de arriba del hueco, los costados rectos y el intradós. */
function vault(m: ReliefMesh, b: Bench, rect: Rect, rise: number, r: number, plan: Plan, cfg: ReliefConfig): void {
  const { steps } = cfg.arch;
  b.reveal({ ...rect, v1: rect.v1 - rise }, 0, r, 0.55, 0.85, FACES.bottom | FACES.left | FACES.right);
  const arc = arcOf(rect, rise, 0, steps);
  for (let k = 0; k < steps; k++) {
    const [p, q] = [arc[k], arc[k + 1]];
    const [x, y] = [-(p.out[0] + q.out[0]), -(p.out[1] + q.out[1])];
    b.quad([b.at(p.u, p.v, r, 0.85), b.at(q.u, q.v, r, 0.85), b.at(q.u, q.v, 0, 0.55), b.at(p.u, p.v, 0, 0.55)], [b.wall.tx * x, y, b.wall.tz * x]);
  }
  m.part = PART.wall;
  m.color = plan.color;
  for (let k = 0; k < steps; k++) {
    const [p, q] = [arc[k], arc[k + 1]];
    b.quad([b.at(k < steps / 2 ? rect.u0 : rect.u1, rect.v1, r), b.at(p.u, p.v, r), b.at(q.u, q.v, r)], b.out);
  }
  m.part = PART.solid;
}

/** El marco de un vano en arco, como una dovela corrida de `width` m. */
function hood(b: Bench, rect: Rect, rise: number, width: number, d0: number, d1: number, cfg: ReliefConfig): void {
  const [inner, outer] = [arcOf(rect, rise, 0, cfg.arch.steps), arcOf(rect, rise, width, cfg.arch.steps)];
  for (let k = 0; k < cfg.arch.steps; k++) {
    const [p, q, s, t] = [inner[k], inner[k + 1], outer[k + 1], outer[k]];
    b.quad([p, q, s, t].map((o) => b.at(o.u, o.v, d1)), b.out);
    const [x, y] = [p.out[0] + q.out[0], p.out[1] + q.out[1]];
    for (const [[e, f], way] of [[[t, s], 1], [[p, q], -1]] as const) {
      b.quad([b.at(e.u, e.v, d0), b.at(f.u, f.v, d0), b.at(f.u, f.v, d1), b.at(e.u, e.v, d1)], [b.wall.tx * x * way, y * way, b.wall.tz * x * way]);
    }
  }
}

/** Un paño de reja plano a `d` del muro: su dibujo por franjas, el marco y un travesaño entre franjas. */
function ironwork(m: ReliefMesh, b: Bench, { u0, u1, v0, v1 }: Rect, d: number, style: IronStyle, color: Rgb, cfg: ReliefConfig): void {
  const iron = cfg.iron;
  const fields = ironFields(style, u1 - u0, v1 - v0, iron);
  m.color = color;
  for (const f of fields) {
    const bars = f.motif === 'bars';
    m.part = f.motif === 'bars' ? PART.guard : PART.iron + IRON[f.motif];
    // Los barrotes llevan metros, corridos para que quepan enteros; los motivos, casillas.
    const [across, up] = bars ? [f.cols * cfg.guards.step, f.v1 - f.v0] : [f.cols, f.rows];
    const q = (end: boolean, top: boolean): Vertex => ({ ...b.at(end ? u1 : u0, v0 + (top ? f.v1 : f.v0), d), u: end ? across : 0, w: top ? up : 0 });
    b.quad([q(false, false), q(true, false), q(true, true), q(false, true)], b.out);
  }
  m.part = PART.solid;
  const [t, o] = [iron.frame, d + 0.006];
  const strip = (r: Rect): void => b.box(r, d, o, FACES.front);
  strip({ u0, u1: u0 + t, v0, v1 });
  strip({ u0: u1 - t, u1, v0, v1 });
  strip({ u0: u0 + t, u1: u1 - t, v0, v1: v0 + t });
  strip({ u0: u0 + t, u1: u1 - t, v0: v1 - t, v1 });
  for (const f of fields.slice(1)) strip({ u0: u0 + t, u1: u1 - t, v0: v0 + f.v0 - t / 2, v1: v0 + f.v0 + t / 2 });
}

/** Reja de una ventana: una jaula que sale un poco del muro. */
function grille(m: ReliefMesh, b: Bench, rect: Rect, d0: number, plan: Plan, cfg: ReliefConfig): void {
  const g = cfg.guards;
  const box = { u0: rect.u0 - g.margin, u1: rect.u1 + g.margin, v0: rect.v0 - g.margin, v1: rect.v1 + g.margin };
  const { u0, u1, v0, v1 } = box;
  const d1 = d0 + g.depth;
  const color = plan.metal;
  ironwork(m, b, box, d1, plan.iron, color, cfg);
  m.part = PART.guard;
  m.color = color;
  const q = (u: number, v: number, d: number, along: number): Vertex => ({ ...b.at(u, v, d), u: along, w: v - v0 });
  b.quad([q(u0, v0, d0, 0), q(u0, v0, d1, g.depth), q(u0, v1, d1, g.depth), q(u0, v1, d0, 0)], b.along(-1));
  b.quad([q(u1, v0, d0, 0), q(u1, v0, d1, g.depth), q(u1, v1, d1, g.depth), q(u1, v1, d0, 0)], b.along(1));
}

/** La puerta de reja delante de la puerta de calle: plancha abajo y el dibujo de la casa arriba, con su cerradura. */
function doorGate(m: ReliefMesh, b: Bench, rect: Rect, r: number, plan: Plan, cfg: ReliefConfig): void {
  const g = cfg.gate;
  const d = r - g.inset;
  const color = plan.metal;
  const split = lerp(rect.v0, rect.v1, lerp(g.sheet[0], g.sheet[1], rand(plan.seed, 78)));
  m.part = PART.solid;
  m.color = scale(color, 0.9);
  b.box({ ...rect, v1: split }, d, d + 0.004, FACES.front);
  ironwork(m, b, { ...rect, v0: split }, d, plan.iron, color, cfg);
  m.color = scale(color, 1.06);
  const [mid, t] = [(rect.u0 + rect.u1) / 2, cfg.iron.frame];
  // Los largueros y el travesaño de la plancha.
  for (const u of [rect.u0, mid - t / 2, rect.u1 - t]) b.box({ u0: u, u1: u + t, v0: rect.v0, v1: split }, d + 0.004, d + 0.014);
  b.box({ u0: rect.u1 - 0.16, u1: rect.u1 - 0.05, v0: split - 0.02, v1: split + 0.14 }, d, d + 0.035);
}

/** El canto ondulado del zinc a lo largo del alero, apenas delante del canto liso. */
function buildRipple(m: ReliefMesh, plan: Plan, cfg: ReliefConfig): void {
  const { roof } = plan;
  if (roof.kind !== 'shed' && roof.kind !== 'pitched') return;
  m.address = plan.walls[0].address;
  m.part = PART.ripple;
  m.color = scale(roof.color, 0.9);
  const hang = cfg.sheet.ripple;
  const strip = (a: Point2, b: Point2, ya: number, yb: number, out: Point2): void => {
    const run = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const q = ([x, z]: Point2, y: number, u: number, w: number): Vertex => ({ p: [x + out[0] * 0.015, y, z + out[1] * 0.015], move: NONE, u, v: y - plan.y0, w, sky: 1 });
    m.face([q(a, ya - hang, 0, 0), q(b, yb - hang, run, 0), q(b, yb + 0.01, run, hang + 0.01), q(a, ya + 0.01, 0, hang + 0.01)], [out[0], 0, out[1]]);
  };
  if (roof.kind === 'pitched') {
    const f = roof.frame;
    const [W, L] = [f.halfWidth, f.halfLength];
    for (const s of [-1, 1]) strip(frameAt(f, W * s, -L), frameAt(f, W * s, L), f.edge, f.edge, [-f.az * s, f.ax * s]);
    if (f.hip) for (const s of [-1, 1]) strip(frameAt(f, -W, L * s), frameAt(f, W, L * s), f.edge, f.edge, [f.ax * s, f.az * s]);
    return;
  }
  const f = roof.frame;
  const edge = outset(plan.ring, reachOf(plan, f.overhang)) ?? plan.ring;
  const n = edge.length / 2;
  for (let k = 0; k < n; k++) {
    const a: Point2 = [edge[k * 2], edge[k * 2 + 1]];
    const b: Point2 = [edge[((k + 1) % n) * 2], edge[((k + 1) % n) * 2 + 1]];
    const run = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (run < 0.3) continue;
    const out: Point2 = [-(b[1] - a[1]) / run, (b[0] - a[0]) / run];
    // La onda se ve en los bordes que cruzan la pendiente.
    if (Math.abs(out[0] * f.ux + out[1] * f.uz) > 0.7) strip(a, b, roofHeight(roof, ...a), roofHeight(roof, ...b), out);
  }
}
