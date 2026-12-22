import { ShapeUtils, Vector2 } from 'three/webgpu';
import { type Rgb, type Vec3, edgeDistance, insideRing, lerp, palette, rand } from '../rings';
import { type Cell, type Plan, type ReliefConfig, type Wall, acRect } from './compose';
import { AC_AT, FLAG, OPENING, PART, RELIEF_REACH } from './format';

/** Geometría con volumen lista para la GPU (atributos en relief/format.ts). */
export interface ReliefGeometry {
  positions: Float32Array;
  facade: Float32Array;
  tint: Uint8Array;
  relief: Int16Array;
  index: Uint32Array;
}

type Point2 = [number, number];

/** Un vértice: dónde está, cuánto se corre con el relieve completo y lo que lee el shader. */
interface Vertex {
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
  private readonly position: number[] = [];
  private readonly facade: number[] = [];
  private readonly tint: number[] = [];
  private readonly relief: number[] = [];
  private readonly index: number[] = [];
  private count = 0;
  color: Rgb = [0, 0, 0];
  part: number = PART.wall;
  address = 0;

  private vertex(q: Vertex): number {
    this.position.push(...q.p);
    this.facade.push(q.u, q.v, q.w, this.address);
    this.tint.push(...this.color, this.part);
    for (const m of q.move) this.relief.push(Math.round((m / RELIEF_REACH) * 0x7fff));
    this.relief.push(Math.round(q.sky * 0x7fff));
    return this.count++;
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
      if (facing >= 0) this.index.push(ids[0], ids[k], ids[k + 1]);
      else this.index.push(ids[0], ids[k + 1], ids[k]);
    }
  }

  /** Superficie plana con huecos, triangulada (techos). */
  flat(ring: number[], y: number, v: number): void {
    const points: Vector2[] = [];
    for (let k = 0; k < ring.length; k += 2) points.push(new Vector2(ring[k], ring[k + 1]));
    const ids = points.map((q) => this.vertex({ p: [q.x, y, q.y], move: [0, 0, 0], u: 0, v, w: 0, sky: 1 }));
    for (const [a, b, c] of ShapeUtils.triangulateShape(points, [])) {
      const [p, q, s] = [points[a], points[b], points[c]];
      // Mirando hacia arriba.
      if ((q.y - p.y) * (s.x - p.x) - (q.x - p.x) * (s.y - p.y) >= 0) this.index.push(ids[a], ids[b], ids[c]);
      else this.index.push(ids[a], ids[c], ids[b]);
    }
  }

  get indices(): number {
    return this.index.length;
  }

  get empty(): boolean {
    return this.count === 0;
  }

  finish(): ReliefGeometry {
    return {
      positions: new Float32Array(this.position),
      facade: new Float32Array(this.facade),
      tint: new Uint8Array(this.tint),
      relief: new Int16Array(this.relief),
      index: new Uint32Array(this.index),
    };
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

/** Un muro como marco de trabajo: u a lo largo, v hacia arriba desde el pie del edificio, d hacia afuera. */
class Bench {
  /** Cuánto se corren los extremos por metro de saliente, para que dos muros de una esquina se junten. */
  readonly startShift: number;
  readonly endShift: number;

  constructor(
    readonly plan: Plan,
    readonly wall: Wall,
    prev: Wall,
    next: Wall,
    private readonly mesh: ReliefMesh,
    /** Las piezas nacen pegadas al muro y crecen al acercarse. */
    private readonly grows: boolean,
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

  /** Un punto que sale `d` del muro; en la cara, u y v siguen siendo las del muro. */
  at(u: number, v: number, d: number, sky = 1, w = this.wall.perimeter, shift = 0): Vertex {
    const { tx, tz, nx, nz } = this.wall;
    if (!this.grows) return { p: this.point(u + shift, v, d), move: NONE, u, v, w, sky };
    return { p: this.point(u, v, 0), move: [nx * d + tx * shift, 0, nz * d + tz * shift], u, v, w, sky };
  }

  /** Corrimiento de un extremo del muro a `d` de profundidad (0 si ahí no hay esquina que cerrar). */
  shift(u: number, d: number): number {
    if (u <= 1e-3) return (this.startShift || 0) * d;
    return u >= this.wall.length - 1e-3 ? (this.endShift || 0) * d : 0;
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

  /** Caja que sale del muro, de `d0` a `d1`. En los extremos del muro se junta con la del muro vecino. */
  box({ u0, u1, v0, v1 }: Rect, d0: number, d1: number, faces: number = ALL, sky = 1): void {
    const v = (u: number, y: number, d: number, s = sky): Vertex => this.at(u, y, d, s, undefined, this.shift(u, d));
    // Una cara que mira hacia abajo ve la mitad del cielo.
    const under = sky * 0.55;
    if (faces & FACES.front) this.quad([v(u0, v0, d1), v(u1, v0, d1), v(u1, v1, d1), v(u0, v1, d1)], this.out);
    if (faces & FACES.top) this.quad([v(u0, v1, d0), v(u1, v1, d0), v(u1, v1, d1), v(u0, v1, d1)], [0, 1, 0]);
    if (faces & FACES.bottom) this.quad([v(u0, v0, d0, under), v(u1, v0, d0, under), v(u1, v0, d1, under), v(u0, v0, d1, under)], [0, -1, 0]);
    const closed = (u: number, shift: number): boolean => (u > 1e-3 && u < this.wall.length - 1e-3) || Number.isNaN(shift);
    if (faces & FACES.left && closed(u0, this.startShift)) this.quad([v(u0, v0, d0), v(u0, v0, d1), v(u0, v1, d1), v(u0, v1, d0)], this.along(-1));
    if (faces & FACES.right && closed(u1, this.endShift)) this.quad([v(u1, v0, d0), v(u1, v0, d1), v(u1, v1, d1), v(u1, v1, d0)], this.along(1));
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

const scale = (c: Rgb, k: number): Rgb => c.map((v) => Math.min(255, Math.round(v * k))) as Rgb;

function benches(plan: Plan, mesh: ReliefMesh, grows: boolean): Bench[] {
  const n = plan.walls.length;
  return plan.walls.map((w, k) => new Bench(plan, w, plan.walls[(k + n - 1) % n], plan.walls[(k + 1) % n], mesh, grows));
}

/**
 * Lo que cambia la silueta o da sombra propia: portal, balcones, losas y cornisas anchas, antepecho y
 * casa de la escalera. Está siempre, de cerca y de lejos.
 */
export function buildVolume(m: ReliefMesh, plan: Plan, cfg: ReliefConfig): { roof: number } {
  const { arcade, height, y0 } = plan;
  const trim = palette([plan.trim])[0];
  const wallTop = height;
  const slab = height - plan.parapet;

  benches(plan, m, false).forEach((b, k) => {
    const w = b.wall;
    m.address = w.address;
    m.color = plan.color;
    m.part = w.photo ? PART.photo : PART.wall;
    const open = arcade && w.side === 'street';
    const holes = [...b.openings()].filter((o) => o.cell.kind === OPENING.loggia).map((o) => o.rect);
    b.panel({ u0: 0, u1: w.length, v0: arcade ? arcade.height : 0, v1: wallTop }, holes, 0);
    if (arcade && !open) {
      // La planta baja de una medianera termina donde empieza el portal: así se pasa al del vecino.
      const s = arcade.inner[k];
      const u0 = (s.ax - w.ax) * w.tx + (s.az - w.az) * w.tz;
      const u1 = (s.bx - w.ax) * w.tx + (s.bz - w.az) * w.tz;
      m.part = PART.wall;
      b.sheet({ u0, u1, v0: 0, v1: arcade.height }, 0, 0.8);
    }

    // Antepecho del techo: la losa queda más abajo que el borde.
    m.part = PART.solid;
    m.color = scale(plan.color, 0.86);
    const inner = -cfg.coping.wall;
    b.quad([b.at(0, slab, inner), b.at(w.length, slab, inner), b.at(w.length, wallTop, inner), b.at(0, wallTop, inner)], [-w.nx, 0, -w.nz]);
    b.quad([b.at(0, wallTop, inner), b.at(w.length, wallTop, inner), b.at(w.length, wallTop, 0), b.at(0, wallTop, 0)], [0, 1, 0]);

    if (w.side !== 'street' || w.photo) return;
    m.color = trim;
    if (plan.cornice) b.box({ u0: 0, u1: w.length, v0: slab - 0.06, v1: slab + 0.16 }, 0, plan.cornice);
    if (plan.awning) {
      const a = cfg.ground.awning;
      const v = plan.base - a.below;
      const [i, o] = [cfg.depth, cfg.depth + plan.awning];
      m.color = palette([plan.plinth])[0];
      for (const s of [1, -1]) b.quad([b.at(0.2, v, i), b.at(w.length - 0.2, v, i), b.at(w.length - 0.2, v - a.drop, o), b.at(0.2, v - a.drop, o)], [w.nx * 0.2 * s, s, w.nz * 0.2 * s]);
    }
    for (const o of b.openings()) balcony(m, b, o, plan, cfg, trim);
  });

  m.address = plan.walls[0].address;
  m.part = PART.roof;
  m.color = plan.color;
  m.flat(plan.ring, y0 + slab, slab);
  if (arcade) buildArcade(m, plan, cfg);
  stairHouse(m, plan, cfg, slab);
  return { roof: slab };
}

/** Un balcón que sale (losa y pretil) o que se hunde en el edificio (el cuarto abierto detrás del hueco). */
function balcony(m: ReliefMesh, b: Bench, o: { cell: Cell; rect: Rect; u: number; v: number }, plan: Plan, cfg: ReliefConfig, trim: Rgb): void {
  const { cell, rect, u, v } = o;
  const c = cfg.balcony;
  const wall = plan.color;
  if (cell.balcony > 0) {
    const share = lerp(plan.style.balcony.share[0], plan.style.balcony.share[1], 0.5);
    const half = (b.wall.bay * share) / 2;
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
      const q = (px: number, pz: number, v: number): Vertex => ({
        p: [px, y0 + v, pz], move: NONE, u: (px - x0) * tx + (pz - z0) * tz, v, w: (x0 - px) * nx + (z0 - pz) * nz, sky: lerp(0.75, 0.4, v / top),
      });
      m.face([q(ax, az, v0), q(bx, bz, v0), q(bx, bz, v1), q(ax, az, v1)], out);
    }
  });
}

/** Portal: piso, cielo raso con lámparas, locales al fondo y columnas a la calle. */
function buildArcade(m: ReliefMesh, plan: Plan, cfg: ReliefConfig): void {
  const a = plan.arcade!;
  const { y0, walls } = plan;
  const base = palette([plan.plinth])[0];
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
      const [x, z] = across(u, t);
      return { p: [x, y0 + v, z], move: NONE, u: (x - w.ax) * w.tx + (z - w.az) * w.tz, v, w: a.depth * t, sky };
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
    const shop = (x: number, z: number, v: number, sky: number): Vertex => ({
      p: [x, y0 + v, z], move: NONE, u: w.perimeter + (x - w.ax) * w.tx + (z - w.az) * w.tz, v, w: (x - w.ax) * w.tx + (z - w.az) * w.tz, sky,
    });
    m.face([shop(s.ax, s.az, 0, 0.45), shop(s.bx, s.bz, 0, 0.45), shop(s.bx, s.bz, a.height, 0.24), shop(s.ax, s.az, a.height, 0.24)], [w.nx, 0, w.nz]);
  });

  m.part = PART.column;
  for (const c of columns(plan, cfg)) {
    m.address = c.wall.address;
    column(m, c, a.round, y0, a.height, lift + cfg.arcade.plinth, plan.color, base);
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
function stairHouse(m: ReliefMesh, plan: Plan, cfg: ReliefConfig, slab: number): void {
  const c = cfg.stairHouse;
  const { ring, seed } = plan;
  const area = Math.abs(ring.reduce((sum, _, k) => (k % 2 ? sum : sum + ring[k] * ring[(k + 3) % ring.length] - ring[(k + 2) % ring.length] * ring[k + 1]), 0)) / 2;
  if (area < c.minArea || rand(seed, 61) >= c.probability) return;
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
    return;
  }
}

/**
 * Lo que solo se nota de cerca: el espesor del muro alrededor de las ventanas, alféizares, marcos,
 * bandas, aires y barandas. Nace pegado al muro y crece al acercarse (ver aRelief).
 */
export function buildDetail(m: ReliefMesh, plan: Plan, cfg: ReliefConfig): void {
  const r = cfg.depth;
  const trim = palette([plan.trim])[0];
  for (const b of benches(plan, m, true)) {
    const w = b.wall;
    if (!detailed(w) || !w.cells.length) continue;
    m.address = w.address;
    const street = w.side === 'street';
    const openings = [...b.openings()];
    const from = plan.base <= cfg.sink ? 0 : plan.base;
    const area: Rect = { u0: 0, u1: w.length, v0: from, v1: plan.height };
    m.part = PART.wall;
    m.color = plan.color;
    b.panel(area, openings.map((o) => o.rect), r);
    m.part = PART.solid;
    // Canto del paño abajo, y a los lados donde no sigue en otro muro.
    if (from > 0) b.box({ ...area, v1: from }, 0, r, FACES.bottom, 0.8);
    b.box(area, 0, r, FACES.left | FACES.right);

    for (const { cell, rect, u, v } of openings) {
      m.part = PART.solid;
      m.color = scale(plan.color, 0.92);
      b.reveal(rect, 0, r, 0.55, 0.85, cell.kind === OPENING.loggia && cell.rail ? ALL & ~FACES.bottom : ALL);
      m.color = trim;
      if (cell.kind === OPENING.window) {
        const s = cfg.sill;
        b.box({ u0: rect.u0 - s.overhang, u1: rect.u1 + s.overhang, v0: rect.v0 - s.height, v1: rect.v0 }, r, r + s.depth);
        if (street && w.flags & FLAG.frame) {
          const f = cfg.frame;
          const side = FACES.front | FACES.left | FACES.right;
          b.box({ u0: rect.u0 - f.width, u1: rect.u0, v0: rect.v0, v1: rect.v1 }, r, r + f.depth, side);
          b.box({ u0: rect.u1, u1: rect.u1 + f.width, v0: rect.v0, v1: rect.v1 }, r, r + f.depth, side);
          b.box({ u0: rect.u0 - f.width, u1: rect.u1 + f.width, v0: rect.v1, v1: rect.v1 + f.width }, r, r + f.depth);
        }
      }
      if (street && plan.eyebrow && (cell.kind === OPENING.window || cell.kind === OPENING.door)) {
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
    }
    m.part = PART.solid;
    m.color = trim;
    if (street && plan.band) {
      const h = cfg.band;
      for (let s = plan.base > cfg.sink ? 0 : 1; s < plan.storeys; s++) {
        const v = plan.base + s * plan.storey;
        for (const span of clear(w.length, v, h, openings)) b.box({ ...span, v0: v - h, v1: v }, r, r + plan.band);
      }
    }
    if (street && plan.fin) {
      for (let i = 0; i <= w.bays; i++) {
        const mid = Math.min(w.length - cfg.fin / 2, Math.max(cfg.fin / 2, w.margin + i * w.bay));
        b.box({ u0: mid - cfg.fin / 2, u1: mid + cfg.fin / 2, v0: from, v1: plan.height }, r, r + plan.fin, FACES.front | FACES.left | FACES.right | FACES.bottom);
      }
    }
    if (!plan.cornice || !street) {
      const c = cfg.coping;
      b.box({ u0: 0, u1: w.length, v0: plan.height - c.height, v1: plan.height + 0.01 }, 0, r + c.depth);
    }
  }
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
  m.color = [22, 24, 26];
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
  const half = (w.bay * lerp(plan.style.balcony.share[0], plan.style.balcony.share[1], 0.5)) / 2;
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
