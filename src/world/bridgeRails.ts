import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';

/** Barandas con forma propia (config/game.json → bridges.railings.models): murete, postes y tubos. */
export type RailModel = GameConfig['bridges']['railings']['models'][keyof GameConfig['bridges']['railings']['models']];

/** Lo que hace falta de una malla en construcción (world/bridges.ts → MeshData). */
export interface Sink {
  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, c: THREE.Color, u?: number, v?: number, deck?: readonly number[]): number;
  quad(a: number, b: number, c: number, d: number, back?: boolean): void;
}

/** Un punto de la línea de la baranda: dónde está, arriba del murete, a cuánto del inicio y hacia dónde es afuera. */
export interface RailPoint {
  x: number;
  y: number;
  z: number;
  s: number;
  nx: number;
  nz: number;
}

/** El mismo modelo con su fierro de otro color. */
export const painted = (m: RailModel, metal: string): RailModel =>
  ({ ...m, post: { ...m.post, color: metal, cap: metal }, tubes: { ...m.tubes, list: m.tubes.list.map((t) => ({ ...t, color: metal })) } }) as RailModel;

/** Alto de la baranda sobre el tablero, con su murete (m): hasta ahí es muro. */
export const railHeight = (m: RailModel): number => m.base.height + m.post.height;

/** Si esta baranda va en el borde de tipo `style`, del lado `side` (-1 izquierda, 1 derecha; un modelo con lado 0 va en los dos). */
export const railOn = (m: RailModel, style: string, side: number): boolean => m.on === style && (m.side === 0 || m.side === side);

/** Canales del tablero (render/shading/deck.ts) para cada acabado: liso, hormigón a la intemperie o lámina pintada a franjas. */
const FINISH = { plain: [0, 0, -1, 0], concrete: [0, 0, -3, 0], striped: [0, 0, -4, 0] } as const;

const finishOf = (name: string): readonly number[] => {
  const known = FINISH[name as keyof typeof FINISH];
  if (!known) throw new Error(`Acabado de baranda desconocido en config/game.json: ${name}`);
  return known;
};

/**
 * Contorno de `sides` lados de una barra de radio `r`: cada lado con sus dos puntas y sus normales.
 * Con cuatro es una barra cuadrada de lados planos, y `r` es la mitad del lado.
 */
function profile(sides: number, r: number): { at: [number, number]; n: [number, number] }[][] {
  const turn = (i: number): [number, number] => [Math.cos((i / sides) * Math.PI * 2), Math.sin((i / sides) * Math.PI * 2)];
  return Array.from({ length: sides }, (_, i) => {
    if (sides !== 4) return [i, i + 1].map((k) => ({ at: [turn(k)[0] * r, turn(k)[1] * r], n: turn(k) }));
    const n = turn(i);
    return [-0.5, 0.5].map((k) => ({ at: [turn(i + k)[0] * r * Math.SQRT2, turn(i + k)[1] * r * Math.SQRT2], n }));
  });
}

/** Un poste con su tapa, de pie en el origen: `x` hacia afuera del puente, `z` a lo largo. Se dibuja repetido (`placePosts`). */
export function postGeometry({ base, post }: RailModel): THREE.BufferGeometry {
  const [pos, nor, col, uv, idx] = [[], [], [], [], []] as number[][];
  const put = ([u, w]: [number, number], v: number, n: readonly number[], c: THREE.Color): void => {
    pos.push(u, v, w);
    nor.push(...n);
    col.push(c.r, c.g, c.b);
    uv.push(u + w, base.height + v);
  };
  const [side, top] = [new THREE.Color(post.color), new THREE.Color(post.cap)];
  const bar = profile(post.sides, post.radius);
  for (const pair of bar) {
    const k = pos.length / 3;
    // El pie se hunde: el tablero sube o baja a lo ancho del poste.
    for (const v of [post.height, -0.05]) for (const { at, n } of pair) put(at, v, [n[0], 0, n[1]], side);
    idx.push(k, k + 1, k + 3, k, k + 3, k + 2);
  }
  const lid = pos.length / 3;
  for (const [p] of bar) put(p.at, post.height, [0, 1, 0], top);
  for (let i = 1; i + 1 < bar.length; i++) idx.push(lid, lid + i + 1, lid + i);
  const g = new THREE.BufferGeometry();
  const count = pos.length / 3;
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aSurfaceUv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aDeck', new THREE.Float32BufferAttribute(Array.from({ length: count }, () => finishOf(post.finish)).flat(), 4));
  g.setIndex(idx);
  return g;
}

/** Dónde va cada poste, cada `every` m del puente: x, y, z y hacia dónde es afuera. */
function placePosts(line: readonly RailPoint[], { post: { every } }: RailModel, out: number[]): void {
  for (let k = 0; k + 1 < line.length; k++) {
    const [a, b] = [line[k], line[k + 1]];
    for (let s = Math.ceil(a.s / every) * every; s < b.s; s += every) {
      const t = (s - a.s) / (b.s - a.s);
      out.push(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t, a.nx, a.nz);
    }
  }
}

/** Los puntos que hacen falta: en lo recto, uno cada `gap` m (la luz de los postes va por vértice). */
export function thin(line: readonly RailPoint[], gap = 9, off = 0.012): RailPoint[] {
  const out = [line[0]];
  for (let from = 0; from + 1 < line.length; ) {
    const a = line[from];
    let to = from + 1;
    const fits = (end: number): boolean => {
      const b = line[end];
      return line.slice(from + 1, end).every((p) => {
        const t = (p.s - a.s) / (b.s - a.s);
        return Math.hypot(a.x + (b.x - a.x) * t - p.x, a.y + (b.y - a.y) * t - p.y, a.z + (b.z - a.z) * t - p.z) < off;
      });
    };
    while (to + 1 < line.length && line[to + 1].s - a.s < gap && fits(to + 1)) to++;
    out.push(line[to]);
    from = to;
  }
  return out;
}

/** Los tubos, a lo largo de toda la línea. */
function tubes(mesh: Sink, line: readonly RailPoint[], { base, tubes: { sides, list } }: RailModel): void {
  for (const { at, radius, color, finish } of list) {
    const deck = finishOf(finish);
    const paint = new THREE.Color(color);
    const bar = profile(sides, radius);
    // Los lados planos no comparten vértices.
    const [ring, step] = sides === 4 ? [bar.flat(), 2] : [[...bar.map(([p]) => p), bar[sides - 1][1]], 1];
    let last: number[] | null = null;
    for (const p of line) {
      const row = ring.map(({ at: [c, v], n }) => mesh.vertex(p.x + p.nx * c, p.y + at + v, p.z + p.nz * c, p.nx * n[0], n[1], p.nz * n[0], paint, p.s, base.height + at + v, deck));
      if (last) for (let i = 0; i + 1 < row.length; i += step) mesh.quad(last[i], last[i + 1], row[i + 1], row[i]);
      last = row;
    }
  }
}

/** La baranda sobre su murete, que ya está puesto: los tubos a la malla, y dónde van los postes a `posts`. */
export function buildRail(mesh: Sink, posts: number[], line: readonly RailPoint[], model: RailModel): void {
  if (line.length < 2) return;
  placePosts(line, model, posts);
  tubes(mesh, thin(line), model);
}
