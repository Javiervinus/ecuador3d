import type * as THREE from 'three/webgpu';
import type { Node } from '../tsl';

/** En qué listas está anotado cada grupo. */
const listed = new WeakMap<object, Set<Groups>>();

/** Los grupos que usaron una textura. */
class Groups extends Set<object> {
  add(group: object): this {
    const lists = listed.get(group);
    if (lists) lists.add(this);
    else listed.set(group, new Set([this]));
    return super.add(group);
  }
}

/**
 * three.js 0.186.1 anota en cada textura los grupos (lo que un objeto le pasa a su shader) que la usaron, y al soltar
 * un objeto borra su grupo solo de la lista de la textura que tiene en ese momento. Un tramo empieza con las comunes
 * (la vista general, el cielo abierto, la tabla vacía) y después recibe las suyas: su grupo se quedaba para siempre en
 * las listas de las comunes, que nunca se sueltan. Y mientras el grupo exista, Safari no suelta la memoria de las
 * texturas que nombró, aunque ya se hayan destruido (bugs.webkit.org 326687): unos 35 MB por viaje.
 *
 * Aquí se borra de todas. three.js 0.188 ya lo hace así (github.com/mrdoob/three.js/pull/35678): al pasar, se quita.
 */
export function forgetGroups(renderer: THREE.WebGPURenderer): void {
  const { _textures: textures, backend } = renderer as unknown as Node;
  const { updateTexture } = textures;
  textures.updateTexture = function (texture: THREE.Texture, ...rest: unknown[]) {
    updateTexture.call(this, texture, ...rest);
    const data = this.get(texture);
    if (data.bindGroups && !(data.bindGroups instanceof Groups)) data.bindGroups = new Groups(data.bindGroups);
  };
  const { deleteBindGroupData } = backend;
  backend.deleteBindGroupData = function (group: object) {
    deleteBindGroupData.call(this, group);
    for (const list of listed.get(group) ?? []) list.delete(group);
    listed.delete(group);
  };
}
