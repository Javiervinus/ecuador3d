import * as THREE from 'three/webgpu';
import type { Heightmap } from '../heightmap';
import { area, subtract } from './clip';
import type { Point } from './format';
import type { Grounds } from './grounds';

/** Los lados de un triángulo (sus dos puntas) y el vértice de enfrente. */
const SIDES = [
  [0, 1, 2],
  [1, 2, 0],
  [2, 0, 1],
] as const;

interface Grid {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  index: Uint32Array;
}

interface Hole {
  triangle: Point[];
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}
const known = new WeakMap<Grounds, Hole[]>();
/** Los triángulos de todos los pisos propios, con su caja: se arman una vez para todo el relieve. */
function holesOf(grounds: Grounds): Hole[] {
  let holes = known.get(grounds);
  if (!holes) {
    holes = grounds.zones.flatMap((zone) =>
      zone.floors.flatMap((floor) =>
        floor.faces.map((face) => {
          const t = face.map((k) => floor.points[k]);
          const [xs, zs] = [t.map((v) => v[0]), t.map((v) => v[1])];
          return { triangle: area(t) > 0 ? t : t.reverse(), x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
        }),
      ),
    );
    known.set(grounds, holes);
  }
  return holes;
}

/**
 * Quita de un tramo del relieve lo que tapan los suelos propios: los triángulos enteros salen, y de los
 * que quedan a medias se dibuja solo la parte de afuera, sobre el mismo plano (misma foto, mismas calles).
 */
export function cutTerrain(heightmap: Heightmap, grounds: Grounds, grid: Grid, rect: { x0: number; z0: number; size: number }): THREE.BufferGeometry {
  const holes = holesOf(grounds).filter((h) => h.x1 > rect.x0 && h.x0 < rect.x0 + rect.size && h.z1 > rect.z0 && h.z0 < rect.z0 + rect.size);
  const { positions: p, normals, uvs, index } = grid;
  const nearby = byCell(holes, rect, heightmap.spacing);
  // Los vértices nuevos, detrás de los de la grilla.
  const [position, normal, uv]: [number[], number[], number[]] = [[], [], []];
  const known = p.length / 3;
  const out: number[] = [];
  for (let k = 0; k < index.length; k += 3) {
    const [i0, i1, i2] = [index[k], index[k + 1], index[k + 2]];
    const x0 = Math.min(p[i0 * 3], p[i1 * 3], p[i2 * 3]);
    const x1 = Math.max(p[i0 * 3], p[i1 * 3], p[i2 * 3]);
    const z0 = Math.min(p[i0 * 3 + 2], p[i1 * 3 + 2], p[i2 * 3 + 2]);
    const z1 = Math.max(p[i0 * 3 + 2], p[i1 * 3 + 2], p[i2 * 3 + 2]);
    if (!grounds.touches(x0, z0, x1, z1)) {
      out.push(i0, i1, i2);
      continue;
    }
    const face = [i0, i1, i2];
    const at = face.map((v): Point => [p[v * 3], p[v * 3 + 2]]);
    let left: Point[][] = [at];
    for (const hole of nearby(x0, z0)) {
      if (!left.length) break;
      if (hole.x1 > x0 && hole.x0 < x1 && hole.z1 > z0 && hole.z0 < z1) left = subtract(left, hole.triangle);
    }
    if (left.length === 1 && left[0] === at) {
      out.push(i0, i1, i2);
      continue;
    }
    // Cada vértice nuevo, por su peso en el triángulo.
    const [a, b, c] = at;
    const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    // Lo que sobra junto a un muelle ya es el lecho (ver Heightmap.riverside).
    const bed = heightmap.riverside(face.map((v) => [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]]));
    for (const piece of left) {
      const first = known + position.length / 3;
      for (const [x, z] of piece) {
        const wa = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (z - c[1])) / det;
        const wb = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (z - c[1])) / det;
        const w = [wa, wb, 1 - wa - wb];
        const mix = (from: Float32Array, stride: number, axis: number): number => face.reduce((sum, v, q) => sum + from[v * stride + axis] * w[q], 0);
        position.push(x, bed ?? mix(p, 3, 1), z);
        normal.push(mix(normals, 3, 0), mix(normals, 3, 1), mix(normals, 3, 2));
        uv.push((x - rect.x0) / rect.size, 1 - (z - rect.z0) / rect.size);
      }
      const up = area(piece) < 0;
      for (let q = 1; q < piece.length - 1; q++) out.push(first, first + (up ? q : q + 1), first + (up ? q + 1 : q));
      if (bed === null) continue;
      // Donde el triángulo de al lado sigue siendo orilla, un corte de tierra une los dos.
      for (let q = 0; q < piece.length; q++) {
        const ends = [piece[q], piece[(q + 1) % piece.length]];
        const side = SIDES.find(([i, j]) => ends.every((e) => Math.abs((at[j][0] - at[i][0]) * (e[1] - at[i][1]) - (at[j][1] - at[i][1]) * (e[0] - at[i][0])) < 1e-3));
        if (!side) continue;
        const [i, j, k] = side;
        const across: Point = [at[i][0] + at[j][0] - at[k][0], at[i][1] + at[j][1] - at[k][1]];
        const height = (v: number): number => p[face[v] * 3 + 1];
        const beside = heightmap.riverside([
          [...at[i], height(i)],
          [...at[j], height(j)],
          [...across, heightmap.relief(...across)],
        ].map(([x, z, y]) => [x, y, z] as const));
        if (beside !== null) continue;
        const base = known + position.length / 3;
        for (const [x, z] of ends) {
          const t = Math.hypot(x - at[i][0], z - at[i][1]) / Math.hypot(at[j][0] - at[i][0], at[j][1] - at[i][1]);
          for (const y of [height(i) + (height(j) - height(i)) * t, bed]) {
            position.push(x, y, z);
            normal.push(0, 1, 0);
            uv.push((x - rect.x0) / rect.size, 1 - (z - rect.z0) / rect.size);
          }
        }
        out.push(base, base + 1, base + 2, base + 2, base + 1, base + 3, base, base + 2, base + 1, base + 2, base + 3, base + 1);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(joined(p, position), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(joined(normals, normal), 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(joined(uvs, uv), 2));
  geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(out), 1));
  return geometry;
}

/** Los huecos que tocan cada cuadro del relieve, en el mismo orden: cada triángulo mira solo los suyos. */
function byCell(holes: readonly Hole[], rect: { x0: number; z0: number; size: number }, spacing: number): (x: number, z: number) => readonly Hole[] {
  const side = Math.round(rect.size / spacing);
  const cells: (Hole[] | undefined)[] = new Array(side * side);
  const at = (v: number): number => Math.min(Math.max(Math.floor(v / spacing), 0), side - 1);
  for (const hole of holes) {
    const [c0, c1] = [at(hole.x0 - rect.x0), at(hole.x1 - rect.x0)];
    const [r0, r1] = [at(hole.z0 - rect.z0), at(hole.z1 - rect.z0)];
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) (cells[r * side + c] ??= []).push(hole);
  }
  return (x, z) => cells[at(z - rect.z0 + spacing / 2) * side + at(x - rect.x0 + spacing / 2)] ?? [];
}

function joined(first: Float32Array, more: readonly number[]): Float32Array {
  const all = new Float32Array(first.length + more.length);
  all.set(first);
  all.set(more, first.length);
  return all;
}

/** Las caras de una malla que quedan fuera de los suelos propios (veredas levantadas del relieve). Bajo uno a ras siguen las que tocan su borde: sin ellas quedaría una zanja. */
export function outside(grounds: Grounds, positions: ArrayLike<number>, index: Uint32Array | Uint16Array): Uint32Array {
  const out: number[] = [];
  const free = (v: number): boolean => !grounds.covers(positions[v], positions[v + 2]);
  for (let k = 0; k < index.length; k += 3) {
    const [a, b, c] = [index[k] * 3, index[k + 1] * 3, index[k + 2] * 3];
    const [x, z] = [(positions[a] + positions[b] + positions[c]) / 3, (positions[a + 2] + positions[b + 2] + positions[c + 2]) / 3];
    if (!grounds.covers(x, z) || (grounds.level(x, z) && (free(a) || free(b) || free(c)))) out.push(index[k], index[k + 1], index[k + 2]);
  }
  return new Uint32Array(out);
}
