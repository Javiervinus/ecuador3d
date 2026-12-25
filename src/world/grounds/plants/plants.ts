import * as THREE from 'three/webgpu';
import file from '../../../../config/plants.json';
import { activeProfiles } from '../../../core/profile';
import { download } from '../../../core/retry';
import { type Parcel, SteadyWorker } from '../../../core/steadyWorker';
import { InstancedMesh } from '../../../render/three/instancing';
import { markStill } from '../../../render/three/observer';
import { sendOnce, sendTextureOnce } from '../../../render/three/sendOnce';
import { PlantMaterial, type PlantMode, type PlantView } from '../../../render/shading/plants';
import { shared } from '../../../render/tsl';
import type { Pass } from '../../../vehicles/passage';
import type { Solids } from '../../../vehicles/solids';
import type { Uploads } from '../../../render/uploads';
import { reportMissing } from '../../../core/failures';
import type { Heightmap } from '../../heightmap';
import { type CellMade, type CellRequest, type FarArrays, PLANT, type PlantArrays, type PlantCell, type PlantJob, type PlantingFile, type PlantsConfig, type PlantsMade } from '../../../formats/plants';
import { overlay } from './build';
import plantWorker from './plantWorker?worker&url';
import { hash } from './random';
import { zoneFiles } from '../zoneFiles';

const base = file as unknown as PlantsConfig;
/** La config con los ajustes del perfil (celular, liviano) encima. */
export const plantsConfig: PlantsConfig = activeProfiles.reduce((cfg, name) => overlay(cfg, base.profiles[name] ?? {}), base);

/** Lo plantado en cada zona (lo arma pipeline/plans/plant_grounds.py). Se baja como dato y no con `import()`: un módulo que falla no se puede volver a pedir. */
const PLANTING = import.meta.glob<string>(['../../../../config/grounds/plants/*.json', '../../../../config/districts/*/plants.json'], { query: '?url', import: 'default', eager: true });

/** Las detalladas de una especie: todas sus plantas, y la malla con las que están cerca. */
interface Near {
  mesh: InstancedMesh;
  plants: Float32Array;
  traits: THREE.InstancedBufferAttribute;
  reach: number;
}

/** Un cuadro de lejos: su malla solo existe cuando la cámara anda cerca de donde se empieza a ver. */
interface Far extends PlantCell {
  mesh: THREE.Mesh | null;
  asked: boolean;
}

/** La hierba de los pies: se calcula por cuadros de suelo a medida que uno camina. */
interface Tufts {
  mesh: InstancedMesh;
  traits: THREE.InstancedBufferAttribute;
  cfg: PlantsConfig['tufts'][number];
  surfaces: Set<string>;
  tiles: Map<string, Float32Array>;
  at: THREE.Vector2;
}

const TILE = 4;
/** Dónde se mira si la hierba está junto a un borde (m). */
const EDGE = [[0.45, 0], [-0.45, 0], [0, 0.45], [0, -0.45]] as const;

function geometryOf(arrays: PlantArrays | FarArrays, sphere?: THREE.Sphere): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', 'span' in arrays ? new THREE.BufferAttribute(arrays.position, 4, true) : new THREE.BufferAttribute(arrays.position, 3));
  g.setAttribute('aOffset', new THREE.BufferAttribute(arrays.offset, 4, true));
  // Un solo búfer para los cuatro grupos: WebGPU acepta ocho por dibujo.
  const bytes = new THREE.InterleavedBuffer(arrays.bytes, 16);
  ['aShape', 'aLeaf', 'aLow', 'aHigh'].forEach((name, k) => g.setAttribute(name, new THREE.InterleavedBufferAttribute(bytes, 4, k * 4, true)));
  g.setAttribute('uv', new THREE.BufferAttribute(arrays.uv, 2, true));
  g.setIndex(new THREE.BufferAttribute(arrays.index, 1));
  if (sphere) g.boundingSphere = sphere;
  sendOnce(g);
  return g;
}

/**
 * Las plantas de las zonas con suelo propio. De cerca, una malla repetida por especie (la lista se rehace al
 * moverse); de lejos, una por cuadro de `view.cell` m con todo lo plantado en él, que solo existe cerca de donde se ve. Lo que pesa (pintar las
 * hojas, armar las mallas) lo hace un worker.
 */
export class Plants {
  readonly group = new THREE.Group();
  readonly ready: Promise<void>;
  private readonly cfg = plantsConfig;
  private readonly view: PlantView = { cut: shared(new THREE.Vector4(0, 1e6, 0, 1)), time: shared(0) };
  private readonly near: Near[] = [];
  private far: Far[] = [];
  private worker: SteadyWorker | null = null;
  private farMaterial: PlantMaterial | null = null;
  private readonly tufts: Tufts[] = [];
  private readonly center = new THREE.Vector3(Infinity, Infinity, Infinity);
  /** Ya están las detalladas; antes, las lejanas también de cerca. */
  shown = false;
  /** Troncos por cuadros de `TILE` m: x, z, radio y hasta qué altura tapan. */
  private readonly trunks = new Map<string, number[]>();

  constructor(
    private readonly heightmap: Heightmap,
    private readonly uploads: Uploads,
  ) {
    this.group.name = 'plants';
    this.ready = this.load().catch((err: unknown) => reportMissing(new Error(`Plantas: ${err}`)));
  }

  private async load(): Promise<void> {
    const files = await Promise.all(zoneFiles(PLANTING).map(async ([, url]) => (await (await download(url)).json()) as PlantingFile));
    const order = (): Parcel => {
      const job: PlantJob = { config: this.cfg, plants: {} };
      for (const id of Object.keys(this.cfg.species)) {
        const rows = files.flatMap(({ plants }) => plants[id] ?? []);
        job.plants[id] = new Float32Array(rows.flatMap(([x, z, turn, width, height, lift = 0]) => [x, z, this.heightmap.sample(x, z) + lift / 100, (turn * Math.PI) / 180, width / 10, height / 10]));
      }
      return [job, Object.values(job.plants).map((a) => a.buffer)];
    };
    const worker = new SteadyWorker(plantWorker, reportMissing);
    const made = await new Promise<PlantsMade>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<PlantsMade>) => resolve(event.data);
      worker.onerror = (event) => reject(new Error(event.message));
      worker.post(order);
    });
    this.worker = worker;
    worker.onmessage = (event: MessageEvent<CellMade>) => void this.arrive(event.data);
    await this.show(made);
  }

  private async show(made: PlantsMade): Promise<void> {
    const { cfg, group } = this;
    const [level] = made.sheet;
    const sheet = new THREE.DataTexture(level.data, level.width, level.height, THREE.RGBAFormat, THREE.UnsignedByteType);
    sheet.mipmaps = made.sheet as unknown as typeof sheet.mipmaps;
    sheet.minFilter = THREE.LinearMipmapLinearFilter;
    sheet.magFilter = THREE.LinearFilter;
    sheet.generateMipmaps = false;
    sheet.anisotropy = cfg.sheet.anisotropy;
    sheet.needsUpdate = true;
    sendTextureOnce(sheet);
    await this.uploads.textures([sheet]);
    const materials = new Map<PlantMode, PlantMaterial>();
    const material = (mode: PlantMode): PlantMaterial => {
      let it = materials.get(mode);
      if (!it) materials.set(mode, (it = new PlantMaterial(cfg, this.view, sheet, mode)));
      return it;
    };
    const repeated = (arrays: PlantArrays, capacity: number, mode: PlantMode, name: string): { mesh: InstancedMesh; traits: THREE.InstancedBufferAttribute } => {
      const mesh = new InstancedMesh(geometryOf(arrays, new THREE.Sphere()), material(mode), capacity);
      const traits = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
      mesh.geometry.setAttribute('aPlant', traits);
      mesh.count = 0;
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      mesh.name = name;
      return { mesh, traits };
    };
    const add = async (mesh: THREE.Mesh): Promise<void> => {
      await this.uploads.tree(mesh);
      group.add(mesh);
    };
    this.farMaterial = material('far');
    this.far = made.cells.map((cell) => ({ ...cell, mesh: null, asked: false }));
    for (const { id, variants, radius } of made.species) {
      const { near, solid, shadow = true } = cfg.species[id];
      const ground = cfg.tufts.find((t) => t.species === id);
      for (const { near: arrays, plants } of variants) {
        if (ground) {
          const { mesh, traits } = repeated(arrays, Math.ceil(Math.PI * (ground.radius + ground.refresh + TILE) ** 2 * ground.perMeter), 'tuft', `plants-${id}`);
          this.tufts.push({ mesh, traits, cfg: ground, surfaces: new Set(ground.surface), tiles: new Map(), at: new THREE.Vector2(Infinity, Infinity) });
          await add(mesh);
          break;
        }
        const count = plants.length / PLANT;
        if (!count) continue;
        const { mesh, traits } = repeated(arrays, count, 'near', `plants-${id}`);
        mesh.castShadow = shadow;
        let widest = 0;
        for (let o = 0; o < plants.length; o += PLANT) {
          widest = Math.max(widest, plants[o + 4]);
          if (solid) this.block(plants[o], plants[o + 1], plants[o + 2], solid[0] * plants[o + 4], solid[1] * plants[o + 4]);
        }
        this.near.push({ mesh, plants, traits, reach: cfg.view.near * near + radius * widest + cfg.view.refresh });
        await add(mesh);
      }
    }
    this.center.setScalar(Infinity);
    this.shown = true;
  }

  /** Llegó la malla de un cuadro: se sube por partes y se muestra. */
  private async arrive({ cell, mesh: arrays }: CellMade): Promise<void> {
    const it = this.far[cell];
    const [x, y, z, radius] = it.sphere;
    const mesh = new THREE.Mesh(geometryOf(arrays, new THREE.Sphere(new THREE.Vector3(), radius / arrays.span)), this.farMaterial!);
    mesh.position.set(x, y, z);
    mesh.scale.setScalar(arrays.span);
    mesh.updateMatrix();
    mesh.name = it.tall ? 'plants-far-tall' : 'plants-far-low';
    mesh.castShadow = it.tall;
    mesh.receiveShadow = true;
    mesh.visible = false;
    markStill(mesh);
    await this.uploads.tree(mesh);
    it.mesh = mesh;
    this.group.add(mesh);
  }

  /** Pide los cuadros que están por verse y suelta los que quedaron lejos. El más cercano de cada clase se queda siempre: con él ya está su shader. */
  private keep(at: THREE.Vector3): void {
    const { ahead } = this.cfg.view;
    for (const tall of [true, false]) {
      let closest: Far | null = null;
      let best = Infinity;
      const list = this.far.filter((it) => it.tall === tall).map((it) => ({ it, past: Math.hypot(at.x - it.sphere[0], at.y - it.sphere[1], at.z - it.sphere[2]) - it.sphere[3] - it.steps[0][0] }));
      for (const { it, past } of list) if (past < best) [closest, best] = [it, past];
      for (const { it, past } of list) {
        if (!it.asked && (past < ahead || it === closest)) {
          it.asked = true;
          this.worker!.post(() => [{ bake: this.far.indexOf(it) } satisfies CellRequest]);
        } else if (it.mesh && it !== closest && past > ahead * 2) {
          this.group.remove(it.mesh);
          it.mesh.geometry.dispose();
          [it.mesh, it.asked] = [null, false];
        }
      }
    }
  }

  private block(x: number, y: number, z: number, radius: number, height: number): void {
    const key = `${Math.floor(x / TILE)},${Math.floor(z / TILE)}`;
    const list = this.trunks.get(key);
    const trunk = [x, z, radius, y + height];
    if (list) list.push(...trunk);
    else this.trunks.set(key, trunk);
  }

  /** Hasta dónde llega el tronco que hay en (x, z), si alguno pasa de `y`. */
  wallTop(x: number, z: number, y: number, pass: Pass | null = null): number {
    if (!this.trunks.size) return -Infinity;
    const [i, j] = [Math.floor(x / TILE), Math.floor(z / TILE)];
    for (let a = i - 1; a <= i + 1; a++) {
      for (let b = j - 1; b <= j + 1; b++) {
        const list = this.trunks.get(`${a},${b}`);
        if (!list) continue;
        for (let k = 0; k < list.length; k += 4) {
          if (list[k + 3] > y && (list[k] - x) ** 2 + (list[k + 1] - z) ** 2 < list[k + 2] ** 2 && !pass?.lets('props', list[k], list[k + 1])) return list[k + 3];
        }
      }
    }
    return -Infinity;
  }

  /** Los troncos cercanos (ver vehicles/passage.ts). */
  solidsNear(x: number, z: number, reach: number, out: Solids): void {
    for (const list of this.trunks.values()) {
      for (let k = 0; k < list.length; k += 4) {
        if (Math.abs(list[k] - x) < reach && Math.abs(list[k + 1] - z) < reach) out.round(list[k], list[k + 1], list[k + 2], -Infinity, list[k + 3]);
      }
    }
  }

  /** Cada cuadro: la brisa, y las que se ven detalladas alrededor de la cámara. */
  update(dt: number, camera: THREE.Camera): void {
    const at = camera.position;
    const { view } = this.cfg;
    this.view.time.value += dt;
    this.view.cut.value.set(at.x, at.y, at.z, this.shown ? view.near : 0);
    for (const { mesh, steps, sphere } of this.far) {
      if (!mesh) continue;
      const away = at.distanceTo(mesh.position) - sphere[3];
      let count = 0;
      for (const [range, index] of steps) if (away < range) count = index;
      mesh.visible = count > 0;
      mesh.geometry.setDrawRange(0, count);
    }
    if (at.distanceTo(this.center) > view.refresh) this.gather(at);
    for (const tufts of this.tufts) if (Math.hypot(at.x - tufts.at.x, at.z - tufts.at.y) > tufts.cfg.refresh) this.sow(tufts, at);
  }

  private gather(at: THREE.Vector3): void {
    this.center.copy(at);
    this.keep(at);
    for (const { mesh, plants, traits, reach } of this.near) {
      let n = 0;
      for (let o = 0; o < plants.length; o += PLANT) {
        const [dx, dz] = [plants[o] - at.x, plants[o + 2] - at.z];
        if (dx * dx + dz * dz < reach * reach && at.y - plants[o + 1] < reach + 30) place(mesh, traits, n++, plants, o);
      }
      commit(mesh, traits, n);
    }
  }

  /** Hierba solo donde el piso es césped, por cuadros que se recuerdan. */
  private sow(tufts: Tufts, at: THREE.Vector3): void {
    const { cfg, tiles, mesh, traits } = tufts;
    tufts.at.set(at.x, at.z);
    const reach = cfg.radius + cfg.refresh;
    const near = this.heightmap.grounds?.near(at.x, at.z, reach) ?? false;
    let n = 0;
    if (near && at.y - this.heightmap.sample(at.x, at.z) < reach) {
      const max = traits.count;
      for (let j = Math.floor((at.z - reach) / TILE); j <= Math.floor((at.z + reach) / TILE); j++) {
        for (let i = Math.floor((at.x - reach) / TILE); i <= Math.floor((at.x + reach) / TILE); i++) {
          if (Math.hypot((i + 0.5) * TILE - at.x, (j + 0.5) * TILE - at.z) > reach + TILE * 0.7) continue;
          const key = `${i},${j}`;
          let list = tiles.get(key);
          if (!list) tiles.set(key, (list = this.tile(tufts, i, j)));
          for (let o = 0; o < list.length && n < max; o += PLANT) place(mesh, traits, n++, list, o);
        }
      }
      if (tiles.size > 400) for (const key of [...tiles.keys()].slice(0, 200)) tiles.delete(key);
    }
    commit(mesh, traits, n);
  }

  private tile({ cfg, surfaces }: Tufts, i: number, j: number): Float32Array {
    const out: number[] = [];
    const zoneAt = (x: number, z: number) => this.heightmap.grounds?.zones.map((zone) => zone.at(x, z)).find((it) => it);
    const count = Math.round(TILE * TILE * cfg.perMeter);
    for (let k = 0; k < count; k++) {
      const seed = (Math.imul(i, 73856093) ^ Math.imul(j, 19349663)) + k * 4;
      const [x, z] = [(i + hash(seed)) * TILE, (j + hash(seed + 1)) * TILE];
      const floor = zoneAt(x, z);
      // Lejos del borde: si no, asoma por el muro de una jardinera.
      if (!floor || !surfaces.has(floor.level.surface) || EDGE.some(([dx, dz]) => zoneAt(x + dx, z + dz) !== floor)) continue;
      const size = cfg.scale[0] + (cfg.scale[1] - cfg.scale[0]) * hash(seed + 2);
      out.push(x, floor.y(x, z) - 0.02, z, hash(seed + 3) * Math.PI * 2, size, 0, k, (hash(seed + 5) - 0.5) * 0.5, 0);
    }
    return new Float32Array(out);
  }
}

/** Pone una planta (`PLANT` números) en el lugar `slot` de una malla. */
function place(mesh: InstancedMesh, traits: THREE.InstancedBufferAttribute, slot: number, plants: Float32Array, o: number): void {
  const m = mesh.instanceMatrix.array as Float32Array;
  const size = plants[o + 4];
  const [c, s] = [Math.cos(plants[o + 3]) * size, Math.sin(plants[o + 3]) * size];
  const k = slot * 16;
  m[k] = c;
  m[k + 2] = -s;
  m[k + 5] = size;
  m[k + 8] = s;
  m[k + 10] = c;
  m[k + 12] = plants[o];
  m[k + 13] = plants[o + 1];
  m[k + 14] = plants[o + 2];
  m[k + 15] = 1;
  const t = traits.array as Float32Array;
  for (let i = 0; i < 4; i++) t[slot * 4 + i] = plants[o + 5 + i];
}

function commit(mesh: InstancedMesh, traits: THREE.InstancedBufferAttribute, count: number): void {
  mesh.count = count;
  mesh.visible = count > 0;
  if (!count) return;
  for (const [attribute, size] of [[mesh.instanceMatrix, 16], [traits, 4]] as const) {
    attribute.clearUpdateRanges();
    attribute.addUpdateRange(0, count * size);
    attribute.needsUpdate = true;
  }
}
