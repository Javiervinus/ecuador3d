/**
 * Desplegar una malla en un dibujo cuadrado y copiarle encima el relieve de otra más fina (lo usa build_statues.ts):
 * se parte en retazos que miran para un lado, se acomodan sin pisarse, y en cada punto queda la normal de la malla
 * fina (en el espacio del modelo) y cuánto cielo ve.
 */
import { type Mesh, type Vec, type Shell, add, cross, dot, unit } from './sculpt.ts';

/** `scale`: cuánto más dibujo que al resto le toca a cada parte. */
export interface Part { mesh: Mesh; scale: number }
export interface Unwrapped extends Mesh { uv: Float32Array }
interface Chart { part: number; tris: number[]; x: Vec; y: Vec; min: [number, number]; size: [number, number]; at: [number, number] }

const GUTTER = 2;
const corner = ({ position: P, index: I }: Mesh, k: number): Vec => [P[I[k] * 3], P[I[k] * 3 + 1], P[I[k] * 3 + 2]];

function charts({ mesh, scale }: Part, part: number, texel: number): Chart[] {
  const n = mesh.index.length / 3;
  const normal: Vec[] = [];
  const area = new Float32Array(n);
  const byEdge = new Map<string, number[]>();
  const key = (p: Vec): string => p.map((v) => Math.round(v * 2e4)).join();
  for (let t = 0; t < n; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => corner(mesh, t * 3 + k));
    const g = cross(add(b, a, -1), add(c, a, -1));
    area[t] = Math.hypot(...g) / 2;
    normal.push(unit(g));
    const names = [a, b, c].map(key);
    for (let k = 0; k < 3; k++) {
      const e = [names[k], names[(k + 1) % 3]].sort().join('|');
      byEdge.set(e, [...(byEdge.get(e) ?? []), t]);
    }
  }
  const near: Set<number>[] = Array.from({ length: n }, () => new Set());
  for (const list of byEdge.values()) for (const a of list) for (const b of list) if (a !== b) near[a].add(b);
  const taken = new Int32Array(n).fill(-1);
  const list: Chart[] = [];
  const cell = (texel / scale) * 0.8;
  for (const seed of Array.from(area.keys()).sort((a, b) => area[b] - area[a])) {
    if (taken[seed] >= 0) continue;
    const z = normal[seed];
    // Promedio de los vecinos: el retazo mira hacia donde mira la zona, no hacia donde cae un triángulo.
    let ring = [seed];
    const seen = new Set(ring);
    for (let k = 0; k < 4; k++) ring = ring.flatMap((t) => [...near[t]].filter((u) => !seen.has(u) && taken[u] < 0 && dot(normal[u], z) > 0.3 && seen.add(u)));
    const face = unit([...seen].reduce<Vec>((s, t) => add(s, normal[t], area[t]), [0, 0, 0]));
    const axis = dot(face, z) > 0.55 ? face : z;
    const x = unit(cross(Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], axis));
    const y = cross(axis, x);
    const spot = new Map<string, number>();
    const tris: number[] = [];
    const queue = [seed];
    const waiting = new Set(queue);
    while (queue.length) {
      const t = queue.shift()!;
      if (dot(normal[t], axis) < 0.42) continue;
      // No se dobla sobre sí mismo: ninguna celda del dibujo la ocupan dos triángulos.
      const p = [0, 1, 2].map((k) => corner(mesh, t * 3 + k)).map((v) => [dot(v, x) / cell, dot(v, y) / cell]);
      const mine: string[] = [];
      let clash = 0;
      fill(p, 0.3, (i, j) => {
        const id = `${i},${j}`;
        if (spot.has(id)) clash++;
        else mine.push(id);
      });
      if (clash > 0 && clash >= mine.length * 0.15) continue;
      for (const id of mine) spot.set(id, t);
      taken[t] = list.length;
      tris.push(t);
      for (const u of near[t]) if (taken[u] < 0 && !waiting.has(u)) {
        waiting.add(u);
        queue.push(u);
      }
    }
    if (!tris.length) {
      taken[seed] = list.length;
      tris.push(seed);
    }
    list.push(turned({ part, tris, x, y, min: [0, 0], size: [0, 0], at: [0, 0] }, mesh));
  }
  return list;
}

/** Celdas cuyo centro cae en el triángulo (achicado `inset` celdas). */
function fill(p: number[][], inset: number, each: (i: number, j: number, w: Vec) => void): void {
  const [a, b, c] = p;
  const det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
  if (Math.abs(det) < 1e-9) return;
  const reach = [Math.hypot(c[0] - b[0], c[1] - b[1]), Math.hypot(a[0] - c[0], a[1] - c[1]), Math.hypot(b[0] - a[0], b[1] - a[1])].map((l) => (inset * l) / Math.abs(det));
  for (let j = Math.floor(Math.min(a[1], b[1], c[1]) + inset); j <= Math.max(a[1], b[1], c[1]) - inset; j++)
    for (let i = Math.floor(Math.min(a[0], b[0], c[0]) + inset); i <= Math.max(a[0], b[0], c[0]) - inset; i++) {
      const [x, y] = [i + 0.5 - a[0], j + 0.5 - a[1]];
      const v = (x * (c[1] - a[1]) - (c[0] - a[0]) * y) / det;
      const w = ((b[0] - a[0]) * y - x * (b[1] - a[1])) / det;
      if (1 - v - w >= reach[0] && v >= reach[1] && w >= reach[2]) each(i, j, [1 - v - w, v, w]);
    }
}

/** El retazo girado para que su caja sea lo más chica posible. */
function turned(chart: Chart, mesh: Mesh): Chart {
  const points = chart.tris.flatMap((t) => [0, 1, 2].map((k) => corner(mesh, t * 3 + k))).map((p) => [dot(p, chart.x), dot(p, chart.y)]);
  let best = Infinity;
  let out = chart;
  for (let k = 0; k < 24; k++) {
    const [c, s] = [Math.cos((k * Math.PI) / 24), Math.sin((k * Math.PI) / 24)];
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [u, v] of points) {
      const [p, q] = [u * c + v * s, v * c - u * s];
      box[0] = Math.min(box[0], p);
      box[1] = Math.min(box[1], q);
      box[2] = Math.max(box[2], p);
      box[3] = Math.max(box[3], q);
    }
    const size: [number, number] = [box[2] - box[0], box[3] - box[1]];
    if (size[0] * size[1] >= best) continue;
    best = size[0] * size[1];
    const [x, y] = [add([chart.x[0] * c, chart.x[1] * c, chart.x[2] * c], chart.y, s), add([chart.y[0] * c, chart.y[1] * c, chart.y[2] * c], chart.x, -s)];
    out = { ...chart, x, y, min: [box[0], box[1]], size };
  }
  return out;
}

/** Acomoda los retazos en un cuadrado de `side` puntos; null si no entran con ese tamaño. */
function settle(list: Chart[], parts: Part[], side: number, density: number): Chart[] | null {
  const used = new Uint8Array(side * side);
  const sorted = [...list].sort((a, b) => Math.max(...b.size) * parts[b.part].scale - Math.max(...a.size) * parts[a.part].scale);
  const placed: Chart[] = [];
  for (const chart of sorted) {
    const s = density * parts[chart.part].scale;
    const [w, h] = chart.size.map((v) => Math.ceil(v * s) + GUTTER * 2 + 1);
    if (w > side || h > side) return null;
    const mask = new Uint8Array(w * h);
    for (const t of chart.tris) {
      const p = [0, 1, 2].map((k) => corner(parts[chart.part].mesh, t * 3 + k)).map((v) => [(dot(v, chart.x) - chart.min[0]) * s + GUTTER, (dot(v, chart.y) - chart.min[1]) * s + GUTTER]);
      fill(p, -0.7, (i, j) => {
        if (i >= 0 && j >= 0 && i < w && j < h) mask[j * w + i] = 1;
      });
    }
    const solid: number[] = [];
    const wide: number[] = [];
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      if (!mask[j * w + i]) continue;
      solid.push(j * side + i);
      for (const [a, b] of [[0, 0], [GUTTER, 0], [-GUTTER, 0], [0, GUTTER], [0, -GUTTER], [1, 1], [-1, 1], [1, -1], [-1, -1]]) if (i + a >= 0 && j + b >= 0 && i + a < w && j + b < h) wide.push((j + b) * side + i + a);
    }
    // Primero los puntos del borde, que son los que suelen chocar.
    const probe = solid.filter((_, k) => k % 7 === 0).concat(solid);
    let at = -1;
    search: for (let j = 0; j + h <= side; j++) for (let i = 0; i + w <= side; i++) {
      const base = j * side + i;
      let free = true;
      for (const o of probe) if (used[base + o]) {
        free = false;
        break;
      }
      if (free) {
        at = base;
        break search;
      }
    }
    if (at < 0) return null;
    for (const o of wide) used[at + o] = 1;
    placed.push({ ...chart, at: [(at % side) + GUTTER, Math.floor(at / side) + GUTTER] });
  }
  return placed;
}

/** Las partes desplegadas en un solo dibujo de `side` puntos. */
export function unwrap(parts: Part[], side: number): Unwrapped[] {
  const area = parts.reduce((sum, { mesh, scale }) => {
    let a = 0;
    for (let k = 0; k < mesh.index.length; k += 3) a += Math.hypot(...cross(add(corner(mesh, k + 1), corner(mesh, k), -1), add(corner(mesh, k + 2), corner(mesh, k), -1))) / 2;
    return sum + a * scale * scale;
  }, 0);
  let density = Math.sqrt((side * side) / area);
  const list = parts.flatMap((part, k) => charts(part, k, 1 / (density * 0.7)));
  let placed: Chart[] | null = null;
  while (!(placed = settle(list, parts, side, density))) density *= 0.96;
  console.log(`   ${list.length} retazos, ${(1000 / density).toFixed(1)} mm por punto`);
  return parts.map(({ mesh, scale }, k) => {
    const [position, normal, uv]: number[][] = [[], [], []];
    const index = new Uint32Array(mesh.index.length);
    for (const chart of placed.filter((c) => c.part === k)) {
      const slot = new Map<number, number>();
      for (const t of chart.tris) for (let c = 0; c < 3; c++) {
        const v = mesh.index[t * 3 + c];
        if (!slot.has(v)) {
          slot.set(v, position.length / 3);
          const p = corner(mesh, t * 3 + c);
          position.push(...p);
          normal.push(...mesh.normal.subarray(v * 3, v * 3 + 3));
          uv.push(((dot(p, chart.x) - chart.min[0]) * density * scale + chart.at[0]) / side, ((dot(p, chart.y) - chart.min[1]) * density * scale + chart.at[1]) / side);
        }
        index[t * 3 + c] = slot.get(v)!;
      }
    }
    return { position: Float32Array.from(position), normal: Float32Array.from(normal), index, uv: Float32Array.from(uv) };
  });
}

/** El dibujo (RGBA por punto): normal de su malla `fine` en el espacio del modelo, y cielo a la vista con `rays` rayos de `far` m. */
export function bake(parts: { mesh: Unwrapped; fine: Shell }[], side: number, rays: number, far: number): Uint8Array {
  const N = new Float32Array(side * side * 4);
  const state = new Uint8Array(side * side);
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (const { mesh, fine } of parts) for (let t = 0; t < mesh.index.length; t += 3) {
    const F = fine.mesh;
    const v = [0, 1, 2].map((k) => mesh.index[t + k]);
    const at = (list: Float32Array, w: Vec): Vec => [0, 1, 2].map((c) => list[v[0] * 3 + c] * w[0] + list[v[1] * 3 + c] * w[1] + list[v[2] * 3 + c] * w[2]) as Vec;
    const uv = v.map((k) => [mesh.uv[k * 2] * side, mesh.uv[k * 2 + 1] * side]);
    fill(uv, -0.75, (i, j, w) => {
      if (i < 0 || j < 0 || i >= side || j >= side) return;
      const o = j * side + i;
      const inside = Math.min(...w) >= -1e-6 ? 2 : 1;
      if (state[o] >= inside) return;
      const p = at(mesh.position, w);
      const n = unit(at(mesh.normal, w));
      let best: Vec = n;
      let q = p;
      for (const lift of [0.006, 0.02]) {
        const from = add(p, n, lift);
        const h = fine.hit(...from, -n[0], -n[1], -n[2], lift * 2.2);
        if (h.tri < 0) continue;
        const [a, b, c] = [0, 1, 2].map((k) => F.index[h.tri * 3 + k] * 3);
        const m = unit([0, 1, 2].map((k) => F.normal[a + k] * (1 - h.u - h.v) + F.normal[b + k] * h.u + F.normal[c + k] * h.v) as Vec);
        if (dot(m, n) < 0.1) continue;
        best = m;
        q = add(from, n, -h.t);
        break;
      }
      const a = unit(cross(n, Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
      const b = cross(n, a);
      const start = add(q, n, 0.004);
      let [open, all] = [0, 0];
      for (let k = 0; k < rays; k++) {
        const r = Math.sqrt((k + 0.5) / rays);
        const phi = k * golden + ((i * 7 + j * 3) % 16) * 0.39;
        const d = add(add(add([0, 0, 0], a, r * Math.cos(phi)), b, r * Math.sin(phi)), n, Math.sqrt(1 - r * r));
        const weight = 0.35 + 0.65 * Math.min(Math.max(d[1] * 0.5 + 0.6, 0), 1);
        all += weight;
        const { t: hit } = fine.hit(...start, ...d, far);
        open += weight * (hit >= far ? 1 : (hit / far) * 0.5);
      }
      N.set([...best, open / all], o * 4);
      state[o] = inside;
    });
  }
  // El hueco entre retazos se rellena con el vecino, para que al achicar el dibujo no se cuele otro color.
  let edge = Array.from(state.keys()).filter((o) => state[o]);
  const color = N.slice();
  for (let o = 0; o < state.length; o++) {
    if (!state[o]) continue;
    // El cielo, sin el grano de los pocos rayos.
    let [sum, n] = [0, 0];
    for (const d of [0, 1, -1, side, -side, side + 1, side - 1, -side + 1, -side - 1]) if (state[o + d]) {
      sum += N[(o + d) * 4 + 3];
      n++;
    }
    color[o * 4 + 3] = sum / n;
  }
  while (edge.length) {
    const next: number[] = [];
    for (const o of edge) for (const d of [1, -1, side, -side]) {
      const q = o + d;
      if (q < 0 || q >= state.length || state[q] || (Math.abs(d) === 1 && Math.floor(q / side) !== Math.floor(o / side))) continue;
      state[q] = 1;
      color.set(color.subarray(o * 4, o * 4 + 4), q * 4);
      next.push(q);
    }
    edge = next;
  }
  return Uint8Array.from(color, (v, k) => (k % 4 === 3 ? Math.round(v * 255) : Math.round((v * 0.5 + 0.5) * 255)));
}
