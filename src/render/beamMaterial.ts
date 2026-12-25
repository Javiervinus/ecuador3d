import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { fogTransmittance } from './fog';
import { nightLight } from './nightLight';
import { tsl } from './tsl';

const { cameraPosition, clamp, cross, length, max, modelWorldMatrixInverse, normalGeometry, positionGeometry, positionWorld, pow, smoothstep, uv, varying, vec3, vec4 } = tsl;

export interface BeamConfig {
  count: number;
  /** Largo (m) y cuánto se abre a cada lado de su eje. */
  length: number;
  angleDeg: number;
  /** Radio con que sale de la linterna (m). */
  start: number;
  rpm: number;
  intensity: number;
  color: string;
  /** Qué tan suave se apaga del eje al borde, y de la linterna a la punta (más alto = más rápido). */
  edge: number;
  falloff: number;
  /** Tramos a lo largo: la bruma se calcula en cada uno. */
  segments: number;
}

/** Los haces de un faro en una sola pieza: por cada uno, una cinta sobre su eje. `normal` es hacia dónde va, y `uv`, los metros a lo largo y a lo ancho. */
export function beamGeometry(cfg: BeamConfig): THREE.BufferGeometry {
  const slope = Math.tan(THREE.MathUtils.degToRad(cfg.angleDeg));
  const at: number[] = [];
  const way: number[] = [];
  const across: number[] = [];
  const index: number[] = [];
  for (let k = 0; k < cfg.count; k++) {
    const a = (k / cfg.count) * Math.PI * 2;
    const [x, z] = [Math.cos(a), -Math.sin(a)];
    for (let j = 0; j <= cfg.segments; j++) {
      const u = (j / cfg.segments) * cfg.length;
      for (const side of [-1, 1]) {
        at.push(x * u, 0, z * u);
        way.push(x, 0, z);
        across.push(u, side * (cfg.start + u * slope));
      }
      const i = at.length / 3 - 2;
      if (j > 0) index.push(i - 2, i - 1, i, i, i - 1, i + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(way, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(across, 2));
  geometry.setIndex(index);
  return geometry;
}

/**
 * Haz de un faro: una cinta que gira sobre su eje para dar siempre la cara a la cámara, así que cada
 * píxel se pinta una sola vez. La luz se apaga del eje hacia los bordes, con la distancia y al
 * pasar la cámara por dentro. Solo de noche, con la bruma.
 */
export function beamMaterial(cfg: BeamConfig, fog: GameConfig['render']['fog']): THREE.NodeMaterial {
  const material = new THREE.NodeMaterial();
  material.name = 'light-beam';
  material.fog = false;
  material.transparent = true;
  material.depthWrite = false;
  material.blending = THREE.AdditiveBlending;
  material.side = THREE.DoubleSide;
  material.forceSinglePass = true;
  const slope = Math.tan(THREE.MathUtils.degToRad(cfg.angleDeg));
  // El eje sale del origen de la pieza: este producto apunta a su costado visto desde la cámara, y mide a cuántos metros pasa de ella.
  const aside = cross(normalGeometry, modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz).toVar();
  const gap = length(aside).toVar();
  material.positionNode = positionGeometry.add(aside.div(max(gap, 1e-3)).mul(uv().y));
  const reach = varying(fogTransmittance(fog)(positionWorld).mul(smoothstep(0, cfg.start + slope * cfg.length, gap)));
  const wide = uv().x.mul(slope).add(cfg.start);
  const off = uv().y.div(wide);
  const edge = pow(clamp(off.mul(off).oneMinus(), 0, 1), cfg.edge);
  const fade = pow(clamp(uv().x.div(cfg.length), 0, 1).oneMinus(), cfg.falloff);
  const color = new THREE.Color(cfg.color).multiplyScalar(cfg.intensity);
  material.colorNode = vec4(vec3(color.r, color.g, color.b).mul(edge.mul(fade).mul(reach).mul(nightLight.uLightsOn)), 1);
  return material;
}
