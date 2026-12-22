import * as THREE from 'three/webgpu';
import { type Batch, PATTERN, type Surface, glowOf, patternOf } from './monumentParts';
import type { Look, Point, Vec3 } from './pavilionFormat';

/** Un material con nombre ya leído de la config. */
export interface Ink {
  color: THREE.Color;
  surface: Surface;
  /** El acabado que pide (una clave de `finishes`); vacío, el de los monumentos. */
  finish: string;
}

export function inkOf(look: Look): Ink {
  const surface: Surface = { pattern: patternOf(look.pattern ?? 'none'), scale: look.scale, tone: look.tone, ao: look.ao ?? 1 };
  if (look.glow) surface.glow = glowOf(look.glow);
  return { color: new THREE.Color(look.color), surface, finish: look.finish ?? '' };
}

/** A qué malla va lo que se dibuja: una por acabado, y aparte lo que solo se ve de cerca. */
export type BatchOf = (finish: string, near: boolean) => Batch;

const ONE = [1, 1, 1, 1, 1, 1, 1, 1];
const [_a, _b, _c, _d, _n, _e1, _e2] = Array.from({ length: 7 }, () => new THREE.Vector3());

/**
 * Dibuja caras en el marco de una pieza: las lleva al del lugar con su matriz (también si la espeja) y
 * las reparte por material. Todas las piezas de world/pavilionShapes.ts salen de acá.
 */
export class Pen {
  private readonly flip: boolean;

  constructor(
    private readonly inks: ReadonlyMap<string, Ink>,
    private readonly batchOf: BatchOf,
    readonly matrix: THREE.Matrix4,
    /** Solo de cerca. */
    readonly near = false,
    private readonly swap: Readonly<Record<string, string>> = {},
  ) {
    this.flip = matrix.determinant() < 0;
  }

  at(matrix: THREE.Matrix4, near = false, swap?: Record<string, string>): Pen {
    const names = swap ? { ...this.swap, ...Object.fromEntries(Object.entries(swap).map(([from, to]) => [from, this.swap[to] ?? to])) } : this.swap;
    return new Pen(this.inks, this.batchOf, this.matrix.clone().multiply(matrix), this.near || near, names);
  }

  ink(name: string): Ink {
    const ink = this.inks.get(this.swap[name] ?? name);
    if (!ink) throw new Error(`Material desconocido en config/sites: ${name}`);
    return ink;
  }

  private uv(ink: Ink, uv?: readonly number[]): readonly number[] | undefined {
    // Los bloques se miden solos en la posición: sus uv solo llevan la escala (render/shading/patterns.ts).
    return ink.surface.pattern === PATTERN.blocks ? ONE : uv;
  }

  /** Cara a-b-c-d en sentido antihorario vista de afuera; `ao` se multiplica por la del material. */
  quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, look: string, ao = 1, uv?: readonly number[]): void {
    const ink = this.ink(look);
    const surface = ao === 1 ? ink.surface : { ...ink.surface, ao: (ink.surface.ao as number) * ao };
    const m = this.matrix;
    _a.copy(a).applyMatrix4(m);
    _b.copy(b).applyMatrix4(m);
    _c.copy(c).applyMatrix4(m);
    _d.copy(d).applyMatrix4(m);
    let map = this.uv(ink, uv);
    if (!map && this.flip) map = [0, 0, a.distanceTo(b), a.distanceTo(d)];
    const batch = this.batchOf(ink.finish, this.near);
    if (!this.flip) return batch.quad(_a, _b, _c, _d, ink.color, surface, map);
    if (map!.length === 4) {
      const [u0, v0, u1, v1] = map!;
      map = [u0, v0, u1, v0, u1, v1, u0, v1];
    }
    const [ax, ay, bx, by, cx, cy, dx, dy] = map!;
    batch.quad(_a, _d, _c, _b, ink.color, surface, [ax, ay, dx, dy, cx, cy, bx, by]);
  }

  /** La misma cara, dada vuelta si hace falta para que mire hacia `hint`. */
  facing(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, hint: THREE.Vector3, look: string, ao = 1): void {
    _n.crossVectors(_e1.subVectors(c, a), _e2.subVectors(d, b));
    if (_n.dot(hint) >= 0) this.quad(a, b, c, d, look, ao);
    else this.quad(b, a, d, c, look, ao);
  }

  /** Triángulo que mira hacia `hint`, con las uv en planta (x, z). */
  tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, hint: THREE.Vector3, look: string, ao = 1): void {
    const ink = this.ink(look);
    const surface = ao === 1 ? ink.surface : { ...ink.surface, ao: (ink.surface.ao as number) * ao };
    _n.crossVectors(_e1.subVectors(b, a), _e2.subVectors(c, a));
    let [p, q, r] = _n.dot(hint) >= 0 ? [a, b, c] : [a, c, b];
    if (this.flip) [q, r] = [r, q];
    const uv = [p, q, r].flatMap((v) => [v.x, v.z]);
    const m = this.matrix;
    this.batchOf(ink.finish, this.near).tri(_a.copy(p).applyMatrix4(m), _b.copy(q).applyMatrix4(m), _c.copy(r).applyMatrix4(m), ink.color, surface, this.uv(ink, uv)?.slice(0, 6));
  }

  /** Una geometría con sus normales (lo redondo y lo esculpido). */
  geometry(g: THREE.BufferGeometry, look: string, ao = 1): void {
    const ink = this.ink(look);
    const surface = { ...ink.surface, ao: (ink.surface.ao as number) * ao };
    if (ink.surface.pattern === PATTERN.blocks) (g.getAttribute('uv') as THREE.BufferAttribute | undefined)?.array.fill(1);
    this.batchOf(ink.finish, this.near).geometry(g, this.matrix, ink.color, surface);
    g.dispose();
  }

  /** Caja centrada en planta en (x, z) con el pie en y; sin las caras de `skip` (n, s, e, o, a, b). */
  box(x: number, y: number, z: number, w: number, h: number, d: number, look: string, ao = 1): void {
    const v = (sx: number, sy: number, sz: number): THREE.Vector3 => new THREE.Vector3(x + (sx * w) / 2, y + sy * h, z + (sz * d) / 2);
    const [p000, p100, p110, p010] = [v(-1, 0, -1), v(1, 0, -1), v(1, 1, -1), v(-1, 1, -1)];
    const [p001, p101, p111, p011] = [v(-1, 0, 1), v(1, 0, 1), v(1, 1, 1), v(-1, 1, 1)];
    this.quad(p001, p101, p111, p011, look, ao, [0, y, w, y + h]);
    this.quad(p100, p000, p010, p110, look, ao, [0, y, w, y + h]);
    this.quad(p101, p100, p110, p111, look, ao, [0, y, d, y + h]);
    this.quad(p000, p001, p011, p010, look, ao, [0, y, d, y + h]);
    this.quad(p011, p111, p110, p010, look, ao);
    this.quad(p000, p100, p101, p001, look, ao * 0.6);
  }
}

/** Un contorno en planta con el lado de afuera ya resuelto (ver `outline`). */
export interface Outline {
  points: Point[];
  /** El tramo de cada lado: los de un mismo arco comparten número. */
  run: number[];
  on: (string | undefined)[];
}

export const v3 = (p: Vec3 | readonly number[]): THREE.Vector3 => new THREE.Vector3(p[0], p[1], p[2]);

/** Matriz de un marco en `at`, girado `turn` grados en planta (0 = +x, 90 = +z). */
export function frame(at: readonly number[], turn = 0, tilt?: Point): THREE.Matrix4 {
  const m = new THREE.Matrix4().makeRotationY(-THREE.MathUtils.degToRad(turn));
  if (tilt) {
    const [x, z] = tilt.map(THREE.MathUtils.degToRad);
    m.multiply(new THREE.Matrix4().makeRotationZ(x)).multiply(new THREE.Matrix4().makeRotationX(-z));
  }
  return m.setPosition(at[0], at[1], at[2]);
}
