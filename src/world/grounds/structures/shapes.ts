import * as THREE from 'three/webgpu';
import kit from '../../../../config/grounds/structures/kit.json';
import { sendOnce } from '../../../render/sendOnce';
import { finishIndex, meshMaterial, structureMaterial, thinMaterial } from '../../../render/structureMaterial';
import type { Point } from '../format';
import type { LookName, Vec } from './format';

interface Look {
  /** Color en luz lineal, guardado como raíz (0…255). */
  color: readonly [number, number, number];
  finish: number;
}

const looks = new Map<LookName, Look>();

function lookOf(name: LookName): Look {
  let look = looks.get(name);
  if (!look) {
    const { color, finish } = kit.looks[name];
    const c = new THREE.Color(color);
    const root = (v: number): number => Math.round(Math.sqrt(v) * 255);
    looks.set(name, (look = { color: [root(c.r), root(c.g), root(c.b)], finish: finishIndex(finish) }));
  }
  return look;
}

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec): Vec => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const along = (a: Vec, u: Vec, s: number): Vec => [a[0] + u[0] * s, a[1] + u[1] * s, a[2] + u[2] * s];

/** Números por barra: de dónde a dónde, sus dos medidas (radio de cada punta, o medio ancho y medio alto) y su giro. */
const THIN = 9;

/** Barras finas de un tipo (tubos o platinas) de una celda: una pieza repetida, con su sitio por instancia. */
class Thin {
  readonly at: number[] = [];
  readonly color: number[] = [];

  push(a: Vec, b: Vec, s0: number, s1: number, turn: number, look: LookName): void {
    const { color, finish } = lookOf(look);
    this.at.push(...a, s0, ...b, s1, turn);
    this.color.push(...color, finish);
  }

  /** De la más gruesa a la más fina: de lejos se dibujan solo las primeras. */
  geometry(unitShape: THREE.BufferGeometry): { geometry: THREE.InstancedBufferGeometry; sizes: Float32Array } | null {
    const n = this.at.length / THIN;
    if (!n) return null;
    const size = (k: number): number => Math.max(this.at[k * THIN + 3], this.at[k * THIN + 7]);
    const order = Array.from({ length: n }, (_, k) => k).sort((p, q) => size(q) - size(p));
    const at = new Float32Array(n * THIN);
    const color = new Uint8Array(n * 4);
    const box = new THREE.Box3();
    const p = new THREE.Vector3();
    order.forEach((k, i) => {
      for (let c = 0; c < THIN; c++) at[i * THIN + c] = this.at[k * THIN + c];
      for (let c = 0; c < 4; c++) color[i * 4 + c] = this.color[k * 4 + c];
      for (const o of [0, 4]) box.expandByPoint(p.fromArray(at, i * THIN + o));
    });
    const geometry = new THREE.InstancedBufferGeometry();
    for (const [name, value] of Object.entries(unitShape.attributes)) geometry.setAttribute(name, value);
    geometry.setIndex(unitShape.index);
    const buffer = new THREE.InstancedInterleavedBuffer(at, THIN, 1);
    geometry.setAttribute('aFrom', new THREE.InterleavedBufferAttribute(buffer, 4, 0));
    geometry.setAttribute('aTo', new THREE.InterleavedBufferAttribute(buffer, 4, 4));
    geometry.setAttribute('aTurn', new THREE.InterleavedBufferAttribute(buffer, 1, 8));
    geometry.setAttribute('aLook', new THREE.InstancedBufferAttribute(color, 4, true));
    geometry.instanceCount = n;
    geometry.boundingBox = box;
    geometry.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    geometry.boundingSphere.radius += 0.5;
    return { geometry, sizes: Float32Array.from(order, size) };
  }
}

/** Tubo de a a b con las puntas redondas: `position` = (coseno, seno, punta) y `normal` = hacia afuera en su marco. */
function tubeShape(sides: number): THREE.BufferGeometry {
  const position: number[] = [];
  const normal: number[] = [];
  const index: number[] = [];
  for (const end of [0, 1]) {
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      position.push(Math.cos(a), Math.sin(a), end);
      normal.push(Math.cos(a), Math.sin(a), 0);
    }
  }
  // Las dos puntas: la normal a lo largo del eje dice que ahí el tubo se cierra.
  for (const end of [0, 1]) {
    position.push(0, 0, end);
    normal.push(0, 0, end ? 1 : -1);
  }
  for (let k = 0; k < sides; k++) {
    const n = (k + 1) % sides;
    index.push(k, n, sides + n, k, sides + n, sides + k);
    index.push(sides * 2, n, k, sides * 2 + 1, sides + k, sides + n);
  }
  return shape(position, normal, index);
}

/** Barra de sección rectangular, de aristas vivas. */
function barShape(): THREE.BufferGeometry {
  const box = new THREE.BoxGeometry(2, 2, 1).translate(0, 0, 0.5);
  return shape([...box.getAttribute('position').array], [...box.getAttribute('normal').array], [...box.index!.array]);
}

function shape(position: number[], normal: number[], index: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setIndex(index);
  return g;
}

/** Lo macizo de una celda, con sus vértices en el mundo. */
class Solid {
  readonly position: number[] = [];
  readonly normal: number[] = [];
  readonly color: number[] = [];
  /** Metros sobre la cara (x a lo largo del puente, y a lo ancho) y alto sobre el suelo. */
  readonly at: number[] = [];
  readonly index: number[] = [];

  geometry(): THREE.BufferGeometry | null {
    const n = this.position.length / 3;
    if (!n) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.position), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(Int8Array.from(this.normal, (v) => Math.round(v * 127)), 4, true));
    g.setAttribute('aLook', new THREE.BufferAttribute(Uint8Array.from(this.color), 4, true));
    g.setAttribute('aAt', new THREE.BufferAttribute(new Float32Array(this.at), 3));
    g.setIndex(new THREE.BufferAttribute(n < 65536 ? new Uint16Array(this.index) : new Uint32Array(this.index), 1));
    return g;
  }
}

interface Cell {
  solid: Solid;
  /** Paños de malla de alambre. */
  nets: Solid;
  tubes: Thin;
  bars: Thin;
}

/** Con qué se dibuja: junta todo en pocas mallas por celda. */
export class Shapes {
  private readonly cells = new Map<string, Cell>();
  /** Suelo bajo la pieza que se arma: de ahí sale a qué alto queda para la luz de los postes. */
  floor = 0;

  /** `side`: lado de cada celda (m). */
  constructor(private readonly side: number = kit.draw.cell) {}

  private cell(x: number, z: number): Cell {
    const cell = this.side;
    const key = `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
    let c = this.cells.get(key);
    if (!c) this.cells.set(key, (c = { solid: new Solid(), nets: new Solid(), tubes: new Thin(), bars: new Thin() }));
    return c;
  }

  tube(a: Vec, b: Vec, r: number, look: LookName, end = r): void {
    this.cell((a[0] + b[0]) / 2, (a[2] + b[2]) / 2).tubes.push(a, b, r, end, 0, look);
  }

  /** Platina de a a b: `width` hacia los lados y `height` hacia arriba; parada, `width` va hacia `turn` (rad). */
  bar(a: Vec, b: Vec, width: number, height: number, look: LookName, turn = 0): void {
    this.cell((a[0] + b[0]) / 2, (a[2] + b[2]) / 2).bars.push(a, b, width / 2, height / 2, turn, look);
  }

  /** Cara plana de 3 o más vértices, vista desde el lado hacia el que apunta `out`. */
  face(points: readonly Vec[], out: Vec, look: LookName, at?: readonly Point[]): void {
    const [c] = points;
    const { solid } = this.cell(c[0], c[2]);
    let n = unit(cross(sub(points[1], c), sub(points[2], c)));
    if (!Number.isFinite(n[0]) || Math.hypot(...n) < 0.5) n = unit(out);
    const flip = n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0;
    if (flip) n = [-n[0], -n[1], -n[2]];
    const first = solid.position.length / 3;
    points.forEach((p, k) => this.vertex(solid, p, n, look, at?.[k] ?? facing(p, n)));
    for (let k = 1; k + 1 < points.length; k++) solid.index.push(first, first + (flip ? k + 1 : k), first + (flip ? k : k + 1));
  }

  /** Un piso o un cielo de cualquier contorno, también con entrantes. */
  flat(ring: readonly Point[], y: number, up: 1 | -1, look: LookName): void {
    const flat = ring.map(([x, z]) => new THREE.Vector2(x, z));
    for (const tri of THREE.ShapeUtils.triangulateShape(flat, [])) this.face(tri.map((k): Vec => [ring[k][0], y, ring[k][1]]), [0, up, 0], look);
  }

  /** Superficie curva: filas de puntos con las normales suavizadas, hacia un lado (`side` 1 o −1). Cada cuadro lleva su color. */
  surface(rows: readonly (readonly Vec[])[], side: 1 | -1, look: (i: number, j: number) => LookName): void {
    const last = [rows.length - 1, rows[0].length - 1];
    const ends = Math.hypot(...sub(rows[last[0]][0], rows[last[0]][last[1]])) < 1e-3 && Math.hypot(...sub(rows[0][0], rows[0][last[1]])) < 1e-3;
    const normal = (i: number, j: number): Vec => {
      const [i0, i1] = [Math.max(0, i - 1), Math.min(last[0], i + 1)];
      // En un contorno cerrado, el último punto es el primero.
      const [j0, j1] = ends ? [j ? j - 1 : last[1] - 1, j < last[1] ? j + 1 : 1] : [Math.max(0, j - 1), Math.min(last[1], j + 1)];
      const n = unit(cross(sub(rows[i1][j], rows[i0][j]), sub(rows[i][j1], rows[i][j0])));
      return [n[0] * side, n[1] * side, n[2] * side];
    };
    const [c] = rows[0];
    const { solid } = this.cell(c[0], c[2]);
    for (let i = 0; i < last[0]; i++) {
      for (let j = 0; j < last[1]; j++) {
        const name = look(i, j);
        const first = solid.position.length / 3;
        for (const [a, b] of [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]] as const) {
          const n = normal(a, b);
          this.vertex(solid, rows[a][b], n, name, facing(rows[a][b], n));
        }
        const [p, q] = side > 0 ? [1, 2] : [2, 1];
        solid.index.push(first, first + p, first + q, first, first + (side > 0 ? 2 : 3), first + (side > 0 ? 3 : 2));
      }
    }
  }

  /** Paño de malla parado de a a b (los dos pies), de `low` a `high` sobre ellos. */
  net(a: Vec, b: Vec, low: number, high: number, look: LookName): void {
    const { nets } = this.cell((a[0] + b[0]) / 2, (a[2] + b[2]) / 2);
    const long = Math.hypot(b[0] - a[0], b[2] - a[2]);
    const n: Vec = [-(b[2] - a[2]) / (long || 1), 0, (b[0] - a[0]) / (long || 1)];
    const first = nets.position.length / 3;
    for (const [p, l, h] of [[a, 0, low], [b, long, low], [b, long, high], [a, 0, high]] as const) this.vertex(nets, [p[0], p[1] + h, p[2]], n, look, [l, h]);
    nets.index.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }

  private vertex(solid: Solid, p: Vec, n: Vec, look: LookName, at: Point): number {
    const { color, finish } = lookOf(look);
    solid.position.push(...p);
    solid.normal.push(n[0], n[1], n[2], 0);
    solid.color.push(...color, finish);
    solid.at.push(at[0], at[1], p[1] - this.floor);
    return solid.position.length / 3 - 1;
  }

  /** Caja con el pie en (x, y, z), girada `turn` (rad): `size` = a lo largo de `turn`, alto, a lo ancho. */
  box(at: Vec, size: Vec, turn: number, look: LookName, bottom = false): void {
    const [ux, uz] = [Math.cos(turn) / 2, Math.sin(turn) / 2];
    const p = (i: number, j: number, k: number): Vec => [at[0] + ux * size[0] * i - uz * size[2] * k, at[1] + size[1] * j, at[2] + uz * size[0] * i + ux * size[2] * k];
    const o = (i: number, k: number): Vec => [ux * i - uz * k, 0, uz * i + ux * k];
    this.face([p(-1, 1, -1), p(1, 1, -1), p(1, 1, 1), p(-1, 1, 1)], [0, 1, 0], look);
    if (bottom) this.face([p(-1, 0, -1), p(1, 0, -1), p(1, 0, 1), p(-1, 0, 1)], [0, -1, 0], look);
    for (const s of [-1, 1]) {
      this.face([p(s, 0, -1), p(s, 0, 1), p(s, 1, 1), p(s, 1, -1)], o(s, 0), look);
      this.face([p(-1, 0, s), p(1, 0, s), p(1, 1, s), p(-1, 1, s)], o(0, s), look);
    }
  }

  /** Viga de a a b, de sección rectangular (maciza, para lo grueso). */
  beam(a: Vec, b: Vec, width: number, height: number, look: LookName): void {
    const u = unit(sub(b, a));
    const side = Math.abs(u[1]) > 0.999 ? ([1, 0, 0] as Vec) : unit(cross(u, [0, 1, 0]));
    const up = cross(side, u);
    const p = (e: Vec, i: number, j: number): Vec => along(along(e, side, (width / 2) * i), up, (height / 2) * j);
    const neg = (v: Vec): Vec => [-v[0], -v[1], -v[2]];
    this.face([p(a, -1, 1), p(a, 1, 1), p(b, 1, 1), p(b, -1, 1)], up, look);
    this.face([p(a, -1, -1), p(a, 1, -1), p(b, 1, -1), p(b, -1, -1)], neg(up), look);
    this.face([p(a, 1, -1), p(a, 1, 1), p(b, 1, 1), p(b, 1, -1)], side, look);
    this.face([p(a, -1, -1), p(a, -1, 1), p(b, -1, 1), p(b, -1, -1)], neg(side), look);
    this.face([p(a, -1, -1), p(a, 1, -1), p(a, 1, 1), p(a, -1, 1)], neg(u), look);
    this.face([p(b, -1, -1), p(b, 1, -1), p(b, 1, 1), p(b, -1, 1)], u, look);
  }

  /** Torneado alrededor del eje de a a b: radios por distancia al pie. Los quiebres quedan vivos con `sharp`. */
  turned(a: Vec, b: Vec, profile: readonly Point[], sides: number, look: LookName, sharp = false): void {
    const u = unit(sub(b, a));
    const x = Math.abs(u[1]) > 0.999 ? ([1, 0, 0] as Vec) : unit(cross(u, [0, 1, 0]));
    const y = cross(u, x);
    const { solid } = this.cell(a[0], a[2]);
    const slope = (k: number): Point => {
      const [p, q] = [profile[k], profile[k + 1]];
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      return [(q[1] - p[1]) / l, -(q[0] - p[0]) / l];
    };
    const ring = (k: number, n: Point): number => {
      const [r, h] = profile[k];
      const first = solid.position.length / 3;
      for (let j = 0; j <= sides; j++) {
        const t = (j / sides) * Math.PI * 2;
        const d = along(along([0, 0, 0], x, Math.cos(t)), y, Math.sin(t));
        this.vertex(solid, along(along(a, u, h), d, r), unit(along(along([0, 0, 0], d, n[0]), u, n[1])), look, [t * r, h]);
      }
      return first;
    };
    const last = profile.length - 1;
    let below = ring(0, slope(0));
    for (let k = 0; k < last; k++) {
      const here = slope(k);
      const next = k + 1 < last ? slope(k + 1) : here;
      const mixed: Point = sharp ? here : (unit([here[0] + next[0], here[1] + next[1], 0]) as unknown as Point);
      const above = ring(k + 1, mixed);
      for (let j = 0; j < sides; j++) solid.index.push(below + j, below + j + 1, above + j + 1, below + j, above + j + 1, above + j);
      below = sharp && k + 1 < last ? ring(k + 1, next) : above;
    }
  }

  /** Las mallas de todas las celdas y, de cada una fina, los tamaños de sus barras de mayor a menor. */
  build(sides: number): { mesh: THREE.Mesh; sizes: Float32Array | null }[] {
    const units = { tubes: tubeShape(sides), bars: barShape() };
    const out: { mesh: THREE.Mesh; sizes: Float32Array | null }[] = [];
    const add = (geometry: THREE.BufferGeometry, material: THREE.Material, name: string, sizes: Float32Array | null): void => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = `structures-${name}`;
      mesh.castShadow = mesh.receiveShadow = true;
      out.push({ mesh, sizes });
    };
    for (const cell of this.cells.values()) {
      const solid = cell.solid.geometry();
      if (solid) {
        sendOnce(solid);
        add(solid, structureMaterial(), 'solid', null);
      }
      const nets = cell.nets.geometry();
      if (nets) {
        sendOnce(nets);
        add(nets, meshMaterial(), 'nets', null);
        out[out.length - 1].mesh.castShadow = false;
      }
      for (const kind of ['tubes', 'bars'] as const) {
        const thin = cell[kind].geometry(units[kind]);
        if (thin) add(thin.geometry, thinMaterial(kind), kind, thin.sizes);
      }
    }
    this.cells.clear();
    return out;
  }
}

/** Metros sobre una cara cualquiera, para el dibujo de su material. */
function facing(p: Vec, n: Vec): Point {
  if (Math.abs(n[1]) > 0.7) return [p[0], p[2]];
  return Math.abs(n[0]) > Math.abs(n[2]) ? [p[2], p[1]] : [p[0], p[1]];
}
