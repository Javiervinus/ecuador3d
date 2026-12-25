import * as THREE from 'three/webgpu';
import avenue from '../../config/avenues/samborondon.json';
import type { Steps, Task } from '../core/nearFirst';
import type { GameConfig } from '../core/types';
import { markStill } from '../render/three/observer';
import { Batch, type Surface, patternOf } from './monumentParts';
import { TREE_FIELDS } from './trees';

/** Un tramo del mundo: sus muros (el conjunto al que pertenece cada uno, para su color y su alto, y su línea x, z…) y sus árboles (x, z, alto, radio…). */
interface AvenueTile {
  i: number;
  j: number;
  walls: number[][];
  trees: number[];
}

/** Lado de los cuadros en que se buscan los muros al caminar (m). */
const CELL = 16;
const UP = new THREE.Vector3(0, 1, 0);

/** Lo que cambia de un conjunto a otro, sin azar: 0…1. */
const share = (plot: number, salt: number): number => (((plot + 1) * 0.618034 + salt * 0.381966) % 1);

/**
 * Los muros de los conjuntos a lo largo de la avenida Samborondón, con la fila de árboles de adentro
 * (config/avenues/samborondon.json, de pipeline/build_avenue_walls.py). Cada tramo del mundo se arma al
 * acercarse y es una sola malla: paño, remate y pilares. Los árboles, también los del parterre, van con los del
 * tramo (world/trees.ts).
 */
export class AvenueWalls {
  readonly group = new THREE.Group();
  readonly unseen: Task[];
  private readonly tiles: readonly AvenueTile[];
  /** Los lados de muro (ax, az, bx, bz, alto) de cada cuadro; se reparten la primera vez que alguien anda cerca. */
  private sides: Map<number, number[]> | null = null;
  private readonly box = new THREE.Box2();
  /** El medio de la avenida (x, z de sur a norte) y hasta dónde llega a cada lado, si no lleva cables de barrio. */
  private readonly axis: readonly number[][];

  constructor(
    private readonly cfg: GameConfig['avenueWalls'],
    private readonly material: THREE.Material,
    private readonly ground: (x: number, z: number) => number,
  ) {
    this.group.name = 'avenue-walls';
    this.tiles = cfg.enabled ? avenue.tiles : [];
    this.axis = cfg.wires ? [] : avenue.axis;
    for (const { walls } of this.tiles) for (const line of walls) for (let k = 1; k < line.length; k += 2) this.box.expandByPoint(_at.set(line[k], line[k + 1]));
    this.box.expandByScalar(1);
    this.unseen = this.tiles.map((tile) => this.task(tile));
  }

  /** Los árboles de un tramo, como los de los datos (TREE_FIELDS), o null. */
  trees(i: number, j: number): Float32Array | null {
    const list = this.tiles.find((t) => t.i === i && t.j === j)?.trees;
    if (!list?.length) return null;
    const rows = new Float32Array((list.length / 4) * TREE_FIELDS);
    const { colors } = this.cfg.trees;
    for (let k = 0, o = 0; k < list.length; k += 4, o += TREE_FIELDS) {
      const [x, z, height, radius] = list.slice(k, k + 4);
      rows.set([x, this.ground(x, z), z, height, radius, ...colors[(k / 4) % colors.length]], o);
    }
    return rows;
  }

  /** ¿Hay un muro en (x, z)? */
  on(x: number, z: number): boolean {
    return this.heightAt(x, z) > 0;
  }

  /** Hasta dónde sube el muro en (x, z) para quien está a la altura y; -Infinity si no hay. */
  wallTop(x: number, z: number, y: number): number {
    const height = this.heightAt(x, z);
    if (!height) return -Infinity;
    const top = this.ground(x, z) + height;
    return y < top ? top : -Infinity;
  }

  /** ¿Está (x, z) sobre la avenida, donde no hay cables de barrio ni la cruza ninguno? */
  wireless(x: number, z: number): boolean {
    const { axis } = this;
    if (!axis.length || z > axis[0][1] || z < axis[axis.length - 1][1]) return false;
    const k = Math.max(1, axis.findIndex((p) => p[1] <= z));
    const [[x0, z0, w0], [x1, z1, w1]] = [axis[k - 1], axis[k]];
    const t = (z - z0) / (z1 - z0 || 1);
    return Math.abs(x - x0 - (x1 - x0) * t) < w0 + (w1 - w0) * t;
  }

  private heightAt(x: number, z: number): number {
    if (!this.box.containsPoint(_at.set(x, z))) return 0;
    this.sides ??= this.sort();
    const near = this.sides.get(cell(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (!near) return 0;
    const reach = this.cfg.physics / 2;
    for (let k = 0; k < near.length; k += 5) {
      const [ax, az] = [near[k], near[k + 1]];
      const [dx, dz] = [near[k + 2] - ax, near[k + 3] - az];
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(x - ax - dx * t, z - az - dz * t) <= reach) return near[k + 4];
    }
    return 0;
  }

  private sort(): Map<number, number[]> {
    const sides = new Map<number, number[]>();
    for (const [plot, ...line] of this.tiles.flatMap((t) => t.walls)) {
      const height = this.look(plot).height + this.cfg.coping.height;
      for (let k = 0; k + 3 < line.length; k += 2) {
        const [ax, az, bx, bz] = line.slice(k, k + 4);
        const span = (a: number, b: number): [number, number] => [Math.floor((Math.min(a, b) - 1) / CELL), Math.floor((Math.max(a, b) + 1) / CELL)];
        const [[i0, i1], [j0, j1]] = [span(ax, bx), span(az, bz)];
        for (let i = i0; i <= i1; i++) {
          for (let j = j0; j <= j1; j++) {
            const key = cell(i, j);
            const list = sides.get(key);
            if (list) list.push(ax, az, bx, bz, height);
            else sides.set(key, [ax, az, bx, bz, height]);
          }
        }
      }
    }
    return sides;
  }

  /** El alto y el color del muro de un conjunto. */
  private look(plot: number): { height: number; color: string } {
    const { height, colors } = this.cfg;
    return { height: height[0] + (height[1] - height[0]) * share(plot, 1), color: colors[Math.floor(share(plot, 2) * colors.length)] };
  }

  private task(tile: AvenueTile): Task {
    const box = new THREE.Box2();
    for (const line of tile.walls) for (let k = 1; k < line.length; k += 2) box.expandByPoint(new THREE.Vector2(line[k], line[k + 1]));
    if (box.isEmpty()) box.expandByPoint(new THREE.Vector2(tile.trees[0], tile.trees[1]));
    const centre = box.getCenter(new THREE.Vector2());
    return { x: centre.x, z: centre.y, radius: box.getSize(new THREE.Vector2()).length() / 2, reach: this.cfg.reach, steps: () => this.build(tile, centre) };
  }

  private *build(tile: AvenueTile, centre: THREE.Vector2): Steps {
    const batch = new Batch();
    for (const [plot, ...line] of tile.walls) {
      this.wall(batch, plot, line, centre);
      yield;
    }
    if (batch.empty) return;
    const mesh = new THREE.Mesh(batch.build(), this.material);
    mesh.name = `avenue-walls-${tile.i}-${tile.j}`;
    mesh.position.set(centre.x, 0, centre.y);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.updateMatrixWorld(true);
    markStill(mesh);
    this.group.add(mesh);
  }

  /** Un muro: vano por vano las dos caras y el remate, y un pilar en cada punta. */
  private wall(batch: Batch, plot: number, line: readonly number[], centre: THREE.Vector2): void {
    const { thickness, bury, spacing, posts, coping, pattern, foot } = this.cfg;
    const { height, color } = this.look(plot);
    const paint = new THREE.Color(color);
    const trim = new THREE.Color(coping.color);
    const stucco: Surface = { pattern: patternOf(pattern) };
    const at = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x - centre.x, y, z - centre.y);
    let along = 0;
    for (let k = 0; k + 3 < line.length; k += 2) {
      const [ax, az, bx, bz] = line.slice(k, k + 4);
      const length = Math.hypot(bx - ax, bz - az);
      if (length < 0.01) continue;
      const spans = Math.max(1, Math.round(length / spacing));
      const turn = new THREE.Quaternion().setFromAxisAngle(UP, -Math.atan2(bz - az, bx - ax));
      const [nx, nz] = [-(bz - az) / length, (bx - ax) / length];
      for (let s = 0; s <= spans; s++) {
        const [px, pz] = [ax + ((bx - ax) * s) / spans, az + ((bz - az) * s) / spans];
        const y0 = this.ground(px, pz);
        batch.flood[1] = y0;
        const tall = height + posts.rise + bury;
        batch.box(new THREE.Matrix4().compose(at(px, y0 - bury + tall / 2, pz), turn, ONE), posts.size, tall, posts.size, paint, stucco);
        if (s === spans) break;
        const [qx, qz] = [ax + ((bx - ax) * (s + 1)) / spans, az + ((bz - az) * (s + 1)) / spans];
        const y1 = this.ground(qx, qz);
        const u = [along, along + length / spans];
        along = u[1];
        // De la cara a la otra: el paño, el alero del remate, su canto y arriba, medio a medio.
        for (const side of [1, -1]) {
          const strip = (out0: number, up0: number, out1: number, up1: number, tint: THREE.Color, surface: Surface, v: readonly number[]): void => {
            const [d0, d1] = [out0 * side, out1 * side];
            const [a, b] = [at(px + nx * d0, y0 + up0, pz + nz * d0), at(qx + nx * d0, y1 + up0, qz + nz * d0)];
            const [c, d] = [at(qx + nx * d1, y1 + up1, qz + nz * d1), at(px + nx * d1, y0 + up1, pz + nz * d1)];
            if (side > 0) batch.quad(a, b, c, d, tint, surface, [u[0], v[0], u[1], v[1]]);
            else batch.quad(b, a, d, c, tint, surface, [u[1], v[0], u[0], v[1]]);
          };
          const [half, edge, top] = [thickness / 2, thickness / 2 + coping.out, height + coping.height];
          strip(half, -bury, half, foot.height, _foot.copy(paint).multiplyScalar(foot.shade), stucco, [-bury, foot.height]);
          strip(half, foot.height, half, height, paint, stucco, [foot.height, height]);
          strip(half, height, edge, height, trim, { ao: 0.6 }, [0, 0]);
          strip(edge, height, edge, top, trim, {}, [0, 0]);
          strip(edge, top, 0, top, trim, {}, [0, 0]);
        }
      }
    }
  }
}

const _at = new THREE.Vector2();
const _foot = new THREE.Color();
const ONE = new THREE.Vector3(1, 1, 1);
const cell = (i: number, j: number): number => (i + 4096) * 8192 + j + 4096;
