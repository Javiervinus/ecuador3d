import * as THREE from 'three/webgpu';
import config from '../../config/vehicles.json';
import { nextFrame, paced } from '../core/pace';
import { SteadyWorker } from '../core/steadyWorker';
import { InstancedMesh } from '../render/three/instancing';
import { RunMesh } from '../render/three/runs';
import { sendOnce } from '../render/three/sendOnce';
import { createContactMaterial, createFleetMaterial } from './fleetMaterial';
import { meshGeometry } from './meshGeometry';
import { LEVELS, vehicleMesh, vehicleType } from './models';
import { loadSkins } from './skinTexture';
import { type Yard, yardSteps } from './yard';
// oxlint-disable-next-line import/default -- la dirección la pone Vite
import yardWorker from './yardWorker?worker&url';

/** Señales de un vehículo (se suman al freno, 0..1, en `aState.z`). */
export const SIGNAL = { left: 2, right: 4, driven: 8, lit: 16 } as const;

/** Cómo se dibujan (config/vehicles.json → draw); `together` se puede cambiar en marcha. */
export const fleetDraw: { together: boolean; joinMs: number } = config.draw;

/** Un tipo solo, en un nivel de detalle (0 = cerca). */
function vehicleGeometry(name: string, level: number): THREE.BufferGeometry {
  const geometry = meshGeometry(vehicleMesh(name, level));
  geometry.name = `${name}-${level}`;
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/** En un worker, para no quitarle a la página lo que tarda; si no se puede, aquí y de a poco. */
async function buildYard(): Promise<Yard> {
  let worker: SteadyWorker | null = null;
  try {
    return await new Promise<Yard>((resolve, reject) => {
      worker = new SteadyWorker(yardWorker, reject);
      worker.onmessage = ({ data }: MessageEvent<Yard>) => resolve(data);
      worker.onerror = ({ message }) => reject(new Error(message));
      worker.post(() => [null]);
    });
  } catch (reason) {
    console.warn('[vehículos]', reason);
    return paced(yardSteps(), fleetDraw.joinMs);
  } finally {
    (worker as SteadyWorker | null)?.terminate();
  }
}

/** Mallas y material de todos los tipos: se arman una vez y los comparten el tráfico y los estacionados. */
class Garage {
  /** Todos los tipos y niveles en una sola geometría, si ya está. */
  yard: (Pick<Yard, 'spans'> & { geometry: THREE.BufferGeometry }) | null = null;
  private joining: Promise<void> | null = null;
  private readonly geometries = new Map<string, THREE.BufferGeometry[]>();
  private readonly making = new Map<string, Promise<void>>();
  readonly material = createFleetMaterial();
  readonly contact = createContactMaterial();
  readonly patch = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

  has(name: string): boolean {
    return this.geometries.has(name);
  }

  /** Los estacionados y el tráfico piden los mismos tipos a la vez: cada uno se arma una sola vez. */
  prepare(name: string): Promise<void> {
    if (this.has(name)) return Promise.resolve();
    let made = this.making.get(name);
    if (!made) this.making.set(name, (made = this.make(name).finally(() => this.making.delete(name))));
    return made;
  }

  private async make(name: string): Promise<void> {
    const list: THREE.BufferGeometry[] = [];
    for (let level = 0; level < LEVELS; level++) {
      await nextFrame();
      list.push(vehicleGeometry(name, level));
    }
    // Otro pudo pedirlo entero mientras tanto.
    if (!this.has(name)) this.geometries.set(name, list);
  }

  /** Arma todos juntos (el tráfico y los estacionados usan los mismos). */
  joined(): Promise<void> {
    return (this.joining ??= this.joinAll());
  }

  private async joinAll(): Promise<void> {
    const { mesh, spans, min, max } = await buildYard();
    const geometry = meshGeometry(mesh);
    geometry.name = 'vehicles';
    // Nunca se descarta entera: le basta la caja que envuelve las de todos.
    geometry.boundingBox = new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max));
    geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new THREE.Sphere());
    sendOnce(geometry);
    this.yard = { geometry, spans };
    this.geometries.clear();
  }

  geometry(name: string): THREE.BufferGeometry[] {
    let list = this.geometries.get(name);
    if (!list) {
      list = Array.from({ length: LEVELS }, (_, level) => vehicleGeometry(name, level));
      this.geometries.set(name, list);
    }
    return list;
  }
}

let shop: Garage | null = null;
export const garage = (): Garage => (shop ??= new Garage());

/** ¿Ya está armado este tipo? (Armarlo recién cuando hace falta trabaría la imagen.) */
export const isPrepared = (name: string): boolean => (fleetDraw.together ? !!shop?.yard : (shop?.has(name) ?? false));

/** Las carrocerías salen de la configuración: se pueden armar antes de que llegue nada de lo suyo. */
export const shapeVehicles = (): Promise<void> => (fleetDraw.together ? garage().joined() : Promise.resolve());

/** Arma los tipos de a uno y por nivel, dejando pasar un cuadro entre uno y otro: cada uno toma decenas de milisegundos. */
export async function prepareVehicles(names: readonly string[]): Promise<void> {
  await loadSkins();
  if (fleetDraw.together) return garage().joined();
  for (const name of names) await garage().prepare(name);
}

/** Distancias (m) a las que cambia el detalle y cuánto hay que pasarse para volver (parte de la distancia). */
export interface DetailRange {
  near: number;
  middle: number;
  hysteresis: number;
}

/** El nivel que toca a `distance`, partiendo del que tenía (−1 = recién aparece). */
export function detailAt(distance: number, before: number, range: DetailRange): number {
  const slack = (level: number): number => (before < 0 ? 0 : before <= level ? range.hysteresis : -range.hysteresis);
  if (distance < range.near * (1 + slack(0))) return 0;
  return distance < range.middle * (1 + slack(1)) ? 1 : 2;
}

const _patch = new THREE.Matrix4();

interface Drawn {
  vehicles: number;
  /** Objetos por los que pasa el renderer, y órdenes que recibe la tarjeta. */
  objects: number;
  draws: number;
  triangles: number;
}

/** Las carrocerías de un grupo. */
interface Bodies {
  readonly group: THREE.Group;
  begin(): void;
  add(kind: number, level: number, matrix: ArrayLike<number>, offset: number, color: THREE.Color, spin: number, steer: number, signals: number, wear: number): boolean;
  end(): void;
  readonly drawn: Drawn;
}

/** Sube solo lo que se usa. */
function push(attribute: THREE.InstancedBufferAttribute, count: number): void {
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(0, count * attribute.itemSize);
  attribute.needsUpdate = true;
}

/** Lo propio de cada vehículo además de su matriz: el color y el estado (ver FleetMaterial). */
function dress(mesh: THREE.InstancedMesh, count: number): THREE.InstancedBufferAttribute {
  mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
  const state = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4);
  mesh.geometry.setAttribute('aState', state);
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return state;
}

/** Una malla instanciada por tipo y nivel. */
class ByKind implements Bodies {
  readonly group = new THREE.Group();
  private readonly meshes: THREE.InstancedMesh[][];
  private readonly states: THREE.InstancedBufferAttribute[][] = [];

  constructor(
    label: string,
    names: readonly string[],
    private readonly capacity: readonly number[],
  ) {
    const { material } = garage();
    this.meshes = names.map((name) => {
      const states: THREE.InstancedBufferAttribute[] = [];
      this.states.push(states);
      return garage().geometry(name).map((geometry, level) => {
        const mesh = new InstancedMesh(geometry, material, capacity[level]);
        states.push(dress(mesh, capacity[level]));
        mesh.count = 0;
        mesh.visible = false;
        mesh.castShadow = level === 0;
        mesh.name = `${label}-${name}-${level}`;
        this.group.add(mesh);
        return mesh;
      });
    });
  }

  begin(): void {
    for (const levels of this.meshes) for (const mesh of levels) mesh.count = 0;
  }

  add(kind: number, level: number, matrix: ArrayLike<number>, offset: number, color: THREE.Color, spin: number, steer: number, signals: number, wear: number): boolean {
    while (level < LEVELS && this.meshes[kind][level].count >= this.capacity[level]) level++;
    if (level >= LEVELS) return false;
    const mesh = this.meshes[kind][level];
    const slot = mesh.count++;
    const target = mesh.instanceMatrix.array as Float32Array;
    for (let i = 0; i < 16; i++) target[slot * 16 + i] = matrix[offset + i];
    mesh.setColorAt(slot, color);
    const state = this.states[kind][level].array as Float32Array;
    state[slot * 4] = spin;
    state[slot * 4 + 1] = steer;
    state[slot * 4 + 2] = signals;
    state[slot * 4 + 3] = wear;
    return true;
  }

  /** Las mallas vacías no se dibujan. */
  end(): void {
    this.meshes.forEach((levels, kind) =>
      levels.forEach((mesh, level) => {
        mesh.visible = mesh.count > 0;
        if (!mesh.visible) return;
        push(mesh.instanceMatrix, mesh.count);
        push(mesh.instanceColor!, mesh.count);
        push(this.states[kind][level], mesh.count);
      }),
    );
  }

  get drawn(): Drawn {
    let [vehicles, draws, triangles] = [0, 0, 0];
    for (const levels of this.meshes) {
      for (const mesh of levels) {
        if (!mesh.visible) continue;
        vehicles += mesh.count;
        draws++;
        triangles += (mesh.count * (mesh.geometry.index?.count ?? 0)) / 3;
      }
    }
    return { vehicles, objects: draws, draws, triangles };
  }
}

/** Números de cada vehículo mientras se juntan: matriz, color y estado. */
const LOAD = 16 + 3 + 4;

/**
 * Todos en un solo objeto: llegan en cualquier orden y al final se acomodan por nivel y tipo, uno tras otro, para
 * que cada tipo sea un tramo (render/three/runs.ts). Los de cerca van primero: son los que dan sombra.
 */
class Together implements Bodies {
  readonly group = new THREE.Group();
  private readonly mesh: RunMesh;
  private readonly state: THREE.InstancedBufferAttribute;
  private readonly spans: { start: number; count: number }[][];
  private readonly loads: Float32Array;
  /** De cada vehículo, su tramo (nivel · tipos + tipo). */
  private readonly runOf: Uint16Array;
  /** Cuántos lleva cada tramo, y después dónde va el próximo. */
  private readonly counts: Uint32Array;
  private readonly next: Uint32Array;
  private readonly room: number;
  private total = 0;

  constructor(
    label: string,
    names: readonly string[],
    private readonly capacity: readonly number[],
  ) {
    const { material, yard } = garage();
    this.room = Math.max(...capacity);
    this.spans = names.map((name) => yard!.spans.get(name)!);
    this.counts = new Uint32Array(names.length * LEVELS);
    this.next = new Uint32Array(names.length * LEVELS);
    this.loads = new Float32Array(this.room * LOAD);
    this.runOf = new Uint16Array(this.room);
    this.mesh = new RunMesh(yard!.geometry, material, this.room, this.counts.length);
    this.state = dress(this.mesh, this.room);
    this.mesh.castShadow = true;
    this.mesh.name = `${label}-vehicles`;
    this.group.add(this.mesh);
  }

  begin(): void {
    this.counts.fill(0);
    this.total = 0;
  }

  add(kind: number, level: number, matrix: ArrayLike<number>, offset: number, color: THREE.Color, spin: number, steer: number, signals: number, wear: number): boolean {
    const { counts, capacity, loads } = this;
    const kinds = this.spans.length;
    while (level < LEVELS && counts[level * kinds + kind] >= capacity[level]) level++;
    if (level >= LEVELS || this.total >= this.room) return false;
    const run = level * kinds + kind;
    counts[run]++;
    this.runOf[this.total] = run;
    const at = this.total++ * LOAD;
    for (let i = 0; i < 16; i++) loads[at + i] = matrix[offset + i];
    loads[at + 16] = color.r;
    loads[at + 17] = color.g;
    loads[at + 18] = color.b;
    loads[at + 19] = spin;
    loads[at + 20] = steer;
    loads[at + 21] = signals;
    loads[at + 22] = wear;
    return true;
  }

  end(): void {
    const { counts, next, mesh, loads, runOf, total } = this;
    const kinds = this.spans.length;
    mesh.noRuns();
    let first = 0;
    for (let run = 0; run < counts.length; run++) {
      next[run] = first;
      if (!counts[run]) continue;
      const level = Math.floor(run / kinds);
      const { start, count } = this.spans[run % kinds][level];
      mesh.addRun(start, count, first, counts[run], level === 0);
      first += counts[run];
    }
    mesh.showRuns();
    if (!total) return;
    const matrices = mesh.instanceMatrix.array as Float32Array;
    const colors = mesh.instanceColor!.array as Float32Array;
    const states = this.state.array as Float32Array;
    for (let k = 0, at = 0; k < total; k++, at += LOAD) {
      const slot = next[runOf[k]]++;
      for (let i = 0; i < 16; i++) matrices[slot * 16 + i] = loads[at + i];
      for (let i = 0; i < 3; i++) colors[slot * 3 + i] = loads[at + 16 + i];
      for (let i = 0; i < 4; i++) states[slot * 4 + i] = loads[at + 19 + i];
    }
    push(mesh.instanceMatrix, total);
    push(mesh.instanceColor!, total);
    push(this.state, total);
  }

  get drawn(): Drawn {
    let triangles = 0;
    const kinds = this.spans.length;
    this.counts.forEach((n, run) => (triangles += (n * this.spans[run % kinds][Math.floor(run / kinds)].count) / 3));
    return { vehicles: this.total, objects: this.mesh.visible ? 1 : 0, draws: this.mesh.drawn, triangles };
  }
}

/** Un grupo de vehículos que se dibujan juntos, con sus manchas de contacto. */
export class Fleet {
  readonly group = new THREE.Group();
  private bodies: Bodies;
  /** La forma que no se usa, si alguna vez se cambió. */
  private other: Bodies | null = null;
  private together: boolean;
  private readonly patches: THREE.InstancedMesh;
  private readonly spans: THREE.Matrix4[];

  constructor(
    private readonly label: string,
    private readonly names: readonly string[],
    /** Cuántos caben por tipo en cada nivel. */
    private readonly capacity: readonly number[],
  ) {
    const { contact, patch } = garage();
    this.together = fleetDraw.together;
    this.bodies = this.gather();
    const { grow, lift } = config.look.contact;
    this.spans = names.map((name) => {
      const type = vehicleType(name);
      // La de una moto, solo bajo las ruedas.
      const width = type.width * (type.wheels.every((w) => w.single) ? 0.55 : 1);
      const { length } = type;
      return new THREE.Matrix4().makeScale(length * (1 + grow[0]), 1, width * (1 + grow[1])).setPosition(0, lift, 0);
    });
    this.patches = new InstancedMesh(patch, contact, Math.min(names.length * capacity[1], capacity[2]));
    this.patches.count = 0;
    this.patches.frustumCulled = false;
    this.patches.renderOrder = -1;
    this.patches.name = `${label}-contact`;
    this.group.add(this.patches);
    this.group.name = label;
  }

  private gather(): Bodies {
    const bodies = new (this.together && garage().yard ? Together : ByKind)(this.label, this.names, this.capacity);
    this.group.add(bodies.group);
    return bodies;
  }

  begin(): void {
    if (this.together !== fleetDraw.together) this.swap();
    this.bodies.begin();
    this.patches.count = 0;
  }

  /** La otra forma de dibujarlos, para comparar en marcha: la que sale queda armada. */
  private swap(): void {
    this.together = fleetDraw.together;
    this.bodies.group.visible = false;
    const other = this.other ?? this.gather();
    this.other = this.bodies;
    this.bodies = other;
    other.group.visible = true;
  }

  /** Suma un vehículo; `matrix` es la suya (16 números desde `offset`). Devuelve falso si ya no cabe. */
  add(kind: number, level: number, matrix: ArrayLike<number>, offset: number, color: THREE.Color, spin: number, steer: number, signals: number, wear: number): boolean {
    if (!this.bodies.add(kind, level, matrix, offset, color, spin, steer, signals, wear)) return false;
    if (this.patches.count < this.patches.instanceMatrix.count) {
      _patch.fromArray(matrix as number[], offset).multiply(this.spans[kind]);
      this.patches.setMatrixAt(this.patches.count++, _patch);
    }
    return true;
  }

  end(): void {
    this.bodies.end();
    this.patches.visible = this.patches.count > 0;
    if (this.patches.visible) push(this.patches.instanceMatrix, this.patches.count);
  }

  /** Cuántos se dibujan y en cuántos dibujos (para depurar). */
  get drawn(): Drawn {
    const { vehicles, objects, draws, triangles } = this.bodies.drawn;
    const patches = this.patches.visible ? 1 : 0;
    return { vehicles, objects: objects + patches, draws: draws + patches, triangles };
  }
}
