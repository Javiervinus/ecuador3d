import { createHash } from 'node:crypto';
import type * as THREE from 'three/webgpu';
import { glowOf } from '../src/render/lightTable';

/** Cuánto del resumen se guarda: 12 letras bastan para no confundir dos cosas y se leen en una línea. */
const LENGTH = 12;

const bytes = (a: ArrayBufferView): Uint8Array => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

export function digest(...parts: (string | ArrayBufferView)[]): string {
  const hash = createHash('md5');
  for (const part of parts) hash.update(typeof part === 'string' ? part : bytes(part));
  return hash.digest('hex').slice(0, LENGTH);
}

/** El de cualquier dato: todos los decimales, y también el infinito, que en JSON sería nulo. */
export const exact = (value: unknown): string => digest(JSON.stringify(value, (_, v: unknown) => (v === Infinity || v === -Infinity ? String(v) : v)));

/** Una línea por dato de un resultado (lo que contesta un worker): su nombre, cuántos valores trae y su resumen. */
export function partsOf(result: object, name = ''): string[] {
  return Object.entries(result).flatMap(([key, value]: [string, unknown]) => {
    const path = name ? `${name}.${key}` : key;
    const list = Array.isArray(value) || ArrayBuffer.isView(value);
    if (value && typeof value === 'object' && !list) return partsOf(value, path);
    const count = list ? `${(value as { length: number }).length} valores ` : '';
    return [`${path}: ${count}${ArrayBuffer.isView(value) ? digest(value) : exact(value)}`];
  });
}

/** La tabla de las luces de los lugares (render/lightTable.ts): ocho números por luz. */
const lights = (glowOf as unknown as THREE.TextureNode).value.image as { data: Float32Array };

/**
 * La luz de cada vértice y no su número: los números se reparten según quién llega primero, así que sumar un lugar
 * cambiaría los de todos los demás sin que cambie nada de lo que se ve.
 */
function lightsOf(numbers: ArrayLike<number>): Float32Array {
  const out = new Float32Array(numbers.length * 8);
  for (let k = 0; k < numbers.length; k++) out.set(lights.data.subarray(numbers[k] * 8, numbers[k] * 8 + 8), k * 8);
  return out;
}

/** Cada lista de números de una malla, tal como va a la tarjeta: sin redondear, para que un milímetro se note. */
function listsOf(mesh: THREE.InstancedMesh): string[] {
  const { attributes, index } = mesh.geometry;
  const lists = Object.keys(attributes)
    .sort()
    .map((name) => {
      const list = attributes[name];
      if (name === 'aLight') return `${name}:${digest(lightsOf(list.array))}`;
      if ('data' in list) return `${name}:${digest(list.data.array as ArrayBufferView)}@${list.offset}`;
      return `${name}:${digest(list.array as ArrayBufferView)}`;
    });
  if (index) lists.push(`index:${digest(index.array as ArrayBufferView)}`);
  if (mesh.instanceMatrix) lists.push(`copies:${mesh.count}:${digest(mesh.instanceMatrix.array as ArrayBufferView)}`);
  if (mesh.instanceColor) lists.push(`tints:${digest(mesh.instanceColor.array as ArrayBufferView)}`);
  return lists;
}

/** Con qué se pinta y cómo entra al cuadro. No mira los nodos del material: eso lo ven las fotos. */
function finishOf(mesh: THREE.Mesh): string {
  const { castShadow, receiveShadow, frustumCulled, renderOrder, visible, layers } = mesh;
  const materials = [mesh.material].flat().map((m) => {
    const { type, side, transparent, opacity, depthWrite, depthTest, alphaTest, polygonOffset, color, roughness, metalness } = m as THREE.MeshStandardMaterial;
    return [type, side, transparent, opacity, depthWrite, depthTest, alphaTest, polygonOffset, color, roughness, metalness];
  });
  return digest(JSON.stringify([castShadow, receiveShadow, frustumCulled, renderOrder, visible, layers.mask, materials]));
}

/** Una línea por malla: qué es, cuánto tiene, el resumen de sus números y de dónde está puesta, y el de su acabado. */
export function fingerprint(root: THREE.Object3D): string {
  root.updateMatrixWorld(true);
  const lines: string[] = [];
  root.traverse((object) => {
    const mesh = object as THREE.InstancedMesh;
    if (!mesh.geometry) return;
    const { attributes, index } = mesh.geometry;
    const vertices = attributes.position?.count ?? 0;
    const triangles = (index?.count ?? 0) / 3;
    const shape = digest(listsOf(mesh).join(), new Float64Array(object.matrixWorld.elements));
    lines.push(`${object.name || object.type}: ${vertices} vértices, ${triangles} triángulos, ${mesh.count ?? 1} copias, forma ${shape}, acabado ${finishOf(mesh)}`);
  });
  return `${lines.join('\n')}\n`;
}
