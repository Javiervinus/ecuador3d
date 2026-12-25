import { gunzip, unpack } from '../core/packed';
import { download } from '../core/retry';
import type { WorldManifest } from '../core/types';
import { inRing, type Point } from './grounds/format';
import type { Grounds } from './grounds/grounds';

/** Dónde caen las alturas de una grilla. */
export type HeightGrid = Pick<WorldManifest['heightmap'], 'width' | 'height' | 'spacing' | 'xmin' | 'zmin'>;
/** Un recorte del relieve, para mandarlo a un worker. */
export interface HeightPatch {
  grid: HeightGrid;
  data: Float32Array;
}

/** Heightmap global (fila = z, columna = x). */
/** Alturas por lado de cada bloque de `floorAround`. */
const BLOCK = 16;

/** Un vértice más bajo que esto (m) ya es el lecho del río. */
const RIVER_BED = -2;

export class Heightmap {
  readonly width: number;
  readonly height: number;
  readonly spacing: number;
  readonly xmin: number;
  readonly zmin: number;
  private readonly data: Float32Array | Uint16Array;
  private readonly unit: number;
  private readonly zero: number;

  /** Altura = zero + dato · unit. */
  constructor(info: HeightGrid, data: Float32Array | Uint16Array, unit = 1, zero = 0) {
    this.width = info.width;
    this.height = info.height;
    this.spacing = info.spacing;
    this.xmin = info.xmin;
    this.zmin = info.zmin;
    this.data = data;
    this.unit = unit;
    this.zero = zero;
  }

  /**
   * Baja y arma el relieve: viene en 16 bits, como diferencias a lo largo de cada fila y con gzip
   * (~5 MB; ver el paso `terrain` del pipeline). Se descomprime con el DecompressionStream del
   * navegador y se suma fila por fila ahí mismo: queda en 16 bits, la mitad que en floats. `arrived` avisa
   * apenas baja: abrirlo toma un rato más.
   */
  static async load(baseUrl: string, info: WorldManifest['heightmap'], arrived = (): void => {}): Promise<Heightmap> {
    const file = await gunzip(await download(new URL(info.url, baseUrl)));
    arrived();
    const raw = info.packed ? unpack(file) : file;
    const data = new Uint16Array(raw);
    const expected = info.width * info.height;
    if (data.length !== expected) {
      throw new Error(`heightmap inválido: ${data.length} muestras, se esperaban ${expected}`);
    }
    for (let r = 0; r < info.height; r++) {
      const row = r * info.width;
      for (let c = 1; c < info.width; c++) data[row + c] += data[row + c - 1];
    }
    return new Heightmap(info, data, info.scale, info.offset);
  }

  /** Altura en un vértice de la grilla (con clamp a los bordes). */
  at(col: number, row: number): number {
    const c = Math.min(Math.max(col, 0), this.width - 1);
    const r = Math.min(Math.max(row, 0), this.height - 1);
    return this.zero + this.data[r * this.width + c] * this.unit;
  }

  /** Baja al punto más hondo del relieve los vértices que caen dentro de esos anillos. */
  sink(rings: readonly (readonly Point[])[]): void {
    const { data } = this;
    let deepest = Infinity;
    for (let k = 0; k < data.length; k++) if (data[k] < deepest) deepest = data[k];
    const span = (values: number[], from: number, count: number): [number, number] => [
      Math.max(0, Math.ceil((Math.min(...values) - from) / this.spacing)),
      Math.min(count - 1, Math.floor((Math.max(...values) - from) / this.spacing)),
    ];
    for (const ring of rings) {
      const [c0, c1] = span(ring.map((p) => p[0]), this.xmin, this.width);
      const [r0, r1] = span(ring.map((p) => p[1]), this.zmin, this.height);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) if (inRing(ring, this.xmin + c * this.spacing, this.zmin + r * this.spacing)) this.data[r * this.width + c] = deepest;
      }
    }
  }

  /** Empareja el relieve dentro de un contorno convexo, y en `margin` m alrededor lo une con el suyo. */
  even(ring: readonly Point[], height: number, margin: number): void {
    const { data, spacing } = this;
    const [xs, zs] = [ring.map((p) => p[0]), ring.map((p) => p[1])];
    // Un vértice más por lado: así también queda plano lo que está junto al borde.
    const reach = margin + spacing;
    for (let r = Math.ceil((Math.min(...zs) - reach - this.zmin) / spacing); this.zmin + r * spacing <= Math.max(...zs) + reach; r++) {
      for (let c = Math.ceil((Math.min(...xs) - reach - this.xmin) / spacing); this.xmin + c * spacing <= Math.max(...xs) + reach; c++) {
        const [x, z] = [this.xmin + c * spacing, this.zmin + r * spacing];
        let away = Infinity;
        ring.forEach((a, k) => {
          const b = ring[(k + 1) % ring.length];
          const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
          const e = Math.min(1, Math.max(0, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz)));
          away = Math.min(away, Math.hypot(x - a[0] - dx * e, z - a[1] - dz * e));
        });
        const e = inRing(ring, x, z) ? 0 : Math.min(1, Math.max(0, away - spacing) / margin);
        const k = r * this.width + c;
        const own = e * e * (3 - 2 * e);
        data[k] = ((height - this.zero) / this.unit) * (1 - own) + data[k] * own;
      }
    }
  }

  /** Las alturas de un cuadrado de `size` m, con `margin` m más por lado. */
  patch(x0: number, z0: number, size: number, margin: number): HeightPatch {
    const s = this.spacing;
    const col = Math.floor((x0 - margin - this.xmin) / s);
    const row = Math.floor((z0 - margin - this.zmin) / s);
    const side = Math.ceil((size + 2 * margin) / s) + 2;
    const data = new Float32Array(side * side);
    for (let r = 0; r < side; r++) for (let c = 0; c < side; c++) data[r * side + c] = this.at(col + c, row + r);
    return { grid: { width: side, height: side, spacing: s, xmin: this.xmin + col * s, zmin: this.zmin + row * s }, data };
  }

  /** Cuánto sube la vereda sobre el terreno (lo pone `Roads`, que sabe dónde hay). */
  rise: (x: number, z: number) => number = () => 0;

  /** Altura del suelo que se pisa: el terreno con las veredas. Es la que deben usar gente, carros y pisos. */
  ground(x: number, z: number): number {
    return this.sample(x, z) + this.rise(x, z);
  }

  /** Los suelos propios de algunas zonas (world/grounds/): donde los hay, mandan sobre la malla. */
  grounds: Grounds | null = null;

  /** Altura del terreno sin veredas: la del suelo propio de la zona o la de los triángulos que dibuja `Terrain`. */
  sample(x: number, z: number): number {
    if (this.grounds) {
      const own = this.grounds.heightAt(x, z);
      if (!Number.isNaN(own)) return own;
      return this.shore(x, z);
    }
    return this.relief(x, z);
  }

  /**
   * La malla como se dibuja alrededor de un suelo propio: si de un triángulo que él corta solo queda afuera el lecho
   * del río, todo lo que sobra va al fondo (grounds/cut.ts), no como una rampa pegada al muelle.
   */
  shore(x: number, z: number): number {
    const fc = (x - this.xmin) / this.spacing;
    const fr = (z - this.zmin) / this.spacing;
    const c = Math.floor(fc);
    const r = Math.floor(fr);
    const x0 = this.xmin + c * this.spacing;
    const z0 = this.zmin + r * this.spacing;
    if (!this.grounds?.touches(x0, z0, x0 + this.spacing, z0 + this.spacing)) return this.relief(x, z);
    const k = fc - c + fr - r <= 1 ? 0 : 1;
    // Lo que no baja al lecho no es orilla: casi todo.
    if (Math.min(this.at(c + k, r + k), this.at(c + 1, r), this.at(c, r + 1)) >= RIVER_BED) return this.relief(x, z);
    const [xk, zk] = [this.xmin + (c + k) * this.spacing, this.zmin + (r + k) * this.spacing];
    const [xr, zd] = [this.xmin + (c + 1) * this.spacing, this.zmin + (r + 1) * this.spacing];
    return this.bed(xk, this.at(c + k, r + k), zk, xr, this.at(c + 1, r), z0, x0, this.at(c, r + 1), zd) ?? this.relief(x, z);
  }

  /** El fondo, si ese triángulo del relieve (x, y, z por vértice) toca un suelo propio y afuera solo tiene río. */
  riverside([a, b, c]: readonly (readonly [number, number, number])[]): number | null {
    return this.bed(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  }

  /** Lo mismo, con los tres vértices sueltos: se pide por cada punto junto al agua. */
  private bed(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): number | null {
    const { grounds } = this;
    const low = Math.min(ay, by, cy);
    if (!grounds || low >= RIVER_BED) return null;
    if (!grounds.touches(Math.min(ax, bx, cx), Math.min(az, bz, cz), Math.max(ax, bx, cx), Math.max(az, bz, cz))) return null;
    if (ay >= RIVER_BED && !grounds.near(ax, az, 0.5)) return null;
    if (by >= RIVER_BED && !grounds.near(bx, bz, 0.5)) return null;
    if (cy >= RIVER_BED && !grounds.near(cx, cz, 0.5)) return null;
    return low;
  }

  /** La malla del relieve, aunque ahí haya un suelo propio. */
  relief(x: number, z: number): number {
    const fc = (x - this.xmin) / this.spacing;
    const fr = (z - this.zmin) / this.spacing;
    const c0 = Math.floor(fc);
    const r0 = Math.floor(fr);
    const tx = fc - c0;
    const tz = fr - r0;
    const h10 = this.at(c0 + 1, r0);
    const h01 = this.at(c0, r0 + 1);
    if (tx + tz <= 1) {
      const h00 = this.at(c0, r0);
      return h00 + tx * (h10 - h00) + tz * (h01 - h00);
    }
    const h11 = this.at(c0 + 1, r0 + 1);
    return h11 + (1 - tx) * (h01 - h11) + (1 - tz) * (h10 - h11);
  }

  /** Lo más bajo de cada bloque de `BLOCK` × `BLOCK` alturas (con las de sus bordes); se arma la primera vez que se pide. */
  private low: { data: Float32Array; width: number } | null = null;

  /** Ningún punto a menos de `reach` m de (x, z) está más abajo que esto (puede ser menos que el más bajo de verdad). */
  floorAround(x: number, z: number, reach: number): number {
    const low = (this.low ??= this.blocks());
    const size = BLOCK * this.spacing;
    const last = low.data.length / low.width - 1;
    const clamp = (v: number, max: number): number => Math.min(Math.max(Math.floor(v), 0), max);
    const i1 = clamp((x + reach - this.xmin) / size, low.width - 1);
    const j1 = clamp((z + reach - this.zmin) / size, last);
    let min = Infinity;
    for (let j = clamp((z - reach - this.zmin) / size, last); j <= j1; j++) {
      for (let i = clamp((x - reach - this.xmin) / size, low.width - 1); i <= i1; i++) min = Math.min(min, low.data[j * low.width + i]);
    }
    return min;
  }

  private blocks(): { data: Float32Array; width: number } {
    const width = Math.ceil(this.width / BLOCK);
    const data = new Float32Array(width * Math.ceil(this.height / BLOCK));
    for (let k = 0; k < data.length; k++) {
      const [c0, r0] = [(k % width) * BLOCK, Math.floor(k / width) * BLOCK];
      let min = Infinity;
      for (let r = r0; r <= Math.min(r0 + BLOCK, this.height - 1); r++) for (let c = c0; c <= Math.min(c0 + BLOCK, this.width - 1); c++) min = Math.min(min, this.data[r * this.width + c]);
      data[k] = this.zero + min * this.unit;
    }
    return { data, width };
  }

  /** Normal por diferencias centrales en un vértice de la grilla (sin costuras entre chunks). */
  normalAt(col: number, row: number, out: [number, number, number]): void {
    const dx = (this.at(col + 1, row) - this.at(col - 1, row)) / (2 * this.spacing);
    const dz = (this.at(col, row + 1) - this.at(col, row - 1)) / (2 * this.spacing);
    const len = Math.hypot(dx, 1, dz);
    out[0] = -dx / len;
    out[1] = 1 / len;
    out[2] = -dz / len;
  }
}
