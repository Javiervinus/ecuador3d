import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { fogTransmittance } from './fog';
import { nightLight } from './nightLight';
import { tsl } from './tsl';

const { abs, clamp, dot, normalViewGeometry, positionGeometry, positionViewDirection, positionWorld, pow, varying, vec3, vec4 } = tsl;

/**
 * Haz de un faro: un cono de luz con la punta en la linterna y abierto hacia +x, de `length` m, más
 * intenso junto a la linterna y en su eje (bordes suaves). Solo de noche, con la bruma.
 */
export function beamMaterial(color: THREE.Color, length: number, fog: GameConfig['render']['fog']): THREE.NodeMaterial {
  const material = new THREE.NodeMaterial();
  material.name = 'light-beam';
  material.fog = false;
  material.transparent = true;
  material.depthWrite = false;
  material.blending = THREE.AdditiveBlending;
  material.side = THREE.DoubleSide;
  const fade = clamp(positionGeometry.x.div(length), 0, 1).oneMinus();
  const axis = pow(abs(dot(normalViewGeometry, positionViewDirection)), 1.5);
  const light = fade.mul(fade).mul(axis).mul(nightLight.uLightsOn).mul(varying(fogTransmittance(fog)(positionWorld)));
  material.colorNode = vec4(vec3(color.r, color.g, color.b).mul(light), 1);
  return material;
}
