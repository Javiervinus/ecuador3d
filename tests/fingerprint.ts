import { createHash } from 'node:crypto';
import type * as THREE from 'three/webgpu';

/** Cuánto del resumen se guarda: 12 letras bastan para no confundir dos cosas y se leen en una línea. */
const LENGTH = 12;

const bytes = (a: ArrayBufferView): Uint8Array => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

export function digest(...parts: (string | ArrayBufferView)[]): string {
  const hash = createHash('md5');
  for (const part of parts) hash.update(typeof part === 'string' ? part : bytes(part));
  return hash.digest('hex').slice(0, LENGTH);
}

/** Cada lista de números de una malla, tal como va a la tarjeta: sin redondear, para que un milímetro se note. */
function listsOf(mesh: THREE.InstancedMesh): string[] {
  const { attributes, index } = mesh.geometry;
  const lists = Object.keys(attributes)
    .sort()
    .map((name) => {
      const list = attributes[name];
      if ('data' in list) return `${name}:${digest(list.data.array as ArrayBufferView)}@${list.offset}`;
      return `${name}:${digest(list.array as ArrayBufferView)}`;
    });
  if (index) lists.push(`index:${digest(index.array as ArrayBufferView)}`);
  if (mesh.instanceMatrix) lists.push(`copies:${mesh.count}:${digest(mesh.instanceMatrix.array as ArrayBufferView)}`);
  return lists;
}

/** Una línea por malla: qué es, cuánto tiene y el resumen de sus números y de dónde está puesta. */
export function fingerprint(root: THREE.Object3D): string {
  root.updateMatrixWorld(true);
  const lines: string[] = [];
  root.traverse((object) => {
    const mesh = object as THREE.InstancedMesh;
    if (!mesh.geometry) return;
    const { attributes, index } = mesh.geometry;
    const vertices = attributes.position?.count ?? 0;
    const triangles = (index?.count ?? 0) / 3;
    const sum = digest(listsOf(mesh).join(), new Float64Array(object.matrixWorld.elements));
    lines.push(`${object.name || object.type}: ${vertices} vértices, ${triangles} triángulos, ${mesh.count ?? 1} copias, ${sum}`);
  });
  return `${lines.join('\n')}\n`;
}
