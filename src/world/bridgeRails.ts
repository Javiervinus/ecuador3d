import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';

/** Barandas con forma propia (config/game.json → bridges.railings.models): murete, postes y tubos. */
export type RailModel = GameConfig['bridges']['railings']['models'][keyof GameConfig['bridges']['railings']['models']];

/** Lo que hace falta de una malla en construcción (world/bridges.ts → MeshData). */
interface Sink {
  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, c: THREE.Color): number;
  quad(a: number, b: number, c: number, d: number): void;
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

/** Alto de la baranda sobre el tablero, con su murete (m): hasta ahí es muro. */
export const railHeight = (m: RailModel): number => m.base.height + m.post.height;

/** Si esta baranda va en el borde de tipo `style`, del lado `side` (-1 izquierda, 1 derecha; un modelo con lado 0 va en los dos). */
export const railOn = (m: RailModel, style: string, side: number): boolean => m.on === style && (m.side === 0 || m.side === side);

/** Los postes, con su tapa, cada `every` m del puente. */
function posts(mesh: Sink, line: readonly RailPoint[], { post }: RailModel): void {
  const [side, top] = [new THREE.Color(post.color), new THREE.Color(post.cap)];
  const { every, radius: r, height, sides } = post;
  for (let k = 0; k + 1 < line.length; k++) {
    const [a, b] = [line[k], line[k + 1]];
    for (let s = Math.ceil(a.s / every) * every; s < b.s; s += every) {
      const t = (s - a.s) / (b.s - a.s);
      const [x, y, z] = [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t];
      const at = (i: number): [number, number] => [Math.cos((i / sides) * Math.PI * 2), Math.sin((i / sides) * Math.PI * 2)];
      for (let i = 0; i < sides; i++) {
        const [[c0, s0], [c1, s1]] = [at(i), at(i + 1)];
        const wall = (c: number, n: number, v: number): number => mesh.vertex(x + c * r, y + v, z + n * r, c, 0, n, side);
        // El pie se hunde: el tablero sube o baja a lo ancho del poste.
        mesh.quad(wall(c0, s0, height), wall(c1, s1, height), wall(c1, s1, -0.05), wall(c0, s0, -0.05));
        const lid = (c: number, n: number): number => mesh.vertex(x + c * r, y + height, z + n * r, 0, 1, 0, top);
        if (i % 2 === 0) mesh.quad(lid(0, 0), lid(c0, s0), lid(c1, s1), lid(...at(i + 2)));
      }
    }
  }
}

/** Los tubos, a lo largo de toda la línea. */
function tubes(mesh: Sink, line: readonly RailPoint[], model: RailModel): void {
  const { sides, list } = model.tubes;
  for (const { at, radius, color } of list) {
    const paint = new THREE.Color(color);
    let last: number[] | null = null;
    for (const p of line) {
      const row = Array.from({ length: sides + 1 }, (_, i) => {
        const [c, s] = [Math.cos((i / sides) * Math.PI * 2), Math.sin((i / sides) * Math.PI * 2)];
        return mesh.vertex(p.x + p.nx * c * radius, p.y + at + s * radius, p.z + p.nz * c * radius, p.nx * c, s, p.nz * c, paint);
      });
      if (last) for (let i = 0; i < sides; i++) mesh.quad(last[i], last[i + 1], row[i + 1], row[i]);
      last = row;
    }
  }
}

/** La baranda sobre su murete, que ya está puesto. */
export function buildRail(mesh: Sink, line: readonly RailPoint[], model: RailModel): void {
  posts(mesh, line, model);
  tubes(mesh, line, model);
}
