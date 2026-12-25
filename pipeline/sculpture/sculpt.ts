/**
 * Esculpir por distancias (lo usa build_statues.ts): cada pieza es una función que dice a cuántos metros
 * queda un punto de su superficie (negativo adentro). Se suman, se restan y se funden entre ellas, y al final
 * `polygonize` saca la malla. Las unidades son metros.
 */
import { MeshoptSimplifier } from 'meshoptimizer';

export type Vec = [number, number, number];
export type Sdf = (x: number, y: number, z: number) => number;
export interface Mesh { position: Float32Array; normal: Float32Array; index: Uint32Array }

export const clamp = (v: number, lo = 0, hi = 1): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
/** De 0 en `a` a 1 en `b` (que puede ser menor), suave. */
export const step = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
export const add = (a: Vec, b: Vec, s = 1): Vec => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const unit = (a: Vec): Vec => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const mix = (a: Vec, b: Vec, t: number): Vec => add([a[0] * (1 - t), a[1] * (1 - t), a[2] * (1 - t)], b, t);

/** Unión y resta fundidas en `k` metros. */
export const smin = (a: number, b: number, k: number): number => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
};
export const smax = (a: number, b: number, k: number): number => -smin(-a, -b, k);

/** Valor entre los puntos [x, a, b…] de una tabla ordenada por x. */
export function table(rows: readonly (readonly number[])[], x: number): number[] {
  let k = 0;
  while (k < rows.length - 2 && rows[k + 1][0] < x) k++;
  const [p, q] = [rows[k], rows[Math.min(k + 1, rows.length - 1)]];
  const t = q === p ? 0 : step(0, 1, (x - p[0]) / (q[0] - p[0]));
  return p.slice(1).map((v, c) => lerp(v, q[c + 1], t));
}

/** Tubo de a hasta b, de radio ra a rb. */
export const tube = (a: Vec, b: Vec, ra: number, rb = ra): Sdf => {
  const d = add(b, a, -1);
  const l2 = dot(d, d) || 1e-9;
  return (x, y, z) => {
    const t = clamp(((x - a[0]) * d[0] + (y - a[1]) * d[1] + (z - a[2]) * d[2]) / l2);
    return Math.hypot(x - a[0] - d[0] * t, y - a[1] - d[1] * t, z - a[2] - d[2] * t) - ra - (rb - ra) * t;
  };
};

/** Tubo que pasa por varios puntos. */
export const rope = (points: Vec[], r: number, end = r): Sdf => {
  const parts = points.slice(1).map((p, k) => tube(points[k], p, lerp(r, end, k / (points.length - 1)), lerp(r, end, (k + 1) / (points.length - 1))));
  return (x, y, z) => {
    let d = Infinity;
    for (const part of parts) d = Math.min(d, part(x, y, z));
    return d;
  };
};

/** Marco local: origen y tres ejes de largo 1. */
export interface Frame { o: Vec; x: Vec; y: Vec; z: Vec }
export const frame = (o: Vec, front: Vec, up: Vec): Frame => {
  const x = unit(front);
  const z = unit(cross(x, up));
  return { o, x, y: cross(z, x), z };
};
export const into = (f: Frame, x: number, y: number, z: number): Vec => {
  const p: Vec = [x - f.o[0], y - f.o[1], z - f.o[2]];
  return [dot(p, f.x), dot(p, f.y), dot(p, f.z)];
};
export const out = (f: Frame, p: Vec): Vec => add(add(add(f.o, f.x, p[0]), f.y, p[1]), f.z, p[2]);
export const within = (f: Frame, s: Sdf): Sdf => (x, y, z) => s(...into(f, x, y, z));

export const ellipsoid = (c: Vec, r: Vec): Sdf => (x, y, z) => {
  const [a, b, d] = [x - c[0], y - c[1], z - c[2]];
  const k0 = Math.hypot(a / r[0], b / r[1], d / r[2]);
  if (k0 < 1e-6) return -Math.min(...r);
  const k1 = Math.hypot(a / (r[0] * r[0]), b / (r[1] * r[1]), d / (r[2] * r[2]));
  return (k0 * (k0 - 1)) / k1;
};
export const box = (c: Vec, h: Vec, r = 0): Sdf => (x, y, z) => {
  const [a, b, d] = [Math.abs(x - c[0]) - h[0] + r, Math.abs(y - c[1]) - h[1] + r, Math.abs(z - c[2]) - h[2] + r];
  return Math.hypot(Math.max(a, 0), Math.max(b, 0), Math.max(d, 0)) + Math.min(Math.max(a, b, d), 0) - r;
};
/** Rosca con el eje en y. */
export const ring = (c: Vec, R: number, r: number, squash = 1): Sdf => (x, y, z) =>
  Math.hypot(Math.hypot(x - c[0], (z - c[2]) * squash) - R, y - c[1]) - r;

const hash = (x: number, y: number, z: number): number => {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
/** Ruido suave en −1…1. */
export function noise(x: number, y: number, z: number): number {
  const [i, j, k] = [Math.floor(x), Math.floor(y), Math.floor(z)];
  const s = (t: number): number => t * t * (3 - 2 * t);
  const [u, v, w] = [s(x - i), s(y - j), s(z - k)];
  const at = (a: number, b: number, c: number): number => hash(i + a, j + b, k + c);
  const plane = (c: number): number => lerp(lerp(at(0, 0, c), at(1, 0, c), u), lerp(at(0, 1, c), at(1, 1, c), u), v);
  return lerp(plane(0), plane(1), w) * 2 - 1;
}

/** Una malla para preguntarle distancias y rayos: cajas anidadas. */
export class Shell {
  readonly mesh: Mesh;
  private readonly order: Uint32Array;
  private boxes: Float64Array;
  private nodes: Int32Array;

  constructor(mesh: Mesh) {
    this.mesh = mesh;
    const n = mesh.index.length / 3;
    this.order = Uint32Array.from({ length: n }, (_, k) => k);
    const center = new Float32Array(n * 3);
    for (let t = 0; t < n; t++) for (let c = 0; c < 3; c++) center[t * 3 + c] = (this.at(t, 0, c) + this.at(t, 1, c) + this.at(t, 2, c)) / 3;
    const boxes: number[] = [];
    const nodes: number[] = [];
    const build = (from: number, to: number): number => {
      const id = nodes.length / 3;
      const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (let k = from; k < to; k++) for (let v = 0; v < 3; v++) for (let c = 0; c < 3; c++) {
        const p = this.at(this.order[k], v, c);
        b[c] = Math.min(b[c], p);
        b[c + 3] = Math.max(b[c + 3], p);
      }
      boxes.push(...b);
      nodes.push(-1, from, to);
      if (to - from > 4) {
        const axis = [0, 1, 2].sort((p, q) => b[q + 3] - b[q] - b[p + 3] + b[p])[0];
        this.order.subarray(from, to).sort((p, q) => center[p * 3 + axis] - center[q * 3 + axis]);
        const mid = (from + to) >> 1;
        build(from, mid);
        nodes[id * 3] = build(mid, to);
      }
      return id;
    };
    build(0, n);
    [this.boxes, this.nodes] = [Float64Array.from(boxes), Int32Array.from(nodes)];
  }

  private at(t: number, v: number, c: number): number {
    return this.mesh.position[this.mesh.index[t * 3 + v] * 3 + c];
  }

  private away(id: number, x: number, y: number, z: number): number {
    const b = this.boxes;
    const o = id * 6;
    const dx = Math.max(b[o] - x, 0, x - b[o + 3]);
    const dy = Math.max(b[o + 1] - y, 0, y - b[o + 4]);
    const dz = Math.max(b[o + 2] - z, 0, z - b[o + 5]);
    return dx * dx + dy * dy + dz * dz;
  }

  /** Distancia con signo (el lado sale de la normal del punto más cercano), hasta `reach` m. */
  distance(x: number, y: number, z: number, reach = 1): number {
    let best = reach * reach;
    let sign = 1;
    const { position: P, normal: N, index: I } = this.mesh;
    const visit = (id: number): void => {
      const right = this.nodes[id * 3];
      if (right < 0) {
        for (let k = this.nodes[id * 3 + 1]; k < this.nodes[id * 3 + 2]; k++) {
          const t = this.order[k] * 3;
          const a = I[t] * 3;
          const b = I[t + 1] * 3;
          const c = I[t + 2] * 3;
          closest(P, a, b, c, x, y, z);
          const u = W[0];
          const v = W[1];
          const w = W[2];
          const qx = P[a] * u + P[b] * v + P[c] * w;
          const qy = P[a + 1] * u + P[b + 1] * v + P[c + 1] * w;
          const qz = P[a + 2] * u + P[b + 2] * v + P[c + 2] * w;
          const d = (x - qx) ** 2 + (y - qy) ** 2 + (z - qz) ** 2;
          if (d >= best) continue;
          best = d;
          const side = (x - qx) * (N[a] * u + N[b] * v + N[c] * w) + (y - qy) * (N[a + 1] * u + N[b + 1] * v + N[c + 1] * w) + (z - qz) * (N[a + 2] * u + N[b + 2] * v + N[c + 2] * w);
          sign = side < 0 ? -1 : 1;
        }
        return;
      }
      const dl = this.away(id + 1, x, y, z);
      const dr = this.away(right, x, y, z);
      const left = dl < dr;
      if ((left ? dl : dr) < best) visit(left ? id + 1 : right);
      if ((left ? dr : dl) < best) visit(left ? right : id + 1);
    };
    visit(0);
    return sign * Math.sqrt(best);
  }

  /** A qué distancia choca un rayo (Infinity si no choca) y con qué triángulo. */
  hit(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, far = Infinity): { t: number; tri: number; u: number; v: number } {
    const best = { t: far, tri: -1, u: 0, v: 0 };
    const stack = [0];
    const { position: P, index: I } = this.mesh;
    while (stack.length) {
      const id = stack.pop()!;
      const o = id * 6;
      const b = this.boxes;
      let [t0, t1] = [0, best.t];
      for (const [c, p, d] of [[0, ox, dx], [1, oy, dy], [2, oz, dz]] as const) {
        const inv = 1 / (d || 1e-12);
        const [n, f] = inv < 0 ? [(b[o + c + 3] - p) * inv, (b[o + c] - p) * inv] : [(b[o + c] - p) * inv, (b[o + c + 3] - p) * inv];
        t0 = Math.max(t0, n);
        t1 = Math.min(t1, f);
      }
      if (t0 > t1) continue;
      const right = this.nodes[id * 3];
      if (right >= 0) {
        stack.push(id + 1, right);
        continue;
      }
      for (let k = this.nodes[id * 3 + 1]; k < this.nodes[id * 3 + 2]; k++) {
        const t = this.order[k] * 3;
        const [a, q, c] = [I[t] * 3, I[t + 1] * 3, I[t + 2] * 3];
        const e: Vec = [P[q] - P[a], P[q + 1] - P[a + 1], P[q + 2] - P[a + 2]];
        const g: Vec = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
        const h = cross([dx, dy, dz], g);
        const det = dot(e, h);
        if (Math.abs(det) < 1e-14) continue;
        const s: Vec = [ox - P[a], oy - P[a + 1], oz - P[a + 2]];
        const u = dot(s, h) / det;
        const r = cross(s, e);
        const v = (dx * r[0] + dy * r[1] + dz * r[2]) / det;
        if (u < 0 || v < 0 || u + v > 1) continue;
        const at = dot(g, r) / det;
        if (at > 1e-5 && at < best.t) Object.assign(best, { t: at, tri: this.order[k], u, v });
      }
    }
    return best;
  }
}

/** Pesos (en `W`) del punto del triángulo a-b-c más cercano a (x, y, z). Sin crear listas: se llama millones de veces. */
const W = new Float64Array(3);
function closest(P: Float32Array, a: number, b: number, c: number, x: number, y: number, z: number): void {
  const ax = P[a], ay = P[a + 1], az = P[a + 2], bx = P[b], by = P[b + 1], bz = P[b + 2], cx = P[c], cy = P[c + 1], cz = P[c + 2];
  const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
  const d1 = ux * (x - ax) + uy * (y - ay) + uz * (z - az);
  const d2 = vx * (x - ax) + vy * (y - ay) + vz * (z - az);
  const set = (p: number, q: number, r: number): void => {
    W[0] = p;
    W[1] = q;
    W[2] = r;
  };
  if (d1 <= 0 && d2 <= 0) return set(1, 0, 0);
  const d3 = ux * (x - bx) + uy * (y - by) + uz * (z - bz);
  const d4 = vx * (x - bx) + vy * (y - by) + vz * (z - bz);
  if (d3 >= 0 && d4 <= d3) return set(0, 1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return set(1 - d1 / (d1 - d3), d1 / (d1 - d3), 0);
  const d5 = ux * (x - cx) + uy * (y - cy) + uz * (z - cz);
  const d6 = vx * (x - cx) + vy * (y - cy) + vz * (z - cz);
  if (d6 >= 0 && d5 <= d6) return set(0, 0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return set(1 - d2 / (d2 - d6), 0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + d5 - d6);
    return set(0, 1 - w, w);
  }
  const sum = 1 / (va + vb + vc);
  set(1 - (vb + vc) * sum, vb * sum, vc * sum);
}

/**
 * La malla de la superficie de `sdf` dentro de la caja, con celdas de `cell` m (un vértice por celda, en el
 * promedio de sus cruces). `slack`: cuánto exagera la función una distancia, para no saltarse nada.
 */
export function polygonize(sdf: Sdf, min: Vec, max: Vec, cell: number, slack = 1.6): Mesh {
  const B = 8;
  const size = [0, 1, 2].map((c) => Math.ceil((max[c] - min[c]) / cell / B) * B + 1);
  const [nx, ny, nz] = size;
  const field = new Float32Array(nx * ny * nz);
  const id = (i: number, j: number, k: number): number => (k * ny + j) * nx + i;
  const reach = (B * cell * Math.sqrt(3) * slack) / 2 + cell;
  for (let k = 0; k < nz - 1; k += B) for (let j = 0; j < ny - 1; j += B) for (let i = 0; i < nx - 1; i += B) {
    const c = sdf(min[0] + (i + B / 2) * cell, min[1] + (j + B / 2) * cell, min[2] + (k + B / 2) * cell);
    const near = Math.abs(c) < reach;
    for (let w = k; w <= k + B; w++) for (let v = j; v <= j + B; v++) for (let u = i; u <= i + B; u++) {
      const at = id(u, v, w);
      if (field[at] !== 0 && Math.abs(field[at]) < 9) continue;
      field[at] = near ? sdf(min[0] + u * cell, min[1] + v * cell, min[2] + w * cell) || 1e-7 : c < 0 ? -9 : 9;
    }
  }
  const vertexOf = new Map<number, number>();
  const position: number[] = [];
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((c) => [c & 1, (c >> 1) & 1, c >> 2]);
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const v = corners.map(([a, b, c]) => field[id(i + a, j + b, k + c)]);
    const inside = v.reduce((n, d) => n + (d < 0 ? 1 : 0), 0);
    if (!inside || inside === 8) continue;
    const p: Vec = [0, 0, 0];
    let n = 0;
    for (const [a, b] of edges) {
      if (v[a] < 0 === v[b] < 0) continue;
      const t = v[a] / (v[a] - v[b]);
      for (let c = 0; c < 3; c++) p[c] += lerp(corners[a][c], corners[b][c], t);
      n++;
    }
    vertexOf.set(id(i, j, k), position.length / 3);
    position.push(min[0] + (i + p[0] / n) * cell, min[1] + (j + p[1] / n) * cell, min[2] + (k + p[2] / n) * cell);
  }
  const index: number[] = [];
  for (const [at] of vertexOf) {
    const i = at % nx;
    const j = Math.floor(at / nx) % ny;
    const k = Math.floor(at / (nx * ny));
    if (!i || !j || !k) continue;
    const here = field[at] < 0;
    for (const [far, a, b] of [[id(i + 1, j, k), id(i, j - 1, k), id(i, j, k - 1)], [id(i, j + 1, k), id(i, j, k - 1), id(i - 1, j, k)], [id(i, j, k + 1), id(i - 1, j, k), id(i, j - 1, k)]]) {
      if (field[far] < 0 === here) continue;
      const quad = [at, a, a + b - at, b].map((c) => vertexOf.get(c)!);
      if (quad.some((v) => v === undefined)) continue;
      const [p, q, r, s] = here ? quad : [quad[0], quad[3], quad[2], quad[1]];
      index.push(p, q, r, p, r, s);
    }
  }
  const mesh = { position: Float32Array.from(position), normal: new Float32Array(position.length), index: Uint32Array.from(index) };
  settle(mesh, sdf, cell);
  straighten(mesh);
  return mesh;
}

/** Cada vértice a la superficie exacta, con su normal. */
function settle({ position: P, normal: N }: Mesh, sdf: Sdf, cell: number): void {
  const h = cell * 0.35;
  for (let v = 0; v < P.length; v += 3) {
    for (let round = 0; round < 2; round++) {
      const [x, y, z] = [P[v], P[v + 1], P[v + 2]];
      const g: Vec = [sdf(x + h, y, z) - sdf(x - h, y, z), sdf(x, y + h, z) - sdf(x, y - h, z), sdf(x, y, z + h) - sdf(x, y, z - h)];
      const l = Math.hypot(...g) || 1;
      if (!round) {
        const move = clamp((sdf(x, y, z) * 2 * h) / l, -cell * 0.5, cell * 0.5);
        for (let c = 0; c < 3; c++) P[v + c] -= (g[c] / l) * move;
      } else for (let c = 0; c < 3; c++) N[v + c] = g[c] / l;
    }
  }
}

/** Donde la función se dobla de golpe su normal miente: vale la de los triángulos. */
function straighten({ position: P, normal: N, index: I }: Mesh): void {
  const G = new Float32Array(P.length);
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [I[t], I[t + 1], I[t + 2]].map((v): Vec => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]);
    const g = cross(add(b, a, -1), add(c, a, -1));
    for (let k = 0; k < 3; k++) for (let i = 0; i < 3; i++) G[I[t + k] * 3 + i] += g[i];
  }
  for (let v = 0; v < P.length; v += 3) {
    const g = unit([G[v], G[v + 1], G[v + 2]]);
    if (dot(g, [N[v], N[v + 1], N[v + 2]]) < 0.6) N.set(g, v);
  }
}

/** La misma malla con unos `triangles`, cuidando los pliegues (por la normal). `keep` marca lo que pesa más (0…1 por vértice). */
export function reduce(mesh: Mesh, triangles: number, weight = 0.05): Mesh {
  if (mesh.index.length / 3 <= triangles) return mesh;
  let [index] = MeshoptSimplifier.simplifyWithAttributes(mesh.index, mesh.position, 3, mesh.normal, 3, [weight, weight, weight], null, triangles * 3, 1);
  if (index.length > triangles * 3.3) [index] = MeshoptSimplifier.simplifyWithAttributes(mesh.index, mesh.position, 3, mesh.normal, 3, [weight, weight, weight], null, triangles * 3, 1, ['Permissive', 'Prune']);
  return pack({ ...mesh, index });
}

/** Parte cada triángulo en cuatro y abomba los puntos nuevos según las normales: quita las facetas de un cuerpo de pocos triángulos. */
export function refine({ position, normal, index }: Mesh, rounds: number): Mesh {
  let [P, N, I] = [[...position], [...normal], [...index]];
  for (let round = 0; round < rounds; round++) {
    const made = new Map<string, number>();
    const mid = (a: number, b: number): number => {
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      const had = made.get(key);
      if (had !== undefined) return had;
      const [pa, pb, na, nb] = [P, P, N, N].map((list, k) => [0, 1, 2].map((c) => list[(k % 2 ? b : a) * 3 + c]) as Vec);
      const m = mix(pa, pb, 0.5);
      const [ha, hb] = [dot(add(m, pa, -1), na), dot(add(m, pb, -1), nb)];
      const p = mix(m, mix(add(m, na, -ha), add(m, nb, -hb), 0.5), 0.75);
      made.set(key, P.length / 3);
      P.push(...p);
      N.push(...unit(add(na, nb)));
      return P.length / 3 - 1;
    };
    const next: number[] = [];
    for (let t = 0; t < I.length; t += 3) {
      const [a, b, c] = [I[t], I[t + 1], I[t + 2]];
      const [d, e, f] = [mid(a, b), mid(b, c), mid(c, a)];
      next.push(a, d, f, d, b, e, f, e, c, d, e, f);
    }
    I = next;
  }
  return { position: Float32Array.from(P), normal: Float32Array.from(N), index: Uint32Array.from(I) };
}

/** Sin lo que no se ve desde afuera (dientes, fondo de los ojos): confunde a las distancias. */
export function outer(mesh: Mesh, rays = 40): Mesh {
  const shell = new Shell(mesh);
  const golden = Math.PI * (3 - Math.sqrt(5));
  const { position: P, normal: N, index: I } = mesh;
  const keep: number[] = [];
  for (let t = 0; t < I.length; t += 3) {
    const at = (list: Float32Array): Vec => [0, 1, 2].map((c) => (list[I[t] * 3 + c] + list[I[t + 1] * 3 + c] + list[I[t + 2] * 3 + c]) / 3) as Vec;
    const n = unit(at(N));
    const o = add(at(P), n, 0.0006);
    let free = 0;
    for (let k = 0; k < rays; k++) {
      const y = 1 - (2 * (k + 0.5)) / rays;
      const r = Math.sqrt(1 - y * y);
      const d: Vec = [r * Math.cos(k * golden), y, r * Math.sin(k * golden)];
      if (dot(d, n) > 0.05 && shell.hit(...o, ...d).tri < 0) free++;
    }
    if (free > 1) keep.push(I[t], I[t + 1], I[t + 2]);
  }
  return pack({ ...mesh, index: Uint32Array.from(keep) });
}

/** Una malla ya desplegada con menos triángulos: los puntos siguen siendo los mismos, así que sirve el mismo dibujo. */
export function thin<M extends Mesh & { uv: Float32Array }>(mesh: M, triangles: number, weight: number): Mesh & { uv: Float32Array } {
  const [index] = MeshoptSimplifier.simplifyWithAttributes(mesh.index, mesh.position, 3, mesh.normal, 3, [weight, weight, weight], null, triangles * 3, 1, ['Permissive']);
  const used = [...new Set(index)];
  const slot = new Map(used.map((v, k) => [v, k]));
  const take = (list: Float32Array, n: number): Float32Array => Float32Array.from(used.flatMap((v) => [...list.subarray(v * n, v * n + n)]));
  return { position: take(mesh.position, 3), normal: take(mesh.normal, 3), uv: take(mesh.uv, 2), index: index.map((v) => slot.get(v)!) };
}

/** Sin los triángulos que no ven nada de cielo. */
export function visible(mesh: Mesh, sky: Float32Array, least = 0.012): Mesh {
  const keep: number[] = [];
  for (let t = 0; t < mesh.index.length; t += 3) {
    const v = [...mesh.index.subarray(t, t + 3)];
    if (v.some((k) => sky[k] > least)) keep.push(...v);
  }
  return pack({ ...mesh, index: Uint32Array.from(keep) });
}

/** Solo los vértices que se usan. */
export function pack({ position, normal, index }: Mesh): Mesh {
  const slot = new Map<number, number>();
  const at = index.map((v) => {
    if (!slot.has(v)) slot.set(v, slot.size);
    return slot.get(v)!;
  });
  const [P, N] = [new Float32Array(slot.size * 3), new Float32Array(slot.size * 3)];
  for (const [from, to] of slot) {
    P.set(position.subarray(from * 3, from * 3 + 3), to * 3);
    N.set(normal.subarray(from * 3, from * 3 + 3), to * 3);
  }
  return { position: P, normal: N, index: at };
}

export function join(list: Mesh[]): Mesh {
  const vertices = list.reduce((n, m) => n + m.position.length, 0);
  const position = new Float32Array(vertices);
  const normal = new Float32Array(vertices);
  const index = new Uint32Array(list.reduce((n, m) => n + m.index.length, 0));
  let [v, i] = [0, 0];
  for (const m of list) {
    position.set(m.position, v);
    normal.set(m.normal, v);
    index.set(m.index.map((k) => k + v / 3), i);
    v += m.position.length;
    i += m.index.length;
  }
  return { position, normal, index };
}

/** Cuánto cielo ve cada vértice (0…1), con `rays` rayos de `far` m sobre la malla `around`. */
export function occlusion(mesh: Mesh, around: Shell, rays: number, far: number): Float32Array {
  const golden = Math.PI * (3 - Math.sqrt(5));
  const { position: P, normal: N } = mesh;
  return Float32Array.from({ length: P.length / 3 }, (_, v) => {
    const n: Vec = [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]];
    const a = unit(cross(n, Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
    const b = cross(n, a);
    const o: Vec = [P[v * 3] + n[0] * 0.006, P[v * 3 + 1] + n[1] * 0.006, P[v * 3 + 2] + n[2] * 0.006];
    let open = 0;
    let all = 0;
    for (let k = 0; k < rays; k++) {
      const r = Math.sqrt((k + 0.5) / rays);
      const phi = k * golden + v;
      const d = add(add(add([0, 0, 0], a, r * Math.cos(phi)), b, r * Math.sin(phi)), n, Math.sqrt(1 - r * r));
      // Lo que mira al suelo recibe menos que lo que mira al cielo.
      const w = 0.35 + 0.65 * clamp(d[1] * 0.5 + 0.6);
      all += w;
      const { t } = around.hit(...o, ...d, far);
      open += w * (t >= far ? 1 : (t / far) * 0.5);
    }
    return open / all;
  });
}
