import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { fogTransmittance } from './fog';
import { nightLight } from './nightLight';
import { pixelsPerMeter } from './screen';
import { type Node, tsl } from './tsl';

const { Discard, Fn, If, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, clamp, dot, exp, length, max, min, modelWorldMatrix, positionGeometry, pow, screenSize, select, smoothstep, varyingProperty, vec4 } = tsl;

/** Forma de un halo (streetLights.halo en config/render.json; los faros de los carros usan la misma). */
export type HaloConfig = Pick<
  GameConfig['render']['lighting']['streetLights']['halo'],
  'size' | 'minPixels' | 'maxPixels' | 'farFalloff' | 'core' | 'glow' | 'brightness' | 'depthPull' | 'maxDistance'
> & {
  /** Aire húmedo alrededor de la luz: cuántas veces más ancho es el resplandor de cerca (1 = nada). */
  mist?: number;
};

/** Halos direccionales: la luz se ve de frente y se apaga hacia atrás (faros de un carro). */
export interface HaloFacing {
  /** Coseno del ángulo con el eje de la luz desde el que empieza a verse y en el que se ve entera. */
  from: number;
  to: number;
}

/** Lo que cambia por luz: posición y color (con su intensidad) y, si apuntan, hacia dónde. */
export interface HaloLights {
  center: THREE.InstancedBufferAttribute;
  /** Un atributo por luz, o un nodo con su color (los LED de una rueda). */
  tint: THREE.InstancedBufferAttribute | ((geometry: THREE.InstancedBufferGeometry) => Node);
  facing?: THREE.InstancedBufferAttribute;
}

/**
 * Halos de luces: cuadritos de cara a la pantalla (WebGPU no tiene puntos con tamaño) que se ven
 * del tamaño de la lámpara de cerca y como estrellas de lejos (de lejos no bajan de `minPixels` y
 * en cambio se atenúan), con la bruma y solo de noche.
 */
export class Halos extends THREE.Mesh<THREE.InstancedBufferGeometry, THREE.NodeMaterial> {
  constructor(lights: HaloLights, h: HaloConfig, fog: GameConfig['render']['fog'], facing?: HaloFacing) {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
    geometry.setIndex([0, 1, 2, 2, 1, 3]);
    geometry.setAttribute('aCenter', lights.center);
    if (lights.tint instanceof THREE.InstancedBufferAttribute) geometry.setAttribute('aTint', lights.tint);
    if (lights.facing) geometry.setAttribute('aFacing', lights.facing);
    geometry.instanceCount = lights.center.count;

    const tint = lights.tint instanceof THREE.InstancedBufferAttribute ? attribute('aTint', 'vec3') : lights.tint(geometry);
    const light = varyingProperty('vec3', 'vHalo');
    const corner = varyingProperty('vec2', 'vHaloCorner');
    const wide = varyingProperty('float', 'vHaloWide');

    const material = new THREE.NodeMaterial();
    material.name = 'halo';
    material.fog = false;
    material.transparent = true;
    material.depthWrite = false;
    material.blending = THREE.AdditiveBlending;
    material.vertexNode = Fn(() => {
      const world = modelWorldMatrix.mul(vec4(attribute('aCenter', 'vec3'), 1)).xyz.toVar();
      const view = cameraViewMatrix.mul(vec4(world, 1)).xyz.toVar();
      const dist = max(length(view), 1e-3).toVar();
      // Tamaño en pantalla (px) de la lámpara; de lejos no baja de un mínimo y en cambio se atenúa.
      const px = pixelsPerMeter.mul(h.size).div(dist).toVar();
      const energy = pow(min(px.div(h.minPixels), 1), h.farFalloff);
      const glow = tint.mul(nightLight.uLightsOn).mul(h.brightness).mul(energy).mul(fogTransmittance(fog)(world)).toVar();
      // Solo de frente: se apaga cuando la cámara queda al costado o detrás de la luz.
      if (facing) glow.mulAssign(smoothstep(facing.from, facing.to, dot(attribute('aFacing', 'vec3'), cameraPosition.sub(world).div(dist))));
      light.assign(glow);
      corner.assign(positionGeometry.xy);
      // Un poco hacia la cámara: la profundidad no alcanza a separar la lámpara del suelo lejano.
      const clip = cameraProjectionMatrix.mul(vec4(view.mul(1 - h.depthPull), 1)).toVar();
      const lamp = clamp(px, h.minPixels, h.maxPixels).toVar();
      // De lejos es solo un punto; el resplandor del aire se abre al acercarse.
      wide.assign(smoothstep(h.minPixels, h.maxPixels / 2, lamp).mul((h.mist ?? 1) - 1).add(1));
      const spread = positionGeometry.xy.mul(lamp).mul(wide).div(screenSize).mul(clip.w);
      // Apagadas o demasiado lejos: fuera de la pantalla.
      let hidden = dot(glow, glow).lessThanEqual(0);
      if (Number.isFinite(h.maxDistance)) hidden = hidden.or(dist.greaterThan(h.maxDistance));
      return select(hidden, vec4(2, 2, 2, 1), vec4(clip.xy.add(spread), clip.zw));
    })();
    material.colorNode = Fn(() => {
      const r2 = dot(corner, corner).toVar();
      If(r2.greaterThan(1), () => {
        Discard();
      });
      const edge = r2.oneMinus();
      return vec4(light.mul(exp(r2.mul(wide).mul(wide).mul(-h.core)).add(pow(edge, wide.mul(wide).add(1)).mul(h.glow).div(wide))), 1);
    })();
    super(geometry, material);
    this.frustumCulled = false;
  }

  /** Dibuja solo las primeras `count` luces. */
  show(count: number): void {
    this.geometry.instanceCount = count;
  }
}
