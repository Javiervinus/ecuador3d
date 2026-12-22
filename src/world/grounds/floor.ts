import { ShapeUtils, Vector2 } from 'three/webgpu';
import { area, band } from './clip';
import { type GroundLevel, type Point, inRing } from './format';

/** Un pedazo de piso de una sola altura o pendiente. */
export interface Piece {
  /** Contorno y huecos. */
  rings: Point[][];
  y(x: number, z: number): number;
}

/** Un nivel listo para usar: su contorno en triángulos y su altura en cada punto. */
export class Floor {
  readonly rings: Point[][];
  readonly points: Point[];
  readonly faces: number[][];
  /** Altura en cada punto, sin escalones. */
  readonly heights: number[];
  private readonly flat: number | null;
  /** Por triángulo: lo que hace falta para saber dónde cae un punto (`slope`), que se pide miles de veces. */
  private readonly spans: Float64Array;
  private readonly low: number;
  private readonly rise: number;

  constructor(readonly level: GroundLevel) {
    const h = level.height;
    this.rings = [level.polygon, ...(level.holes ?? [])];
    this.points = this.rings.flat();
    const loops = this.rings.map((ring) => ring.map(([x, z]) => new Vector2(x, z)));
    this.faces = ShapeUtils.triangulateShape(loops[0], loops.slice(1));
    if (typeof h === 'number') this.heights = this.points.map(() => h);
    else if (Array.isArray(h)) this.heights = h.flat();
    else {
      const [ux, uz] = [h.to[0] - h.from[0], h.to[1] - h.from[1]];
      this.heights = this.points.map(([x, z]) => h.h0 + (h.h1 - h.h0) * Math.min(1, Math.max(0, ((x - h.from[0]) * ux + (z - h.from[1]) * uz) / (ux * ux + uz * uz))));
    }
    if (this.heights.length !== this.points.length) throw new Error(`El nivel ${level.id} tiene ${this.points.length} vértices y ${this.heights.length} alturas`);
    this.low = Math.min(...this.heights);
    this.rise = Math.max(...this.heights) - this.low;
    this.flat = this.rise < 1e-3 ? this.low : null;
    this.spans = this.flat === null ? this.spansOf() : new Float64Array(0);
  }

  contains(x: number, z: number): boolean {
    if (!inRing(this.rings[0], x, z)) return false;
    for (let k = 1; k < this.rings.length; k++) if (inRing(this.rings[k], x, z)) return false;
    return true;
  }

  /** Altura del piso en un punto de adentro (en una escalera, la de su huella). */
  y(x: number, z: number): number {
    if (this.flat !== null) return this.flat;
    const h = this.slope(x, z);
    const { steps } = this.level;
    return steps ? this.tread(Math.min(steps - 1, Math.max(0, Math.floor(((h - this.low) / this.rise) * steps)))) : h;
  }

  /** Altura de la huella k (la primera ya va una contrahuella arriba). */
  private tread(k: number): number {
    return this.low + (this.rise * (k + 1)) / this.level.steps!;
  }

  /** Diez números por triángulo: sus lados respecto al vértice c, c, el determinante y las tres alturas. */
  private spansOf(): Float64Array {
    const out: number[] = [];
    for (const face of this.faces) {
      const [a, b, c] = face.map((k) => this.points[k]);
      const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
      if (Math.abs(det) < 1e-9) continue;
      out.push(b[1] - c[1], c[0] - b[0], c[1] - a[1], a[0] - c[0], c[0], c[1], det, this.heights[face[0]], this.heights[face[1]], this.heights[face[2]]);
    }
    return new Float64Array(out);
  }

  private slope(x: number, z: number): number {
    const { spans } = this;
    let best = Infinity;
    let out = this.low;
    for (let k = 0; k < spans.length; k += 10) {
      const dx = x - spans[k + 4];
      const dz = z - spans[k + 5];
      const det = spans[k + 6];
      const wa = (spans[k] * dx + spans[k + 1] * dz) / det;
      const wb = (spans[k + 2] * dx + spans[k + 3] * dz) / det;
      const wc = 1 - wa - wb;
      // Justo en un borde puede quedar un pelo afuera de todos: vale el más cercano.
      const miss = Math.max(0, -Math.min(wa, wb, wc));
      if (miss < best) {
        best = miss;
        out = spans[k + 7] * wa + spans[k + 8] * wb + spans[k + 9] * wc;
        if (miss === 0) break;
      }
    }
    return out;
  }

  /** Lo que se dibuja: el nivel entero, sus triángulos si está inclinado, o las huellas de la escalera. */
  pieces(): Piece[] {
    if (this.flat !== null) return [{ rings: this.rings, y: () => this.flat! }];
    const { steps } = this.level;
    return this.faces.flatMap((face): Piece[] => {
      const ring = face.map((k) => this.points[k]);
      if (Math.abs(area(ring)) < 1e-4) return [];
      if (!steps) return [{ rings: [ring], y: (x, z) => this.slope(x, z) }];
      const at = face.map((k) => ((this.heights[k] - this.low) / this.rise) * steps);
      return Array.from({ length: steps }, (_, k): Piece => {
        const y = this.tread(k);
        return { rings: [band(ring, at, k, k + 1)], y: () => y };
      }).filter((piece) => piece.rings[0].length > 0);
    });
  }
}
