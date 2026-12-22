import * as THREE from 'three/webgpu';
import config from '../../config/vehicles.json';
import { nextFrame } from '../core/pace';
import { InstancedMesh } from '../render/instancing';
import { createContactMaterial, createFleetMaterial } from './fleetMaterial';
import { LEVELS, vehicleGeometry, vehicleType } from './models';
import { loadSkins } from './skinTexture';

/** Señales de un vehículo (se suman al freno, 0..1, en `aState.z`). */
export const SIGNAL = { left: 2, right: 4, driven: 8, lit: 16 } as const;

/** Mallas y material de todos los tipos: se arman una vez y los comparten el tráfico y los estacionados. */
class Garage {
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
export const isPrepared = (name: string): boolean => shop?.has(name) ?? false;

/** Arma los tipos de a uno y por nivel, dejando pasar un cuadro entre uno y otro: cada uno toma decenas de milisegundos. */
export async function prepareVehicles(names: readonly string[]): Promise<void> {
  await loadSkins();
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

/** Un grupo de vehículos que se dibujan juntos: una malla instanciada por tipo y nivel, y sus manchas de contacto. */
export class Fleet {
  readonly group = new THREE.Group();
  private readonly meshes: THREE.InstancedMesh[][];
  private readonly states: THREE.InstancedBufferAttribute[][] = [];
  private readonly patches: THREE.InstancedMesh;
  private readonly spans: THREE.Matrix4[];

  constructor(
    label: string,
    names: readonly string[],
    /** Cuántos caben por tipo en cada nivel. */
    private readonly capacity: readonly number[],
  ) {
    const { material, contact, patch } = garage();
    this.meshes = names.map((name) => {
      const states: THREE.InstancedBufferAttribute[] = [];
      this.states.push(states);
      return garage().geometry(name).map((geometry, level) => {
        const count = capacity[level];
        const mesh = new InstancedMesh(geometry, material, count);
        mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
        const state = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4);
        mesh.geometry.setAttribute('aState', state);
        states.push(state);
        mesh.count = 0;
        mesh.visible = false;
        mesh.castShadow = level === 0;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
        mesh.name = `${label}-${name}-${level}`;
        this.group.add(mesh);
        return mesh;
      });
    });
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

  begin(): void {
    for (const levels of this.meshes) for (const mesh of levels) mesh.count = 0;
    this.patches.count = 0;
  }

  /** Suma un vehículo; `matrix` es la suya (16 números desde `offset`). Devuelve falso si ya no cabe. */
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
    if (this.patches.count < this.patches.instanceMatrix.count) {
      _patch.fromArray(matrix as number[], offset).multiply(this.spans[kind]);
      this.patches.setMatrixAt(this.patches.count++, _patch);
    }
    return true;
  }

  /** Sube solo lo que se usa; las mallas vacías no se dibujan. */
  end(): void {
    const push = (attribute: THREE.InstancedBufferAttribute, count: number): void => {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, count);
      attribute.needsUpdate = true;
    };
    this.meshes.forEach((levels, kind) =>
      levels.forEach((mesh, level) => {
        mesh.visible = mesh.count > 0;
        if (!mesh.visible) return;
        push(mesh.instanceMatrix, mesh.count * 16);
        push(mesh.instanceColor!, mesh.count * 3);
        push(this.states[kind][level], mesh.count * 4);
      }),
    );
    this.patches.visible = this.patches.count > 0;
    if (this.patches.visible) push(this.patches.instanceMatrix, this.patches.count * 16);
  }

  /** Cuántos se dibujan y en cuántos dibujos (para depurar). */
  get drawn(): { vehicles: number; draws: number; triangles: number } {
    let [vehicles, draws, triangles] = [0, 0, 0];
    for (const levels of this.meshes) {
      for (const mesh of levels) {
        if (!mesh.visible) continue;
        vehicles += mesh.count;
        draws++;
        triangles += (mesh.count * (mesh.geometry.index?.count ?? 0)) / 3;
      }
    }
    return { vehicles, draws: draws + (this.patches.visible ? 1 : 0), triangles };
  }
}
