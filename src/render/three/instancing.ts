import * as THREE from 'three/webgpu';
import { type Node, tsl } from '../tsl';

const { attribute, dot, mat3, mat4, normalLocal, positionLocal, varyingProperty, vec3, vec4 } = tsl;

const COLUMNS = [0, 1, 2, 3].map((c) => `instanceMatrix${c}`);

/** Matriz de cada instancia, desde los atributos de la geometría. */
const instanceMatrix: Node = mat4(...COLUMNS.map((name) => attribute(name, 'vec4')));

/** Dónde está cada instancia de un `InstancedMesh`, en el marco de la malla. */
export const instanceOrigin: Node = attribute(COLUMNS[3], 'vec4').xyz;

/** Vector del modelo → marco de la malla (giro y escala de la instancia, sin su lugar). */
export const instanceVector = (v: Node): Node => mat3(instanceMatrix).mul(v);

/** Una sola copia de las cuatro columnas por matriz: los postes y sus lámparas usan la misma. */
const columns = new WeakMap<THREE.InstancedBufferAttribute, THREE.InterleavedBufferAttribute[]>();

function columnsOf(matrices: THREE.InstancedBufferAttribute): THREE.InterleavedBufferAttribute[] {
  let list = columns.get(matrices);
  if (list) return list;
  const buffer = new THREE.InstancedInterleavedBuffer(matrices.array as Float32Array, 16, 1);
  // Un solo aviso de cambio: quien mueve instancias toca `instanceMatrix`, como en three.js.
  buffer.updateRanges = matrices.updateRanges;
  Object.defineProperty(matrices, 'needsUpdate', {
    set: (value: boolean) => {
      if (!value) return;
      matrices.version++;
      buffer.needsUpdate = true;
    },
  });
  // three.js no debe agregar su propia instanciación (ver setupPosition).
  Object.assign(matrices, { isInstancedBufferAttribute: false });
  list = COLUMNS.map((_, c) => new THREE.InterleavedBufferAttribute(buffer, 4, c * 4));
  columns.set(matrices, list);
  return list;
}

/**
 * `InstancedMesh` cuyas mallas comparten el shader. El de three.js escribe la matriz de cada malla
 * dentro del shader, así que cada una arma y compila el suyo (decenas de milisegundos por malla, al
 * cargar y al moverse). Aquí las matrices y los colores son atributos de la geometría: el shader
 * depende solo del material. Se usa igual (`setMatrixAt`, `instanceColor`, `count`…).
 */
export class InstancedMesh<
  G extends THREE.BufferGeometry = THREE.BufferGeometry,
  M extends THREE.Material | THREE.Material[] = THREE.Material | THREE.Material[],
> extends THREE.InstancedMesh<G, M> {
  readonly sharesShader = true;

  constructor(geometry: G, material: M, count: number) {
    super(withOwnInstances(geometry), material, count);
    // three.js separa los shaders por el uuid de la malla.
    this.uuid = 'instances';
    let matrices = this.instanceMatrix;
    let colors = this.instanceColor;
    const attach = (): void => columnsOf(matrices).forEach((column, c) => this.geometry.setAttribute(COLUMNS[c], column));
    Object.defineProperties(this, {
      instanceMatrix: {
        get: () => matrices,
        set: (value: THREE.InstancedBufferAttribute) => {
          matrices = value;
          attach();
        },
      },
      instanceColor: {
        get: () => colors,
        set: (value: THREE.InstancedBufferAttribute | null) => {
          colors = value;
          if (value) this.geometry.setAttribute('instanceColor', value);
          else this.geometry.deleteAttribute('instanceColor');
        },
      },
    });
    attach();
  }
}

/**
 * Corre `prepare` (compilar shaders, también los de sombra) con las mallas instanciadas de `group` que
 * todavía no muestran nada como si tuvieran una pieza, que por ser su matriz cero no se ve.
 */
export async function withOnePiece(group: THREE.Group, prepare: (group: THREE.Group) => Promise<void>): Promise<void> {
  const empty = group.children.filter((o): o is THREE.InstancedMesh => o instanceof InstancedMesh && !o.count);
  for (const mesh of empty) {
    mesh.count = 1;
    mesh.visible = true;
  }
  await prepare(group);
}

/** La misma geometría (mismos búferes) con lugar para los atributos de las instancias de una malla. */
function withOwnInstances<G extends THREE.BufferGeometry>(source: G): G {
  const geometry = new THREE.BufferGeometry();
  geometry.name = source.name;
  for (const [name, value] of Object.entries(source.attributes)) geometry.setAttribute(name, value);
  geometry.setIndex(source.index);
  for (const { start, count, materialIndex } of source.groups) geometry.addGroup(start, count, materialIndex);
  geometry.setDrawRange(source.drawRange.start, source.drawRange.count);
  geometry.boundingBox = source.boundingBox;
  geometry.boundingSphere = source.boundingSphere;
  geometry.userData = source.userData;
  return geometry as G;
}

/**
 * `BatchedMesh` de piezas que ya vienen en su sitio (no se mueven): cada una se muestra, se esconde
 * y se descarta por separado, pero sin matriz por pieza. Sin ella el shader tampoco depende de la malla.
 */
export class StaticBatch extends THREE.BatchedMesh {
  constructor(...args: ConstructorParameters<typeof THREE.BatchedMesh>) {
    super(...args);
    // three.js separa los shaders por esta textura, que aquí no se usa.
    (this as unknown as { _matricesTexture: THREE.Texture })._matricesTexture.uuid = 'static';
  }
}

/** Lleva el vértice y su normal al lugar de su instancia. */
function placeInstance(object: THREE.InstancedMesh, geometry: THREE.BufferGeometry): void {
  const matrix = instanceMatrix.toVar();
  if (geometry.hasAttribute('normal')) {
    // La inversa traspuesta de un giro con escala, sin invertir la matriz.
    const axes = mat3(matrix).toVar();
    const n = normalLocal.div(vec3(dot(axes[0], axes[0]), dot(axes[1], axes[1]), dot(axes[2], axes[2])));
    normalLocal.assign(axes.mul(n));
  }
  positionLocal.assign(matrix.mul(vec4(positionLocal, 1)).xyz);
  if (object.instanceColor) varyingProperty('vec3', 'vInstanceColor').assign(attribute('instanceColor', 'vec3'));
}

/**
 * Hace que los materiales entiendan estas mallas. three.js no deja otra entrada común a los que se
 * dibujan y a los de las sombras: va en `setupPosition`, antes de la posición propia de cada
 * material (el viento, el paso).
 */
export function installInstancing(): void {
  const prototype = THREE.NodeMaterial.prototype as unknown as { setupPosition(builder: THREE.NodeBuilder): Node };
  const setupPosition = prototype.setupPosition;
  prototype.setupPosition = function (builder) {
    const object = builder.object as THREE.Object3D;
    if (object instanceof InstancedMesh) placeInstance(object, builder.geometry as THREE.BufferGeometry);
    if (!(object instanceof StaticBatch)) return setupPosition.call(this, builder);
    // Sin la matriz por pieza de three.js: para él, mientras arma la posición, es una malla común.
    const flag = object as { isBatchedMesh: boolean };
    flag.isBatchedMesh = false;
    const position = setupPosition.call(this, builder);
    flag.isBatchedMesh = true;
    return position;
  };
}
