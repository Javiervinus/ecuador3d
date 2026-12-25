import * as THREE from 'three/webgpu';
import { measure } from './bounds';
import { StaticBatch } from './three/instancing';
import { sendOnce } from './three/sendOnce';
import { outsideOf, type SightedCamera } from './viewVolume';

type Attribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
type Values = Float32Array;

/** Una malla que ya no se dibuja sola: su tramo del índice común y quién decide si se ve. */
interface Piece {
  /** En índices. */
  start: number;
  count: number;
  /** En el marco del lote. */
  sphere: THREE.Sphere;
  /** La malla y los grupos que tenía encima (alguien puede apagarlos: el detalle de cerca). */
  owners: THREE.Object3D[];
  depth: number;
}

/** Lo que usa three.js para dibujar un lote. */
interface MultiDraw {
  _multiDrawStarts: Int32Array;
  _multiDrawCounts: Int32Array;
  _multiDrawCount: number;
  _multiDrawBytesPerElement: number;
}

const _frustum = new THREE.Frustum();
const _matrix = new THREE.Matrix4();
const _center = new THREE.Vector3();
/** Desde cuántas veces su radio un lote se dibuja entero. */
const FAR_SIZES = 6;
const IDENTITY = new THREE.Matrix4();
const NOTHING = new THREE.BufferGeometry();

/**
 * Mallas quietas del mismo material en un solo dibujo. Cada una sigue apareciendo, escondiéndose y
 * descartándose por su cuenta, pero sin su propia vuelta por el renderer (lo que más procesador gasta).
 */
class StillBatch extends StaticBatch {
  /** Las mismas piezas en el orden del índice: las vecinas salen en un solo dibujo. */
  private readonly inOrder: Piece[];

  constructor(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    private readonly pieces: Piece[],
  ) {
    super(pieces.length, 0, 0, material);
    this.geometry.dispose();
    this.geometry = geometry;
    this.boundingSphere = geometry.boundingSphere;
    this.boundingBox = geometry.boundingBox;
    this.inOrder = [...pieces];
  }

  /** Los tramos que ve esta cámara (la del jugador o la de una cascada de sombras). */
  onBeforeRender(_renderer: unknown, _scene: unknown, camera: THREE.Camera): void {
    const draw = this as unknown as MultiDraw;
    const { _multiDrawStarts: starts, _multiDrawCounts: counts } = draw;
    const bytes = this.geometry.index!.array.BYTES_PER_ELEMENT;
    _matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(this.matrixWorld);
    _frustum.setFromProjectionMatrix(_matrix, camera.coordinateSystem, camera.reversedDepth);
    // De cerca a lejos, para que lo tapado no se pinte. En el mapa de sombras no hace falta.
    const seen = camera instanceof THREE.PerspectiveCamera;
    // Desde lejos el lote ocupa poca pantalla: sale entero, con las piezas vecinas en un solo dibujo.
    const far = seen && this.away(_matrix.elements) > FAR_SIZES;
    if (seen && !far) this.sort(_matrix.elements);
    const { sight } = camera as SightedCamera;
    const scale = sight ? this.matrixWorld.getMaxScaleOnAxis() : 1;
    let n = 0;
    let end = -1;
    for (const { start, count, sphere, owners } of seen && !far ? this.pieces : this.inOrder) {
      if (!owners.every((o) => o.visible) || (!far && !_frustum.intersectsSphere(sphere))) continue;
      if (sight) {
        const { x, y, z } = _center.copy(sphere.center).applyMatrix4(this.matrixWorld);
        if (outsideOf(sight, x, y, z, sphere.radius * scale)) continue;
      }
      if (start === end) counts[n - 1] += count;
      else {
        starts[n] = start * bytes;
        counts[n++] = count;
      }
      end = start + count;
    }
    draw._multiDrawCount = n;
    draw._multiDrawBytesPerElement = bytes;
  }

  /** three.js llama también a `onBeforeRender` en las sombras, con la cámara de cada cascada. */
  onBeforeShadow(): void {}

  /** A cuántas veces su propio radio queda la cámara. */
  private away(e: ArrayLike<number>): number {
    const { center, radius } = this.boundingSphere!;
    return (e[3] * center.x + e[7] * center.y + e[11] * center.z + e[15]) / radius;
  }

  /** Por inserción: de un cuadro al otro casi no cambia el orden. */
  private sort(e: ArrayLike<number>): void {
    const { pieces } = this;
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i];
      const { x, y, z } = piece.sphere.center;
      piece.depth = e[3] * x + e[7] * y + e[11] * z + e[15] - piece.sphere.radius;
      let k = i;
      for (; k > 0 && pieces[k - 1].depth > piece.depth; k--) pieces[k] = pieces[k - 1];
      pieces[k] = piece;
    }
  }
}

/** Una lista de datos por vértice como sale en el shader: solo se juntan mallas que la tienen igual. */
function layoutOf(geometry: THREE.BufferGeometry): string {
  return Object.entries(geometry.attributes)
    .map(([name, a]) => {
      const at = a instanceof THREE.InterleavedBufferAttribute ? `${a.offset}/${a.data.stride}` : '';
      return [name, a.array.constructor.name, a.itemSize, a.normalized, (a as THREE.BufferAttribute).gpuType, at].join();
    })
    .sort()
    .join(';');
}

/** Cuántos números se juntan en cada paso. */
const STEP = 300_000;

function* joinArrays(arrays: Values[]): Generator<void, Values> {
  const joined = new (arrays[0].constructor as Float32ArrayConstructor)(arrays.reduce((n, a) => n + a.length, 0));
  let at = 0;
  let pause = STEP;
  for (const a of arrays) {
    joined.set(a, at);
    at += a.length;
    if (at < pause) continue;
    pause = at + STEP;
    yield;
  }
  return joined;
}

/** Las geometrías una tras otra, con los atributos intercalados tal como estaban. `bound` le pone su caja y su esfera. */
export function* join(geometries: THREE.BufferGeometry[], bound = (joined: THREE.BufferGeometry): void => measure(joined, true)): Generator<void, THREE.BufferGeometry> {
  const joined = new THREE.BufferGeometry();
  const buffers = new Map<THREE.InterleavedBuffer, THREE.InterleavedBuffer>();
  for (const [name, first] of Object.entries(geometries[0].attributes)) {
    const all = geometries.map((g) => g.getAttribute(name) as Attribute);
    let attribute: Attribute;
    if (first instanceof THREE.InterleavedBufferAttribute) {
      let buffer = buffers.get(first.data);
      if (!buffer) {
        buffer = new THREE.InterleavedBuffer(yield* joinArrays(all.map((a) => a.array as Values)), first.data.stride);
        buffers.set(first.data, buffer);
      }
      attribute = new THREE.InterleavedBufferAttribute(buffer, first.itemSize, first.offset, first.normalized);
    } else {
      attribute = new THREE.BufferAttribute(yield* joinArrays(all.map((a) => a.array as Values)), first.itemSize, first.normalized);
      attribute.gpuType = (first as THREE.BufferAttribute).gpuType;
    }
    joined.setAttribute(name, attribute);
  }
  const vertices = joined.getAttribute('position').count;
  const indices = geometries.reduce((n, g) => n + g.index!.count, 0);
  const index = vertices > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
  let at = 0;
  let base = 0;
  let pause = STEP;
  for (const g of geometries) {
    if (at > pause) {
      pause = at + STEP;
      yield;
    }
    const source = g.index!.array;
    for (let k = 0; k < source.length; k++) index[at + k] = source[k] + base;
    at += source.length;
    base += g.getAttribute('position').count;
  }
  joined.setIndex(new THREE.BufferAttribute(index, 1));
  yield;
  bound(joined);
  sendOnce(joined);
  return joined;
}

const HOOKS = ['onBeforeRender', 'onAfterRender', 'onBeforeShadow', 'onAfterShadow'] as const;

/** ¿Se puede juntar? Quieta, opaca, entera y sin nada propio al dibujarse. */
function joinable(o: THREE.Object3D): o is THREE.Mesh<THREE.BufferGeometry, THREE.Material> {
  if (!(o instanceof THREE.Mesh) || o.constructor !== THREE.Mesh || !o.static || o.children.length) return false;
  const { geometry, material } = o as THREE.Mesh;
  if (Array.isArray(material) || material.transparent || !material.visible || !geometry.index) return false;
  if (geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity) return false;
  if (Object.keys(geometry.morphAttributes).length || o.customDepthMaterial) return false;
  return o.frustumCulled && !HOOKS.some((hook) => Object.hasOwn(o, hook));
}

/**
 * Junta en lotes las mallas quietas (`markStill`) de `root` que comparten material y lugar. Llamar
 * con la escena ya armada: desde aquí solo cuenta el `visible` de las mallas originales.
 */
export function batchStill(root: THREE.Object3D): void {
  for (const _ of batchSteps(root));
}

/** Lo mismo, de a pasos cortos. */
export function* batchSteps(root: THREE.Object3D): Generator<void> {
  const groups = new Map<string, THREE.Mesh<THREE.BufferGeometry, THREE.Material>[]>();
  root.traverse((o) => {
    if (o === root || !joinable(o)) return;
    const { material, castShadow, receiveShadow, renderOrder, layers, geometry, matrixWorld } = o;
    const key = [material.uuid, castShadow, receiveShadow, renderOrder, layers.mask, layoutOf(geometry), ...matrixWorld.elements].join('|');
    const group = groups.get(key);
    if (group) group.push(o);
    else groups.set(key, [o]);
  });
  for (const meshes of groups.values()) {
    if (meshes.length < 2) {
      sendOnce(meshes[0].geometry);
      continue;
    }
    const [first] = meshes;
    const local = new THREE.Matrix4();
    let start = 0;
    const pieces = meshes.map((mesh): Piece => {
      const owners: THREE.Object3D[] = [];
      for (let o: THREE.Object3D = mesh; o !== root; o = o.parent!) owners.push(o);
      if (mesh === first) for (const o of owners) if (!o.matrix.equals(IDENTITY)) local.premultiply(o.matrix);
      const { geometry } = mesh;
      if (!geometry.boundingSphere) geometry.computeBoundingSphere();
      const count = geometry.index!.count;
      const piece = { start, count, sphere: geometry.boundingSphere!.clone(), owners, depth: 0 };
      start += count;
      return piece;
    });
    const batch = new StillBatch(yield* join(meshes.map((m) => m.geometry)), first.material, pieces);
    batch.name = `${root.name || 'still'}-batch`;
    batch.castShadow = first.castShadow;
    batch.receiveShadow = first.receiveShadow;
    batch.renderOrder = first.renderOrder;
    batch.layers.mask = first.layers.mask;
    batch.matrix.copy(local);
    batch.matrixAutoUpdate = false;
    batch.matrixWorld.copy(first.matrixWorld);
    batch.static = true;
    for (const mesh of meshes) {
      mesh.removeFromParent();
      mesh.geometry = NOTHING;
    }
    root.add(batch);
    yield;
  }
}
