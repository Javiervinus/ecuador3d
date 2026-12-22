import * as THREE from 'three/webgpu';
import type { GameConfig } from '../../core/types';
import type { CityShadow } from '../../render/cityShadow';
import type { ReliefMaterials } from '../../render/materials';
import { reliefView } from '../../render/shading/relief';
import type { ReliefResult } from '../buildingWorker';
import type { ReliefGeometry } from './build';
import { PART } from './format';

type Config = GameConfig['buildings']['relief'];

/** El piso del portal sigue al terreno, que el worker no conoce. */
function layFloors(g: ReliefGeometry, lift: number, groundAt: (x: number, z: number) => number): void {
  for (let k = 0; k < g.tint.length / 4; k++) {
    if (g.tint[k * 4 + 3] === PART.floor) g.positions[k * 3 + 1] = groundAt(g.positions[k * 3], g.positions[k * 3 + 2]) + lift;
  }
}

function geometryOf(g: ReliefGeometry): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(g.positions, 3));
  geometry.setAttribute('aFacade', new THREE.BufferAttribute(g.facade, 4));
  geometry.setAttribute('aTint', new THREE.BufferAttribute(g.tint, 4, true));
  geometry.setAttribute('aRelief', new THREE.BufferAttribute(g.relief, 4, true));
  geometry.setIndex(new THREE.BufferAttribute(g.index, 1));
  geometry.computeBoundingSphere();
  // El relieve puede salir del pie de sus vértices.
  geometry.boundingSphere!.radius += 1;
  return geometry;
}

/** Los edificios con volumen de un tramo: una malla siempre puesta y, por celda, el detalle de cerca. */
class ReliefChunk {
  readonly mesh: THREE.Mesh;
  readonly near = new Map<string, { x: number; z: number; mesh: THREE.Mesh | null; asked: boolean }>();

  constructor(
    data: ReliefResult,
    readonly materials: ReliefMaterials,
    readonly table: THREE.Texture,
    /** Pide al worker el detalle de una celda. */
    readonly detail: (cell: string) => Promise<ReliefGeometry | null>,
    size: number,
  ) {
    this.mesh = new THREE.Mesh(geometryOf(data.volume), materials.volume);
    this.mesh.name = 'relief-volume';
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    for (const cell of data.cells) {
      const [i, j] = cell.split(',').map(Number);
      this.near.set(cell, { x: (i + 0.5) * size, z: (j + 0.5) * size, mesh: null, asked: false });
    }
  }
}

/**
 * Pone y quita los edificios con volumen. El detalle de cerca se pide al worker al acercarse y se suelta
 * al alejarse; cuando aparece todavía está pegado al muro, así que no se nota.
 */
export class ReliefView {
  readonly group = new THREE.Group();
  private readonly chunks = new Map<number, ReliefChunk>();

  constructor(
    private readonly cfg: Config,
    private readonly shadow: CityShadow,
    private readonly groundAt: (x: number, z: number) => number,
  ) {
    this.group.name = 'relief';
    reliefView.uMorph.value.set(cfg.near.morph[0], cfg.near.morph[1]);
  }

  /** Compila los dos materiales antes de mostrar nada (sin tirones). */
  prepare: ((mesh: THREE.Mesh) => Promise<unknown>) | null = null;

  add(key: number, data: ReliefResult, materials: ReliefMaterials, table: THREE.Texture, detail: ReliefChunk['detail']): void {
    layFloors(data.volume, this.cfg.arcade.floorLift, this.groundAt);
    const chunk = new ReliefChunk(data, materials, table, detail, this.cfg.near.cell);
    this.chunks.set(key, chunk);
    this.shadow.limitFar(chunk.mesh, data.farShadowCount);
    this.group.add(chunk.mesh);
  }

  remove(key: number): void {
    const chunk = this.chunks.get(key);
    if (!chunk) return;
    this.chunks.delete(key);
    for (const { mesh } of chunk.near.values()) this.drop(mesh);
    this.drop(chunk.mesh);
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

  /** Cada cuadro: desde dónde se mira, y qué celdas entran o salen (una por cuadro como mucho). */
  update(eye: THREE.Vector3): void {
    reliefView.uEye.value.copy(eye);
    const { radius, hysteresis, cell: size } = this.cfg.near;
    for (const [key, chunk] of this.chunks) {
      for (const [cell, near] of chunk.near) {
        const d = Math.hypot(Math.max(0, Math.abs(eye.x - near.x) - size / 2), eye.y / 2, Math.max(0, Math.abs(eye.z - near.z) - size / 2));
        if (d > radius + hysteresis) {
          this.drop(near.mesh);
          near.mesh = null;
          near.asked = false;
        } else if (d <= radius && !near.asked) {
          near.asked = true;
          void chunk.detail(cell).then(async (g) => {
            if (!g || !near.asked || this.chunks.get(key) !== chunk) return;
            const mesh = new THREE.Mesh(geometryOf(g), chunk.materials.near);
            mesh.name = `relief-near-${cell}`;
            mesh.receiveShadow = true;
            await this.prepare?.(mesh);
            if (!near.asked || near.mesh || this.chunks.get(key) !== chunk) {
              mesh.geometry.dispose();
              return;
            }
            near.mesh = mesh;
            this.group.add(mesh);
          });
          return;
        }
      }
    }
  }

  get stats(): { chunks: number; near: number; triangles: number; bytes: number } {
    const out = { chunks: this.chunks.size, near: 0, triangles: 0, bytes: 0 };
    this.group.traverse((o) => {
      const { geometry } = o as THREE.Mesh;
      if (!geometry) return;
      if (o.name.startsWith('relief-near')) out.near++;
      out.triangles += geometry.index!.count / 3;
      out.bytes += geometry.index!.array.byteLength;
      for (const a of Object.values(geometry.attributes)) out.bytes += (a as THREE.BufferAttribute).array.byteLength;
    });
    return out;
  }
}
