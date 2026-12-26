import { halfFloats } from '../render/halfFloats';

/** Luz propia de un vértice o de una zona pintada (la enciende el material según el estado del vehículo). */
export const GLOW = { none: 0, head: 1, tail: 2, indicator: 3, sign: 4 } as const;

/** Acabado de una pieza sin dibujo: color, cuánto toma del color del vehículo, y su brillo. */
export interface Finish {
  color: string;
  /** 1 = pintura del vehículo; -1 = ropa (un color al azar por vehículo). */
  paint?: number;
  rough?: number;
  metal?: number;
  glow?: number;
}

/** De qué rueda es una pieza: su centro (m) y si además dobla (2), solo gira (1) o solo dobla (3). */
export type Pivot = readonly [x: number, y: number, z: number, mode: number];

/** Dónde se lee el dibujo de la carrocería: u, v y capa (-1 = pieza sin dibujo). */
export type Texel = readonly [u: number, v: number, layer: number];

export type Vec3 = readonly [number, number, number];

const PLAIN: Texel = [0, 0, -1];
const FIXED: Pivot = [0, 0, 0, 0];
/** Números por vértice mientras se arma: posición, normal, dibujo, color, acabado y rueda. */
const STRIDE = 20;
/** Pasos de la pintura en `aLook`, de -1 a 0 y de 0 a 1: en 8 bits el 0 queda exacto. */
export const PAINT_STEPS = 127;

/** Números por vértice en `place` y en `finish`. */
export const PLACE = 5;
export const FINISH = 8;

/** Una malla sin three.js: los mismos búferes que van a la tarjeta. */
export interface VehicleMesh {
  /** Posición (3) y dónde se lee el dibujo (2). */
  place: Float32Array;
  normals: Int8Array;
  /** Color y metal (4), y la rueda (4). */
  finish: Float32Array;
  /** Pintura, aspereza, luz propia y capa del dibujo. */
  look: Uint8Array;
  index: Uint16Array | Uint32Array;
}

/**
 * Arma la malla de un vehículo pieza por pieza. Todo termina en cuatro búferes (WebGPU acepta
 * ocho por dibujo, con los de cada vehículo) y un solo dibujo: la carrocería, los vidrios, las ruedas y las luces.
 */
export class MeshBuilder {
  private readonly data: number[] = [];
  private readonly index: number[] = [];
  pivot: Pivot = FIXED;
  /** Corrimiento a lo largo de lo que se agrega (m). */
  shift = 0;

  get triangles(): number {
    return this.index.length / 3;
  }

  vertex(p: Vec3, n: Vec3, finish: Finish, texel: Texel = PLAIN): number {
    this.data.push(p[0] + this.shift, p[1], p[2], n[0], n[1], n[2], texel[0], texel[1], texel[2], ...colorOf(finish.color));
    this.data.push(finish.paint ?? 0, finish.rough ?? 0.6, finish.metal ?? 0, finish.glow ?? 0, ...this.pivot);
    return this.data.length / STRIDE - 1;
  }

  triangle(a: number, b: number, c: number): void {
    this.index.push(a, b, c);
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.index.push(a, b, c, a, c, d);
  }

  /** Lo mismo del otro lado (z → −z). */
  both(draw: (side: 1 | -1) => void): void {
    draw(1);
    draw(-1);
  }

  /** Cara plana con sus cuatro esquinas en orden antihorario vista de frente. */
  face(a: Vec3, b: Vec3, c: Vec3, d: Vec3, finish: Finish): void {
    const n = normalOf(a, b, c);
    this.quad(this.vertex(a, n, finish), this.vertex(b, n, finish), this.vertex(c, n, finish), this.vertex(d, n, finish));
  }

  /** Caja recta de lados `size` centrada en `at`. */
  box(at: Vec3, size: Vec3, finish: Finish): void {
    const [x, y, z] = at;
    const [a, b, c] = [size[0] / 2, size[1] / 2, size[2] / 2];
    const v = (i: number, j: number, k: number): Vec3 => [x + i * a, y + j * b, z + k * c];
    this.face(v(1, -1, 1), v(1, -1, -1), v(1, 1, -1), v(1, 1, 1), finish);
    this.face(v(-1, -1, -1), v(-1, -1, 1), v(-1, 1, 1), v(-1, 1, -1), finish);
    this.face(v(-1, 1, 1), v(1, 1, 1), v(1, 1, -1), v(-1, 1, -1), finish);
    this.face(v(-1, -1, -1), v(1, -1, -1), v(1, -1, 1), v(-1, -1, 1), finish);
    this.face(v(-1, -1, 1), v(1, -1, 1), v(1, 1, 1), v(-1, 1, 1), finish);
    this.face(v(1, -1, -1), v(-1, -1, -1), v(-1, 1, -1), v(1, 1, -1), finish);
  }

  /**
   * Bulto redondeado (superelipsoide): `square` 1 = elipsoide, cerca de 0 = caja con cantos suaves.
   * `tilt` lo inclina en el plano del costado (rad, positivo levanta el frente).
   */
  blob(at: Vec3, size: Vec3, finish: Finish, [around, rows]: readonly [number, number] = [12, 6], square = 0.4, tilt = 0): void {
    const bend = (v: number): number => Math.sign(v) * Math.abs(v) ** square;
    const steep = (v: number): number => Math.sign(v) * Math.abs(v) ** (2 - square);
    const [ct, st] = [Math.cos(tilt), Math.sin(tilt)];
    const turn = (x: number, y: number): [number, number] => [x * ct - y * st, x * st + y * ct];
    const grid: number[][] = [];
    for (let r = 0; r <= rows; r++) {
      const phi = -Math.PI / 2 + (Math.PI * r) / rows;
      const row: number[] = [];
      for (let k = 0; k <= around; k++) {
        const t = (Math.PI * 2 * k) / around;
        const [c, s] = [Math.cos(phi), Math.sin(phi)];
        const local: Vec3 = [(bend(c) * bend(Math.cos(t)) * size[0]) / 2, (bend(s) * size[1]) / 2, (bend(c) * bend(Math.sin(t)) * size[2]) / 2];
        const n = unit([(steep(c) * steep(Math.cos(t))) / size[0], steep(s) / size[1], (steep(c) * steep(Math.sin(t))) / size[2]]);
        const [px, py] = turn(local[0], local[1]);
        const [nx, ny] = turn(n[0], n[1]);
        row.push(this.vertex([at[0] + px, at[1] + py, at[2] + local[2]], [nx, ny, n[2]], finish));
      }
      grid.push(row);
    }
    for (let r = 0; r < rows; r++) {
      for (let k = 0; k < around; k++) {
        if (r > 0) this.triangle(grid[r][k], grid[r + 1][k + 1], grid[r][k + 1]);
        if (r === 0) this.triangle(grid[0][k], grid[1][k], grid[1][k + 1]);
        else if (r < rows - 1) this.triangle(grid[r][k], grid[r + 1][k], grid[r + 1][k + 1]);
      }
    }
  }

  /** Tubo por una línea de puntos, con el radio de cada uno (uno solo = parejo). Tapa las puntas. */
  tube(points: readonly Vec3[], radius: number | readonly number[], finish: Finish, sides = 8): void {
    const rings: number[][] = [];
    const n = points.length;
    const at = (k: number): number => (typeof radius === 'number' ? radius : radius[k]);
    let side: Vec3 = [0, 0, 1];
    for (let k = 0; k < n; k++) {
      const dir = unit(minus(points[Math.min(k + 1, n - 1)], points[Math.max(k - 1, 0)]));
      if (Math.abs(dot(dir, side)) > 0.95) side = [0, 1, 0];
      const u = unit(minus(side, times(dir, dot(side, dir))));
      const v = cross(dir, u);
      side = u;
      const ring: number[] = [];
      for (let s = 0; s <= sides; s++) {
        const t = (Math.PI * 2 * s) / sides;
        const out: Vec3 = plus(times(u, Math.cos(t)), times(v, Math.sin(t)));
        ring.push(this.vertex(plus(points[k], times(out, at(k))), out, finish));
      }
      rings.push(ring);
      if (k === 0 || k === n - 1) {
        const facing = k === 0 ? times(dir, -1) : dir;
        const middle = this.vertex(points[k], facing, finish);
        for (let s = 0; s < sides; s++) this.triangle(middle, ring[k === 0 ? s + 1 : s], ring[k === 0 ? s : s + 1]);
      }
    }
    for (let k = 0; k < n - 1; k++) for (let s = 0; s < sides; s++) this.quad(rings[k][s], rings[k][s + 1], rings[k + 1][s + 1], rings[k + 1][s]);
  }

  /**
   * Pieza de revolución alrededor de un eje al costado (z) que pasa por `at`: perfil de [z, radio] de
   * adentro hacia afuera. `side` 1 = mira al costado derecho. `sharp`: cada tramo del perfil con su propia cara.
   */
  lathe(at: Vec3, profile: readonly (readonly [number, number])[], finish: Finish | ((k: number, segment: number) => Finish), segments: number, side = 1, arc = [0, Math.PI * 2], sharp = true): void {
    const paint = typeof finish === 'function' ? finish : (): Finish => finish;
    for (let k = 0; k < profile.length - 1; k++) {
      const [z0, r0] = profile[k];
      const [z1, r1] = profile[k + 1];
      const slope = (i: number): [number, number] => {
        const [a, b] = [profile[Math.max(i, 0)], profile[Math.min(i + 1, profile.length - 1)]];
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        return [-(b[1] - a[1]) / l, (b[0] - a[0]) / l];
      };
      const own = slope(k);
      const mean = (i: number): [number, number] => {
        if (sharp) return own;
        const [a, b] = [slope(i - 1 < 0 ? 0 : i - 1), slope(Math.min(i, profile.length - 2))];
        const l = Math.hypot(a[0] + b[0], a[1] + b[1]) || 1;
        return [(a[0] + b[0]) / l, (a[1] + b[1]) / l];
      };
      const [n0, n1] = [mean(k), mean(k + 1)];
      for (let s = 0; s < segments; s++) {
        const look = paint(k, s);
        const t0 = arc[0] + ((arc[1] - arc[0]) * s) / segments;
        const t1 = arc[0] + ((arc[1] - arc[0]) * (s + 1)) / segments;
        const p = (t: number, z: number, r: number): Vec3 => [at[0] + r * Math.cos(t), at[1] + r * Math.sin(t), at[2] + side * z];
        const m = (t: number, n: [number, number]): Vec3 => [n[1] * Math.cos(t), n[1] * Math.sin(t), side * n[0]];
        const a = this.vertex(p(t0, z0, r0), m(t0, n0), look);
        const b = this.vertex(p(t1, z0, r0), m(t1, n0), look);
        const c = this.vertex(p(t1, z1, r1), m(t1, n1), look);
        const d = this.vertex(p(t0, z1, r1), m(t0, n1), look);
        if (side > 0) {
          if (r0 > 1e-6) this.triangle(a, b, c);
          if (r1 > 1e-6) this.triangle(a, c, d);
        } else {
          if (r0 > 1e-6) this.triangle(a, c, b);
          if (r1 > 1e-6) this.triangle(a, d, c);
        }
      }
    }
  }

  build(): VehicleMesh {
    const vertices = this.data.length / STRIDE;
    // La mitad de memoria que en float32: solo la posición y el dibujo necesitan los 32 bits.
    const place = new Float32Array(vertices * PLACE);
    const normals = new Int8Array(vertices * 3);
    const finish = halfFloats(vertices * FINISH);
    const look = new Uint8Array(vertices * 4);
    const { data } = this;
    for (let k = 0, o = 0; k < vertices; k++, o += STRIDE) {
      for (let c = 0; c < 3; c++) {
        place[k * PLACE + c] = data[o + c];
        normals[k * 3 + c] = Math.round(data[o + 3 + c] * 127);
        finish[k * FINISH + c] = data[o + 9 + c];
      }
      place[k * PLACE + 3] = data[o + 6];
      place[k * PLACE + 4] = data[o + 7];
      finish[k * FINISH + 3] = data[o + 14];
      for (let c = 0; c < 4; c++) finish[k * FINISH + 4 + c] = data[o + 16 + c];
      look[k * 4] = Math.round((data[o + 12] + 1) * PAINT_STEPS);
      look[k * 4 + 1] = Math.round(data[o + 13] * 255);
      look[k * 4 + 2] = data[o + 15];
      look[k * 4 + 3] = data[o + 8] + 1;
    }
    return { place, normals, finish, look, index: vertices > 65535 ? new Uint32Array(this.index) : new Uint16Array(this.index) };
  }
}

/** Un color como lo guarda three.js (`new THREE.Color(hex)`): sin la curva de la pantalla. */
type Rgb = readonly [r: number, g: number, b: number];
const colors = new Map<string, Rgb>();
function colorOf(hex: string): Rgb {
  let c = colors.get(hex);
  if (!c) {
    const at = Number.parseInt(hex.slice(1), 16);
    colors.set(hex, (c = [linear(((at >> 16) & 255) / 255), linear(((at >> 8) & 255) / 255), linear((at & 255) / 255)]));
  }
  return c;
}
/** Con los números de three.js (math/ColorManagement.js): así el color sale igual al de lo demás. */
const linear = (c: number): number => (c < 0.04045 ? c * 0.0773993808 : (c * 0.9478672986 + 0.0521327014) ** 2.4);

export const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const plus = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const times = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const unit = (a: Vec3): Vec3 => times(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1));
const normalOf = (a: Vec3, b: Vec3, c: Vec3): Vec3 => unit(cross(minus(b, a), minus(c, a)));
