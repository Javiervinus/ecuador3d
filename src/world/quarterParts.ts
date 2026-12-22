import * as THREE from 'three/webgpu';
import { type Batch, PATTERN, type Surface, patternOf } from './monumentParts';
import { type RingPoint, Strip, areaOf, outlineOf, rand, rod, sidePoints } from './quarterFace';

/** Las piezas sueltas de los edificios de un conjunto (world/quarter.ts): balcones, losas, pilares, vigas, la obra de hormigón y su grúa. */

/** Baranda: de aspas, de tubos, de balaustres, de vidrio o llena. */
export interface Rail {
  kind: 'cross' | 'tubes' | 'balusters' | 'bars' | 'glass' | 'solid';
  h: number;
  /** Separación entre postes y grosor. */
  post: number;
  size: number;
  color: string;
  /** Tubos entre el piso y el pasamanos. */
  lines?: number;
  /** El vidrio (solo `glass`). */
  finish?: string;
  pane?: string;
}

/** Balcón repetido a cada altura de `y` (piso, sobre la base). */
export interface Balcony {
  ring: RingPoint[];
  y: number[];
  slab: number;
  color: string;
  rail: string;
  /** Lados con baranda. */
  edges: number[];
}

/** Losa, cubierta o marquesina: su cara de abajo en `y`, o a la altura de cada punto (`heights`). */
export interface Plate {
  ring: RingPoint[];
  y?: number;
  heights?: number[];
  h: number;
  color: string;
  top?: string;
  soffit?: string;
  pattern?: string;
  scale?: number[];
}

/** Pilar en cada punto de `at`: [ancho, fondo] abajo y arriba (o el diámetro, si es redondo). */
export interface Post {
  at: number[][];
  y: number[];
  round?: number;
  size: number[];
  head?: number[];
  turn?: number;
  color: string;
  pattern?: string;
  scale?: number[];
  cap?: { h: number; out: number; color: string };
  foot?: { h: number; out: number; color: string };
  /** Sin física (uno que ya está dentro de un macizo). */
  loose?: boolean;
}

/** Vigas entre pares de puntos [x, y, z]. */
export interface Beam {
  lines: number[][][];
  size: number[];
  color: string;
  far?: boolean;
}

/** Cómo es una obra de hormigón a medio hacer: losas de borde ondulado sobre pilares, con su núcleo, sus mallas y su grúa. */
export interface Frame {
  /** Planta de las losas: esquinas en orden. */
  ring: number[][];
  floors: number;
  /** Alto total (m) sobre la base; el paso entre losas sale de los dos. */
  height: number;
  /** Alto del primer tramo (doble) y cuántas losas ocupa el zócalo. */
  slab: number;
  /** Lados con la losa en arco hacia adentro: lado, flecha, cuánto ondula de piso en piso y cada cuántos pisos. */
  waves: { edge: number; sag: number; swing: number; period: number; phase: number }[];
  overhang: number;
  /** Pilares: dónde van de la esquina 0 a la 1 y de la 0 a la 3 (0…1), y su sección. */
  columns: { along: number[]; deep: number[]; size: number[]; color: string };
  core: { ring: number[][]; over: number; color: string };
  /** Muros de relleno en los pisos de abajo: hasta qué piso y qué parte de los vanos. */
  infill: { floors: number; share: number; color: string };
  color: string;
  soffit: string;
  /** Mallas de protección de los últimos pisos: cuántos, cuánto salen y color. */
  nets: { floors: number; out: number; over: number; color: string };
  /** Puntales y varillas arriba. */
  rebar: { h: number; spacing: number; color: string };
}

export interface Crane {
  at: number[];
  /** Pie y tope del mástil (sobre la base), largo de la pluma y de la contrapluma, rumbo (grados, atan2(z, x)). */
  y: number[];
  jib: number[];
  turn: number;
  size: number;
  color: string;
  weight: string;
}

export interface PartsKit {
  stone: Batch;
  detail: Batch;
  rails: Batch;
  glass(finish: string): Batch;
  color(name: string): THREE.Color;
  rail(name: string): Rail;
  lite: boolean;
  base: number;
}

const P = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);

/** Los lados de una planta como caras, de izquierda a derecha vistas desde afuera. */
export function sides(ring: readonly RingPoint[], step?: number): Strip[] {
  const { points } = outlineOf(ring, step);
  const flip = areaOf(points) > 0;
  const n = ring.length;
  return ring.map((p, i) => {
    const pts = sidePoints(p, ring[(i + 1) % n], step);
    const back = sidePoints(ring[(i + n - 1) % n], p, step);
    const next = sidePoints(ring[(i + 1) % n], ring[(i + 2) % n], step);
    const [before, after] = [back[back.length - 2], next[1]];
    return flip ? new Strip(pts.reverse(), after, before) : new Strip(pts, before, after);
  });
}

/** Cara horizontal de una planta, mirando hacia arriba o hacia abajo; `at` da la altura de cada punto. */
export function cap(batch: Batch, points: readonly THREE.Vector2[], at: number | ((k: number) => number), up: boolean, color: THREE.Color, surface: Surface = {}): void {
  const y = typeof at === 'number' ? (): number => at : at;
  const v = points.map((p, k) => P(p.x, y(k), p.y));
  const tris: number[] = [];
  for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(points as THREE.Vector2[], [])) {
    const [a, b, c] = [v[i], v[j], v[k]];
    // Hacia arriba si (b − a) × (c − a) tiene y positiva.
    const rises = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z) > 0;
    tris.push(i, ...(rises === up ? [j, k] : [k, j]));
  }
  const uv = v.flatMap((p) => [p.x, p.z]);
  if (typeof at === 'number') {
    batch.sheet(v, new THREE.Vector3(0, up ? 1 : -1, 0), tris, color, surface, uv);
    return;
  }
  // Con alturas distintas puede haber quiebres: cada triángulo lleva su normal.
  for (let t = 0; t < tris.length; t += 3) {
    const [i, j, k] = [tris[t], tris[t + 1], tris[t + 2]];
    batch.tri(v[i], v[j], v[k], color, surface, [i, j, k].flatMap((q) => [uv[q * 2], uv[q * 2 + 1]]));
  }
}

export function buildPlate(p: Plate, kit: PartsKit): void {
  const color = kit.color(p.color);
  const { points, first } = outlineOf(p.ring);
  const low = (k: number): number => {
    if (!p.heights) return kit.base + p.y!;
    // Entre dos vértices de la huella, la altura se reparte.
    let i = first.length - 1;
    while (first[i] > k) i--;
    const next = (i + 1) % first.length;
    const span = (next ? first[next] : points.length) - first[i];
    return kit.base + THREE.MathUtils.lerp(p.heights[i], p.heights[next], (k - first[i]) / span);
  };
  const surface: Surface = p.pattern ? { pattern: patternOf(p.pattern), scale: p.scale } : {};
  cap(kit.stone, points, (k) => low(k) + p.h, true, kit.color(p.top ?? p.color), surface);
  cap(kit.stone, points, low, false, kit.color(p.soffit ?? p.color), { ao: 0.62 });
  const flip = areaOf(points) > 0;
  points.forEach((a, k) => {
    const m = (k + 1) % points.length;
    const b = points[m];
    const [l, r, yl, yr] = flip ? [b, a, low(m), low(k)] : [a, b, low(k), low(m)];
    kit.stone.quad(P(l.x, yl, l.y), P(r.x, yr, r.y), P(r.x, yr + p.h, r.y), P(l.x, yl + p.h, l.y), color);
  });
}

/** Baranda a lo largo de una cara, `inset` m adentro del canto, con el piso en `y` (del mundo). */
export function buildRail(strip: Strip, r: Rail, y: number, inset: number, kit: PartsKit): void {
  const color = kit.color(r.color);
  const o = -inset;
  const [a, b] = [0, strip.length];
  const w = r.size;
  if (r.kind === 'solid') {
    strip.bar(kit.stone, a, b, y, y + r.h, -inset - w, 0, color);
    back(kit.stone, strip, y, y + r.h, -inset - w, color);
    return;
  }
  if (kit.lite) return;
  if (r.kind === 'glass') strip.panel(kit.glass(r.finish!), a, b, y + 0.06, y + r.h - w, o, kit.color(r.pane!), {});
  if (r.kind === 'balusters' || r.kind === 'bars') {
    strip.panel(kit.rails, a, b, y, y + r.h, o, color, { pattern: PATTERN[r.kind] }, [a, 0, b, r.h]);
    const half = r.kind === 'bars' ? w : 0.09;
    strip.bar(kit.detail, a, b, y + r.h - half, y + r.h, o - half, o + half, color);
    return;
  }
  const cut = strip.breaks(a, b);
  const line = (h: number, t = w): void => {
    for (let k = 0; k + 1 < cut.length; k++) rod(kit.detail, strip.at(cut[k], y + h, o), strip.at(cut[k + 1], y + h, o), t, color);
  };
  line(r.h - w / 2, w * 1.4);
  if (r.kind === 'glass') return;
  const n = Math.max(1, Math.round((b - a) / r.post));
  for (let k = 0; k <= n; k++) {
    const s = THREE.MathUtils.lerp(a + w / 2, b - w / 2, k / n);
    rod(kit.detail, strip.at(s, y, o), strip.at(s, y + r.h, o), w, color);
  }
  if (r.kind === 'cross') {
    line(0.12);
    line(r.h * 0.82, w * 0.8);
    for (let k = 0; k < n; k++) {
      const [s0, s1] = [k / n, (k + 1) / n].map((t) => THREE.MathUtils.lerp(a, b, t));
      const [y0, y1] = [y + 0.12, y + r.h * 0.82];
      rod(kit.detail, strip.at(s0, y0, o), strip.at(s1, y1, o), w * 0.75, color);
      rod(kit.detail, strip.at(s0, y1, o), strip.at(s1, y0, o), w * 0.75, color);
    }
    return;
  }
  const lines = r.lines ?? 3;
  for (let k = 1; k <= lines; k++) line((r.h * k) / (lines + 1), w * 0.7);
}

/** La cara de adentro (mira hacia el edificio) de algo que corre por el canto. */
function back(batch: Batch, strip: Strip, y0: number, y1: number, o: number, color: THREE.Color): void {
  const cut = strip.breaks(0, strip.length);
  for (let k = 0; k + 1 < cut.length; k++) batch.quad(strip.at(cut[k + 1], y0, o), strip.at(cut[k], y0, o), strip.at(cut[k], y1, o), strip.at(cut[k + 1], y1, o), color);
}

export function buildBalcony(b: Balcony, kit: PartsKit): void {
  const all = sides(b.ring);
  const rail = kit.rail(b.rail);
  for (const y of b.y) {
    buildPlate({ ring: b.ring, y: y - b.slab, h: b.slab, color: b.color }, kit);
    for (const i of b.edges) buildRail(all[i], rail, kit.base + y, rail.size / 2 + 0.03, kit);
  }
}

export function buildPost(p: Post, kit: PartsKit): void {
  const color = kit.color(p.color);
  const surface: Surface = p.pattern ? { pattern: patternOf(p.pattern), scale: p.scale } : {};
  const [y0, y1] = p.y.map((v) => kit.base + v);
  const c = Math.cos(THREE.MathUtils.degToRad(p.turn ?? 0));
  const s = Math.sin(THREE.MathUtils.degToRad(p.turn ?? 0));
  const block = (at: number[], a: number[], b: number[], lo: number, hi: number, col: THREE.Color, surf: Surface, close: boolean): void => {
    const ring = p.round
      ? Array.from({ length: kit.lite ? 6 : p.round }, (_, k, n = kit.lite ? 6 : p.round!) => [Math.cos((k / n) * Math.PI * 2) / 2, Math.sin((k / n) * Math.PI * 2) / 2])
      : [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
    const corner = (q: number[], size: number[], y: number): THREE.Vector3 => {
      const [x, z] = [q[0] * size[0], q[1] * (size[1] ?? size[0])];
      return P(at[0] + x * c - z * s, y, at[1] + x * s + z * c);
    };
    ring.forEach((q, k) => {
      const m = ring[(k + 1) % ring.length];
      // La huella va en el sentido x → z: de afuera se ve de derecha a izquierda.
      const v = [corner(m, a, lo), corner(q, a, lo), corner(q, b, hi), corner(m, b, hi)] as const;
      const w = Math.hypot(v[1].x - v[0].x, v[1].z - v[0].z);
      if (p.round) {
        const nr = (e: number[]): THREE.Vector3 => P(e[0] * c - e[1] * s, 0, e[0] * s + e[1] * c).normalize();
        kit.stone.sheet(v, [nr(m), nr(q), nr(q), nr(m)], [0, 1, 2, 0, 2, 3], col, surf, [0, lo, w, lo, w, hi, 0, hi]);
      } else kit.stone.quad(...v, col, surf, [0, lo, w, hi]);
    });
    if (!close) return;
    cap(kit.stone, ring.map((q) => corner(q, b, 0)).map((v) => new THREE.Vector2(v.x, v.z)), hi, true, col);
    cap(kit.stone, ring.map((q) => corner(q, a, 0)).map((v) => new THREE.Vector2(v.x, v.z)), lo, false, col, { ao: 0.6 });
  };
  const wide = (size: number[], out: number): number[] => [size[0] + out * 2, (size[1] ?? size[0]) + out * 2];
  const head = p.head ?? p.size;
  for (const at of p.at) {
    block(at, p.size, head, y0, y1, color, surface, false);
    if (p.cap) block(at, wide(head, p.cap.out), wide(head, p.cap.out), y1 - p.cap.h, y1, kit.color(p.cap.color), {}, true);
    if (p.foot) block(at, wide(p.size, p.foot.out), wide(p.size, p.foot.out), y0, y0 + p.foot.h, kit.color(p.foot.color), {}, true);
  }
}

export function buildBeam(b: Beam, kit: PartsKit): void {
  const batch = b.far ? kit.stone : kit.detail;
  if (kit.lite && !b.far) return;
  const color = kit.color(b.color);
  for (const [p, q] of b.lines) rod(batch, P(p[0], kit.base + p[1], p[2]), P(q[0], kit.base + q[1], q[2]), b.size[0], color, b.size[1], { ao: 0.8 }, !kit.lite);
}

const mix = (a: readonly number[], b: readonly number[], t: number): THREE.Vector2 => new THREE.Vector2(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);

/** La obra: una losa por piso (con su borde), los pilares, el núcleo, los rellenos, las mallas y las varillas. */
export function buildFrame(f: Frame, kit: PartsKit): void {
  const step = f.height / f.floors;
  const n = f.ring.length;
  const flip = areaOf(f.ring.map(([x, z]) => new THREE.Vector2(x, z))) > 0;
  const slabColor = kit.color(f.color);
  const soffit = kit.color(f.soffit);
  // La planta de la losa `k`: el vuelo por fuera de los pilares y, en los lados que ondulan, un arco hacia adentro.
  const outline = (k: number): THREE.Vector2[] => {
    const base = f.ring.map(([x, z]) => new THREE.Vector2(x, z));
    const out: THREE.Vector2[] = [];
    base.forEach((p, i) => {
      const q = base[(i + 1) % n];
      const w = f.waves.find((v) => v.edge === i);
      const d = q.clone().sub(p).normalize();
      const inward = new THREE.Vector2(-d.y, d.x).multiplyScalar(flip ? 1 : -1);
      if (!w) {
        out.push(p.clone());
        return;
      }
      const sag = w.sag + w.swing * Math.sin(((k + w.phase) / w.period) * Math.PI * 2);
      const m = kit.lite ? 4 : 9;
      for (let j = 0; j < m; j++) out.push(p.clone().lerp(q, j / m).addScaledVector(inward, sag * Math.sin((j / m) * Math.PI) ** 1.2));
    });
    return out;
  };
  for (let k = 1; k <= f.floors; k++) {
    const y1 = kit.base + step * k;
    const y0 = y1 - f.slab;
    const pts = outline(k);
    cap(kit.stone, pts, y1, true, slabColor, { ao: 0.75 });
    cap(kit.stone, pts, y0, false, soffit, { ao: 0.45 });
    // El canto, un lado a la vez: así los quiebres de la onda comparten puntos.
    const corner = f.ring.map(([x, z]) => pts.findIndex((p) => Math.hypot(p.x - x, p.y - z) < 1e-4));
    corner.forEach((from, i) => {
      const to = i + 1 < n ? corner[i + 1] : pts.length;
      const run = Array.from({ length: to - from + 1 }, (_, j) => pts[(from + j) % pts.length]);
      const s = new Strip(flip ? run.reverse() : run);
      s.panel(kit.stone, 0, s.length, y0, y1, 0, slabColor, { pattern: PATTERN.stucco });
    });
  }
  const [A, B, C, D] = f.ring;
  const cols = f.columns;
  const turn = (Math.atan2(B[1] - A[1], B[0] - A[0]) * 180) / Math.PI;
  for (const t of cols.along) {
    const [p, q] = [mix(A, B, t), mix(D, C, t)];
    const at = cols.deep.map((u) => [p.x + (q.x - p.x) * u, p.y + (q.y - p.y) * u]);
    buildPost({ at, y: [-0.6, f.height - f.slab], size: cols.size, turn, color: cols.color }, kit);
  }
  const top = f.height + f.core.over;
  for (const s of sides(f.core.ring)) s.panel(kit.stone, 0, s.length, kit.base, kit.base + top, 0, kit.color(f.core.color), { pattern: PATTERN.slabs, scale: [1, 1], ao: 0.6 });
  cap(kit.stone, outlineOf(f.core.ring).points, kit.base + top, true, kit.color(f.core.color));
  const N = f.nets;
  const net = kit.color(N.color);
  const span = kit.base + f.height - step * N.floors;
  const faces = sides(f.ring);
  for (const s of faces) {
    const m = Math.max(1, Math.round(s.length / (kit.lite ? 12 : 4)));
    for (let k = 0; k < m; k++) {
      const [a, b] = [(s.length * k) / m, (s.length * (k + 1)) / m];
      const lift = (e: number): number => span + step * N.floors + N.over + 0.8 * rand(Math.round(e * 7), 3);
      const q = [s.at(a, span, N.out), s.at(b, span, N.out), s.at(b, lift(b), N.out * 1.6), s.at(a, lift(a), N.out * 1.6)] as const;
      kit.rails.quad(...q, net, { pattern: PATTERN.wires, scale: [0.6, 0.6] });
      if (!kit.lite) rod(kit.stone, q[0], q[3], 0.09, slabColor);
    }
    if (kit.lite) continue;
    const R = f.rebar;
    const c = Math.max(2, Math.round(s.length / R.spacing));
    for (let k = 0; k <= c; k++) {
      const e = (s.length * k) / c;
      rod(kit.detail, s.at(e, kit.base + f.height, -1.4), s.at(e, kit.base + f.height + R.h * (0.7 + 0.5 * rand(k, 9)), -1.4), 0.07, kit.color(R.color));
    }
  }
  // Rellenos de bloque de los pisos de abajo, un poco metidos.
  faces.forEach((s, i) => {
    if (f.waves.some((w) => w.edge === i)) return;
    const bays = Math.max(1, Math.round(s.length / 9));
    for (let k = 0; k < f.infill.floors; k++) {
      for (let j = 0; j < bays; j++) {
        if (rand(k * 31 + j + i * 7, 2) > f.infill.share) continue;
        const [a, b] = [(s.length * j) / bays + 0.5, (s.length * (j + 1)) / bays - 0.5];
        s.panel(kit.stone, a, b, kit.base + step * k, kit.base + step * (k + 1) - f.slab, -f.overhang - 0.4, kit.color(f.infill.color), { pattern: PATTERN.blocks, scale: [1, 1], ao: 0.6 }, [1, 1, 1, 1]);
      }
    }
  });
}

/** Una celosía de cuatro montantes entre dos puntos (el mástil o la pluma de una grúa). */
function lattice(batch: Batch, a: THREE.Vector3, b: THREE.Vector3, w: number, bay: number, side: THREE.Vector3, up: THREE.Vector3, color: THREE.Color, lite: boolean): void {
  const len = a.distanceTo(b);
  const n = Math.max(1, Math.round(len / bay));
  const corner = (t: number, u: number, v: number): THREE.Vector3 => a.clone().lerp(b, t).addScaledVector(side, (u * w) / 2).addScaledVector(up, (v * w) / 2);
  const legs = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (const [u, v] of legs) rod(batch, corner(0, u, v), corner(1, u, v), w * 0.1, color);
  for (let k = 0; k < n; k++) {
    for (let j = 0; j < 4; j++) {
      if (lite && j % 2) continue;
      const [p, q] = [legs[j], legs[(j + 1) % 4]];
      const [from, to] = k % 2 ? [p, q] : [q, p];
      rod(batch, corner(k / n, from[0], from[1]), corner((k + 1) / n, to[0], to[1]), w * 0.06, color);
    }
  }
}

export function buildCrane(c: Crane, kit: PartsKit): void {
  const color = kit.color(c.color);
  const t = THREE.MathUtils.degToRad(c.turn);
  const d = P(Math.cos(t), 0, Math.sin(t));
  const s = P(-Math.sin(t), 0, Math.cos(t));
  const up = P(0, 1, 0);
  const [y0, y1] = c.y.map((v) => kit.base + v);
  const foot = P(c.at[0], y0, c.at[1]);
  const head = P(c.at[0], y1, c.at[1]);
  const bay = kit.lite ? c.size * 2 : c.size;
  lattice(kit.stone, foot, head, c.size, bay, d, s, color, kit.lite);
  const [jib, tail] = c.jib;
  const deck = head.clone().addScaledVector(up, 0.8);
  lattice(kit.stone, deck, deck.clone().addScaledVector(d, jib), c.size * 0.65, bay * 0.8, s, up, color, kit.lite);
  lattice(kit.stone, deck, deck.clone().addScaledVector(d, -tail), c.size * 0.65, bay * 0.8, s, up, color, kit.lite);
  const box = (at: THREE.Vector3, w: number, h: number, l: number, col: THREE.Color): void =>
    kit.stone.box(new THREE.Matrix4().makeBasis(d, up, s).setPosition(at), l, h, w, col);
  // Cabina, contrapeso, carro con su cable y gancho.
  box(deck.clone().addScaledVector(d, 1.6).addScaledVector(s, c.size * 0.9).addScaledVector(up, -1.2), 1.5, 2, 1.8, color);
  box(deck.clone().addScaledVector(d, -tail + 1.5).addScaledVector(up, -1.2), 1.6, 2.6, 2.6, kit.color(c.weight));
  if (kit.lite) return;
  const cart = deck.clone().addScaledVector(d, jib * 0.62).addScaledVector(up, -0.9);
  box(cart, 1.4, 0.4, 1.4, color);
  rod(kit.detail, cart, cart.clone().addScaledVector(up, -11), 0.06, kit.color(c.weight));
  box(cart.clone().addScaledVector(up, -11.4), 0.4, 0.9, 0.4, kit.color(c.weight));
}
