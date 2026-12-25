import * as THREE from 'three/webgpu';
import type { Course } from '../../core/course';
import type { FrameBudget, Steps } from '../../core/frameBudget';
import type { GameConfig } from '../../core/types';
import type { CityShadow } from '../../render/cityShadow';
import type { ReliefMaterials } from '../../render/materials';
import { shopTableBytes } from '../../render/facade';
import { sendOnce } from '../../render/three/sendOnce';
import { reliefView } from '../../render/shading/relief';
import type { Uploads } from '../../render/uploads';
import type { DetailResult, ReliefResult } from '../buildingWorker';
import { PART, RELIEF_REACH, SHELL_STRIDE } from '../../formats/relief';
import { type RoadwayTest, layAwnings } from './awnings';
import type { ReliefGeometry } from './build';
import { layFences } from './fences';

type Config = GameConfig['buildings']['relief'];
type Level = 'volume' | 'near';
const LEVELS: readonly Level[] = ['volume', 'near'];

/** Lo que pisa el suelo sigue al terreno y a la vereda, que el worker no conoce. Devuelve del primero al último vértice que cambió. */
function layFloors(g: Pick<ReliefGeometry, 'positions' | 'relief' | 'tint'>, lift: number, groundAt: (x: number, z: number) => number): [number, number] | null {
  const reach = RELIEF_REACH / 0x7fff;
  let changed: [number, number] | null = null;
  for (let k = 0; k < g.tint.length / 4; k++) {
    if (g.tint[k * 4 + 3] !== PART.floor) continue;
    const [x, z] = [g.positions[k * 3] + g.relief[k * 4] * reach, g.positions[k * 3 + 2] + g.relief[k * 4 + 2] * reach];
    const y = Math.fround(groundAt(x, z) + lift);
    if (g.positions[k * 3 + 1] === y) continue;
    g.positions[k * 3 + 1] = y;
    if (changed) changed[1] = k;
    else changed = [k, k];
  }
  return changed;
}

/** Vuelve a poner los pisos de una malla a su altura; se suben solo los que cambiaron. */
function settleFloors({ attributes }: THREE.BufferGeometry, lift: number, groundAt: (x: number, z: number) => number): void {
  const position = attributes.position as THREE.BufferAttribute;
  const g = { positions: position.array as Float32Array, relief: attributes.aRelief.array as Int16Array, tint: attributes.aTint.array as Uint8Array };
  const changed = layFloors(g, lift, groundAt);
  if (!changed) return;
  position.addUpdateRange(changed[0] * 3, (changed[1] - changed[0] + 1) * 3);
  position.needsUpdate = true;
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
export class ReliefChunk {
  readonly shell: THREE.Mesh;
  readonly cells: Record<Level, Map<string, Cell>>;
  /** Las mismas, para recorrerlas en cada cuadro sin dejar basura. */
  readonly lists: Record<Level, Cell[]>;
  /** Primeros índices de lo que se dibuja ahora de los lisos que dan sombra de lejos. */
  tall = 0;
  private readonly index: Uint32Array;
  private readonly runs: Uint32Array;
  private readonly far: string[];
  /** Las celdas con su volumen puesto. */
  private readonly covered = new Set<number>();

  constructor(
    data: Pick<ReliefResult, 'shell' | 'shells' | 'far' | 'near'>,
    readonly materials: ReliefMaterials,
    readonly table: THREE.Texture,
    /** Pide al worker las piezas de una celda. */
    readonly detail: (cell: string, level: Level) => Promise<DetailResult | null>,
    cfg: Config,
  ) {
    this.index = data.shell.index;
    this.runs = data.shells;
    this.far = data.far;
    this.shell = new THREE.Mesh(geometryOf({ ...data.shell, index: this.index.slice() }), materials.volume);
    this.shell.name = 'relief-shell';
    // El índice no: `cover` lo reescribe.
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
    this.trim();
  }

  /**
   * El volumen de `cell` llegó o se fue: sus edificios lisos se apagan (triángulos sin área) o vuelven. Cada celda
   * tiene los suyos seguidos (`byCell`, en el worker), y se suben solo esos índices.
   */
  cover(cell: string, on: boolean): void {
    const { runs } = this;
    const id = this.far.indexOf(cell);
    if (on) this.covered.add(id);
    else this.covered.delete(id);
    const attribute = this.shell.geometry.index!;
    const out = attribute.array as Uint32Array;
    for (let k = 0; k + SHELL_STRIDE < runs.length; k += SHELL_STRIDE) {
      if (runs[k + 1] !== id) continue;
      const [from, to] = [runs[k], runs[k + SHELL_STRIDE]];
      if (on) out.fill(0, from, to);
      else out.set(this.index.subarray(from, to), from);
      attribute.addUpdateRange(from, to - from);
    }
    attribute.needsUpdate = true;
    this.trim();
  }

  /** Se dibuja hasta la última tanda prendida. */
  private trim(): void {
    const { runs } = this;
    let count = 0;
    this.tall = 0;
    for (let k = 0; k + SHELL_STRIDE < runs.length; k += SHELL_STRIDE) {
      if (this.covered.has(runs[k + 1])) continue;
      count = runs[k + SHELL_STRIDE];
      if (runs[k + 2]) this.tall = count;
    }
    this.shell.geometry.setDrawRange(0, count);
    this.shell.visible = count > 0;
  }

  dispose(): void {
    for (const level of LEVELS) for (const { mesh } of this.cells[level].values()) drop(mesh);
    drop(this.shell);
    this.materials.volume.dispose();
    this.materials.near.dispose();
    this.table.dispose();
  }
}

function drop(mesh: THREE.Mesh | null): void {
  if (!mesh) return;
  mesh.removeFromParent();
  mesh.geometry.dispose();
}

/**
 * Pone y quita los edificios con volumen. De lejos son muros lisos con todo pintado; al acercarse llegan
 * primero las piezas que cambian la silueta y después los detalles. Las dos cosas aparecen todavía pegadas
 * al muro y crecen con la distancia, así que no se nota cuándo llegan. Se arman y se suben por turnos, y se ponen
 * recién cuando están enteras en la tarjeta.
 */
export class ReliefView {
  readonly group = new THREE.Group();
  private readonly chunks = new Map<number, ReliefChunk>();
  private busy = 0;
  /** Todo lo que toca ver desde donde se miró por última vez ya está puesto. */
  settled = false;

  constructor(
    private readonly cfg: Config,
    private readonly shadow: CityShadow,
    private readonly uploads: Uploads,
    private readonly budget: FrameBudget,
    private readonly groundAt: (x: number, z: number) => number,
    /** Sin calles ajustadas, los toldos se quedan como salen. */
    private readonly roadway: RoadwayTest | null,
  ) {
    this.group.name = 'relief';
    reliefView.uMorph.value.set(cfg.near.morph[0], cfg.near.morph[1]);
    reliefView.uFarMorph.value.set(cfg.far.morph[0], cfg.far.morph[1], cfg.far.flat);
  }

  /** Si ya se pueden pedir los detalles de cerca (rejas, barandas): su programa es otro. */
  details = true;

  /** Compila los dos materiales antes de mostrar nada (sin tirones). */
  prepare: ((mesh: THREE.Mesh) => Promise<unknown>) | null = null;

  /** Los edificios lisos de un tramo, todavía sin poner. */
  make(data: ReliefResult, materials: ReliefMaterials, table: THREE.Texture, detail: ReliefChunk['detail']): ReliefChunk {
    const chunk = new ReliefChunk(data, materials, table, detail, this.cfg);
    this.shadow.limitFar(chunk.shell, () => chunk.tall);
    return chunk;
  }

  add(key: number, chunk: ReliefChunk): void {
    this.chunks.set(key, chunk);
    this.group.add(chunk.shell);
  }

  remove(key: number): void {
    this.chunks.get(key)?.dispose();
    this.chunks.delete(key);
  }

  materialsOf(key: number): THREE.Material[] {
    const chunk = this.chunks.get(key);
    return chunk ? [chunk.materials.volume, chunk.materials.near] : [];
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
            if (state.mesh && level === 'volume') chunk.cover(state.id, false);
            drop(state.mesh);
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
    }
    this.settled = !next && !this.busy;
    if (next && found && this.busy < this.cfg.near.inFlight) {
      const { morph } = next.level === 'near' ? this.cfg.near : this.cfg.far;
      void this.load({ ...next, state: found, due: course.seconds(Math.max(0, nearest - morph[1])) });
    }
  }

  /** Pone los pisos, los toldos y las cercas de una celda sobre el terreno y arma su malla. */
  private *build({ detail, farShadowCount }: DetailResult, material: THREE.Material, state: Cell, level: Level): Steps<THREE.Mesh> {
    layFloors(detail, this.cfg.arcade.floorLift, this.groundAt);
    yield;
    if (this.roadway) layAwnings(detail, this.cfg.ground.awning, this.roadway);
    layFences(detail, this.cfg.fences.sink, this.groundAt);
    yield;
    const geometry = geometryOf(detail);
    state.floors = hasFloors(detail);
    sendOnce(geometry, true, state.floors ? FLOOR_DATA : []);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `relief-${level}-${state.id}`;
    mesh.receiveShadow = true;
    if (level === 'volume') {
      mesh.castShadow = true;
      this.shadow.limitFar(mesh, () => farShadowCount);
    }
    return mesh;
  }

  private async load({ key, chunk, state, level, due }: { key: number; chunk: ReliefChunk; state: Cell; level: Level; due: number }): Promise<void> {
    const cell = state.id;
    const line = this.budget.line(`relief-${level}`, due, 2);
    const current = (): boolean => state.asked && !state.mesh && this.chunks.get(key) === chunk;
    state.asked = true;
    this.busy++;
    try {
      const r = await chunk.detail(cell, level);
      if (!r || !current()) return;
      const mesh = await line.steps(this.build(r, level === 'near' ? chunk.materials.near : chunk.materials.volume, state, level));
      if (current()) await this.uploads.tree(mesh, line);
      // Compilar toma varios cuadros: si el tramo se va mientras tanto, sus tablas ya no están y falla, sin que importe.
      if (current()) await line.run(() => (current() ? this.prepare?.(mesh) : undefined)).catch((reason: unknown) => {
        if (current()) throw reason;
      });
      await line.run(() => {
        if (!current()) return mesh.geometry.dispose();
        // Mientras subía pudo llegar la vereda.
        if (state.floors) settleFloors(mesh.geometry, this.cfg.arcade.floorLift, this.groundAt);
        state.mesh = mesh;
        this.group.add(mesh);
        if (level === 'volume') chunk.cover(cell, true);
      });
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
          settleFloors(mesh.geometry, this.cfg.arcade.floorLift, this.groundAt);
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
