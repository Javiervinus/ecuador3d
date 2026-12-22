import * as THREE from 'three/webgpu';
import type { GameConfig, WorldManifest } from '../core/types';
import { createFarTerrainMaterial, createTerrainMaterial, setPhoto, setRoadLayer, setSkyMap } from '../render/materials';
import { markStill } from '../render/observer';
import type { Uploads } from '../render/uploads';
import type { Heightmap } from './heightmap';
import type { ChunkImage, Imagery } from './imagery';
import type { Roads } from './roads';
import type { SkyOcclusion } from './skyOcclusion';

interface NearChunk {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
}

/**
 * Terreno en dos capas: una malla general de todo el mundo (vista general, baja
 * resolución) y mallas detalladas por chunk alrededor del jugador. La general se
 * descarta en el shader donde ya hay un chunk detallado (máscara por chunk).
 * Los chunks detallados dibujan además las calles (texturas de `Roads`).
 */
export class Terrain {
  readonly group = new THREE.Group();
  /** null: pedido, todavía sin armar. */
  private readonly near = new Map<number, NearChunk | null>();
  private readonly mask: THREE.DataTexture;
  /** Lo que es igual en todos los chunks detallados. */
  private grid: { uvs: Float32Array; index: Uint32Array } | null = null;

  constructor(
    private readonly manifest: WorldManifest,
    private readonly heightmap: Heightmap,
    private readonly imagery: Imagery,
    private readonly roads: Roads,
    private readonly sky: SkyOcclusion,
    private readonly cfg: GameConfig['terrain'],
    private readonly stream: GameConfig['streaming'],
    private readonly uploads: Uploads,
  ) {
    this.group.name = 'terrain';
    const { nx, nz } = manifest.chunks;
    this.mask = new THREE.DataTexture(new Uint8Array(nx * nz), nx, nz, THREE.RedFormat);
    this.mask.magFilter = THREE.NearestFilter;
    this.mask.minFilter = THREE.NearestFilter;
    this.mask.needsUpdate = true;
    imagery.onChange((i, j, image) => this.setImage(i, j, image));
    roads.onChange((i, j, layer) => {
      const chunk = this.near.get(this.key(i, j));
      if (chunk) setRoadLayer(chunk.material, layer);
    });
    sky.onChange((i, j, texture) => {
      const chunk = this.near.get(this.key(i, j));
      if (chunk) setSkyMap(chunk.material, texture);
    });
  }

  private key(i: number, j: number): number {
    return j * this.manifest.chunks.nx + i;
  }

  /** Malla general de todo el mundo con la vista general. */
  buildFar(overview: THREE.Texture): void {
    const hm = this.heightmap;
    const { size, nx, nz, xmin, zmin } = this.manifest.chunks;
    const step = this.cfg.farStep;
    const cols = Math.floor((hm.width - 1) / step) + 1;
    const rows = Math.floor((hm.height - 1) / step) + 1;
    const positions = new Float32Array(cols * rows * 3);
    const normals = new Float32Array(cols * rows * 3);
    const uvs = new Float32Array(cols * rows * 2);
    const normal: [number, number, number] = [0, 1, 0];
    const width = nx * size;
    const depth = nz * size;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const k = r * cols + c;
        const x = hm.xmin + c * step * hm.spacing;
        const z = hm.zmin + r * step * hm.spacing;
        positions[k * 3] = x;
        positions[k * 3 + 1] = hm.at(c * step, r * step) + this.cfg.farOffset;
        positions[k * 3 + 2] = z;
        hm.normalAt(c * step, r * step, normal);
        normals.set(normal, k * 3);
        uvs[k * 2] = (x - xmin) / width;
        uvs[k * 2 + 1] = 1 - (z - zmin) / depth;
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(gridIndex(cols, rows), 1));
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, createFarTerrainMaterial(this.cfg, overview, this.mask, this.manifest.chunks));
    mesh.receiveShadow = true;
    mesh.name = 'terrain-far';
    this.group.add(mesh);
  }

  /** Crea/descarta chunks detallados según la distancia al foco. */
  update(focusX: number, focusZ: number): void {
    const { nx } = this.manifest.chunks;
    const drop = this.stream.terrainRadius + this.stream.terrainHysteresis;
    let maskDirty = false;
    for (const [k, chunk] of this.near) {
      const i = k % nx;
      const j = Math.floor(k / nx);
      if (this.distance(i, j, focusX, focusZ) > drop) {
        chunk?.mesh.removeFromParent();
        chunk?.mesh.geometry.dispose();
        chunk?.material.dispose();
        this.near.delete(k);
        this.mask.image.data![k] = 0;
        maskDirty = true;
      }
    }
    if (maskDirty) this.mask.needsUpdate = true;
    for (const w of this.missing(focusX, focusZ, this.stream.terrainRadius).slice(0, this.stream.terrainMeshesPerUpdate)) void this.addChunk(w.i, w.j);
  }

  /** Pone los chunks a menos de `radius` m de un punto, sin soltar los demás: para teletransportes. */
  async ensure(x: number, z: number, radius: number): Promise<void> {
    await Promise.all(this.missing(x, z, radius).map((w) => this.addChunk(w.i, w.j)));
  }

  private distance(i: number, j: number, x: number, z: number): number {
    const { size, xmin, zmin } = this.manifest.chunks;
    return Math.hypot(
      Math.max(xmin + i * size - x, 0, x - (xmin + (i + 1) * size)),
      Math.max(zmin + j * size - z, 0, z - (zmin + (j + 1) * size)),
    );
  }

  /** Los chunks sin detalle a menos de `r` m de un punto, del más cercano al más lejano. */
  private missing(focusX: number, focusZ: number, r: number): { i: number; j: number; d: number }[] {
    const { size, nx, nz, xmin, zmin } = this.manifest.chunks;
    const wanted: { i: number; j: number; d: number }[] = [];
    const i0 = Math.max(0, Math.floor((focusX - r - xmin) / size));
    const i1 = Math.min(nx - 1, Math.floor((focusX + r - xmin) / size));
    const j0 = Math.max(0, Math.floor((focusZ - r - zmin) / size));
    const j1 = Math.min(nz - 1, Math.floor((focusZ + r - zmin) / size));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const d = this.distance(i, j, focusX, focusZ);
        if (d <= r && !this.near.has(this.key(i, j))) wanted.push({ i, j, d });
      }
    }
    return wanted.sort((a, b) => a.d - b.d);
  }

  private setImage(i: number, j: number, image: ChunkImage): void {
    const chunk = this.near.get(this.key(i, j));
    if (!chunk) return;
    setPhoto(chunk.material, image);
  }

  /** Arma el chunk y, cuando ya está en la GPU, lo pone en lugar de la malla general. */
  private async addChunk(i: number, j: number): Promise<void> {
    const k = this.key(i, j);
    this.near.set(k, null);
    const chunk = await this.uploads.run(() => (this.near.has(k) ? this.build(i, j) : null));
    if (!chunk) return;
    this.near.set(k, chunk);
    await this.uploads.tree(chunk.mesh);
    if (this.near.get(k) !== chunk) return;
    this.group.add(chunk.mesh);
    this.mask.image.data![k] = 255;
    this.mask.needsUpdate = true;
  }

  private build(i: number, j: number): NearChunk {
    const { size, xmin, zmin } = this.manifest.chunks;
    const hm = this.heightmap;
    const x0 = xmin + i * size;
    const z0 = zmin + j * size;
    const steps = Math.round(size / hm.spacing);
    const col0 = Math.round((x0 - hm.xmin) / hm.spacing);
    const row0 = Math.round((z0 - hm.zmin) / hm.spacing);
    const n = steps + 1;

    const positions = new Float32Array(n * n * 3);
    const normals = new Float32Array(n * n * 3);
    const normal: [number, number, number] = [0, 1, 0];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const k = r * n + c;
        positions[k * 3] = x0 + c * hm.spacing;
        positions[k * 3 + 1] = hm.at(col0 + c, row0 + r);
        positions[k * 3 + 2] = z0 + r * hm.spacing;
        hm.normalAt(col0 + c, row0 + r, normal);
        normals.set(normal, k * 3);
      }
    }
    const { uvs, index } = (this.grid ??= { uvs: gridUv(n), index: gridIndex(n, n) });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    geometry.computeBoundingSphere();

    const roads = this.roads.enabled ? this.roads.shading : null;
    const material = createTerrainMaterial(
      this.cfg,
      this.imagery.current(i, j),
      { x0, z0, size },
      roads,
      this.sky.current(i, j),
    );
    setRoadLayer(material, this.roads.current(i, j));
    const mesh = new THREE.Mesh(geometry, material);
    mesh.receiveShadow = true;
    mesh.name = `terrain-${i}-${j}`;
    markStill(mesh);
    return { mesh, material };
  }

  get nearCount(): number {
    return this.near.size;
  }
}

/** Índices de una grilla (filas hacia el sur, columnas hacia el este) con caras hacia arriba. */
function gridIndex(cols: number, rows: number): Uint32Array {
  const index = new Uint32Array((cols - 1) * (rows - 1) * 6);
  let p = 0;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + cols;
      index[p++] = a;
      index[p++] = b;
      index[p++] = a + 1;
      index[p++] = a + 1;
      index[p++] = b;
      index[p++] = b + 1;
    }
  }
  return index;
}

/** UV de una grilla de n × n vértices que cubre el chunk (u = este, v = norte). */
function gridUv(n: number): Float32Array {
  const uv = new Float32Array(n * n * 2);
  for (let k = 0; k < n * n; k++) {
    uv[k * 2] = (k % n) / (n - 1);
    uv[k * 2 + 1] = 1 - Math.floor(k / n) / (n - 1);
  }
  return uv;
}
