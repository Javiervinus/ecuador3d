import * as THREE from 'three/webgpu';
import type { Course } from '../../core/course';
import type { GameConfig } from '../../core/types';
import type { CityShadow } from '../../render/cityShadow';
import type { ReliefMaterials } from '../../render/materials';
import { shopTableBytes } from '../../render/facade';
import { sendOnce } from '../../render/sendOnce';
import { reliefView } from '../../render/shading/relief';
import type { DetailResult, ReliefResult } from '../buildingWorker';
import { type RoadwayTest, layAwnings } from './awnings';
import type { ReliefGeometry } from './build';
import { layFences } from './fences';
import { PART, RELIEF_REACH, SHELL_STRIDE } from './format';

type Config = GameConfig['buildings']['relief'];
type Level = 'volume' | 'near';
const LEVELS: readonly Level[] = ['volume', 'near'];

/** Lo que pisa el suelo sigue al terreno y a la vereda, que el worker no conoce. Devuelve si algo cambió. */
function layFloors(g: Pick<ReliefGeometry, 'positions' | 'relief' | 'tint'>, lift: number, groundAt: (x: number, z: number) => number): boolean {
  const reach = RELIEF_REACH / 0x7fff;
  let changed = false;
  for (let k = 0; k < g.tint.length / 4; k++) {
    if (g.tint[k * 4 + 3] !== PART.floor) continue;
    const [x, z] = [g.positions[k * 3] + g.relief[k * 4] * reach, g.positions[k * 3 + 2] + g.relief[k * 4 + 2] * reach];
    const y = Math.fround(groundAt(x, z) + lift);
    if (g.positions[k * 3 + 1] === y) continue;
    g.positions[k * 3 + 1] = y;
    changed = true;
  }
  return changed;
}

/** Lo que hace falta para volver a poner los pisos a su altura. */
const FLOOR_DATA = ['position', 'aRelief', 'aTint'];

/** ¿Hay pisos que suben y bajan con la vereda? */
function hasFloors({ tint }: Pick<ReliefGeometry, 'tint'>): boolean {
  for (let k = 3; k < tint.length; k += 4) if (tint[k] === PART.floor) return true;
  return false;
}

function geometryOf(g: Omit<ReliefGeometry, 'awnings'>): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(g.positions, 3));
  geometry.setAttribute('aFacade', new THREE.BufferAttribute(g.facade, 4));
  geometry.setAttribute('aTint', new THREE.BufferAttribute(g.tint, 4, true));
  geometry.setAttribute('aRelief', new THREE.BufferAttribute(g.relief, 4, true));
  geometry.setIndex(new THREE.BufferAttribute(g.index, 1));
  const [x, y, z, radius] = g.sphere;
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(x, y, z), radius);
  return geometry;
}

/** Una pieza vacía de cada material, para pedir sus programas antes de que llegue la primera casa. */
export function reliefSample(materials: ReliefMaterials): THREE.Group {
  const geometry = geometryOf({ positions: new Float32Array(9), facade: new Float32Array(12), tint: new Uint8Array(12), relief: new Int16Array(12), index: new Uint32Array(3), sphere: [0, 0, 0, 1] });
  const group = new THREE.Group();
  for (const material of [materials.volume, materials.near]) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

/** Una celda de un tramo: sus piezas se piden al worker al acercarse y se sueltan al alejarse. */
interface Cell {
  id: string;
  x: number;
  z: number;
  half: number;
  mesh: THREE.Mesh | null;
  asked: boolean;
  /** ¿Tiene pisos que siguen a la vereda? */
  floors: boolean;
}

/**
 * Los edificios de un tramo: lisos y siempre puestos, y por celdas sus piezas con volumen y los detalles
 * de cerca. Una celda con volumen reemplaza a sus edificios lisos.
 */
class ReliefChunk {
  readonly shell: THREE.Mesh;
  readonly cells: Record<Level, Map<string, Cell>>;
  /** Las mismas, para recorrerlas en cada cuadro sin dejar basura. */
  readonly lists: Record<Level, Cell[]>;
  /** Primeros índices de lo que se dibuja ahora de los lisos que dan sombra de lejos. */
  tall = 0;
  private readonly index: Uint32Array;
  private readonly data: Pick<ReliefResult, 'shells' | 'far'>;

  constructor(
    data: Pick<ReliefResult, 'shell' | 'shells' | 'far' | 'near'>,
    readonly materials: ReliefMaterials,
    readonly table: THREE.Texture,
    /** Pide al worker las piezas de una celda. */
    readonly detail: (cell: string, level: Level) => Promise<DetailResult | null>,
    cfg: Config,
  ) {
    this.index = data.shell.index;
    this.data = { shells: data.shells, far: data.far };
    this.shell = new THREE.Mesh(geometryOf({ ...data.shell, index: this.index.slice() }), materials.volume);
    this.shell.name = 'relief-shell';
    // El índice no: `refresh` lo reescribe.
    sendOnce(this.shell.geometry, false);
    this.shell.castShadow = true;
    this.shell.receiveShadow = true;
    const cellsOf = (list: string[], size: number): Map<string, Cell> =>
      new Map(
        list.map((cell) => {
          const [i, j] = cell.split(',').map(Number);
          return [cell, { id: cell, x: (i + 0.5) * size, z: (j + 0.5) * size, half: size / 2, mesh: null, asked: false, floors: false }];
        }),
      );
    this.cells = { volume: cellsOf(data.far, cfg.far.cell), near: cellsOf(data.near, cfg.near.cell) };
    this.lists = { volume: [...this.cells.volume.values()], near: [...this.cells.near.values()] };
    this.refresh();
  }

  /** Deja de los lisos solo los de las celdas que no tienen su volumen puesto. */
  refresh(): void {
    const { shells, far } = this.data;
    const covered = far.map((cell) => !!this.cells.volume.get(cell)!.mesh);
    const attribute = this.shell.geometry.index!;
    const out = attribute.array as Uint32Array;
    let count = 0;
    this.tall = 0;
    for (let k = 0; k + SHELL_STRIDE < shells.length; k += SHELL_STRIDE) {
      if (covered[shells[k + 1]]) continue;
      const part = this.index.subarray(shells[k], shells[k + SHELL_STRIDE]);
      out.set(part, count);
      count += part.length;
      if (shells[k + 2]) this.tall = count;
    }
    this.shell.geometry.setDrawRange(0, count);
    this.shell.visible = count > 0;
    attribute.needsUpdate = true;
  }
}

/**
 * Pone y quita los edificios con volumen. De lejos son muros lisos con todo pintado; al acercarse llegan
 * primero las piezas que cambian la silueta y después los detalles. Las dos cosas aparecen todavía pegadas
 * al muro y crecen con la distancia, así que no se nota cuándo llegan.
 */
export class ReliefView {
  readonly group = new THREE.Group();
  private readonly chunks = new Map<number, ReliefChunk>();
  private busy = 0;

  constructor(
    private readonly cfg: Config,
    private readonly shadow: CityShadow,
    private readonly groundAt: (x: number, z: number) => number,
    /** Sin calles ajustadas, los toldos se quedan como salen. */
    private readonly roadway: RoadwayTest | null,
  ) {
    this.group.name = 'relief';
    reliefView.uFarMorph.value.set(cfg.far.morph[0], cfg.far.morph[1], cfg.far.flat);
  }

  /** Si ya se pueden pedir los detalles de cerca (rejas, barandas): su programa es otro. */
  details = true;

  /** Compila los dos materiales antes de mostrar nada (sin tirones). */
  prepare: ((mesh: THREE.Mesh) => Promise<unknown>) | null = null;

  add(key: number, data: ReliefResult, materials: ReliefMaterials, table: THREE.Texture, detail: ReliefChunk['detail']): void {
    const chunk = new ReliefChunk(data, materials, table, detail, this.cfg);
    this.chunks.set(key, chunk);
    this.shadow.limitFar(chunk.shell, () => chunk.tall);
    this.group.add(chunk.shell);
  }

  remove(key: number): void {
    const chunk = this.chunks.get(key);
    if (!chunk) return;
    this.chunks.delete(key);
    for (const level of ['volume', 'near'] as const) for (const { mesh } of chunk.cells[level].values()) this.drop(mesh);
    this.drop(chunk.shell);
    chunk.materials.volume.dispose();
    chunk.materials.near.dispose();
    chunk.table.dispose();
  }

  materialsOf(key: number): THREE.Material[] {
    const chunk = this.chunks.get(key);
    return chunk ? [chunk.materials.volume, chunk.materials.near] : [];
  }

  private drop(mesh: THREE.Mesh | null): void {
    if (!mesh) return;
    mesh.removeFromParent();
    mesh.geometry.dispose();
  }

  /**
   * Cada cuadro: desde dónde se mira, y qué celdas entran o salen (las que antes hagan falta primero). A más
   * velocidad, los detalles se piden más cerca o no se piden: pasarían antes de poder mirarlos. Al frenar crecen desde
   * el muro, que mientras tanto los lleva pintados.
   */
  update(eye: THREE.Vector3, course: Course): void {
    reliefView.uEye.value.copy(eye);
    const [slow, fast] = this.cfg.near.speeds;
    const share = Math.min(1, Math.max(0, (fast - course.speed) / (fast - slow)));
    const [full, flat] = this.cfg.near.morph;
    reliefView.uMorph.value.set(full * share, Math.max(0.01, flat * share));
    let next: { key: number; chunk: ReliefChunk; level: Level } | null = null;
    let found: Cell | null = null;
    let nearest = Infinity;
    const ground = this.groundAt(eye.x, eye.z);
    for (const [key, chunk] of this.chunks) {
      let changed = false;
      for (const level of LEVELS) {
        if (level === 'near' && !this.details) continue;
        const { radius, hysteresis } = level === 'near' ? this.cfg.near : this.cfg.far;
        const reach = level === 'near' ? radius * share : radius;
        const up = Math.max(0, eye.y - ground - this.cfg.house.maxHeight);
        for (const state of chunk.lists[level]) {
          const dx = Math.max(0, Math.abs(eye.x - state.x) - state.half);
          const dz = Math.max(0, Math.abs(eye.z - state.z) - state.half);
          const d = Math.sqrt(dx * dx + up * up + dz * dz);
          if (d > radius + hysteresis) {
            if (state.mesh && level === 'volume') changed = true;
            this.drop(state.mesh);
            state.mesh = null;
            state.asked = false;
          } else if (d < reach && !state.asked) {
            const { x, z, half } = state;
            const away = course.metres(x - half, z - half, x + half, z + half, eye.x, eye.z, reach);
            if (away >= nearest) continue;
            if (!next) next = { key, chunk, level };
            else [next.key, next.chunk, next.level] = [key, chunk, level];
            found = state;
            nearest = away;
          }
        }
      }
      if (changed) chunk.refresh();
    }
    if (next && found && this.busy < this.cfg.near.inFlight) void this.load({ ...next, cell: found.id });
  }

  private async load({ key, chunk, cell, level }: { key: number; chunk: ReliefChunk; cell: string; level: Level }): Promise<void> {
    const state = chunk.cells[level].get(cell)!;
    const current = (): boolean => state.asked && !state.mesh && this.chunks.get(key) === chunk;
    state.asked = true;
    this.busy++;
    try {
      const r = await chunk.detail(cell, level);
      if (!r || !current()) return;
      layFloors(r.detail, this.cfg.arcade.floorLift, this.groundAt);
      if (this.roadway) layAwnings(r.detail, this.cfg.ground.awning, this.roadway);
      layFences(r.detail, this.cfg.fences.sink, this.groundAt);
      const geometry = geometryOf(r.detail);
      state.floors = hasFloors(r.detail);
      sendOnce(geometry, true, state.floors ? FLOOR_DATA : []);
      const mesh = new THREE.Mesh(geometry, level === 'near' ? chunk.materials.near : chunk.materials.volume);
      mesh.name = `relief-${level}-${cell}`;
      mesh.receiveShadow = true;
      if (level === 'volume') {
        mesh.castShadow = true;
        this.shadow.limitFar(mesh, () => r.farShadowCount);
      }
      await this.prepare?.(mesh);
      if (!current()) {
        mesh.geometry.dispose();
        return;
      }
      // Mientras se compilaba pudo llegar la vereda.
      if (layFloors(r.detail, this.cfg.arcade.floorLift, this.groundAt)) mesh.geometry.attributes.position.needsUpdate = true;
      state.mesh = mesh;
      this.group.add(mesh);
      if (level === 'volume') chunk.refresh();
    } finally {
      this.busy--;
    }
  }

  /** Las calles de un cuadrado acaban de llegar (o de irse): sus pisos suben (o bajan) con la vereda. */
  settle(x0: number, z0: number, size: number): void {
    for (const { cells } of this.chunks.values()) {
      for (const level of ['volume', 'near'] as const) {
        for (const { x, z, half, mesh, floors } of cells[level].values()) {
          if (!mesh || !floors || x + half < x0 || x - half > x0 + size || z + half < z0 || z - half > z0 + size) continue;
          const { position, aRelief, aTint } = mesh.geometry.attributes;
          const g = { positions: position.array as Float32Array, relief: aRelief.array as Int16Array, tint: aTint.array as Uint8Array };
          if (layFloors(g, this.cfg.arcade.floorLift, this.groundAt)) position.needsUpdate = true;
        }
      }
    }
  }

  get stats(): { chunks: number; volume: number; near: number; triangles: number; bytes: number; tables: number } {
    const out = { chunks: this.chunks.size, volume: 0, near: 0, triangles: 0, bytes: 0, tables: 0 };
    for (const { table } of this.chunks.values()) out.tables += shopTableBytes(table);
    this.group.traverse((o) => {
      const { geometry } = o as THREE.Mesh;
      if (!geometry) return;
      if (o.name.startsWith('relief-near')) out.near++;
      if (o.name.startsWith('relief-volume')) out.volume++;
      out.triangles += Math.min(geometry.index!.count, geometry.drawRange.count) / 3;
      out.bytes += geometry.index!.array.byteLength;
      for (const a of Object.values(geometry.attributes)) out.bytes += (a as THREE.BufferAttribute).array.byteLength;
    });
    return out;
  }
}
