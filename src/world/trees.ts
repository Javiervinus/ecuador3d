import * as THREE from 'three/webgpu';
import type { Course } from '../core/course';
import type { InFlight } from '../core/inFlight';
import type { GameConfig, WorldManifest } from '../core/types';
import type { CityShadow } from '../render/cityShadow';
import { InstancedMesh } from '../render/three/instancing';
import { leafTexture } from '../render/shading/leafTexture';
import { CrownMaterial, TrunkMaterial } from '../render/shading/trees';
import { shared } from '../render/tsl';
import type { Solids } from '../vehicles/solids';
import type { Uploads } from '../render/uploads';
import { nudge, type StreetFit } from './streets/fit';
import { canopyGeometry, crownGeometry, trunkGeometry } from './treeShape';

/**
 * Lo que trae cada árbol de un chunk (en este orden): x, y, z, alto, radio y r, g, b de la foto (sRGB).
 * Con el radio en negativo es una mata: sin tronco y con la copa desde el suelo.
 */
export const TREE_FIELDS = 8;

interface TreeChunk {
  canopy: InstancedMesh;
  trunks: InstancedMesh;
  /** Por árbol: alto del centro de la copa entre su medio alto, y su semilla (ver CrownMaterial). */
  traits: Float32Array;
  /** Todos, y cuántos se siguen dibujando a lo lejos (los más altos, que van primero). */
  count: number;
  far: number;
}

const luminance = (c: THREE.Color): number => Math.max(0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b, 1e-4);

/**
 * Color de la copa: el tono de la foto satelital mezclado con un verde de hoja, con el brillo
 * de una hoja. En la foto los árboles salen casi negros (sombra dentro de la copa) y a veces
 * con el color del techo o la calle de al lado: con la luz del sol quedarían negros o grises.
 * Se lleva su brillo a `albedo`, conservando parte de la diferencia entre árboles.
 */
function leafColor(photo: THREE.Color, green: THREE.Color, cfg: GameConfig['trees']['canopyColor']): THREE.Color {
  const lum = luminance(photo);
  const target = cfg.albedo * Math.pow(lum / cfg.reference, cfg.variation);
  // Tono (color con luminancia 1): el de la foto, llevado hacia el verde de la paleta.
  photo.multiplyScalar(1 / lum).lerp(_hue.copy(green).multiplyScalar(1 / luminance(green)), cfg.greenMix);
  photo.multiplyScalar(target / luminance(photo));
  // Más saturado alrededor de su propio gris (la foto lo lava con la bruma).
  return photo.setRGB(
    Math.max(target + (photo.r - target) * cfg.saturation, 0),
    Math.max(target + (photo.g - target) * cfg.saturation, 0),
    Math.max(target + (photo.b - target) * cfg.saturation, 0),
  );
}
const _hue = new THREE.Color();

/** Copia el elemento `i` de `from` (de `size` números) al lugar `slot` de `to`, sin crear vistas que barrer después. */
function copy(from: ArrayLike<number>, i: number, to: Float32Array, slot: number, size: number): void {
  for (let k = 0; k < size; k++) to[slot * size + k] = from[i * size + k];
}

/**
 * Árboles instanciados por chunk, cargados solo cerca de la cámara. Posición, alto y radio de
 * copa salen del mapa de altura de copas y el color, de la foto satelital (paso `trees` del
 * pipeline: x, y, z, alto, radio, r, g, b por árbol). Lejos, la copa son unas pocas tarjetas
 * grandes de hojas (canopyGeometry, una malla por chunk); a menos de `near.radius` m de la cámara, muchas
 * más y con sus ramas (crownGeometry), en una sola malla que se rearma al moverse (ver draw).
 */
export class Trees {
  readonly group = new THREE.Group();
  private readonly counts = new Map<number, number>();
  /** Lugar del primer árbol de cada tramo entre todos los del manifest. */
  private readonly firsts = new Map<number, number>();
  private readonly loaded = new Map<number, TreeChunk>();
  private readonly loading = new Set<number>();
  /** Último foco de la carga, y hacia dónde iba. */
  private readonly focus: { x: number; z: number; course: Course | null } = { x: 0, z: 0, course: null };
  private readonly canopyGeo: THREE.BufferGeometry;
  private readonly trunkGeo: THREE.BufferGeometry;
  private readonly canopyMat: CrownMaterial;
  private readonly trunkMat: TrunkMaterial;
  /** Árboles cercanos (detallados), y la cámara con el radio hasta donde llegan. */
  private readonly near: InstancedMesh;
  private readonly cut = shared(new THREE.Vector4(0, 0, 0, 1));
  private readonly nearCenter = new THREE.Vector3(Infinity, Infinity, Infinity);
  private nearRadius = 0;
  private nearDirty = true;
  private nearFound = new Float32Array(0);
  /** Árboles que no vienen de los chunks (los de las calles modeladas): siempre cargados, con su caja. */
  private readonly fixed: { chunk: TreeChunk; minX: number; maxX: number; minZ: number; maxZ: number }[] = [];

  /** Los que se suman a los datos de un tramo al cargarlo (world/avenueWalls.ts). */
  more: ((i: number, j: number) => Float32Array | null) | null = null;
  /** Lo que tiene que estar antes de plantar un tramo: su centro y la mitad de su lado (`Monuments.stand`). */
  before: ((x: number, z: number, half: number) => Promise<void>) | null = null;

  /** Árboles de vereda por tramo (world/streetClutter.ts). */
  private readonly street = new Map<number, TreeChunk>();

  constructor(
    private readonly baseUrl: string,
    private readonly manifest: WorldManifest,
    private readonly cfg: GameConfig['trees'],
    private readonly stream: GameConfig['streaming'],
    private readonly shadow: CityShadow,
    private readonly uploads: Uploads,
    private readonly flight: InFlight,
    /** ¿Hay algo construido (un tablero de puente, una rampa) entre el suelo y `top` en (x, z)? */
    private readonly occupied: ((x: number, z: number, top: number) => boolean) | null = null,
    /** Los que la foto vio sobre la calzada van a la vereda (streets/fit.ts). */
    private readonly fit: StreetFit | null = null,
  ) {
    this.group.name = 'trees';
    let first = 0;
    // Los de los parques que solo vio la foto van al final de su tramo y sin contar aquí (paso `park_trees`).
    for (const [i, j, count] of manifest.trees?.chunks ?? []) {
      this.counts.set(j * manifest.chunks.nx + i, count);
      this.firsts.set(j * manifest.chunks.nx + i, first);
      first += count;
    }
    // Copa de radio 1 y tronco = cilindro unitario desde el suelo; cada instancia los escala por separado.
    this.canopyGeo = canopyGeometry(cfg);
    this.trunkGeo = trunkGeometry(cfg);
    const leaves = leafTexture(cfg.leafTexture);
    this.canopyMat = new CrownMaterial(cfg, this.cut, leaves, true);
    this.trunkMat = new TrunkMaterial(cfg, this.cut);

    const capacity = cfg.near.capacity;
    const near = new InstancedMesh(crownGeometry(cfg), new CrownMaterial(cfg, this.cut, leaves, false), capacity);
    near.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    near.geometry.setAttribute('aTree', new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2), 2));
    near.count = 0;
    near.castShadow = true;
    near.receiveShadow = true;
    near.frustumCulled = false;
    near.name = 'trees-near';
    this.group.add(near);
    this.near = near;
  }

  /**
   * Cada cuadro: el radio de los árboles detallados sigue a la cámara, también en altura (los de los
   * chunks se convierten en ellos en el shader); cuáles hay adentro se rearma al moverse
   * `near.refresh` m o al cargar o soltar un chunk. Si no caben todos (`near.capacity`), el radio se
   * achica hasta el último que cupo.
   */
  draw(camera: THREE.Camera): void {
    const at = camera.position;
    if (this.nearDirty || at.distanceTo(this.nearCenter) > this.cfg.near.refresh) this.gatherNear(at);
    this.cut.value.set(at.x, at.y, at.z, this.nearRadius);
    // Un tronco lejano mide menos que un píxel: no se dibuja, y su sombra se corta antes.
    const { drawDistance, shadowDistance } = this.cfg.trunk;
    const { farSmall } = this.cfg;
    for (const [k, { canopy, trunks, count, far }] of this.loaded) {
      const away = this.distance(k, at.x, at.z);
      canopy.count = away > farSmall.distance ? far : count;
      canopy.visible = canopy.count > 0;
      trunks.visible = trunks.count > 0 && away < drawDistance;
      trunks.castShadow = away < shadowDistance;
    }
  }

  private gatherNear({ x, y, z }: THREE.Vector3): void {
    const nc = this.cfg.near;
    const reach = nc.radius + nc.refresh;
    const reach2 = reach * reach;
    // Candidatas: (distancia, chunk, índice), en un arreglo plano que se reutiliza.
    let found = 0;
    const chunks: TreeChunk[] = [];
    const nearby = [...this.loaded].filter(([k]) => this.distance(k, x, z) <= reach).map(([, chunk]) => chunk);
    for (const [k, chunk] of this.street) if (this.distance(k, x, z) <= reach) nearby.push(chunk);
    for (const f of this.fixed) {
      if (Math.hypot(Math.max(f.minX - x, 0, x - f.maxX), Math.max(f.minZ - z, 0, z - f.maxZ)) <= reach) nearby.push(f.chunk);
    }
    for (const chunk of nearby) {
      const c = chunks.length;
      chunks.push(chunk);
      const placed = chunk.canopy.instanceMatrix.array;
      for (let t = 0; t < chunk.canopy.count; t++) {
        const dx = placed[t * 16 + 12] - x;
        const dy = placed[t * 16 + 13] - y;
        const dz = placed[t * 16 + 14] - z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > reach2) continue;
        if (this.nearFound.length < (found + 1) * 3) {
          const grown = new Float32Array(Math.max(1024, this.nearFound.length * 2));
          grown.set(this.nearFound);
          this.nearFound = grown;
        }
        this.nearFound[found * 3] = Math.sqrt(d2);
        this.nearFound[found * 3 + 1] = c;
        this.nearFound[found * 3 + 2] = t;
        found++;
      }
    }
    let radius = nc.radius;
    let order: number[] | null = null;
    if (found > nc.capacity) {
      order = Array.from({ length: found }, (_, i) => i).sort((a, b) => this.nearFound[a * 3] - this.nearFound[b * 3]);
      radius = Math.min(radius, this.nearFound[order[nc.capacity - 1] * 3] - nc.refresh);
    }
    const n = Math.min(found, nc.capacity);
    const matrices = this.near.instanceMatrix.array as Float32Array;
    const colorAttr = this.near.instanceColor as THREE.InstancedBufferAttribute;
    const colors = colorAttr.array as Float32Array;
    const treeAttr = this.near.geometry.getAttribute('aTree') as THREE.InstancedBufferAttribute;
    const traits = treeAttr.array as Float32Array;
    for (let slot = 0; slot < n; slot++) {
      const f = order ? order[slot] : slot;
      const chunk = chunks[this.nearFound[f * 3 + 1]];
      const t = this.nearFound[f * 3 + 2];
      copy(chunk.canopy.instanceMatrix.array, t, matrices, slot, 16);
      copy(chunk.traits, t, traits, slot, 2);
      const from = chunk.canopy.instanceColor?.array;
      if (from) copy(from, t, colors, slot, 3);
    }
    this.near.count = n;
    const changed: [THREE.InstancedBufferAttribute, number][] = [[this.near.instanceMatrix, 16], [colorAttr, 3], [treeAttr, 2]];
    for (const [attribute, size] of changed) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, n * size);
      attribute.needsUpdate = true;
    }
    this.nearRadius = Math.max(radius, 0);
    this.nearCenter.set(x, y, z);
    this.nearDirty = false;
  }

  private distance(k: number, x: number, z: number): number {
    const { size, nx, xmin, zmin } = this.manifest.chunks;
    const i = k % nx;
    const j = Math.floor(k / nx);
    return Math.hypot(
      Math.max(xmin + i * size - x, 0, x - (xmin + (i + 1) * size)),
      Math.max(zmin + j * size - z, 0, z - (zmin + (j + 1) * size)),
    );
  }

  /** ¿Ya se puede soltar ese tramo? */
  private past(k: number): boolean {
    return this.away(k) > this.stream.treeRadius + this.stream.treeHysteresis;
  }

  /** Metros que cuentan hasta un tramo, desde el último foco. */
  private away(k: number): number {
    const { x, z, course } = this.focus;
    const { chunks } = this.manifest;
    return course?.toTile(chunks, k % chunks.nx, Math.floor(k / chunks.nx), x, z, this.stream.treeRadius) ?? 0;
  }

  update(focusX: number, focusZ: number, course: Course): void {
    const info = this.manifest.trees;
    if (!info) return;
    Object.assign(this.focus, { x: focusX, z: focusZ, course });
    const r = this.stream.treeRadius;
    for (const [k, chunk] of this.loaded) {
      if (this.past(k)) {
        this.group.remove(chunk.canopy, chunk.trunks);
        this.discard(chunk);
        this.loaded.delete(k);
        this.nearDirty = true;
      }
    }
    const wanted = [...this.counts.keys()]
      .filter((k) => !this.loaded.has(k) && !this.loading.has(k))
      .map((k) => ({ k, d: this.away(k) }))
      .filter((c) => c.d <= r)
      .sort((a, b) => a.d - b.d);
    for (const { k } of wanted.slice(0, this.stream.treesPerUpdate)) void this.load(k);
  }

  private discard(chunk: TreeChunk): void {
    for (const mesh of [chunk.canopy, chunk.trunks]) {
      mesh.geometry.dispose();
      mesh.dispose();
    }
  }

  /** Corre los árboles que caían en la calzada a su vereda, y quita los que no caben. */
  private settle(data: Float32Array<ArrayBuffer>, stride: number, first: number, count: number): Float32Array<ArrayBuffer> {
    if (!this.fit) return data;
    const at = { x: 0, z: 0 };
    let kept = 0;
    for (let o = 0, t = first; o < data.length; o += stride, t++) {
      [at.x, at.z] = [data[o], data[o + 2]];
      if (t < first + count && !nudge(this.fit.columns.trees, t, at)) continue;
      data.copyWithin(kept, o, o + stride);
      data[kept] = at.x;
      data[kept + 2] = at.z;
      kept += stride;
    }
    return data.subarray(0, kept);
  }

  /** Lo construido en un tramo. */
  private async ground(k: number): Promise<void> {
    const { nx, size, xmin, zmin } = this.manifest.chunks;
    await this.before?.(xmin + ((k % nx) + 0.5) * size, zmin + (Math.floor(k / nx) + 0.5) * size, size / 2);
  }

  private async load(k: number): Promise<void> {
    const info = this.manifest.trees;
    if (!info) return;
    this.loading.add(k);
    const due = (): number => this.focus.course?.seconds(this.away(k)) ?? 0;
    let leave = (): void => {};
    try {
      await this.ground(k);
      leave = await this.flight.enter('trees', due);
      // Esperando su turno pudo quedar atrás.
      if (this.past(k)) return;
      const { nx } = this.manifest.chunks;
      const url = new URL(info.url.replace('{i}', String(k % nx)).replace('{j}', String(Math.floor(k / nx))), this.baseUrl);
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      let data = this.settle(new Float32Array(await res.arrayBuffer()), info.stride, this.firsts.get(k) ?? 0, this.counts.get(k) ?? 0);
      const more = this.more?.(k % nx, Math.floor(k / nx));
      if (more) {
        const all = new Float32Array(data.length + more.length);
        all.set(data);
        all.set(more, data.length);
        data = all;
      }
      if (this.past(k)) return;
      const line = this.uploads.line('trees', due());
      const chunk = await this.uploads.run(() => this.chunk(data, info.stride, this.occupied), line);
      await Promise.all([this.uploads.tree(chunk.canopy, line), this.uploads.tree(chunk.trunks, line)]);
      if (this.past(k)) {
        this.discard(chunk);
        return;
      }
      this.group.add(chunk.canopy, chunk.trunks);
      this.loaded.set(k, chunk);
      this.nearDirty = true;
    } catch (err) {
      console.warn('[trees] chunk', k, err);
    } finally {
      leave();
      this.loading.delete(k);
    }
  }

  /**
   * Árboles que el mundo no trae en sus chunks (los de las veredas de una calle modelada, en el
   * formato de TREE_FIELDS): quedan cargados siempre, sin pasar por el filtro de lo construido.
   */
  addFixed(data: Float32Array): void {
    if (data.length < TREE_FIELDS) return;
    const chunk = this.chunk(data, TREE_FIELDS, null);
    let [minX, maxX, minZ, maxZ] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let o = 0; o < data.length; o += TREE_FIELDS) {
      minX = Math.min(minX, data[o]);
      maxX = Math.max(maxX, data[o]);
      minZ = Math.min(minZ, data[o + 2]);
      maxZ = Math.max(maxZ, data[o + 2]);
    }
    this.group.add(chunk.canopy, chunk.trunks);
    this.fixed.push({ chunk, minX, maxX, minZ, maxZ });
    this.nearDirty = true;
  }

  /** ¿Se sabe ya qué árboles trae el tramo (i, j)? */
  settled(i: number, j: number): boolean {
    const k = j * this.manifest.chunks.nx + i;
    return !this.counts.has(k) || this.loaded.has(k);
  }

  /** ¿Están puestos los de todos los tramos a menos de `within` m? */
  settledAround(x: number, z: number, within: number): boolean {
    for (const k of this.counts.keys()) if (!this.loaded.has(k) && this.distance(k, x, z) < within) return false;
    return true;
  }

  /** ¿Hay un árbol de los datos a menos de `reach` m, en el tramo (i, j)? */
  hasNear(i: number, j: number, x: number, z: number, reach: number): boolean {
    const chunk = this.loaded.get(j * this.manifest.chunks.nx + i);
    const m = chunk?.canopy.instanceMatrix.array;
    if (!chunk || !m) return false;
    for (let t = 0; t < chunk.canopy.count; t++) {
      const dx = m[t * 16 + 12] - x;
      const dz = m[t * 16 + 14] - z;
      if (dx * dx + dz * dz < reach * reach) return true;
    }
    return false;
  }

  /**
   * Los troncos cercanos, para chocar con ellos (ver vehicles/solids.ts). Una mata (`trunk.solidFrom`: hasta
   * dónde sube su tronco) no frena a nadie.
   */
  solidsNear(x: number, z: number, reach: number, out: Solids): void {
    for (const [k, chunk] of this.loaded) if (this.distance(k, x, z) <= reach) this.trunksNear(chunk, x, z, reach, out);
    for (const [k, chunk] of this.street) if (this.distance(k, x, z) <= reach) this.trunksNear(chunk, x, z, reach, out);
    for (const f of this.fixed) {
      if (x + reach > f.minX && x - reach < f.maxX && z + reach > f.minZ && z - reach < f.maxZ) this.trunksNear(f.chunk, x, z, reach, out);
    }
  }

  /** Las copas a menos de `reach` m (en cada eje): centro, radio, y altura del medio y de medio alto. */
  crownsNear(x: number, z: number, reach: number, see: (x: number, z: number, radius: number, middle: number, half: number) => void): void {
    const look = ({ canopy, count }: TreeChunk): void => {
      const m = canopy.instanceMatrix.array;
      for (let o = 0; o < count * 16; o += 16) {
        const [cx, cz] = [m[o + 12], m[o + 14]];
        if (Math.abs(cx - x) < reach && Math.abs(cz - z) < reach) see(cx, cz, Math.hypot(m[o], m[o + 2]), m[o + 13], m[o + 5]);
      }
    };
    for (const [k, chunk] of this.loaded) if (this.distance(k, x, z) <= reach) look(chunk);
    for (const [k, chunk] of this.street) if (this.distance(k, x, z) <= reach) look(chunk);
    for (const f of this.fixed) if (x + reach > f.minX && x - reach < f.maxX && z + reach > f.minZ && z - reach < f.maxZ) look(f.chunk);
  }

  private trunksNear({ trunks }: TreeChunk, x: number, z: number, reach: number, out: Solids): void {
    const { solidFrom } = this.cfg.trunk;
    const m = trunks.instanceMatrix.array;
    for (let o = 0; o < trunks.count * 16; o += 16) {
      const [tx, tz] = [m[o + 12], m[o + 14]];
      if (Math.abs(tx - x) > reach || Math.abs(tz - z) > reach || m[o + 5] < solidFrom) continue;
      out.round(tx, tz, Math.hypot(m[o], m[o + 2]), m[o + 13], m[o + 13] + m[o + 5]);
    }
  }

  /** Pone los árboles de las veredas de un tramo (en el formato de TREE_FIELDS), o los quita si no viene ninguno. */
  setStreet(i: number, j: number, data: Float32Array | null): void {
    const k = j * this.manifest.chunks.nx + i;
    const old = this.street.get(k);
    if (old) {
      this.group.remove(old.canopy, old.trunks);
      this.discard(old);
      this.street.delete(k);
      this.nearDirty = true;
    }
    if (!data || data.length < TREE_FIELDS) return;
    const chunk = this.chunk(data, TREE_FIELDS, this.occupied);
    this.group.add(chunk.canopy, chunk.trunks);
    this.street.set(k, chunk);
    this.nearDirty = true;
  }

  /** Las mallas de un grupo de árboles (`stride` números por árbol, ver TREE_FIELDS). */
  private chunk(data: Float32Array, stride: number, occupied: ((x: number, z: number, top: number) => boolean) | null): TreeChunk {
    // De los más altos a los más bajos: de lejos solo los altos proyectan sombra. Sin los que
    // quedarían atravesando un puente o una rampa (la foto los vio al lado o debajo).
    const order = Array.from({ length: data.length / stride }, (_, t) => t)
      .filter((t) => {
        if (!occupied) return true;
        const o = t * stride;
        const [x, y, z, h, r] = [data[o], data[o + 1], data[o + 2], data[o + 3], Math.abs(data[o + 4])];
        // El tronco y el borde de la copa (hacia los cuatro lados).
        const reach = r * this.cfg.clearanceShare;
        return ![
          [0, 0],
          [reach, 0],
          [-reach, 0],
          [0, reach],
          [0, -reach],
        ].some(([dx, dz]) => occupied(x + dx, z + dz, y + h));
      })
      // Las matas, al final: no llevan tronco.
      .sort((a, b) => Number(data[a * stride + 4] < 0) - Number(data[b * stride + 4] < 0) || data[b * stride + 3] - data[a * stride + 3]);
    const count = order.length;
    const bushes = order.findIndex((t) => data[t * stride + 4] < 0);
    const stems = bushes < 0 ? count : bushes;
    // Cada chunk con su copia de la forma (unas decenas de vértices): al alejarse se suelta entera.
    const canopy = new InstancedMesh(this.canopyGeo.clone(), this.canopyMat, count);
    const trunks = new InstancedMesh(this.trunkGeo.clone(), this.trunkMat, Math.max(stems, 1));
    trunks.count = stems;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const color = new THREE.Color();
    const tint = this.cfg.canopyColor;
    const greens = tint.greens.map((hex) => new THREE.Color(hex));
    const traits = new Float32Array(count * 2);
    const uneven = this.cfg.canopyUneven;
    let tall = 0;
    let far = 0;
    for (let t = 0; t < count; t++) {
      const o = order[t] * stride;
      if (data[o + 3] >= this.cfg.farShadowMinHeight) tall = t + 1;
      if (data[o + 3] >= this.cfg.farSmall.height) far = t + 1;
      const [x, y, z, h, r] = [data[o], data[o + 1], data[o + 2], data[o + 3], Math.abs(data[o + 4])];
      const bush = data[o + 4] < 0;
      // Azar estable del árbol: sale de su posición.
      const seed = Math.floor(Math.abs(x * 127.1 + z * 311.7) * 10) % 4096;
      // La copa toca la altura medida; su alto no pasa de `canopyMaxAspect` veces su radio
      // (copas tropicales anchas, no columnas) y el tronco sube hasta su centro.
      const half = bush ? h * this.cfg.bush.half : Math.min(this.cfg.canopyVerticalRatio * h, this.cfg.canopyMaxAspect * r);
      const center = h - half;
      q.setFromAxisAngle(up, ((x * 12.9898 + z * 78.233) % 1) * Math.PI * 2);
      traits[t * 2] = center / half;
      traits[t * 2 + 1] = seed;
      const wide = 1 + ((seed % 17) / 8 - 1) * uneven;
      m.compose(pos.set(x, y + center, z), q, scl.set(r * wide, half, r / wide));
      canopy.setMatrixAt(t, m);
      if (!bush) {
        const trunk = this.cfg.trunkRadius * r;
        m.compose(pos.set(x, y, z), q, scl.set(trunk, center, trunk));
        trunks.setMatrixAt(t, m);
      }
      color.setRGB(data[o + 5], data[o + 6], data[o + 7], THREE.SRGBColorSpace);
      // Un verde de la paleta por árbol (estable: sale de su posición).
      const pick = Math.floor(((x * 0.0917 + z * 0.1531) % 1 + 1) % 1 * greens.length);
      canopy.setColorAt(t, leafColor(color, greens[pick], tint));
    }
    canopy.geometry.setAttribute('aTree', new THREE.InstancedBufferAttribute(traits, 2));
    for (const mesh of [canopy, trunks]) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      this.shadow.limitFar(mesh, Math.min(tall, mesh.count));
    }
    return { canopy, trunks, traits, count, far };
  }
}
