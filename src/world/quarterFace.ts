import * as THREE from 'three/webgpu';
import { type Batch, type Glow, PATTERN, type Surface, glowOf, patternOf } from './monumentParts';

/**
 * Las fachadas de un conjunto (world/quarter.ts), descritas en config/sites: un muro con sus vanos
 * por pisos y tramos, franjas, costillas y aleros de lamas. Todo se mide a lo largo de la cara (`s`,
 * de izquierda a derecha visto desde afuera), a lo alto (`y`, sobre la base del edificio) y hacia
 * afuera (`o`), así que vale igual en una cara recta que en una curva.
 */

/** Un punto de la huella: [x, z], o [x, z, comba] si el lado que sale de él es un arco: comba = 2 × flecha / cuerda, positiva hacia la derecha del recorrido visto desde arriba. */
export type RingPoint = readonly number[];

/** Un vidrio con su carpintería dibujada (`panes`, en cada vano) y su luz de noche. */
export interface Glass {
  color: string;
  /** Carpintería respecto del vidrio (ver PATTERN.glazing). */
  tone: number;
  finish: string;
  /** Parte de los vanos encendidos de noche. */
  share: number;
  glow: Glow;
  /** Oclusión al pie y arriba del vano. */
  ao: number[];
}

/** Un vano: ventana, puerta, vitrina o hueco. Largos en m. */
export interface Opening {
  /** Ancho (0 = todo el tramo), alto y antepecho. */
  w: number;
  h: number;
  sill: number;
  reveal: number;
  glass: string;
  /** Hojas dibujadas en el vidrio. */
  panes: number[];
  /** Un paño de varios pisos se prende por partes: cuántas [a lo ancho, a lo alto]. */
  lit?: number[];
  /** Color de las jambas (si no, el del muro). */
  jamb?: string;
  /** Cuánto sube el arco sobre la línea de `h` (que es su arranque). */
  arch?: number;
  /** Marco saliente alrededor. */
  frame?: { w: number; out: number; color: string };
  /** Alféizar y dintel: alto, vuelo, cuánto pasan a cada lado y color; `key` = clave al centro. */
  ledge?: { h: number; out: number; over: number; color: string };
  hood?: { h: number; out: number; over: number; color: string; key?: boolean };
  /** Junquillos de verdad: cuántas divisiones [a lo ancho, a lo alto], ancho, vuelo sobre el vidrio y color; `cross` suma las diagonales; `far` = también de lejos. */
  bars?: { n: number[]; w: number; out: number; color: string; cross?: boolean; far?: boolean };
}

/** Un piso (o `n` iguales, uno sobre otro) de una fachada. */
export interface Row {
  y: number;
  h: number;
  n?: number;
  /** Tramos de la cara que ocupa: [desde, hasta, vanos] (negativo = desde el final; 0 en `hasta` = el final). */
  spans: number[][];
  /** Vanos que se repiten en orden ('' = muro). */
  seq: string[];
}

/** Franja saliente a lo largo de la cara (cornisa, losa, moldura); `every` la repite [paso, veces]. */
export interface Belt {
  y: number;
  every?: number[];
  h: number;
  out: number;
  color: string;
  /** Qué caras lleva además del frente: arriba (t), abajo (b) y puntas (e). */
  faces?: string;
  at?: number[];
  pattern?: string;
  scale?: number[];
}

/** Costilla vertical (pilastra, parteluz) centrada en cada `s`, o en las divisiones de `spans`; `every` la repite hacia arriba [paso, veces]. */
export interface Rib {
  y: number[];
  every?: number[];
  w: number;
  out: number;
  color: string;
  s?: number[];
  spans?: number[][];
  far?: boolean;
}

/** Alero de lamas sobre escuadras. */
export interface Rack {
  y: number[];
  at?: number[];
  out: number;
  rise: number;
  slats: number;
  thick: number;
  brackets: number;
  /** Parte de cada paso que queda abierta (0.35 si no se da); con rendijas muy finas la sombra hace aguas. */
  gap?: number;
  color: string;
  steel: string;
  /** Tirante: a qué alto sobre el alero agarra del muro (0 = sin). */
  tie: number;
}

/** Toldo de lona. */
export interface Awning {
  y: number;
  at?: number[];
  out: number;
  drop: number;
  skirt: number;
  color: string;
}

export interface Facade {
  color?: string;
  pattern?: string;
  scale?: number[];
  rows?: Row[];
  belts?: Belt[];
  ribs?: Rib[];
  racks?: Rack[];
  awnings?: Awning[];
}

/** Adónde van las piezas: lo de siempre, los vidrios por acabado y lo chico de cerca. */
export interface FaceKit {
  stone: Batch;
  detail: Batch;
  glass(finish: string): Batch;
  color(name: string): THREE.Color;
  glasses: Record<string, Glass>;
  openings: Record<string, Opening>;
  /** Versión de lejos: vanos a ras, sin jambas ni piezas finas. */
  lite: boolean;
  /** Altura del mundo de la base del edificio. */
  base: number;
  seed: number;
}

export const rand = (k: number, salt: number): number => {
  const v = Math.sin(k * 12.9898 + salt * 78.233) * 43758.5453;
  return v - Math.floor(v);
};

const ARC_STEP = 1.3;
/** Cuánto por delante del muro va el vidrio de la versión de lejos (m). */
const FAR_GLASS = 0.1;

/** El tramo de un lado de la huella (recto o arco) en puntos, con los dos extremos. */
export function sidePoints(a: RingPoint, b: RingPoint, step = ARC_STEP): THREE.Vector2[] {
  const p = new THREE.Vector2(a[0], a[1]);
  const q = new THREE.Vector2(b[0], b[1]);
  const bulge = a[2] ?? 0;
  if (!bulge) return [p, q];
  const chord = p.distanceTo(q);
  const sag = (Math.abs(bulge) * chord) / 2;
  const radius = (chord * chord) / 8 / sag + sag / 2;
  // Hacia la derecha del recorrido visto desde arriba (x al este, z al sur).
  const right = new THREE.Vector2(-(q.y - p.y), q.x - p.x).divideScalar(chord).multiplyScalar(Math.sign(bulge));
  const center = p.clone().add(q).multiplyScalar(0.5).addScaledVector(right, sag - radius);
  const angle = 4 * Math.atan(Math.abs(bulge)) * -Math.sign(bulge);
  const n = Math.max(4, Math.ceil((Math.abs(angle) * radius) / step));
  const from = p.clone().sub(center);
  return Array.from({ length: n + 1 }, (_, k) => {
    if (k === 0) return p;
    if (k === n) return q;
    const t = (angle * k) / n;
    return new THREE.Vector2(center.x + from.x * Math.cos(t) - from.y * Math.sin(t), center.y + from.x * Math.sin(t) + from.y * Math.cos(t));
  });
}

/** La huella entera en puntos (sin repetir el primero) y dónde empieza cada lado. */
export function outlineOf(ring: readonly RingPoint[], step?: number): { points: THREE.Vector2[]; first: number[] } {
  const points: THREE.Vector2[] = [];
  const first: number[] = [];
  ring.forEach((p, i) => {
    first.push(points.length);
    points.push(...sidePoints(p, ring[(i + 1) % ring.length], step).slice(0, -1));
  });
  return { points, first };
}

export function areaOf(points: readonly THREE.Vector2[]): number {
  let area = 0;
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length];
    area += p.x * q.y - q.x * p.y;
  });
  return area / 2;
}

/** Una cara desenrollada: a lo largo `s`, hacia afuera `o`. */
export class Strip {
  readonly length: number;
  private readonly s: number[] = [0];
  /** Hacia dónde se corre cada vértice al salir 1 m (con el inglete de la esquina) y su normal. */
  private readonly shift: THREE.Vector2[] = [];
  private readonly normal: THREE.Vector2[] = [];

  /** `points` de izquierda a derecha vistos desde afuera; `before` y `after`, los vecinos de la huella (para el inglete de las puntas). */
  constructor(
    private readonly points: THREE.Vector2[],
    before?: THREE.Vector2,
    after?: THREE.Vector2,
  ) {
    const n = points.length;
    const out = (a: THREE.Vector2, b: THREE.Vector2): THREE.Vector2 => new THREE.Vector2(-(b.y - a.y), b.x - a.x).normalize();
    for (let k = 1; k < n; k++) this.s.push(this.s[k - 1] + points[k].distanceTo(points[k - 1]));
    this.length = this.s[n - 1];
    for (let k = 0; k < n; k++) {
      const prev = k > 0 ? out(points[k - 1], points[k]) : null;
      const next = k < n - 1 ? out(points[k], points[k + 1]) : null;
      const left = prev ?? (before && before.distanceToSquared(points[0]) > 1e-6 ? out(before, points[0]) : next!);
      const right = next ?? (after && after.distanceToSquared(points[n - 1]) > 1e-6 ? out(points[n - 1], after) : prev!);
      const m = left.clone().add(right);
      const inside = m.lengthSq() < 0.3;
      // En una esquina muy cerrada no hay inglete: sale recto.
      this.shift.push(inside ? (next ?? prev)!.clone() : m.multiplyScalar(2 / m.lengthSq()));
      this.normal.push(prev && next ? prev.clone().add(next).normalize() : (next ?? prev)!.clone());
    }
  }

  get curved(): boolean {
    return this.points.length > 2;
  }

  /** Los quiebres entre s0 y s1, con los extremos. */
  breaks(s0: number, s1: number): number[] {
    if (!this.curved) return [s0, s1];
    return [s0, ...this.s.filter((v) => v > s0 + 0.02 && v < s1 - 0.02), s1];
  }

  private locate(s: number): [number, number] {
    const n = this.points.length;
    let k = 0;
    while (k < n - 2 && s > this.s[k + 1]) k++;
    return [k, (s - this.s[k]) / (this.s[k + 1] - this.s[k])];
  }

  at(s: number, y: number, o: number): THREE.Vector3 {
    const [k, t] = this.locate(s);
    const x = THREE.MathUtils.lerp(this.points[k].x, this.points[k + 1].x, t);
    const z = THREE.MathUtils.lerp(this.points[k].y, this.points[k + 1].y, t);
    if (!o) return new THREE.Vector3(x, y, z);
    // El inglete solo cuenta en la punta: el resto de un tramo recto sale derecho.
    const a = this.shift[k];
    const b = this.shift[k + 1];
    if (!this.curved && t > 1e-4 && t < 1 - 1e-4) {
      const n = this.normal[k];
      return new THREE.Vector3(x + n.x * o, y, z + n.y * o);
    }
    return new THREE.Vector3(x + THREE.MathUtils.lerp(a.x, b.x, t) * o, y, z + THREE.MathUtils.lerp(a.y, b.y, t) * o);
  }

  normalAt(s: number): THREE.Vector3 {
    const [k, t] = this.locate(s);
    const n = this.normal[k].clone().lerp(this.normal[k + 1], t).normalize();
    return new THREE.Vector3(n.x, 0, n.y);
  }

  /** [desde, hasta] de la config (negativos y 0 desde el final) en metros de la cara. */
  range(at?: readonly number[]): [number, number] {
    if (!at) return [0, this.length];
    const a = at[0] < 0 ? this.length + at[0] : at[0];
    const b = at[1] <= 0 ? this.length + at[1] : at[1];
    return [Math.max(0, a), Math.min(this.length, b)];
  }

  /** Paño vertical a `o` de la cara. `uv` = [u0, v0, u1, v1]; sin ellas, en metros. */
  panel(batch: Batch, s0: number, s1: number, y0: number, y1: number, o: number, color: THREE.Color, surface: Surface = {}, uv?: readonly number[]): void {
    if (s1 - s0 < 1e-3 || y1 - y0 < 1e-3) return;
    const cut = this.breaks(s0, s1);
    const [u0, v0, u1, v1] = uv ?? [s0, y0, s1, y1];
    if (!this.curved) {
      batch.quad(this.at(s0, y0, o), this.at(s1, y0, o), this.at(s1, y1, o), this.at(s0, y1, o), color, surface, [u0, v0, u1, v1]);
      return;
    }
    const u = (s: number): number => u0 + ((u1 - u0) * (s - s0)) / (s1 - s0);
    this.ribbon(batch, cut, [y0, o], [y1, o], cut.map((s) => this.normalAt(s)), color, surface, cut.flatMap((s) => [u(s), v0, u(s), v1]));
  }

  /** Cara horizontal entre `o0` (adentro) y `o1` (afuera). */
  flat(batch: Batch, s0: number, s1: number, y: number, o0: number, o1: number, up: boolean, color: THREE.Color, surface: Surface = {}): void {
    const cut = this.breaks(s0, s1);
    const [near, far] = up ? [o1, o0] : [o0, o1];
    this.ribbon(batch, cut, [y, near], [y, far], cut.map(() => new THREE.Vector3(0, up ? 1 : -1, 0)), color, surface, cut.flatMap((s) => [s, near, s, far]));
  }

  /** Tira a lo largo de los quiebres `cut` entre dos líneas [altura, vuelo], con los puntos compartidos entre tramos. */
  ribbon(batch: Batch, cut: readonly number[], low: readonly number[], high: readonly number[], normals: readonly THREE.Vector3[], color: THREE.Color, surface: Surface, uv: readonly number[]): void {
    const points = cut.flatMap((s) => [this.at(s, low[0], low[1]), this.at(s, high[0], high[1])]);
    const tris = cut.slice(1).flatMap((_, k) => [2 * k, 2 * k + 2, 2 * k + 3, 2 * k, 2 * k + 3, 2 * k + 1]);
    batch.sheet(points, normals.flatMap((n) => [n, n]), tris, color, surface, uv);
  }

  /** Canto perpendicular a la cara en `s`, que mira hacia el inicio (`-1`) o el final (`1`). */
  end(batch: Batch, s: number, y0: number, y1: number, o0: number, o1: number, facing: 1 | -1, color: THREE.Color, surface: Surface = {}): void {
    const [l, r] = facing < 0 ? [o0, o1] : [o1, o0];
    batch.quad(this.at(s, y0, l), this.at(s, y0, r), this.at(s, y1, r), this.at(s, y1, l), color, surface);
  }

  /** Listón saliente entre `o0` y `o1`: el frente y, según `faces`, la cara de arriba (t), la de abajo (b) y las puntas (e). */
  bar(batch: Batch, s0: number, s1: number, y0: number, y1: number, o0: number, o1: number, color: THREE.Color, surface: Surface = {}, faces = 'tbe'): void {
    this.panel(batch, s0, s1, y0, y1, o1, color, surface);
    if (faces.includes('t')) this.flat(batch, s0, s1, y1, o0, o1, true, color, { ...surface, ao: 0.95 });
    if (faces.includes('b')) this.flat(batch, s0, s1, y0, o0, o1, false, color, { ...surface, ao: 0.62 });
    if (!faces.includes('e')) return;
    this.end(batch, s0, y0, y1, o0, o1, -1, color, surface);
    this.end(batch, s1, y0, y1, o0, o1, 1, color, surface);
  }
}

/** Un hueco ya ubicado en la cara. */
interface Hole {
  s0: number;
  s1: number;
  y0: number;
  y1: number;
  o: Opening;
  /** ¿Toca al vano de al lado? (sin jamba entre los dos). */
  left: boolean;
  right: boolean;
}

function holesOf(strip: Strip, rows: readonly Row[], openings: Record<string, Opening>): Hole[] {
  const holes: Hole[] = [];
  for (const row of rows) {
    for (let f = 0; f < (row.n ?? 1); f++) {
      const foot = row.y + row.h * f;
      let k = 0;
      for (const span of row.spans) {
        const [a, b] = strip.range(span);
        const n = Math.max(1, Math.round(span[2]));
        const bay = (b - a) / n;
        for (let i = 0; i < n; i++, k++) {
          const name = row.seq[k % row.seq.length];
          if (!name) continue;
          const o = openings[name];
          const full = !o.w || o.w >= bay;
          const w = full ? bay : o.w;
          const c = a + bay * (i + 0.5);
          const kin = (j: number): boolean => full && j >= 0 && j < n && row.seq[(k - i + j) % row.seq.length] === name;
          holes.push({ s0: c - w / 2, s1: c + w / 2, y0: foot + o.sill, y1: foot + o.sill + o.h + (o.arch ?? 0), o, left: kin(i - 1), right: kin(i + 1) });
        }
      }
    }
  }
  return holes;
}

/** El muro con sus huecos: por hileras, lo macizo entre vano y vano. */
function pierce(strip: Strip, batch: Batch, holes: readonly Hole[], y0: number, y1: number, color: THREE.Color, surface: Surface, base: number): void {
  const cuts = [...new Set([y0, y1, ...holes.flatMap((h) => [h.y0, h.y1])])].filter((y) => y >= y0 && y <= y1).sort((a, b) => a - b);
  const emit = (a: number, b: number, lo: number, hi: number): void => strip.panel(batch, a, b, lo + base, hi + base, 0, color, surface, [a, lo, b, hi]);
  let open = null as { key: string; lo: number; spans: number[][] } | null;
  const flush = (hi: number): void => {
    if (open) for (const [a, b] of open.spans) emit(a, b, open.lo, hi);
  };
  for (let k = 0; k + 1 < cuts.length; k++) {
    const mid = (cuts[k] + cuts[k + 1]) / 2;
    if (cuts[k + 1] - cuts[k] < 1e-3) continue;
    const row = holes.filter((h) => h.y0 < mid && h.y1 > mid).sort((a, b) => a.s0 - b.s0);
    const spans: number[][] = [];
    let s = 0;
    for (const h of row) {
      if (h.s0 > s + 1e-3) spans.push([s, h.s0]);
      s = Math.max(s, h.s1);
    }
    if (s < strip.length - 1e-3) spans.push([s, strip.length]);
    const key = spans.map((p) => p.map((v) => v.toFixed(3)).join()).join(';');
    if (open?.key === key) continue;
    flush(cuts[k]);
    open = { key, lo: cuts[k], spans };
  }
  flush(y1);
}

/** Los vidrios de una cara: los vanos pegados e iguales que quedan a oscuras van en un solo paño, con la misma carpintería. */
function buildPanes(strip: Strip, kit: FaceKit, holes: readonly Hole[], seed: number): void {
  let run: { from: Hole; to: Hole; count: number } | null = null;
  const pane = (h: Hole, s0: number, s1: number, y0: number, y1: number, uv: number[], lit: boolean): void => {
    const g = kit.glasses[h.o.glass];
    const [foot, head] = g.ao;
    const ao = (p: THREE.Vector3): number => THREE.MathUtils.clamp(THREE.MathUtils.lerp(foot, head, (p.y - kit.base - h.y0) / (h.y1 - h.y0)), 0, 1);
    strip.panel(kit.glass(g.finish), s0, s1, kit.base + y0, kit.base + y1, kit.lite ? FAR_GLASS : -h.o.reveal, kit.color(g.color), { pattern: PATTERN.glazing, tone: g.tone, glow: lit ? glowOf(g.glow) : undefined, ao }, uv);
  };
  const flush = (): void => {
    if (run) pane(run.from, run.from.s0, run.to.s1, run.from.y0, run.from.y1, [0, 0, run.from.o.panes[0] * run.count, run.from.o.panes[1]], false);
    run = null;
  };
  holes.forEach((h, k) => {
    const { o } = h;
    const { share } = kit.glasses[o.glass];
    const [cols, rows] = o.lit ?? [1, 1];
    if (cols * rows > 1) {
      flush();
      for (let i = 0; i < cols; i++) {
        for (let j = 0; j < rows; j++) {
          const at = (a: number, b: number, t: number, n: number): number => THREE.MathUtils.lerp(a, b, t / n);
          const uv = [(o.panes[0] * i) / cols, (o.panes[1] * j) / rows, (o.panes[0] * (i + 1)) / cols, (o.panes[1] * (j + 1)) / rows];
          pane(h, at(h.s0, h.s1, i, cols), at(h.s0, h.s1, i + 1, cols), at(h.y0, h.y1, j, rows), at(h.y0, h.y1, j + 1, rows), uv, rand(seed + k + i * 131 + j * 977, 5) < share);
        }
      }
      return;
    }
    if (rand(seed + k, 5) < share) {
      flush();
      pane(h, h.s0, h.s1, h.y0, h.y1, [0, 0, ...o.panes], true);
      return;
    }
    if (run && run.to.o === o && run.to.y0 === h.y0 && Math.abs(run.to.s1 - h.s0) < 1e-3) {
      run.to = h;
      run.count++;
      return;
    }
    flush();
    run = { from: h, to: h, count: 1 };
  });
  flush();
}

/** Un hueco (el vidrio va aparte): jambas, marco, alféizar, dintel, junquillos y, si es en arco, sus enjutas. */
function buildHole(strip: Strip, kit: FaceKit, h: Hole, end: number, wall: THREE.Color, surface: Surface): void {
  const { o } = h;
  const y = (v: number): number => v + kit.base;
  const deep = kit.lite ? FAR_GLASS : -o.reveal;
  const face = kit.lite ? FAR_GLASS + 0.02 : 0;
  const B = o.bars;
  if (B && (B.far || !kit.lite)) {
    const color = kit.color(B.color);
    const batch = B.far ? kit.stone : kit.detail;
    const at = deep + B.out;
    const post = (s: number): void => {
      strip.panel(batch, s - B.w / 2, s + B.w / 2, y(h.y0), y(h.y1), at, color);
      if (kit.lite || !B.far) return;
      strip.end(batch, s - B.w / 2, y(h.y0), y(h.y1), deep, at, -1, color, { ao: 0.8 });
      strip.end(batch, s + B.w / 2, y(h.y0), y(h.y1), deep, at, 1, color, { ao: 0.8 });
    };
    const [nx, ny] = B.n;
    // Entre dos vanos pegados, un solo parante; y los travesaños corren por todos.
    for (let i = h.left ? 1 : 0; i <= nx; i++) post(THREE.MathUtils.lerp(h.s0 + B.w / 2, h.s1 - B.w / 2, i / nx));
    for (let j = 0; j <= ny && !h.left; j++) {
      const c = THREE.MathUtils.lerp(h.y0 + B.w / 2, h.y1 - B.w / 2, j / ny);
      strip.panel(batch, h.s0, end, y(c - B.w / 2), y(c + B.w / 2), at - 0.004, color);
    }
    if (B.cross) {
      for (const up of [true, false]) {
        const [p, q] = up ? [h.y0, h.y1] : [h.y1, h.y0];
        const t = B.w * 0.7;
        const v = [strip.at(h.s0, y(p - t), at), strip.at(h.s1, y(q - t), at), strip.at(h.s1, y(q + t), at), strip.at(h.s0, y(p + t), at)] as const;
        batch.quad(...v, color);
      }
    }
  }
  if (o.arch) {
    // Enjutas: del arco al canto recto del hueco, a ras del muro, con su intradós.
    const spring = h.y1 - o.arch;
    const half = (h.s1 - h.s0) / 2;
    const r = (half * half + o.arch * o.arch) / (2 * o.arch);
    const rise = (t: number): number => spring + Math.sqrt(Math.max(0, r * r - (half * t) ** 2)) - (r - o.arch!);
    const n = kit.lite ? 8 : 16;
    for (let i = 0; i < n; i++) {
      const [t0, t1] = [-1 + (2 * i) / n, -1 + (2 * (i + 1)) / n];
      const [a, b] = [h.s0 + half * (t0 + 1), h.s0 + half * (t1 + 1)];
      const v = [strip.at(a, y(rise(t0)), face), strip.at(b, y(rise(t1)), face), strip.at(b, y(h.y1), face), strip.at(a, y(h.y1), face)] as const;
      kit.stone.quad(...v, wall, surface, [a, rise(t0), b, rise(t1), b, h.y1, a, h.y1]);
      if (!kit.lite) kit.stone.quad(strip.at(a, y(rise(t0)), deep), strip.at(b, y(rise(t1)), deep), strip.at(b, y(rise(t1)), 0), strip.at(a, y(rise(t0)), 0), wall, { ao: 0.6 });
    }
  }
  if (kit.lite) return;
  const jamb = o.jamb ? kit.color(o.jamb) : wall;
  const top = o.arch ? h.y1 - o.arch : h.y1;
  // El piso y el dintel de varios vanos pegados son una sola pieza, la del primero.
  if (!h.left) {
    strip.flat(kit.stone, h.s0, end, y(h.y0), deep, 0, true, jamb, { ao: 0.85 });
    if (!o.arch) strip.flat(kit.stone, h.s0, end, y(h.y1), deep, 0, false, jamb, { ao: 0.55 });
  }
  if (!h.left) strip.end(kit.stone, h.s0, y(h.y0), y(top), deep, 0, 1, jamb, { ao: 0.7 });
  if (!h.right) strip.end(kit.stone, h.s1, y(h.y0), y(top), deep, 0, -1, jamb, { ao: 0.7 });
  if (o.frame) {
    const { w, out } = o.frame;
    const color = kit.color(o.frame.color);
    // El frente en cuatro tablas y el canto de afuera; el de adentro solo arriba y abajo.
    strip.bar(kit.detail, h.s0 - w, h.s1 + w, y(h.y1), y(h.y1 + w), 0, out, color, {}, 'b');
    strip.bar(kit.detail, h.s0 - w, h.s1 + w, y(h.y0 - w), y(h.y0), 0, out, color, {}, 'tb');
    for (const [a, b] of [[h.s0 - w, h.s0], [h.s1, h.s1 + w]]) strip.panel(kit.detail, a, b, y(h.y0), y(h.y1), out, color);
    strip.end(kit.detail, h.s0 - w, y(h.y0 - w), y(h.y1 + w), 0, out, -1, color, { ao: 0.8 });
    strip.end(kit.detail, h.s1 + w, y(h.y0 - w), y(h.y1 + w), 0, out, 1, color, { ao: 0.8 });
  }
  if (o.ledge) strip.bar(kit.detail, h.s0 - o.ledge.over, h.s1 + o.ledge.over, y(h.y0 - o.ledge.h), y(h.y0), 0, o.ledge.out, kit.color(o.ledge.color), {}, 'be');
  if (o.hood) {
    const H = o.hood;
    const color = kit.color(H.color);
    strip.bar(kit.detail, h.s0 - H.over, h.s1 + H.over, y(h.y1), y(h.y1 + H.h), 0, H.out, color, {}, 'be');
    if (H.key) {
      // Clave y los dos topes que bajan por los lados.
      const c = (h.s0 + h.s1) / 2;
      strip.bar(kit.detail, c - H.h * 0.55, c + H.h * 0.55, y(h.y1 - H.h * 0.35), y(h.y1 + H.h * 1.5), 0, H.out * 1.5, color, {}, 'be');
      for (const s of [h.s0 - H.over, h.s1 + H.over - H.h]) strip.bar(kit.detail, s, s + H.h, y(h.y1 - H.h), y(h.y1), 0, H.out, color, {}, 'b');
    }
  }
}

/** Una franja que sale menos que esto (m) es un enchape o una junta del muro: no cruza los vanos. */
const FLUSH = 0.06;

/** Los tramos de [a, z] sin vanos a la altura [y0, y1]. */
function clearOf(holes: readonly Hole[], a: number, z: number, y0: number, y1: number): number[][] {
  const out: number[][] = [];
  let from = a;
  for (const h of holes.filter((o) => o.y0 < y1 && o.y1 > y0).sort((p, q) => p.s0 - q.s0)) {
    if (h.s0 > from) out.push([from, Math.min(h.s0, z)]);
    from = Math.max(from, h.s1);
    if (from >= z) return out;
  }
  out.push([from, z]);
  return out;
}

/** Arma una cara: el muro entre `y0` e `y1` (sobre la base) con todo lo de su fachada. */
export function buildFace(strip: Strip, f: Facade, body: { color: string; pattern?: string; scale?: number[] }, y0: number, y1: number, kit: FaceKit): void {
  const color = kit.color(f.color ?? body.color);
  const pattern = f.pattern ?? body.pattern;
  const surface: Surface = pattern ? { pattern: patternOf(pattern), scale: f.pattern ? f.scale : body.scale } : { pattern: PATTERN.stucco };
  const holes = holesOf(strip, f.rows ?? [], kit.openings);
  // De lejos el muro va entero y los vidrios, apenas por delante.
  pierce(strip, kit.stone, kit.lite ? [] : holes, y0, y1, color, surface, kit.base);
  buildPanes(strip, kit, holes, kit.seed);
  holes.forEach((h, k) => {
    let last = k;
    while (holes[last].right) last++;
    buildHole(strip, kit, h, holes[last].s1, color, surface);
  });
  for (const b of f.belts ?? []) {
    const [step, times] = b.every ?? [0, 1];
    const [a, z] = strip.range(b.at);
    const c = kit.color(b.color);
    const s: Surface = b.pattern ? { pattern: patternOf(b.pattern), scale: b.scale } : {};
    for (let k = 0; k < times; k++) {
      const y = kit.base + b.y + step * k;
      for (const [p, q] of b.out < FLUSH ? clearOf(holes, a, z, y - kit.base, y - kit.base + b.h) : [[a, z]]) {
        if (kit.lite && b.out < 0.3) strip.panel(kit.stone, p, q, y, y + b.h, FAR_GLASS + 0.04, c, s);
        else strip.bar(kit.stone, p, q, y, y + b.h, 0, b.out, c, s, kit.lite ? 'b' : (b.faces ?? (b.out < 0.04 ? '' : 'tbe')));
      }
    }
  }
  for (const r of f.ribs ?? []) {
    if (kit.lite && !r.far) continue;
    const c = kit.color(r.color);
    const at = [...(r.s ?? []).map((v) => (v < 0 ? strip.length + v : v))];
    for (const span of r.spans ?? []) {
      const [a, b] = strip.range(span);
      for (let k = 0; k <= span[2]; k++) at.push(THREE.MathUtils.lerp(a, b, k / span[2]));
    }
    const batch = r.far ? kit.stone : kit.detail;
    const [step, times] = r.every ?? [0, 1];
    for (let k = 0; k < times; k++) {
      const lift = kit.base + step * k;
      for (const s of at) strip.bar(batch, Math.max(0, s - r.w / 2), Math.min(strip.length, s + r.w / 2), lift + r.y[0], lift + r.y[1], 0, r.out, c, {}, kit.lite ? (r.out > 0.4 ? 'te' : '') : r.out < 0.2 && r.y[1] - r.y[0] > 1 ? 'e' : 'tbe');
    }
  }
  for (const r of f.racks ?? []) buildRack(strip, r, kit);
  for (const w of f.awnings ?? []) buildAwning(strip, w, kit);
}

/** Paño inclinado entre dos líneas paralelas a la cara (y, o), visto por el lado de la normal `up`. */
function slope(strip: Strip, batch: Batch, s0: number, s1: number, inner: number[], outer: number[], up: boolean, color: THREE.Color, surface: Surface): void {
  const cut = strip.breaks(s0, s1);
  const [p, q] = up ? [outer, inner] : [inner, outer];
  const [rise, run] = [inner[0] - outer[0], outer[1] - inner[1]];
  const k = (up ? 1 : -1) / Math.hypot(rise, run);
  const normals = cut.map((s) => strip.normalAt(s).multiplyScalar(rise * k).setY(run * k));
  const [w, e] = [Math.hypot(rise, run), s0];
  strip.ribbon(batch, cut, p, q, normals, color, surface, cut.flatMap((s) => [s - e, 0, s - e, w]));
}

function buildRack(strip: Strip, r: Rack, kit: FaceKit): void {
  const [a, b] = strip.range(r.at);
  const color = kit.color(r.color);
  const steel = kit.color(r.steel);
  for (const y0 of r.y) {
    const y = kit.base + y0;
    const line = (t: number, lift = 0): number[] => [y + r.rise * t + lift, r.out * t];
    if (kit.lite) {
      slope(strip, kit.stone, a, b, line(0.15), line(1), true, color, { ao: 0.9 });
      slope(strip, kit.stone, a, b, line(0.15), line(1), false, color, { ao: 0.6 });
      continue;
    }
    for (let k = 0; k < r.slats; k++) {
      const t0 = (k + (r.gap ?? 0.35)) / r.slats;
      const t1 = (k + 1) / r.slats;
      slope(strip, kit.stone, a, b, line(t0), line(t1), true, color, { ao: 0.95 });
      slope(strip, kit.stone, a, b, line(t0, -r.thick), line(t1, -r.thick), false, color, { ao: 0.6 });
      strip.panel(kit.stone, a, b, line(t1, -r.thick)[0], line(t1)[0], r.out * t1, color);
    }
    const n = Math.max(1, Math.round((b - a) / r.brackets));
    for (let k = 0; k <= n; k++) {
      const s = THREE.MathUtils.lerp(a + 0.06, b - 0.06, k / n);
      // Escuadra bajo las lamas y tirante del muro a la punta.
      const [w, d] = [0.03, 0.14];
      for (const side of [-1, 1] as const) {
        const q = [strip.at(s + side * w, y - r.thick - d, 0), strip.at(s + side * w, line(1)[0] - r.thick - 0.03, r.out), strip.at(s + side * w, line(1)[0], r.out), strip.at(s + side * w, y, 0)] as const;
        if (side < 0) kit.detail.quad(q[0], q[1], q[2], q[3], steel);
        else kit.detail.quad(q[1], q[0], q[3], q[2], steel);
      }
      if (r.tie) rod(kit.detail, strip.at(s, y + r.tie, 0.02), strip.at(s, line(0.92)[0], r.out * 0.92), 0.02, steel);
    }
  }
}

function buildAwning(strip: Strip, w: Awning, kit: FaceKit): void {
  const [a, b] = strip.range(w.at);
  const y = kit.base + w.y;
  const color = kit.color(w.color);
  slope(strip, kit.stone, a, b, [y, 0.02], [y - w.drop, w.out], true, color, {});
  slope(strip, kit.stone, a, b, [y - 0.02, 0.02], [y - w.drop - 0.02, w.out], false, color, { ao: 0.5 });
  strip.panel(kit.stone, a, b, y - w.drop - w.skirt, y - w.drop, w.out, color);
  for (const s of [a, b]) {
    const p = [strip.at(s, y, 0.02), strip.at(s, y - w.drop, w.out), strip.at(s, y - w.drop - w.skirt, w.out), strip.at(s, y - w.drop - w.skirt, 0.02)];
    const uv = [0, 0, 0, 0, 0, 0];
    for (const [i, j, k] of [[0, 1, 2], [0, 2, 3]]) {
      kit.stone.tri(p[i], p[j], p[k], color, {}, uv);
      kit.stone.tri(p[i], p[k], p[j], color, { ao: 0.6 }, uv);
    }
  }
}

const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();

/** Barra de sección `w` × `h` entre dos puntos (triangular si es muy delgada); `caps` = con tapas. */
export function rod(batch: Batch, a: THREE.Vector3, b: THREE.Vector3, w: number, color: THREE.Color, h = w, surface: Surface = {}, caps = false): void {
  _x.subVectors(b, a);
  if (_x.lengthSq() < 1e-8) return;
  _x.normalize();
  _z.set(-_x.z, 0, _x.x);
  if (_z.lengthSq() < 1e-6) _z.set(0, 0, 1);
  _z.normalize();
  _y.crossVectors(_z, _x).normalize();
  if (_y.y < 0) {
    _y.negate();
    _z.negate();
  }
  const p = (e: THREE.Vector3, u: number, v: number): THREE.Vector3 => e.clone().addScaledVector(_y, (u * h) / 2).addScaledVector(_z, (v * w) / 2);
  // _x × _y = ±_z: se recorre para que cada cara mire hacia afuera.
  const flip = _x.clone().cross(_y).dot(_z) < 0;
  const ring = Math.max(w, h) < 0.07 && !caps ? [[-0.8, -1], [1, 0], [-0.8, 1]] : [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (let k = 0; k < ring.length; k++) {
    const [u0, v0] = ring[k];
    const [u1, v1] = ring[(k + 1) % ring.length];
    const q = [p(a, u0, v0), p(b, u0, v0), p(b, u1, v1), p(a, u1, v1)] as const;
    if (flip) batch.quad(q[0], q[1], q[2], q[3], color, surface);
    else batch.quad(q[3], q[2], q[1], q[0], color, surface);
  }
  if (!caps) return;
  for (const e of [a, b]) {
    const c = ring.map(([u, v]) => p(e, u, v));
    if ((e === a) === flip) batch.quad(c[0], c[1], c[2], c[3], color, surface);
    else batch.quad(c[3], c[2], c[1], c[0], color, surface);
  }
}
