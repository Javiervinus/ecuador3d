import * as THREE from 'three/webgpu';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import config from '../../config/clutter.json';
import type { WorldManifest } from '../core/types';
import type { CityShadow } from '../render/cityShadow';
import { InstancedMesh, withOnePiece } from '../render/three/instancing';
import type { Solid } from '../vehicles/solids';
import type { BuildingIndex } from './buildings';
import { CLUTTER, SPOT_STRIDE } from './clutterSpots';
import { lerp, rand } from './rings';
import type { LampData } from './streetLamps';
import type { Trees } from './trees';

/** Lo que se dibuja: el alcorque de cada árbol, fundas, tacho, dos macetas y el bloque del carril de la Metrovía. */
const MODELS = ['pit', 'bags', 'bin', 'pot', 'shrub', 'block'] as const;
/** Lo que un carro no mueve, tan bajo que tampoco se le nota la sombra. */
const FIXED = MODELS.map((name) => name === 'pit' || name === 'block');
/** Radio (m) que ocupa cada uno para quien camina. */
const REACH = MODELS.map((name) => config.walk[name === 'pit' ? 'tree' : name]);
/** Números por pieza puesta: modelo, x, y, z, giro y escala. */
const STRIDE = 6;

export interface ClutterWorld {
  trees: Trees;
  index: BuildingIndex;
  chunks: WorldManifest['chunks'];
  shadow: CityShadow;
  lamps: LampData | null;
  /** Altura del piso, con la vereda levantada. */
  ground: (x: number, z: number) => number;
  /** ¿Ya están los edificios de ese punto? Sin ellos no se sabe dónde hay pared. */
  built: (x: number, z: number) => boolean;
  /** Lugares modelados (con su propio mobiliario) y puentes. */
  taken: (x: number, z: number) => boolean;
  /** Tableros de puente. */
  bridged: (x: number, z: number) => boolean;
}

/** Algo que un carro tumbó y todavía se mueve. */
interface Loose {
  items: number[];
  o: number;
  vx: number;
  vz: number;
  fallen: Fallen;
}

/** Cuánto está volcado (rad) y hacia dónde cayó. */
interface Fallen {
  tilt: number;
  goal: number;
  axis: THREE.Vector3;
}

interface ClutterChunk {
  i: number;
  j: number;
  spots: Float32Array;
  /** Cuántos sitios ya se revisaron. */
  next: number;
  trees: number[];
  items: number[];
  /** Lo volcado, por su lugar en `items`. */
  fallen: Map<number, Fallen>;
}

const _matrix = new THREE.Matrix4();
const _turn = new THREE.Quaternion();
const _place = new THREE.Vector3();
const _size = new THREE.Vector3();
const _tip = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

/** Cuántos se dibujan como mucho. */
const capacityOf = (name: (typeof MODELS)[number]): number => (name === 'block' ? config.draw.blocks : config.draw.capacity);

/** Junta piezas de un solo color en una geometría con color por vértice. */
class Model {
  private readonly parts: THREE.BufferGeometry[] = [];

  add(g: THREE.BufferGeometry, hex: string, x = 0, y = 0, z = 0): this {
    const part = g.index ? g.toNonIndexed() : g;
    part.deleteAttribute('uv');
    part.translate(x, y, z);
    const c = new THREE.Color(hex);
    const n = part.getAttribute('position').count;
    const color = new Float32Array(n * 3);
    for (let k = 0; k < n; k++) color.set([c.r, c.g, c.b], k * 3);
    part.setAttribute('color', new THREE.BufferAttribute(color, 3));
    this.parts.push(part);
    return this;
  }

  build(): THREE.BufferGeometry {
    return mergeVertices(mergeGeometries(this.parts), 1e-4);
  }
}

/** Una funda llena: una bola aplastada, con bultos y el nudo arriba. */
function sack(radius: number, seed: number): THREE.BufferGeometry {
  // Se unen los vértices antes de deformar, para que la superficie quede cerrada y suave.
  const ball = new THREE.IcosahedronGeometry(radius, 2);
  ball.deleteAttribute('uv');
  ball.deleteAttribute('normal');
  const g = mergeVertices(ball, 1e-4);
  const p = g.getAttribute('position');
  for (let k = 0; k < p.count; k++) {
    const [x, y, z] = [p.getX(k) / radius, p.getY(k) / radius, p.getZ(k) / radius];
    const lump = 1 + 0.09 * Math.sin(x * 5 + seed) * Math.cos(z * 6 + seed * 2) + 0.07 * (rand(seed, k) - 0.5);
    const neck = y > 0.55 ? 1 - (y - 0.55) * 1.25 : 1;
    p.setXYZ(k, x * lump * neck * radius * 1.06, (Math.max(y, -0.62) * lump * 0.86 + 0.6 + Math.max(0, y - 0.8) * 0.9) * radius, z * lump * neck * radius);
  }
  g.computeVertexNormals();
  return g;
}

/** Hojas: tiras dobladas hacia afuera, visibles de los dos lados. */
function leaves(count: number, length: number[], width: number, droop: number, base: number, seed: number): THREE.BufferGeometry {
  const position: number[] = [];
  const normal: number[] = [];
  for (let k = 0; k < count; k++) {
    const a = ((k + rand(seed, k)) / count) * Math.PI * 2;
    const l = lerp(length[0], length[1], rand(seed, k + 50));
    const up = lerp(0.95, 0.35, rand(seed, k + 90));
    const [dx, dz] = [Math.cos(a), Math.sin(a)];
    const at = (t: number, w: number): number[] => {
      const out = l * t * (1 - up * 0.55);
      return [dx * out - dz * w, base + l * up * t - droop * l * t * t, dz * out + dx * w];
    };
    const w = width * lerp(0.7, 1.2, rand(seed, k + 130));
    const rows = [at(0, -w * 0.4), at(0, w * 0.4), at(0.5, -w), at(0.5, w), at(1, 0)];
    for (const [p, q, r] of [[0, 1, 2], [2, 1, 3], [2, 3, 4]]) {
      for (const [order, sign] of [[[p, q, r], 1], [[p, r, q], -1]] as const) {
        for (const v of order) position.push(...rows[v]);
        // Normal casi hacia arriba en las dos caras: la hoja recibe luz como un follaje, no como un papel.
        for (let v = 0; v < 3; v++) normal.push(dx * 0.45 * sign, 0.85, dz * 0.45 * sign);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  return g;
}

function models(): Record<(typeof MODELS)[number], THREE.BufferGeometry> {
  const c = config.colors;
  const { half, rim, up } = config.trees.pit;

  const pit = new Model();
  for (const [x, z, w, d] of [[0, half, half * 2 + rim, rim], [0, -half, half * 2 + rim, rim], [half, 0, rim, half * 2], [-half, 0, rim, half * 2]]) {
    pit.add(new THREE.BoxGeometry(w, 0.1, d), c.rim, x, up - 0.05, z);
  }
  pit.add(new THREE.PlaneGeometry(half * 2, half * 2).rotateX(-Math.PI / 2), c.soil, 0, up - 0.018, 0);

  const bags = new Model()
    .add(sack(0.29, 3), c.bags[0], 0, 0, 0)
    .add(sack(0.24, 8), c.bags[1], 0.1, 0, 0.47)
    .add(sack(0.25, 13), c.bags[2], -0.08, 0, -0.46)
    .add(sack(0.2, 21), c.bags[3], 0.33, 0, 0.2)
    .add(new THREE.BoxGeometry(0.34, 0.26, 0.42).rotateY(0.5), c.carton, 0.34, 0.13, -0.3);

  const body = new THREE.CylinderGeometry(0.36, 0.29, 0.86, 4, 1).rotateY(Math.PI / 4).toNonIndexed();
  body.computeVertexNormals();
  const bin = new Model()
    .add(body, c.bin, 0, 0.5, 0)
    .add(new THREE.BoxGeometry(0.56, 0.06, 0.58), c.lid, 0, 0.96, 0)
    .add(new THREE.BoxGeometry(0.06, 0.05, 0.5), c.lid, 0.3, 0.92, 0);
  for (const z of [-0.2, 0.2]) bin.add(new THREE.CylinderGeometry(0.09, 0.09, 0.05, 10).rotateX(Math.PI / 2), c.bags[0], 0.2, 0.09, z);

  const vase = (profile: number[][], sides: number): THREE.BufferGeometry => new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), sides);
  const pot = new Model()
    .add(vase([[0.12, 0], [0.19, 0.3], [0.21, 0.3], [0.21, 0.35], [0.18, 0.35], [0.18, 0.31], [0.001, 0.31]], 12), c.clay)
    .add(leaves(15, [0.45, 0.8], 0.045, 0.45, 0.3, 5), c.leaves[0])
    .add(leaves(8, [0.35, 0.55], 0.05, 0.25, 0.3, 9), c.leaves[1]);
  const shrub = new Model()
    .add(vase([[0.17, 0], [0.24, 0.12], [0.24, 0.36], [0.27, 0.36], [0.27, 0.41], [0.22, 0.41], [0.22, 0.36], [0.001, 0.36]], 12), c.cement)
    .add(leaves(18, [0.6, 1.15], 0.075, 0.5, 0.36, 15), c.leaves[2])
    .add(leaves(12, [0.4, 0.7], 0.085, 0.3, 0.36, 19), c.leaves[0]);

  // El bloque que separa el carril de la Metrovía: medio cilindro bajo de hormigón pintado de amarillo, un poco hundido en la calzada.
  const [long, tall, wide] = config.spots.block.size;
  const sunk = 0.03;
  const block = new Model().add(new THREE.CylinderGeometry(1, 1, long, 6, 1, false, 0, Math.PI).rotateZ(Math.PI / 2).scale(1, tall + sunk, wide / 2), c.block, 0, -sunk, 0);
  return { pit: pit.build(), bags: bags.build(), bin: bin.build(), pot: pot.build(), shrub: shrub.build(), block: block.build() };
}

/**
 * Lo que se ve en cualquier vereda y los datos no traen: arbolitos en su alcorque, fundas de basura
 * junto al bordillo, tachos y macetas contra las paredes. El worker de calles propone los sitios
 * (clutterSpots.ts); aquí se descarta lo que cae en un edificio, un lugar modelado, un poste o un árbol
 * de los datos. Todo se dibuja con una malla instanciada por modelo, que se rearma al moverse la cámara;
 * los árboles van con los demás (world/trees.ts).
 */
export class StreetClutter {
  readonly group = new THREE.Group();
  private readonly chunks = new Map<string, ClutterChunk>();
  private readonly meshes: InstancedMesh[];
  private readonly center = new THREE.Vector3(Infinity, 0, Infinity);
  /** Los postes por celda de 8 m: el primero de cada casilla (−1, ninguno) y, por poste, el que le sigue en la suya. */
  private readonly lampFirst = new Int32Array(1 << 17).fill(-1);
  private readonly lampNext: Int32Array;
  private dirty = true;
  private readonly loose: Loose[] = [];

  constructor(private readonly world: ClutterWorld) {
    this.group.name = 'street-clutter';
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72 });
    const all = models();
    this.meshes = MODELS.map((name, kind) => {
      const mesh = new InstancedMesh(all[name], material, capacityOf(name));
      mesh.count = 0;
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.castShadow = !FIXED[kind];
      mesh.receiveShadow = true;
      mesh.name = `clutter-${name}`;
      world.shadow.limitFar(mesh, 0);
      this.group.add(mesh);
      return mesh;
    });
    const { lamps } = world;
    this.lampNext = new Int32Array(lamps?.count ?? 0);
    for (let k = 0; lamps && k < lamps.count; k++) {
      const at = this.lampSlot(lamps.x[k], lamps.z[k]);
      this.lampNext[k] = this.lampFirst[at];
      this.lampFirst[at] = k;
    }
  }

  /** Corre `prepare` (compilar sus shaders) aunque todavía no haya nada puesto. */
  async warm(prepare: (group: THREE.Group) => Promise<void>): Promise<void> {
    await withOnePiece(this.group, prepare);
    this.dirty = true;
  }

  /** La casilla de una celda; dos celdas lejanas pueden compartirla: quien busca mira la distancia. */
  private lampSlot(x: number, z: number): number {
    return (Math.imul(Math.floor(x / 8), 73856093) ^ Math.imul(Math.floor(z / 8), 19349663)) & (this.lampFirst.length - 1);
  }

  private byLamp(x: number, z: number, reach: number): boolean {
    const { lamps } = this.world;
    if (!lamps) return false;
    for (const dx of [-reach, reach]) {
      for (const dz of [-reach, reach]) {
        for (let k = this.lampFirst[this.lampSlot(x + dx, z + dz)]; k >= 0; k = this.lampNext[k]) if (Math.hypot(lamps.x[k] - x, lamps.z[k] - z) < reach) return true;
      }
    }
    return false;
  }

  /** Llegaron las calles de un tramo con sus sitios, o se fueron (`null`). */
  set(i: number, j: number, spots: Float32Array | null): void {
    const key = `${i},${j}`;
    if (this.chunks.delete(key)) this.dirty = true;
    this.world.trees.setStreet(i, j, null);
    if (spots?.length) this.chunks.set(key, { i, j, spots, next: 0, trees: [], items: [], fallen: new Map() });
  }

  /** ¿Ya se puso lo de la vereda en el tramo de (x, z)? */
  settled(x: number, z: number): boolean {
    const { chunks: grid } = this.world;
    const chunk = this.chunks.get(`${Math.floor((x - grid.xmin) / grid.size)},${Math.floor((z - grid.zmin) / grid.size)}`);
    return !chunk || chunk.next >= chunk.spots.length / SPOT_STRIDE;
  }

  /** ¿Hay en el punto un poste, un árbol o algo que quien camina debe rodear? */
  blocks(x: number, z: number): boolean {
    const { chunks: grid, trees } = this.world;
    if (this.byLamp(x, z, config.walk.lamp)) return true;
    const i = Math.floor((x - grid.xmin) / grid.size);
    const j = Math.floor((z - grid.zmin) / grid.size);
    if (trees.hasNear(i, j, x, z, config.walk.tree)) return true;
    const items = this.chunks.get(`${i},${j}`)?.items;
    for (let o = 0; items && o < items.length; o += STRIDE) {
      const dx = items[o + 1] - x;
      const dz = items[o + 3] - z;
      const reach = REACH[items[o]];
      if (dx * dx + dz * dz < reach * reach) return true;
    }
    return false;
  }

  /** El carro pasa por encima: tachos, fundas y macetas salen empujados y se vuelcan, sin frenarlo. */
  knock(car: Solid): void {
    const K = config.knock;
    const speed = Math.hypot(car.vx, car.vz);
    if (speed < 0.3) return;
    const { chunks: grid } = this.world;
    const reach = car.halfLength + 1;
    const cell = (v: number, min: number): number => Math.floor((v - min) / grid.size);
    for (let i = cell(car.x - reach, grid.xmin); i <= cell(car.x + reach, grid.xmin); i++) {
      for (let j = cell(car.z - reach, grid.zmin); j <= cell(car.z + reach, grid.zmin); j++) {
        const chunk = this.chunks.get(`${i},${j}`);
        const items = chunk?.items;
        for (let o = 0; chunk && items && o < items.length; o += STRIDE) {
          const dx = items[o + 1] - car.x;
          const dz = items[o + 3] - car.z;
          if (Math.abs(dx) > reach || Math.abs(dz) > reach || FIXED[items[o]]) continue;
          const size = REACH[items[o]] * 0.8;
          const u = dx * car.dirX + dz * car.dirZ;
          const w = dz * car.dirX - dx * car.dirZ;
          if (Math.abs(u) > car.halfLength + size || Math.abs(w) > car.halfWidth + size) continue;
          // Hacia adelante y un poco hacia el lado por el que lo tocó.
          const push = Math.min(speed * K.push, K.most) / speed;
          const aside = (w / car.halfWidth) * 0.6 * speed;
          const vx = (car.vx - car.dirZ * aside) * push;
          const vz = (car.vz + car.dirX * aside) * push;
          let it = this.loose.find((l) => l.items === items && l.o === o);
          if (!it) {
            const name = MODELS[items[o]] as keyof typeof K.tilt;
            const fallen = chunk.fallen.get(o) ?? { tilt: 0, goal: K.tilt[name], axis: new THREE.Vector3(vz, 0, -vx).normalize() };
            chunk.fallen.set(o, fallen);
            it = { items, o, vx, vz, fallen };
            this.loose.push(it);
          }
          it.vx = vx;
          it.vz = vz;
        }
      }
    }
  }

  /** Lo tumbado rueda hasta frenar, o hasta una pared. */
  private roll(dt: number): void {
    const K = config.knock;
    const { index, ground } = this.world;
    for (let k = this.loose.length - 1; k >= 0; k--) {
      const it = this.loose[k];
      const { items, o, fallen } = it;
      const speed = Math.hypot(it.vx, it.vz);
      const x = items[o + 1] + it.vx * dt;
      const z = items[o + 3] + it.vz * dt;
      if (index.at(x, z)) it.vx = it.vz = 0;
      else {
        items[o + 1] = x;
        items[o + 2] = ground(x, z);
        items[o + 3] = z;
        const keep = Math.max(0, 1 - (K.friction * dt) / Math.max(speed, 1e-3));
        it.vx *= keep;
        it.vz *= keep;
      }
      fallen.tilt = Math.min(fallen.goal, fallen.tilt + K.fall * dt);
      if (speed < 0.05 && fallen.tilt >= fallen.goal) this.loose.splice(k, 1);
      this.dirty = true;
    }
  }

  update(camera: THREE.Camera, altitude: number, dt: number): void {
    this.resolve(camera.position);
    this.roll(dt);
    this.group.visible = altitude < config.draw.maxAltitude;
    if (!this.group.visible) return;
    const { x, z } = camera.position;
    if (!this.dirty && Math.hypot(x - this.center.x, z - this.center.z) < config.draw.refresh) return;
    this.center.set(x, 0, z);
    this.dirty = false;
    this.gather(x, z);
  }

  /** Revisa unos cuantos sitios por cuadro, del tramo más cercano primero, cuando ya llegaron los edificios y los árboles de su tramo. */
  private resolve({ x: cx, z: cz }: THREE.Vector3): void {
    const { chunks: grid, trees, built } = this.world;
    let chunk: ClutterChunk | null = null;
    let nearest = Infinity;
    for (const c of this.chunks.values()) {
      if (c.next >= c.spots.length / SPOT_STRIDE) continue;
      const x = grid.xmin + (c.i + 0.5) * grid.size;
      const z = grid.zmin + (c.j + 0.5) * grid.size;
      const d = Math.hypot(x - cx, z - cz);
      if (d < nearest && built(x, z) && trees.settled(c.i, c.j)) [chunk, nearest] = [c, d];
    }
    if (!chunk) return;
    const total = chunk.spots.length / SPOT_STRIDE;
    const last = Math.min(total, chunk.next + config.draw.perFrame);
    for (; chunk.next < last; chunk.next++) this.settle(chunk, chunk.next * SPOT_STRIDE);
    if (chunk.next < total) return;
    if (chunk.trees.length) trees.setStreet(chunk.i, chunk.j, new Float32Array(chunk.trees));
    this.dirty = true;
  }

  /** ¿Hay un edificio en el punto o a `reach` m alrededor? */
  private walled(x: number, z: number, reach: number): boolean {
    const { index } = this.world;
    if (index.at(x, z)) return true;
    for (let k = 0; reach > 0 && k < 8; k++) if (index.at(x + Math.cos((k * Math.PI) / 4) * reach, z + Math.sin((k * Math.PI) / 4) * reach)) return true;
    return false;
  }

  private settle(chunk: ClutterChunk, o: number): void {
    const { spots } = chunk;
    const { index, trees, ground, taken, bridged } = this.world;
    const name = CLUTTER[spots[o]];
    const [x, z, angle, seed] = [spots[o + 1], spots[o + 2], spots[o + 3], spots[o + 4]];
    if (name === 'block') {
      // En la calzada, así que un lugar modelado al lado (una parada) no lo quita. Cada uno, apenas torcido.
      if (!bridged(x, z) && !index.at(x, z)) chunk.items.push(MODELS.indexOf(name), x, ground(x, z), z, -angle + (seed - 0.5) * 0.06, 1);
      return;
    }
    if (taken(x, z)) return;
    const put = (model: (typeof MODELS)[number], px: number, pz: number, turn: number, size: number): void => {
      chunk.items.push(MODELS.indexOf(model), px, ground(px, pz), pz, turn, size);
    };
    const more = (salt: number): number => rand(Math.floor(seed * 9973), salt);
    if (name === 'tree') {
      const T = config.trees;
      if (this.walled(x, z, T.clear) || this.byLamp(x, z, T.lampApart) || trees.hasNear(chunk.i, chunk.j, x, z, T.apart)) return;
      chunk.trees.push(x, ground(x, z), z, lerp(T.height[0], T.height[1], more(1)), lerp(T.radius[0], T.radius[1], more(2)), ...T.photo);
      put('pit', x, z, -angle, 1);
      return;
    }
    if (name !== 'pot') {
      if (this.walled(x, z, 0.35)) return;
      put(name, x, z, -angle + (more(3) - 0.5) * (name === 'bin' ? 0.35 : 6.28), lerp(0.85, 1.1, more(4)));
      return;
    }
    // Maceta: contra la primera pared que haya detrás de la vereda.
    const W = config.wall;
    const [dx, dz] = [Math.cos(angle), Math.sin(angle)];
    if (index.at(x, z)) return;
    for (let d = W.step; d <= W.reach; d += W.step) {
      if (!index.at(x + dx * d, z + dz * d)) continue;
      const back = d - W.gap - W.step;
      for (let k = 0; k < (more(5) < 0.4 ? 2 : 1); k++) {
        const side = k * W.pair;
        const [px, pz] = [x + dx * back - dz * side, z + dz * back + dx * side];
        if (this.walled(px, pz, W.gap * 0.5)) return;
        put(more(6 + k) < 0.6 ? 'pot' : 'shrub', px, pz, more(8 + k) * 6.28, lerp(0.75, 1.15, more(10 + k)));
      }
      return;
    }
  }

  private gather(x: number, z: number): void {
    const { size, xmin, zmin } = this.world.chunks;
    const { radius } = config.draw;
    const counts = MODELS.map(() => 0);
    for (const { i, j, items, fallen } of this.chunks.values()) {
      if (Math.hypot(Math.max(xmin + i * size - x, 0, x - (xmin + (i + 1) * size)), Math.max(zmin + j * size - z, 0, z - (zmin + (j + 1) * size))) > radius) continue;
      for (let o = 0; o < items.length; o += STRIDE) {
        if (Math.hypot(items[o + 1] - x, items[o + 3] - z) > radius) continue;
        const kind = items[o];
        if (counts[kind] >= capacityOf(MODELS[kind])) continue;
        _turn.setFromAxisAngle(UP, items[o + 4]);
        const tipped = fallen.size ? fallen.get(o) : undefined;
        // Volcado sobre su costado: la base se levanta su radio.
        if (tipped) _turn.premultiply(_tip.setFromAxisAngle(tipped.axis, tipped.tilt));
        const lift = tipped ? Math.sin(tipped.tilt) * REACH[kind] * 0.6 : 0;
        _matrix.compose(_place.set(items[o + 1], items[o + 2] + lift, items[o + 3]), _turn, _size.setScalar(items[o + 5]));
        this.meshes[kind].setMatrixAt(counts[kind]++, _matrix);
      }
    }
    this.meshes.forEach((mesh, k) => {
      mesh.count = counts[k];
      mesh.visible = counts[k] > 0;
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, counts[k] * 16);
      mesh.instanceMatrix.needsUpdate = true;
    });
  }
}
