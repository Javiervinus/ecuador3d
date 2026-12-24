import * as THREE from 'three/webgpu';
import type { Bar, Blades, Curve, Letters, Mass, OpeningRow, OpeningStyle, Plate, Point, Rail, Ring, Roof, Sail, Slab, Stairs, Turned, Wire } from './pavilionFormat';
import { type Outline, type Pen, frame, v3 } from './pavilionPen';

const rad = THREE.MathUtils.degToRad;
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const P = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);

/** Un contorno de la config en puntos, recorrido siempre con lo de afuera a la derecha de sus lados. */
export function outline(ring: Ring): Outline {
  const points: Point[] = [];
  const run: number[] = [];
  const on: (string | undefined)[] = [];
  let id = 0;
  for (const item of ring) {
    if (Array.isArray(item)) {
      points.push([item[0], item[1]]);
      run.push(id++);
      on.push(item[2]);
    } else if ('rect' in item) {
      const [x0, z0, x1, z1] = item.rect;
      // Norte, este, sur, oeste (en el marco del edificio).
      [[x0, z0], [x1, z0], [x1, z1], [x0, z1]].forEach((p, k) => {
        points.push(p as Point);
        run.push(id++);
        on.push(item.on?.[k]);
      });
    } else {
      const [cx, cz, r, from, to, n] = item.arc;
      const whole = Math.abs(to - from) >= 359.9;
      for (let k = 0; k <= n; k++) {
        if (k === n && whole) break;
        const a = rad(from + ((to - from) * k) / n);
        points.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
        run.push(k === n ? id + 1 : id);
        on.push(k === n ? undefined : item.on);
      }
      id += 2;
    }
  }
  // Donde un tramo termina en el punto en que arranca el siguiente, sobra su lado de largo cero.
  for (let k = points.length - 1; k >= 0; k--) {
    const next = points[(k + 1) % points.length];
    if (Math.hypot(next[0] - points[k][0], next[1] - points[k][1]) < 1e-4) for (const list of [points, run, on]) list.splice(k, 1);
  }
  const n = points.length;
  let area = 0;
  for (let k = 0; k < n; k++) area += points[k][0] * points[(k + 1) % n][1] - points[(k + 1) % n][0] * points[k][1];
  if (area <= 0) return { points, run, on };
  const back = (k: number): number => (((n - 2 - k) % n) + n) % n;
  return { points: [...points].reverse(), run: points.map((_, k) => run[back(k)]), on: points.map((_, k) => on[back(k)]) };
}

/** Por vértice, cuánto se mueve para que los dos lados que se juntan en él entren 1 m. */
function miters(points: readonly Point[], closed = true): Point[] {
  const n = points.length;
  return points.map((p, k) => {
    const prev = points[closed ? (k + n - 1) % n : Math.max(k - 1, 0)];
    const next = points[closed ? (k + 1) % n : Math.min(k + 1, n - 1)];
    const side = (a: Point, b: Point): Point | null => {
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return l < 1e-6 ? null : [(b[1] - a[1]) / l, -(b[0] - a[0]) / l];
    };
    const [s, t] = [side(prev, p), side(p, next)];
    const [u, w] = [s ?? t!, t ?? s!];
    const k2 = Math.max(1 + u[0] * w[0] + u[1] * w[1], 0.2);
    return [(u[0] + w[0]) / k2, (u[1] + w[1]) / k2];
  });
}

/** El contorno metido `d` metros. */
export function inset(points: readonly Point[], d: number): Point[] {
  const m = miters(points);
  return points.map((p, k) => [p[0] + m[k][0] * d, p[1] + m[k][1] * d]);
}

/** Tapa de un contorno (con huecos) a la altura que diga `y`. */
export function cap(pen: Pen, points: readonly Point[], holes: readonly (readonly Point[])[], y: (x: number, z: number) => number, up: boolean, look: string, ao = 1): void {
  const all = [points, ...holes].flat();
  const loops = [points, ...holes].map((l) => l.map(([x, z]) => new THREE.Vector2(x, z)));
  sheet(pen, all.map(([x, z]) => P(x, y(x, z), z)), all, THREE.ShapeUtils.triangulateShape(loops[0], loops.slice(1)), up ? UP : DOWN, look, ao);
}

/** Un tramo recto o curvo de muro, medido desde su izquierda (visto de afuera). */
class Run {
  readonly length: number;
  private readonly cum: number[] = [0];

  constructor(
    private readonly points: readonly Point[],
    private readonly shift: readonly Point[],
    private readonly y0: number,
    private readonly y1: number,
    private readonly batter: number,
  ) {
    for (let k = 1; k < points.length; k++) this.cum.push(this.cum[k - 1] + Math.hypot(points[k][0] - points[k - 1][0], points[k][1] - points[k - 1][1]));
    this.length = this.cum[this.cum.length - 1];
  }

  /** Dónde se quiebra entre s0 y s1 (con las dos puntas). */
  cuts(s0: number, s1: number): number[] {
    return [s0, ...this.cum.slice(1, -1).filter((s) => s > s0 + 1e-3 && s < s1 - 1e-3), s1];
  }

  /** El punto a `s` de la izquierda y a la altura y, `out` metros por fuera del muro; `side` elige el lado en un quiebre. */
  at(s: number, y: number, out: number, side: 1 | -1 = 1): THREE.Vector3 {
    let e = 0;
    while (e < this.points.length - 2 && (side > 0 ? s >= this.cum[e + 1] - 1e-6 : s > this.cum[e + 1] + 1e-6)) e++;
    const [a, b] = [this.points[e], this.points[e + 1]];
    const l = this.cum[e + 1] - this.cum[e];
    const f = (s - this.cum[e]) / l;
    const lean = this.y1 > this.y0 ? (this.batter * (y - this.y0)) / (this.y1 - this.y0) : 0;
    const [ma, mb] = [this.shift[e], this.shift[e + 1]];
    const nx = -(b[1] - a[1]) / l;
    const nz = (b[0] - a[0]) / l;
    return P(a[0] + (b[0] - a[0]) * f + (ma[0] + (mb[0] - ma[0]) * f) * lean + nx * out, y, a[1] + (b[1] - a[1]) * f + (ma[1] + (mb[1] - ma[1]) * f) * lean + nz * out);
  }

  /** Pedazo de muro entre dos alturas. */
  wall(pen: Pen, s0: number, s1: number, y0: number, y1: number, out: number, look: string, ao = 1): void {
    const cuts = this.cuts(s0, s1);
    for (let k = 1; k < cuts.length; k++) {
      const [a, b] = [cuts[k - 1], cuts[k]];
      pen.quad(this.at(a, y0, out), this.at(b, y0, out, -1), this.at(b, y1, out, -1), this.at(a, y1, out), look, ao, [a, y0, b, y1]);
    }
  }

  /** Listón que sobresale: de `o0` a `o1` por fuera del muro, con sus cuatro cantos. */
  relief(pen: Pen, s0: number, s1: number, y0: number, y1: number, o0: number, o1: number, look: string, ends = true): void {
    this.wall(pen, s0, s1, y0, y1, o1, look);
    const cuts = this.cuts(s0, s1);
    for (let k = 1; k < cuts.length; k++) {
      const [a, b] = [cuts[k - 1], cuts[k]];
      pen.quad(this.at(a, y1, o1), this.at(b, y1, o1, -1), this.at(b, y1, o0, -1), this.at(a, y1, o0), look);
      pen.quad(this.at(a, y0, o0), this.at(b, y0, o0, -1), this.at(b, y0, o1, -1), this.at(a, y0, o1), look, 0.65);
    }
    if (!ends) return;
    pen.quad(this.at(s0, y0, o0), this.at(s0, y0, o1), this.at(s0, y1, o1), this.at(s0, y1, o0), look);
    pen.quad(this.at(s1, y0, o1, -1), this.at(s1, y0, o0, -1), this.at(s1, y1, o0, -1), this.at(s1, y1, o1, -1), look);
  }
}

interface Hole {
  s0: number;
  s1: number;
  y0: number;
  y1: number;
  style: OpeningStyle;
}

/** Los huecos de una hilera en un muro de largo `length` que arranca en `foot`. */
function holesOf(row: OpeningRow, length: number, foot: number, style: OpeningStyle): Hole[] {
  const [left, right] = Array.isArray(row.margin) ? row.margin : [row.margin ?? 0, row.margin ?? 0];
  const room = length - left - right;
  const n = row.at?.length ?? row.count ?? 1;
  const w = row.w ?? (room - (row.gap ?? 0) * (n - 1)) / n;
  return Array.from({ length: n }, (_, k) => {
    const c = row.at ? row.at[k] : row.w ? left + (room * (k + 0.5)) / n : left + w / 2 + k * (w + (row.gap ?? 0));
    return { s0: Math.max(c - w / 2, 0), s1: Math.min(c + w / 2, length), y0: foot + row.y, y1: foot + row.y + row.h, style };
  });
}

/** Un hueco: sus lados, lo que lo cierra, su marco y lo que lo rodea. */
function opening(pen: Pen, run: Run, h: Hole, wall: string): void {
  const { s0, s1, y0, y1, style: o } = h;
  const reveal = o.reveal ?? wall;
  const d = -o.depth;
  pen.quad(run.at(s0, y0, d), run.at(s0, y1, d), run.at(s0, y1, 0), run.at(s0, y0, 0), reveal, 0.75);
  pen.quad(run.at(s1, y0, d, -1), run.at(s1, y0, 0, -1), run.at(s1, y1, 0, -1), run.at(s1, y1, d, -1), reveal, 0.75);
  const cuts = run.cuts(s0, s1);
  for (let k = 1; k < cuts.length; k++) {
    const [a, b] = [cuts[k - 1], cuts[k]];
    pen.quad(run.at(a, y0, d), run.at(a, y0, 0), run.at(b, y0, 0, -1), run.at(b, y0, d, -1), reveal, 0.85);
    pen.quad(run.at(a, y1, d), run.at(b, y1, d, -1), run.at(b, y1, 0, -1), run.at(a, y1, 0), reveal, 0.5);
  }
  run.wall(pen, s0, s1, y0, y1, d, o.fill, 0.85);
  const fine = pen.at(new THREE.Matrix4(), true);
  if (o.frame) {
    const { look, size: [w, out], bars: [nx, ny] } = o.frame;
    run.relief(pen, s0, s1, y1 - w, y1, d, d + out, look, false);
    run.relief(pen, s0, s1, y0, y0 + w, d, d + out, look, false);
    run.relief(pen, s0, s0 + w, y0 + w, y1 - w, d, d + out, look);
    run.relief(pen, s1 - w, s1, y0 + w, y1 - w, d, d + out, look);
    for (let k = 1; k < nx; k++) {
      const c = s0 + ((s1 - s0) * k) / nx;
      run.relief(fine, c - w / 2, c + w / 2, y0 + w, y1 - w, d, d + out * 0.9, look);
    }
    for (let k = 1; k < ny; k++) {
      const c = y0 + ((y1 - y0) * k) / ny;
      run.relief(fine, s0 + w, s1 - w, c - w / 2, c + w / 2, d, d + out * 0.8, look);
    }
  }
  if (o.louvers) {
    const n = Math.max(1, Math.round((y1 - y0) / o.louvers.every));
    const step = (y1 - y0) / n;
    for (let k = 0; k < n; k++) {
      const y = y0 + k * step;
      const [a, b] = [s0, s1];
      fine.quad(run.at(a, y + step * 0.15, d + step * 0.9), run.at(b, y + step * 0.15, d + step * 0.9, -1), run.at(b, y + step * 0.95, d + 0.01, -1), run.at(a, y + step * 0.95, d + 0.01), o.louvers.look, 0.9);
    }
  }
  if (o.surround) {
    const { look, size: [w, out], sides = 'tlrb' } = o.surround;
    const [l, r] = [sides.includes('l') ? w : 0, sides.includes('r') ? w : 0];
    if (sides.includes('t')) run.relief(pen, s0 - l, s1 + r, y1, y1 + w, 0, out, look);
    if (sides.includes('b')) run.relief(pen, s0 - l, s1 + r, y0 - w, y0, 0, out, look);
    if (l) run.relief(pen, s0 - w, s0, y0, y1, 0, out, look);
    if (r) run.relief(pen, s1, s1 + w, y0, y1, 0, out, look);
  }
  if (o.sill) run.relief(pen, s0 - o.sill.size[2], s1 + o.sill.size[2], y0 - o.sill.size[0], y0, 0, o.sill.size[1], o.sill.look);
  if (o.lintel) run.relief(pen, s0 - o.lintel.size[2], s1 + o.lintel.size[2], y1, y1 + o.lintel.size[0], 0, o.lintel.size[1], o.lintel.look);
}

/** Muros con sus huecos, molduras y tapa. */
export function mass(pen: Pen, p: Mass, openings: Readonly<Record<string, OpeningStyle>>): void {
  const { points, run: ids, on } = outline(p.ring);
  const [y0, y1] = p.y;
  const n = points.length;
  const shift = miters(points);
  const batter = p.batter ?? 0;
  // Arranca en un quiebre, para no partir un arco.
  let first = 0;
  while (first < n && ids[(first + n - 1) % n] === ids[first]) first++;
  first %= n;
  for (let k = 0; k < n; ) {
    const e = (first + k) % n;
    let m = 1;
    while (k + m < n && ids[(e + m) % n] === ids[e]) m++;
    const line = Array.from({ length: m + 1 }, (_, i) => (e + i) % n);
    const run = new Run(line.map((i) => points[i]), line.map((i) => shift[i]), y0, y1, batter);
    k += m;
    const tag = on[e];
    const own = p.facades?.filter((f) => f.on === undefined || f.on === tag) ?? [];
    const holes = own.flatMap((f) => f.rows.flatMap((r) => holesOf(r, run.length, y0, openings[r.style] ?? missing(r.style))));
    const xs = [...new Set([0, run.length, ...holes.flatMap((h) => [h.s0, h.s1])])].sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++) {
      const [a, b] = [xs[i - 1], xs[i]];
      if (b - a < 1e-4) continue;
      const mid = (a + b) / 2;
      let y = y0;
      for (const h of holes.filter((h) => h.s0 < mid && h.s1 > mid).sort((g, h) => g.y0 - h.y0)) {
        if (h.y0 > y + 1e-4) run.wall(pen, a, b, y, h.y0, 0, p.wall);
        y = h.y1;
      }
      if (y < y1 - 1e-4) run.wall(pen, a, b, y, y1, 0, p.wall);
    }
    for (const h of holes) opening(pen, run, h, p.wall);
    for (const b of p.bands ?? []) {
      if (b.on !== undefined && b.on !== tag) continue;
      const out = b.size[2];
      run.relief(pen, -out, run.length + out, y0 + b.size[0], y0 + b.size[0] + b.size[1], 0, out, b.look, m === 1);
    }
  }
  if (p.bottom) cap(pen, points, [], () => y0, false, p.bottom, 0.6);
  const roof = inset(points, batter);
  if (p.parapet) {
    const { drop, thickness } = p.parapet;
    const inner = inset(roof, thickness);
    for (let k = 0; k < n; k++) {
      const [a, b, c, d] = [roof[k], roof[(k + 1) % n], inner[(k + 1) % n], inner[k]];
      pen.quad(P(a[0], y1, a[1]), P(b[0], y1, b[1]), P(c[0], y1, c[1]), P(d[0], y1, d[1]), p.wall);
      pen.quad(P(c[0], y1 - drop, c[1]), P(d[0], y1 - drop, d[1]), P(d[0], y1, d[1]), P(c[0], y1, c[1]), p.wall, 0.8);
    }
    if (p.top) cap(pen, inner, [], () => y1 - drop, true, p.top);
  } else if (p.top) cap(pen, roof, [], () => y1, true, p.top);
}

function missing(name: string): never {
  throw new Error(`Hueco desconocido en config/sites: ${name}`);
}

/** Losa con canto, plana o inclinada. */
export function slab(pen: Pen, p: Slab): void {
  const { points } = outline(p.ring);
  const [gx, gz] = p.slope ?? [0, 0];
  const lift = (x: number, z: number): number => x * gx + z * gz;
  const side = p.side ?? p.top;
  const bottom = p.bottom ?? side;
  const holes: Point[][] = p.hole ? [outline([{ rect: p.hole }]).points] : [];
  cap(pen, points, holes, (x, z) => p.y[1] + lift(x, z), true, p.top);
  cap(pen, points, holes, (x, z) => p.y[0] + lift(x, z), false, bottom, 0.65);
  const wall = (loop: readonly Point[], inward: boolean): void => {
    for (let k = 0; k < loop.length; k++) {
      const [a, b] = inward ? [loop[(k + 1) % loop.length], loop[k]] : [loop[k], loop[(k + 1) % loop.length]];
      const [la, lb] = [lift(a[0], a[1]), lift(b[0], b[1])];
      pen.quad(P(a[0], p.y[0] + la, a[1]), P(b[0], p.y[0] + lb, b[1]), P(b[0], p.y[1] + lb, b[1]), P(a[0], p.y[1] + la, a[1]), side);
    }
  };
  wall(points, false);
  for (const h of holes) wall(h, true);
}

/** Barra por una línea de puntos: platina o cuadrada (caras planas) o tubo redondo (con más de 4 lados). */
export function bar(pen: Pen, p: Bar): void {
  const path = p.path.map(v3);
  if (p.flat || (p.sides ?? 4) <= 4) {
    const [w, h] = p.flat ?? [(p.r ?? 0.02) * 2, (p.r ?? 0.02) * 2];
    for (let k = 1; k < path.length; k++) beam(pen, path[k - 1], path[k], w, h, p.look);
  } else tube(pen, path, p.r ?? 0.02, p.sides!, p.look);
}

/** Viga recta de sección w × h (h hacia arriba) entre dos puntos. */
export function beam(pen: Pen, a: THREE.Vector3, b: THREE.Vector3, w: number, h: number, look: string): void {
  const dir = new THREE.Vector3().subVectors(b, a).normalize();
  const side = Math.abs(dir.y) > 0.999 ? P(1, 0, 0) : new THREE.Vector3().crossVectors(dir, UP).normalize();
  const up = new THREE.Vector3().crossVectors(side, dir);
  const at = (q: THREE.Vector3, s: number, t: number): THREE.Vector3 => q.clone().addScaledVector(side, (s * w) / 2).addScaledVector(up, (t * h) / 2);
  const corners = [[1, -1], [1, 1], [-1, 1], [-1, -1]];
  const dirs = [side, up, side.clone().negate(), up.clone().negate()];
  for (let k = 0; k < 4; k++) {
    const [s0, t0] = corners[k];
    const [s1, t1] = corners[(k + 1) % 4];
    pen.facing(at(a, s0, t0), at(b, s0, t0), at(b, s1, t1), at(a, s1, t1), dirs[k], look, k === 3 ? 0.7 : 1);
  }
  // Las puntas de lo muy fino no se ven.
  if (Math.max(w, h) < 0.06) return;
  for (const [q, d] of [[a, dir.clone().negate()], [b, dir]] as const) pen.facing(at(q, 1, -1), at(q, 1, 1), at(q, -1, 1), at(q, -1, -1), d, look);
}

/** Tubo redondo por una línea de puntos, con los codos a bisel. */
export function tube(pen: Pen, path: readonly THREE.Vector3[], r: number, sides: number, look: string): void {
  const n = path.length;
  const position: number[] = [];
  const normal: number[] = [];
  const index: number[] = [];
  let side = new THREE.Vector3();
  for (let k = 0; k < n; k++) {
    const dir = new THREE.Vector3().subVectors(path[Math.min(k + 1, n - 1)], path[Math.max(k - 1, 0)]).normalize();
    // El mismo lado del punto anterior, llevado por el recorrido: el tubo no se retuerce.
    if (k === 0) side = (Math.abs(dir.y) > 0.99 ? P(1, 0, 0) : new THREE.Vector3().crossVectors(dir, UP)).normalize();
    side.addScaledVector(dir, -side.dot(dir)).normalize();
    const up = new THREE.Vector3().crossVectors(side, dir);
    const bend = k > 0 && k < n - 1 ? 1 / Math.max(Math.sqrt((1 + new THREE.Vector3().subVectors(path[k], path[k - 1]).normalize().dot(new THREE.Vector3().subVectors(path[k + 1], path[k]).normalize())) / 2), 0.5) : 1;
    for (let j = 0; j < sides; j++) {
      const a = (j / sides) * Math.PI * 2;
      const q = side.clone().multiplyScalar(Math.cos(a)).addScaledVector(up, Math.sin(a));
      normal.push(q.x, q.y, q.z);
      const at = path[k].clone().addScaledVector(q, r * (bend > 1.02 ? (1 + bend) / 2 : 1));
      position.push(at.x, at.y, at.z);
      if (k === 0) continue;
      const [i, i1] = [(k - 1) * sides + j, (k - 1) * sides + ((j + 1) % sides)];
      index.push(i, i1, i + sides, i1, i1 + sides, i + sides);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setIndex(index);
  pen.geometry(g, look);
}

/** Los puntos de un trazo (arcos y espirales, en tramos según su tamaño). */
export function trace(curve: Curve): Point[] {
  const out: Point[] = [];
  for (const item of curve) {
    if (Array.isArray(item)) out.push(item);
    else {
      const [cu, cy, r0, r1, from, to] = 'arc' in item ? [item.arc[0], item.arc[1], item.arc[2], item.arc[2], item.arc[3], item.arc[4]] : item.spiral;
      const n = Math.max(3, Math.ceil(Math.abs(to - from) / (Math.max(r0, r1) > 0.6 ? 11 : 24)));
      for (let k = 0; k <= n; k++) {
        const a = rad(from + ((to - from) * k) / n);
        const r = r0 + ((r1 - r0) * k) / n;
        out.push([cu + Math.cos(a) * r, cy + Math.sin(a) * r]);
      }
    }
  }
  return out;
}

/** Hierro forjado: los trazos de un motivo en un plano vertical. */
export function wire(pen: Pen, p: Wire, motifs: Readonly<Record<string, Curve[]>>): void {
  const own = pen.at(frame(p.at, p.turn ?? 0, p.lean ? [0, p.lean] : undefined));
  const s = p.scale ?? 1;
  const lines = p.lines ?? motifs[p.motif ?? ''];
  if (!lines) throw new Error(`Motivo desconocido en config/sites: ${p.motif}`);
  for (const line of lines) {
    const points = trace(line);
    for (const side of p.mirror ? [1, -1] : [1]) {
      const path = points.map(([u, y]) => P(u * s * side, y * s, 0));
      // Lo recto, en barra cuadrada; lo curvo, en un tubo de pocas caras: comparte los vértices de cada quiebre.
      if (path.length < 6 && (p.sides ?? 4) <= 4) for (let k = 1; k < path.length; k++) beam(own, path[k - 1], path[k], p.r * 2, p.r * 2, p.look);
      else tube(own, path, p.r * 1.15, p.sides ?? 4, p.look);
    }
  }
}

/** Reparte puntos por una línea quebrada: uno en cada vértice y los que hagan falta entre ellos. */
function along(path: readonly THREE.Vector3[], every: number): { at: THREE.Vector3; dir: THREE.Vector3 }[] {
  const out: { at: THREE.Vector3; dir: THREE.Vector3 }[] = [];
  for (let k = 1; k < path.length; k++) {
    const [a, b] = [path[k - 1], path[k]];
    const dir = new THREE.Vector3(b.x - a.x, 0, b.z - a.z).normalize();
    const n = Math.max(1, Math.round(a.distanceTo(b) / every));
    for (let i = k === 1 ? 0 : 1; i <= n; i++) out.push({ at: a.clone().lerp(b, i / n), dir });
  }
  return out;
}

/** Baranda de postes con tubos corridos, inclinada hacia afuera si lo pide. */
export function rail(pen: Pen, p: Rail): void {
  const path = p.path.map(v3);
  const closed = path[0].distanceTo(path[path.length - 1]) < 1e-3;
  const flat = path.map((q): Point => [q.x, q.z]);
  const m = miters(closed ? flat.slice(0, -1) : flat, closed);
  const lean = p.lean ?? 0;
  /** La línea corrida a la altura h, con la inclinación repartida en las esquinas. */
  const at = (h: number): THREE.Vector3[] => path.map((q, k) => {
    const [mx, mz] = m[k % m.length];
    const out = (lean * h) / p.height;
    return P(q.x - mx * out, q.y + h, q.z - mz * out);
  });
  const { size: [w, d], pair = 0 } = p.post;
  const posts = along(path, p.post.every);
  const tops = along(at(p.height), p.post.every);
  posts.forEach(({ at: foot, dir }, k) => {
    for (const s of pair ? [-pair / 2, pair / 2] : [0]) {
      const off = dir.clone().multiplyScalar(s);
      const [a, b] = [foot.clone().add(off), tops[Math.min(k, tops.length - 1)].at.clone().add(off)];
      const side = new THREE.Vector3().crossVectors(dir, UP);
      const c = (q: THREE.Vector3, i: number, j: number): THREE.Vector3 => q.clone().addScaledVector(dir, (i * w) / 2).addScaledVector(side, (j * d) / 2);
      pen.quad(c(a, -1, 1), c(a, 1, 1), c(b, 1, 1), c(b, -1, 1), p.post.look);
      pen.quad(c(a, 1, -1), c(a, -1, -1), c(b, -1, -1), c(b, 1, -1), p.post.look);
      pen.quad(c(a, 1, 1), c(a, 1, -1), c(b, 1, -1), c(b, 1, 1), p.post.look);
      pen.quad(c(a, -1, -1), c(a, -1, 1), c(b, -1, 1), c(b, -1, -1), p.post.look);
    }
  });
  const fine = pen.at(new THREE.Matrix4(), true);
  for (const h of p.lines.at) tube(fine, at(h), p.lines.r, 5, p.lines.look);
  if (p.cap) tube(pen, at(p.height), p.cap.r, 8, p.cap.look);
}

/** Escalera recta: huellas (con el hueco entre ellas) y zancas. */
export function stairs(pen: Pen, p: Stairs): void {
  const [a, b] = [v3(p.from), v3(p.to)];
  const run = new THREE.Vector3(b.x - a.x, 0, b.z - a.z);
  const length = run.length();
  const own = pen.at(frame(p.from, THREE.MathUtils.radToDeg(Math.atan2(run.z, run.x))));
  const rise = (b.y - a.y) / p.steps;
  const go = length / p.steps;
  for (let k = 0; k < p.steps; k++) {
    const top = (k + 1) * rise;
    if (p.solid) own.box((k + 0.5) * go, 0, 0, go, top, p.width, p.solid);
    own.box((k + 0.5) * go - p.tread.nosing / 2, top - p.tread.thickness, 0, go + p.tread.nosing, p.tread.thickness + (p.solid ? 0.004 : 0), p.width + (p.solid ? 0.02 : 0), p.tread.look);
  }
  if (p.stringer) {
    const [w, h] = p.stringer.size;
    for (const side of [-1, 1]) beam(own, P(-go * 0.4, rise * 0.4, (side * (p.width + w)) / 2), P(length, b.y - a.y, (side * (p.width + w)) / 2), w, h, p.stringer.look);
  }
}

/** Techo a dos aguas, a cuatro (con `hip`) o en bóveda rebajada, con su grosor y su canto. */
export function roof(pen: Pen, p: Roof): void {
  const [x0, z0, x1, z1] = p.rect;
  const n = p.kind === 'gable' ? 2 : (p.segments ?? 16);
  const across = p.along === 'x' ? z1 - z0 : x1 - x0;
  const long = p.along === 'x' ? x1 - x0 : z1 - z0;
  const R = (across * across) / 4 / (2 * p.rise) + p.rise / 2;
  const height = (t: number): number => (p.kind === 'gable' ? p.rise * (1 - Math.abs(2 * t - 1)) : Math.sqrt(Math.max(R * R - ((t - 0.5) * across) ** 2, 0)) - (R - p.rise));
  const at = (l: number, t: number, down: number): THREE.Vector3 => {
    const [h0, h1] = p.hip ?? [0, 0];
    const f = height(t) / p.rise;
    const u = h0 * f + l * (long - (h0 + h1) * f);
    const y = p.y + height(t) - down;
    return p.along === 'x' ? P(x0 + u, y, z0 + t * across) : P(x0 + t * across, y, z0 + u);
  };
  const T = p.thickness;
  const out = (l: number): THREE.Vector3 => (p.along === 'x' ? P(l ? 1 : -1, p.hip ? 0.5 : 0, 0) : P(0, p.hip ? 0.5 : 0, l ? 1 : -1));
  for (let k = 0; k < n; k++) {
    const [t0, t1] = [k / n, (k + 1) / n];
    pen.facing(at(0, t0, 0), at(1, t0, 0), at(1, t1, 0), at(0, t1, 0), UP, p.top);
    pen.facing(at(0, t0, T), at(1, t0, T), at(1, t1, T), at(0, t1, T), DOWN, p.bottom, 0.6);
    for (const l of [0, 1]) {
      if (p.hip?.[l]) continue;
      pen.facing(at(l, t0, T), at(l, t1, T), at(l, t1, 0), at(l, t0, 0), out(l), p.side);
    }
  }
  for (const l of [0, 1]) {
    if (!p.hip?.[l]) continue;
    // El faldón de la punta y su canto.
    pen.tri(at(l, 0, 0), at(l, 1, 0), at(l, 0.5, 0), UP, p.top);
    pen.tri(at(l, 0, T), at(l, 1, T), at(l, 0.5, T), DOWN, p.bottom, 0.6);
    pen.facing(at(l, 0, T), at(l, 1, T), at(l, 1, 0), at(l, 0, 0), out(l).setY(0), p.side);
  }
  for (const t of [0, 1]) pen.facing(at(0, t, T), at(1, t, T), at(1, t, 0), at(0, t, 0), p.along === 'x' ? P(0, 0, t ? 1 : -1) : P(t ? 1 : -1, 0, 0), p.side);
}

/** Lo que encierra un trazo, en puntos y siempre en el mismo sentido (antihorario visto de frente). */
function loop(curve: Curve, back = false): Point[] {
  const points = trace(curve).filter((q, k, all) => k === 0 || Math.hypot(q[0] - all[k - 1][0], q[1] - all[k - 1][1]) > 1e-4);
  if (Math.hypot(points[0][0] - points[points.length - 1][0], points[0][1] - points[points.length - 1][1]) < 1e-4) points.pop();
  return THREE.ShapeUtils.area(points.map(([x, y]) => new THREE.Vector2(x, y))) > 0 === back ? points.reverse() : points;
}

/** Una cara plana de varios triángulos, que comparten sus vértices; mira hacia `hint`. */
function sheet(pen: Pen, points: readonly THREE.Vector3[], uv: readonly Point[], triangles: readonly (readonly number[])[], hint: THREE.Vector3, look: string, ao: number): void {
  const [a, b, c] = triangles.find(([p, q, r]) => Math.abs((uv[q][0] - uv[p][0]) * (uv[r][1] - uv[p][1]) - (uv[r][0] - uv[p][0]) * (uv[q][1] - uv[p][1])) > 1e-7) ?? [0, 0, 0];
  if (a === b) return;
  const n = new THREE.Vector3().crossVectors(points[b].clone().sub(points[a]), points[c].clone().sub(points[a])).normalize();
  const back = n.dot(hint) < 0;
  if (back) n.negate();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(points.flatMap((p) => [p.x, p.y, p.z]), 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(points.flatMap(() => [n.x, n.y, n.z]), 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv.flat(), 2));
  g.setIndex(triangles.flatMap(([p, q, r]) => (back ? [p, r, q] : [p, q, r])));
  pen.geometry(g, look, ao);
}

/** Silueta con huecos en el plano (u, y): la cara a la profundidad z. */
function silhouette(pen: Pen, outer: readonly Point[], holes: readonly (readonly Point[])[], z: number, front: boolean, look: string, ao = 1): void {
  const all = [outer, ...holes].flat();
  const loops = [outer, ...holes].map((l) => l.map(([x, y]) => new THREE.Vector2(x, y)));
  sheet(pen, all.map(([x, y]) => P(x, y, z)), all, THREE.ShapeUtils.triangulateShape(loops[0], loops.slice(1)), P(0, 0, front ? 1 : -1), look, ao);
}

/** El canto de una silueta entre dos profundidades. */
function edge(pen: Pen, points: readonly Point[], z0: number, z1: number, look: string, ao = 1): void {
  for (let k = 0; k < points.length; k++) {
    const [a, b] = [points[k], points[(k + 1) % points.length]];
    pen.quad(P(a[0], a[1], z1), P(a[0], a[1], z0), P(b[0], b[1], z0), P(b[0], b[1], z1), look, ao);
  }
}

/** Chapa vertical: mira hacia la derecha de su rumbo y su grosor va para atrás. */
export function plate(pen: Pen, p: Plate): void {
  const own = pen.at(frame(p.at, p.turn ?? 0));
  const outer = loop(p.outline);
  const holes = (p.holes ?? []).map((h) => loop(h, true));
  silhouette(own, outer, holes, 0, true, p.face);
  if (!p.thickness) return;
  silhouette(own, outer, holes, -p.thickness, false, p.back ?? p.face);
  edge(own, outer, -p.thickness, 0, p.edge);
  for (const h of holes) edge(own, h, -p.thickness, 0, p.edge, 0.75);
}

/** Cuerpo de revolución: redondo con normales suaves (y filo donde el perfil quiebra), o de caras planas. */
export function turned(pen: Pen, p: Turned): void {
  const own = pen.at(frame(p.at, p.turn ?? 0));
  const [from, to] = p.sweep ?? [0, 360];
  const ring = (r: number, y: number, k: number): THREE.Vector3 => {
    const a = rad(from + ((to - from) * k) / p.sides);
    return P(Math.cos(a) * r, y, Math.sin(a) * r);
  };
  const { profile } = p;
  if (p.flat) {
    for (let j = 1; j < profile.length; j++) {
      const [[r0, y0], [r1, y1]] = [profile[j - 1], profile[j]];
      const width = 2 * Math.max(r0, r1) * Math.sin(rad(to - from) / p.sides / 2);
      const up = Math.hypot(r1 - r0, y1 - y0);
      for (let k = 0; k < p.sides; k++) {
        if (r0 < 1e-4) own.tri(ring(r0, y0, k), ring(r1, y1, k), ring(r1, y1, k + 1), ring(1, r1 > r0 ? y0 - 9 : y1 + 9, k + 0.5), p.look);
        else own.quad(ring(r0, y0, k + 1), ring(r0, y0, k), ring(r1, y1, k), ring(r1, y1, k + 1), p.look, 1, [k * width, j * up, (k + 1) * width, (j + 1) * up]);
      }
    }
    return;
  }
  const slope = (j: number): Point => {
    const [a, b] = [profile[j - 1], profile[j]];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[1] - a[1]) / l, -(b[0] - a[0]) / l];
  };
  const position: number[] = [];
  const normal: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const wide = Math.max(...profile.map((q) => q[0]));
  const crease = (j: number): boolean => {
    if (j <= 0 || j >= profile.length - 1) return true;
    const [n, o] = [slope(j), slope(j + 1)];
    return n[0] * o[0] + n[1] * o[1] <= 0.8;
  };
  let run = 0;
  for (let j = 0; j < profile.length; j++) {
    if (j > 0) run += Math.hypot(profile[j][0] - profile[j - 1][0], profile[j][1] - profile[j - 1][1]);
    // Donde el perfil quiebra van dos anillos, cada uno con la normal de su lado; si no, uno con la del medio.
    const sides = crease(j) ? [j > 0 ? slope(j) : null, j < profile.length - 1 ? slope(j + 1) : null] : [slope(j).map((v, c) => (v + slope(j + 1)[c]) / 2) as Point];
    if (j > 0) {
      const [low, high] = [position.length / 3 - p.sides - 1, position.length / 3];
      for (let k = 0; k < p.sides; k++) index.push(low + k, high + k, low + k + 1, low + k + 1, high + k, high + k + 1);
    }
    for (const m of sides) {
      if (!m) continue;
      for (let k = 0; k <= p.sides; k++) {
        const v = ring(1, 0, k);
        position.push(v.x * profile[j][0], profile[j][1], v.z * profile[j][0]);
        normal.push(v.x * m[0], m[1], v.z * m[0]);
        uv.push((k / p.sides) * rad(to - from) * wide, run);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  own.geometry(g, p.look);
}

/** Lona tensada o cascarón entre cuatro esquinas. */
export function sail(pen: Pen, p: Sail): void {
  const [a, b, c, d] = p.corners.map(v3);
  const [nu, nv] = p.grid;
  const bow = (p.bow ?? 0) * 4;
  const at = (s: number, t: number, down = 0): THREE.Vector3 => {
    const [u, v] = [s + bow * t * (1 - t) * (1 - 2 * s), t + bow * s * (1 - s) * (1 - 2 * t)];
    const q = a.clone().multiplyScalar((1 - u) * (1 - v)).addScaledVector(b, u * (1 - v)).addScaledVector(c, u * v).addScaledVector(d, (1 - u) * v);
    q.y += p.sag[0] * 4 * u * (1 - u) + p.sag[1] * 4 * v * (1 - v) - down;
    return q;
  };
  for (const [down, look, up] of [[0, p.look, true], [0.015, p.under ?? p.look, false]] as const) {
    const position: number[] = [];
    const uv: number[] = [];
    const index: number[] = [];
    for (let j = 0; j <= nv; j++) {
      for (let i = 0; i <= nu; i++) {
        const q = at(i / nu, j / nv, down);
        position.push(q.x, q.y, q.z);
        uv.push((i / nu) * a.distanceTo(b), (j / nv) * a.distanceTo(d));
      }
    }
    // Que mire hacia arriba (o hacia abajo) sin importar cómo vengan las esquinas.
    const turn = new THREE.Vector3().crossVectors(b.clone().sub(a), d.clone().sub(a)).y > 0 === up;
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const k = j * (nu + 1) + i;
        const [k1, k2, k3] = [k + 1, k + nu + 2, k + nu + 1];
        if (turn) index.push(k, k1, k2, k, k2, k3);
        else index.push(k, k2, k1, k, k3, k2);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(index);
    g.computeVertexNormals();
    pen.geometry(g, look, up ? 1 : 0.8);
  }
  const line = (n: number, q: (t: number) => THREE.Vector3): THREE.Vector3[] => Array.from({ length: n + 1 }, (_, k) => q(k / n));
  if (p.frame) {
    const { look, size: [w, h] } = p.frame;
    for (const path of [line(nu, (t) => at(t, 0)), line(nv, (t) => at(1, t)), line(nu, (t) => at(t, 1)), line(nv, (t) => at(0, t))]) {
      for (let k = 1; k < path.length; k++) beam(pen, path[k - 1], path[k], w, h, look);
    }
  }
  if (p.ribs) {
    const { look, r, count: [cu, cv] } = p.ribs;
    for (let k = 1; k <= cu; k++) tube(pen, line(nv, (t) => at(k / (cu + 1), t, r + 0.02)), r, 5, look);
    for (let k = 1; k <= cv; k++) tube(pen, line(nu, (t) => at(t, k / (cv + 1), r + 0.02)), r, 5, look);
  }
}

/** Una letra: su ancho y sus siluetas (contorno y huecos), con el alto de la mayúscula en 1. */
export interface Glyph {
  w: number;
  shapes: { o: Point[]; h?: Point[][] }[];
}

const pull = (points: readonly Point[], d: number): Point[] => {
  // Contorno antihorario: hacia adentro es a la izquierda del recorrido.
  const m = miters(points);
  return points.map((q, k) => [q[0] - m[k][0] * d, q[1] - m[k][1] * d]);
};

/** Letras con volumen, en fila o alrededor de un cilindro. */
export function letters(pen: Pen, p: Letters, glyphs: Readonly<Record<string, Glyph>>): void {
  const gap = p.spacing ?? 0.12;
  const list = [...p.text].map((c) => (c === ' ' ? { w: 0.3, shapes: [] } : (glyphs[c] ?? missing(`letra «${c}»`))));
  const total = list.reduce((s, g) => s + g.w, 0) + gap * (list.length - 1);
  let u = p.align === 'left' ? 0 : -total / 2;
  const row = pen.at(frame(p.at, p.turn ?? 0));
  for (const g of list) {
    const c = (u + g.w / 2) * p.height;
    let own = row.at(frame([c, 0, 0]));
    if (p.curve) {
      const [cx, cz, r] = p.curve;
      const a = Math.atan2(p.at[2] - cz, p.at[0] - cx) - c / r;
      own = pen.at(frame([cx + Math.cos(a) * r, p.at[1], cz + Math.sin(a) * r], THREE.MathUtils.radToDeg(a) - 90));
    }
    const size = (points: readonly Point[], back: boolean): Point[] => loop(points.map(([x, y]): Point => [(x - g.w / 2) * p.height, y * p.height]), back);
    for (const s of g.shapes) {
      const outer = size(s.o, false);
      const holes = (s.h ?? []).map((h) => size(h, true));
      // Las pintadas (de un par de centímetros o menos) no muestran su canto.
      if (p.depth > 0.02) {
        edge(own, outer, 0, p.depth, p.side);
        for (const h of holes) edge(own, h, 0, p.depth, p.side, 0.75);
      }
      if (!p.flush) silhouette(own, outer, holes, 0, false, p.side);
      if (!p.rim) {
        silhouette(own, outer, holes, p.depth, true, p.face);
        continue;
      }
      // El marco: un filo alrededor, y la cara encendida un poco más adentro.
      const [w, deep] = p.rim;
      const loops = [outer, ...holes];
      const inner = loops.map((l) => pull(l, w));
      loops.forEach((l, i) => {
        for (let k = 0; k < l.length; k++) {
          const k1 = (k + 1) % l.length;
          own.facing(P(l[k][0], l[k][1], p.depth), P(l[k1][0], l[k1][1], p.depth), P(inner[i][k1][0], inner[i][k1][1], p.depth), P(inner[i][k][0], inner[i][k][1], p.depth), P(0, 0, 1), p.side);
        }
        edge(own, [...inner[i]].reverse(), p.depth - deep, p.depth, p.side, 0.8);
      });
      silhouette(own, inner[0], inner.slice(1), p.depth - deep, true, p.face);
    }
    u += g.w + gap;
  }
}

/** Azar repetible. */
function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

/** Maceta alargada con hojas de espada: cada hoja, dos caras quebradas al medio. */
export function blades(pen: Pen, p: Blades): void {
  const own = pen.at(frame(p.at, p.turn ?? 0));
  const [w, h, d] = p.size;
  const next = random(Math.round(Math.abs(p.at[0] * 1000 + p.at[2] * 77)) + 7);
  const foot = 0.86;
  for (const [s, y0, y1, k0, k1, look, up] of [[1, 0, h, foot, 1, p.pot, true], [1, h, h - 0.05, 0.92, 0.9, p.pot, false]] as const) {
    const c = (sx: number, sz: number, y: number, k: number): THREE.Vector3 => P((sx * w * k * s) / 2, y, (sz * d * k) / 2);
    for (const [ax, az, bx, bz] of [[-1, 1, 1, 1], [1, 1, 1, -1], [1, -1, -1, -1], [-1, -1, -1, 1]]) {
      const out = P(ax + bx, 0, az + bz).multiplyScalar(up ? 1 : -1);
      own.facing(c(ax, az, y0, k0), c(bx, bz, y0, k0), c(bx, bz, y1, k1), c(ax, az, y1, k1), out, look);
      if (up) own.facing(c(ax, az, h, 1), c(bx, bz, h, 1), c(bx, bz, h, 0.92), c(ax, az, h, 0.92), UP, look);
    }
  }
  own.quad(P(-w * 0.46, h - 0.05, d * 0.46), P(w * 0.46, h - 0.05, d * 0.46), P(w * 0.46, h - 0.05, -d * 0.46), P(-w * 0.46, h - 0.05, -d * 0.46), p.soil);
  for (let k = 0; k < p.leaves; k++) {
    const x = (next() - 0.5) * w * 0.84;
    const z = (next() - 0.5) * d * 0.66;
    const tall = p.leaf.height[0] + (p.leaf.height[1] - p.leaf.height[0]) * next();
    const lean = P((x / w) * 0.35 + (next() - 0.5) * 0.16, 0, (z / d) * 0.3 + (next() - 0.5) * 0.16);
    const a = next() * Math.PI;
    const side = P(Math.cos(a), 0, Math.sin(a)).multiplyScalar(p.leaf.width / 2);
    const look = p.looks[k % p.looks.length];
    const spine = (t: number): THREE.Vector3 => P(x + lean.x * tall * t * t, h - 0.05 + tall * t, z + lean.z * tall * t * t);
    const [b0, m0, t0] = [spine(0), spine(0.55), spine(1)];
    const out = new THREE.Vector3().crossVectors(side, UP);
    for (const s of [1, -1]) {
      const hint = out.clone().multiplyScalar(s);
      own.facing(b0.clone().addScaledVector(side, -0.7), b0.clone().addScaledVector(side, 0.7), m0.clone().add(side), m0.clone().sub(side), hint, look, 0.75);
      own.tri(m0.clone().sub(side), m0.clone().add(side), t0, hint, look);
    }
  }
}
