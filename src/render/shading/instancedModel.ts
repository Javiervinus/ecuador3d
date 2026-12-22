import * as THREE from 'three/webgpu';
import { type Node, tsl } from '../tsl';

const { attribute, dot } = tsl;

const MATRIX_SIZE = 16;
/** Columnas de la matriz de cada copia (la última, su lugar), con el nombre de su atributo. */
const COLUMNS = ['aColumnX', 'aColumnY', 'aColumnZ', 'aOrigin'];
const [x, y, z, origin] = COLUMNS.map((name) => attribute(name, 'vec3'));

/** Dónde está cada copia (marco de la malla). */
export const instanceOrigin: Node = origin;

/** Punto del modelo → marco de la malla. */
export const instancePoint = (p: Node): Node => x.mul(p.x).add(y.mul(p.y)).add(z.mul(p.z)).add(origin);

/** Normal del modelo → marco de la malla (sin normalizar; vale con escalas distintas por eje). */
export const instanceNormal = (n: Node): Node =>
  x.mul(n.x.div(dot(x, x))).add(y.mul(n.y.div(dot(y, y)))).add(z.mul(n.z.div(dot(z, z))));

const _matrix = new THREE.Matrix4();
const _sphere = new THREE.Sphere();

/**
 * Copias de un modelo en una sola malla, con su matriz y sus datos como atributos comunes de la
 * geometría. Con el `InstancedMesh` de three.js cada malla arma su propio shader; así, todas las de
 * un material usan el mismo, y el dibujo puede mover el modelo antes de ubicar cada copia. El
 * material pone los vértices en su lugar con `instancePoint` e `instanceNormal`.
 */
export class InstancedModel extends THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material> {
  private readonly matrices: THREE.InstancedInterleavedBuffer;

  /** Usa los búferes de `model`: lo que se suelte con `dispose` necesita su propia copia. */
  constructor(
    model: THREE.BufferGeometry,
    material: THREE.Material,
    capacity: number,
    private readonly data: Record<string, THREE.InstancedBufferAttribute> = {},
  ) {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setIndex(model.index);
    for (const [name, a] of Object.entries({ ...model.attributes, ...data })) geometry.setAttribute(name, a);
    // Un búfer vacío no se puede crear.
    const matrices = new THREE.InstancedInterleavedBuffer(new Float32Array(Math.max(capacity, 1) * MATRIX_SIZE), MATRIX_SIZE);
    COLUMNS.forEach((name, c) => geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(matrices, 3, c * 4)));
    geometry.instanceCount = capacity;
    super(geometry, material);
    this.matrices = matrices;
  }

  /** Cuántas copias se dibujan (las primeras). */
  get shown(): number {
    return this.geometry.instanceCount;
  }

  set shown(count: number) {
    this.geometry.instanceCount = count;
  }

  /** Las matrices de las copias, una tras otra. */
  get matrixArray(): Float32Array {
    return this.matrices.array as Float32Array;
  }

  setMatrixAt(k: number, matrix: THREE.Matrix4): void {
    matrix.toArray(this.matrixArray, k * MATRIX_SIZE);
  }

  /** Sube a la GPU las copias que se dibujan (sus matrices y sus datos). */
  upload(): void {
    for (const [buffer, size] of [
      [this.matrices, MATRIX_SIZE] as const,
      ...Object.values(this.data).map((a) => [a, a.itemSize] as const),
    ]) {
      buffer.clearUpdateRanges();
      buffer.addUpdateRange(0, this.shown * size);
      buffer.needsUpdate = true;
    }
  }

  /** Esfera que envuelve todas las copias (para descartar la malla fuera de cámara). */
  fitSphere(): void {
    const geometry = this.geometry;
    geometry.boundingSphere = null;
    geometry.computeBoundingSphere();
    const one = geometry.boundingSphere as unknown as THREE.Sphere;
    const all = new THREE.Sphere().makeEmpty();
    for (let k = 0; k < this.shown; k++) all.union(_sphere.copy(one).applyMatrix4(_matrix.fromArray(this.matrixArray, k * MATRIX_SIZE)));
    geometry.boundingSphere = all;
  }

  /** Libera sus búferes, también los del modelo. */
  dispose(): void {
    this.geometry.dispose();
    (this as THREE.EventDispatcher<{ dispose: object }>).dispatchEvent({ type: 'dispose' });
  }
}
