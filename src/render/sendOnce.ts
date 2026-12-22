import * as THREE from 'three/webgpu';
import { measure } from './bounds';
import type { Node } from './tsl';

/** Lo que se sube una vez y nadie vuelve a leer ni a escribir desde el procesador. */
const once = new WeakSet<object>();

const ownerOf = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): { array: THREE.TypedArray } =>
  a instanceof THREE.InterleavedBufferAttribute ? a.data : a;

/** Los datos por vértice de esta malla se sueltan al subirlos; con `index`, también su índice. */
export function sendOnce(geometry: THREE.BufferGeometry, index = true): void {
  if (!geometry.boundingSphere) measure(geometry);
  for (const attribute of Object.values(geometry.attributes)) once.add(ownerOf(attribute as THREE.BufferAttribute));
  if (index && geometry.index) once.add(geometry.index);
}

/** Lo mismo con una textura de datos. */
export function sendTextureOnce(texture: THREE.DataTexture | THREE.DataArrayTexture | THREE.CompressedArrayTexture): void {
  once.add(texture);
}

const NOTHING = new Uint8Array(0);

/** three.js 0.186.1 se queda con una copia de todo lo que sube. De una lista solo mira después su tipo. */
export function installSendOnce(renderer: THREE.WebGPURenderer): void {
  const { backend } = renderer as unknown as Node;
  for (const name of ['createAttribute', 'createIndexAttribute']) {
    const create = backend[name];
    backend[name] = function (attribute: THREE.BufferAttribute, ...rest: unknown[]) {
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
