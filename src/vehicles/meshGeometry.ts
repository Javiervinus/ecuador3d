import * as THREE from 'three/webgpu';
import { FINISH, PLACE, type VehicleMesh } from './meshBuilder';

/** Cómo lee el material (FleetMaterial) los búferes de una malla. Sin caja ni esfera. */
export function meshGeometry({ place, normals, finish, look, index }: VehicleMesh): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  const placeBuffer = new THREE.InterleavedBuffer(place, PLACE);
  geometry.setAttribute('position', new THREE.InterleavedBufferAttribute(placeBuffer, 3, 0));
  geometry.setAttribute('aTexel', new THREE.InterleavedBufferAttribute(placeBuffer, 2, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3, true));
  const finishBuffer = new THREE.InterleavedBuffer(finish, FINISH);
  geometry.setAttribute('aTint', new THREE.InterleavedBufferAttribute(finishBuffer, 4, 0));
  geometry.setAttribute('aWheel', new THREE.InterleavedBufferAttribute(finishBuffer, 4, 4));
  geometry.setAttribute('aLook', new THREE.BufferAttribute(look, 4, true));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  return geometry;
}
