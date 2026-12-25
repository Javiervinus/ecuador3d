import * as THREE from 'three/webgpu';
import { measure } from '../bounds';
import type { Node } from '../tsl';

/** Lo que se sube una vez y nadie vuelve a leer ni a escribir desde el procesador. */
const once = new WeakSet<object>();

const ownerOf = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): { array: THREE.TypedArray } =>
  a instanceof THREE.InterleavedBufferAttribute ? a.data : a;

/** El índice en 16 bits, la mitad de memoria, si alcanza. No para uno que se vuelve a escribir: WebGPU copia de a cuatro bytes. */
export function shortIndex(geometry: THREE.BufferGeometry): void {
  const { index } = geometry;
  if (index?.array instanceof Uint32Array && geometry.attributes.position.count < 0xffff) geometry.setIndex(new THREE.BufferAttribute(new Uint16Array(index.array), 1));
}

/** Los datos por vértice de esta malla se sueltan al subirlos, menos los de `keep`; con `index`, también su índice. */
export function sendOnce(geometry: THREE.BufferGeometry, index = true, keep: readonly string[] = []): void {
  if (!geometry.boundingSphere) measure(geometry);
  if (index) shortIndex(geometry);
  for (const [name, attribute] of Object.entries(geometry.attributes)) if (!keep.includes(name)) once.add(ownerOf(attribute as THREE.BufferAttribute));
  if (index && geometry.index) once.add(geometry.index);
}

/** Lo mismo con una textura de datos. */
export function sendTextureOnce(texture: THREE.DataTexture | THREE.DataArrayTexture | THREE.CompressedTexture): void {
  once.add(texture);
}

const NOTHING = new Uint8Array(0);

/**
 * three.js 0.186.1 se queda con una copia de todo lo que sube. De una lista solo mira después su tipo. Y pasa a
 * 32 bits los índices de 16, salvo que digan `normalized`, que en un índice no significa nada.
 */
export function installSendOnce(renderer: THREE.WebGPURenderer): void {
  const { backend } = renderer as unknown as Node;
  for (const name of ['createAttribute', 'createIndexAttribute']) {
    const create = backend[name];
    backend[name] = function (attribute: THREE.BufferAttribute, ...rest: unknown[]) {
      if (name === 'createIndexAttribute' && attribute.array instanceof Uint16Array) attribute.normalized = true;
      create.call(this, attribute, ...rest);
      const owner = ownerOf(attribute);
      if (once.has(owner)) owner.array = new (owner.array.constructor as Uint8ArrayConstructor)(0);
    };
  }
  const { updateTexture } = backend;
  backend.updateTexture = function (texture: THREE.Texture, ...rest: unknown[]) {
    updateTexture.call(this, texture, ...rest);
    if (!once.has(texture)) return;
    (texture.image as { data: unknown }).data = null;
    // De las comprimidas three.js todavía mira cuántos niveles tienen y de qué tamaño.
    for (const level of texture.mipmaps ?? []) (level as { data: unknown }).data = NOTHING;
  };
}
