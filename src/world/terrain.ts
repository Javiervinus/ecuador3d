import * as THREE from 'three/webgpu';
import pavement from '../../config/pavement.json';
import type { Course } from '../core/course';
import type { GameConfig, WorldManifest } from '../core/types';
import { createFarTerrainMaterial, createTerrainMaterial, setFarPhoto, setPhoto, setRoadLayer, setSkyMap, showRoads, softenPhoto } from '../render/materials';
import { markStill } from '../render/three/observer';
import { sendOnce } from '../render/three/sendOnce';
import type { Uploads } from '../render/uploads';
import { cutTerrain, outside } from './grounds/cut';
import type { Heightmap } from './heightmap';
import type { ChunkImage, Imagery } from './imagery';
import type { RoadLayer, Roads } from './roads';
import type { SkyOcclusion } from './skyOcclusion';

interface NearChunk {
  at: [number, number];
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  /** Veredas levantadas de cerca, por baldosa (null: pedida o sin veredas). */
  curbs: Map<number, THREE.Mesh | null>;
  /** Lo recién llegado: desde qué detalle se ve la foto (m por píxel; 0: entera) y cuánto se ven las calles (0…1). */
  soft: number;
  shown: number;
}

const RAISE = pavement.raise;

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
  private farMaterial: THREE.Material | null = null;
  /** Los chunks con algo que todavía está apareciendo. */
  private readonly entering = new Set<NearChunk>();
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
    imagery.onChange((i, j, image, soft) => this.setImage(i, j, image, soft));
    roads.onChange((i, j, layer) => {
      const chunk = this.near.get(this.key(i, j));
      if (!chunk) return;
      this.dropCurbs(chunk);
      setRoadLayer(chunk.material, layer);
      if (!layer) return;
      chunk.shown = 0;
      this.enter(chunk);
    });
    sky.onChange((i, j, texture) => {
      const chunk = this.near.get(this.key(i, j));
      if (chunk) setSkyMap(chunk.material, texture);
    });
  }

  private key(i: number, j: number): number {
    return j * this.manifest.chunks.nx + i;
  }

  /** Llegó una vista general más fina. */
  setFarPhoto(overview: THREE.Texture): void {
    if (this.farMaterial) setFarPhoto(this.farMaterial, overview);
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
    sendOnce(geometry);
    this.farMaterial = createFarTerrainMaterial(this.cfg, overview, this.mask, this.manifest.chunks);
    const mesh = new THREE.Mesh(geometry, this.farMaterial);
    mesh.receiveShadow = true;
    mesh.name = 'terrain-far';
    this.group.add(mesh);
  }

  /** Crea/descarta chunks detallados según lo que falta para llegar a ellos. */
  update(focusX: number, focusZ: number, course: Course): void {
    const { chunks } = this.manifest;
    const { nx } = chunks;
    const { terrainRadius: radius, terrainHysteresis } = this.stream;
    let maskDirty = false;
    for (const [k, chunk] of this.near) {
      const i = k % nx;
      const j = Math.floor(k / nx);
      if (course.toTile(chunks, i, j, focusX, focusZ, radius) > radius + terrainHysteresis) {
        if (chunk) {
          this.dropCurbs(chunk);
          this.entering.delete(chunk);
        }
        chunk?.mesh.removeFromParent();
        chunk?.mesh.geometry.dispose();
        chunk?.material.dispose();
        this.near.delete(k);
        this.mask.image.data![k] = 0;
        maskDirty = true;
      }
    }
    if (maskDirty) this.mask.needsUpdate = true;
    const metres = (i: number, j: number): number => course.toTile(chunks, i, j, focusX, focusZ, radius);
    for (const w of this.missing(focusX, focusZ, radius, course.span(radius), metres).slice(0, this.stream.terrainMeshesPerUpdate)) void this.addChunk(w.i, w.j, course.seconds(w.d));
  }

  private dropCurbs(chunk: NearChunk): void {
    for (const mesh of chunk.curbs.values()) {
      mesh?.removeFromParent();
      mesh?.geometry.dispose();
    }
    chunk.curbs.clear();
  }

  /** Cada cuadro: pide las veredas levantadas que faltan alrededor de la cámara y por delante, y suelta las lejanas. */
  updateCurbs(x: number, z: number, altitude: number, course: Course): void {
    const { size, nx, nz, xmin, zmin } = this.manifest.chunks;
    const tiles = Math.round(size / RAISE.tile);
    // Desde lo alto el escalón no se ve.
    const reach = Math.sqrt(Math.max(0, RAISE.radius ** 2 - altitude ** 2));
    const far = course.span(reach) + RAISE.hysteresis;
    let next: { chunk: NearChunk; layer: RoadLayer; i: number; j: number; tile: number; d: number } | null = null;
    for (let j = Math.max(0, Math.floor((z - far - zmin) / size)); j <= Math.min(nz - 1, Math.floor((z + far - zmin) / size)); j++) {
      for (let i = Math.max(0, Math.floor((x - far - xmin) / size)); i <= Math.min(nx - 1, Math.floor((x + far - xmin) / size)); i++) {
        const chunk = this.near.get(this.key(i, j));
        const layer = this.roads.current(i, j);
        if (!chunk || !layer) continue;
        for (let tile = 0; tile < tiles * tiles; tile++) {
          const tx = xmin + i * size + (tile % tiles) * RAISE.tile;
          const tz = zmin + j * size + Math.floor(tile / tiles) * RAISE.tile;
          const known = chunk.curbs.has(tile);
          const d = course.metres(tx, tz, tx + RAISE.tile, tz + RAISE.tile, x, z, reach);
          if (known && d > reach + RAISE.hysteresis) {
            const mesh = chunk.curbs.get(tile);
            mesh?.removeFromParent();
            mesh?.geometry.dispose();
            chunk.curbs.delete(tile);
          } else if (!known && d < reach && (!next || d < next.d)) next = { chunk, layer, i, j, tile, d };
        }
      }
    }
    if (next && this.curbJobs < RAISE.inFlight) void this.addCurb(next.chunk, next.layer, next.i, next.j, next.tile);
  }

  private curbJobs = 0;

  private async addCurb(chunk: NearChunk, layer: RoadLayer, i: number, j: number, tile: number): Promise<void> {
    const { size, xmin, zmin } = this.manifest.chunks;
    const tiles = Math.round(size / RAISE.tile);
    const [x0, z0] = [xmin + i * size, zmin + j * size];
    const cells = Math.round((layer.side - 2) / tiles);
    const step = size / (layer.side - 2);
    const [tx, tz] = [tile % tiles, Math.floor(tile / tiles)];
    // Los texeles van en el centro de sus celdas: el último de una baldosa es el primero de la que sigue.
    const [col, row] = [tx * cells, tz * cells];
    const n = cells + 1;
    const [x, z] = [x0 + (col - 0.5) * step, z0 + (row - 0.5) * step];
    const ground = new Float32Array(n * n);
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
        const [px, pz] = [x + c * step, z + r * step];
        const { grounds } = this.heightmap;
        const [own, relief] = [this.heightmap.sample(px, pz), this.heightmap.relief(px, pz)];
        // Bajo un suelo a ras, la vereda sigue por debajo sin asomar.
        ground[r * n + c] = grounds?.sunken(px, pz) ? relief : grounds?.level(px, pz) ? Math.min(relief, own - RAISE.height - 0.02) : own;
      }
    chunk.curbs.set(tile, null);
    this.curbJobs++;
    try {
      const r = await this.roads.curbMesh({ cells, ground, x, z, step, x0, z0, size }, layer, col, row);
      const index = r && this.heightmap.grounds?.touches(x, z, x + cells * step, z + cells * step) ? outside(this.heightmap.grounds, r.positions, r.index) : r?.index;
      if (!r || !index?.length || chunk.curbs.get(tile) !== null || this.roads.current(i, j) !== layer) return;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(r.positions, 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(r.normals, 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(r.uvs, 2));
      geometry.setIndex(new THREE.BufferAttribute(index, 1));
      sendOnce(geometry);
      const mesh = new THREE.Mesh(geometry, chunk.material);
      mesh.name = `curb-${i}-${j}-${tile}`;
      mesh.receiveShadow = true;
      // Antes que el terreno que tapa.
      mesh.renderOrder = -1;
      markStill(mesh);
      await this.uploads.tree(mesh);
      if (chunk.curbs.get(tile) !== null || this.near.get(this.key(i, j)) !== chunk || this.roads.current(i, j) !== layer) {
        geometry.dispose();
        return;
      }
      chunk.curbs.set(tile, mesh);
      this.group.add(mesh);
    } finally {
      this.curbJobs--;
    }
  }

  /** Pone los chunks a menos de `radius` m de un punto, sin soltar los demás: para teletransportes. */
  async ensure(x: number, z: number, radius: number): Promise<void> {
    await Promise.all(this.missing(x, z, radius).map((w) => this.addChunk(w.i, w.j, 0)));
  }

  private distance(i: number, j: number, x: number, z: number): number {
    const { size, xmin, zmin } = this.manifest.chunks;
    return Math.hypot(
      Math.max(xmin + i * size - x, 0, x - (xmin + (i + 1) * size)),
      Math.max(zmin + j * size - z, 0, z - (zmin + (j + 1) * size)),
    );
  }

  /**
   * Los chunks sin detalle a menos de `radius` m de un punto, del más cercano al más lejano. `metres` dice a cuánto
   * está cada uno, y `r`, hasta dónde hay que buscarlos.
   */
  private missing(
    focusX: number,
    focusZ: number,
    radius: number,
    r = radius,
    metres = (i: number, j: number) => this.distance(i, j, focusX, focusZ),
  ): { i: number; j: number; d: number }[] {
    const { size, nx, nz, xmin, zmin } = this.manifest.chunks;
    const wanted: { i: number; j: number; d: number }[] = [];
    const i0 = Math.max(0, Math.floor((focusX - r - xmin) / size));
    const i1 = Math.min(nx - 1, Math.floor((focusX + r - xmin) / size));
    const j0 = Math.max(0, Math.floor((focusZ - r - zmin) / size));
    const j1 = Math.min(nz - 1, Math.floor((focusZ + r - zmin) / size));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        if (this.near.has(this.key(i, j))) continue;
        const d = metres(i, j);
        if (d <= radius) wanted.push({ i, j, d });
      }
    }
    return wanted.sort((a, b) => a.d - b.d);
  }

  private setImage(i: number, j: number, image: ChunkImage, soft: number): boolean {
    const chunk = this.near.get(this.key(i, j));
    if (!chunk) return false;
    setPhoto(chunk.material, image);
    chunk.soft = Math.max(chunk.soft, soft);
    this.enter(chunk);
    return true;
  }

  private enter(chunk: NearChunk): void {
    this.entering.add(chunk);
    softenPhoto(chunk.material, chunk.soft);
    if (chunk.shown < 1) showRoads(chunk.material, chunk.shown);
  }

  /** Cada cuadro: las fotos recién llegadas se aclaran y las calles aparecen, en vez de cambiar de golpe. */
  fade(dt: number): void {
    const { photoHalfSeconds, roadSeconds } = this.cfg.fade;
    const finest = this.imagery.finestTexel;
    for (const chunk of this.entering) {
      const soft = chunk.soft * 2 ** (-dt / photoHalfSeconds);
      chunk.soft = soft > finest ? soft : 0;
      if (chunk.shown < 1) {
        chunk.shown = Math.min(1, chunk.shown + dt / roadSeconds);
        if (this.roads.current(...chunk.at)) showRoads(chunk.material, chunk.shown);
      }
      softenPhoto(chunk.material, chunk.soft);
      if (!chunk.soft && chunk.shown === 1) this.entering.delete(chunk);
    }
  }

  /** Arma el chunk y, cuando ya está en la GPU, lo pone en lugar de la malla general. */
  private async addChunk(i: number, j: number, due: number): Promise<void> {
    const k = this.key(i, j);
    this.near.set(k, null);
    const line = this.uploads.line('terrain', due);
    const chunk = await this.uploads.run(() => {
      // Si se soltó y se volvió a pedir hay dos turnos: con el primero basta. El otro quedaría puesto encima, para siempre y con
      // las calles que tenía al armarse.
      if (this.near.get(k) !== null) return null;
      const made = this.build(i, j);
      this.near.set(k, made);
      return made;
    }, line);
    if (!chunk) return;
    await this.uploads.tree(chunk.mesh, line);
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
    if (hm.grounds?.touches(x0, z0, x0 + size, z0 + size)) return this.finish(i, j, cutTerrain(hm, hm.grounds, { positions, normals, uvs, index }, { x0, z0, size }));
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    return this.finish(i, j, geometry);
  }

  private finish(i: number, j: number, geometry: THREE.BufferGeometry): NearChunk {
    const { size, xmin, zmin } = this.manifest.chunks;
    const [x0, z0] = [xmin + i * size, zmin + j * size];
    sendOnce(geometry);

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
    return { at: [i, j], mesh, material, curbs: new Map(), soft: 0, shown: 1 };
  }

  get nearCount(): number {
    return this.near.size;
  }
}

/** Un pedazo vacío del suelo de cerca, con el programa de todos los demás. */
export function groundSample(cfg: GameConfig['terrain'], { chunks }: WorldManifest, imagery: Imagery, roads: Roads, sky: SkyOcclusion): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(9), 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(6), 2));
  geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(3), 1));
  const rect = { x0: chunks.xmin, z0: chunks.zmin, size: chunks.size };
  const mesh = new THREE.Mesh(geometry, createTerrainMaterial(cfg, imagery.overviewSpan(0, 0, 1), rect, roads.enabled ? roads.shading : null, sky.open));
  mesh.receiveShadow = true;
  return mesh;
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
