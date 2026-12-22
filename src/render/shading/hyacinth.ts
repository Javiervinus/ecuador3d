import * as THREE from 'three/webgpu';
import type { GameConfig } from '../../core/types';
import { type Surface, SurfaceMaterial } from '../surfaceMaterial';
import { bake, type Node, tsl } from '../tsl';
import { raftPresence, raftRoom, WATER_MAPS, waterBedAt, waterNoise } from './water';

const { Fn, attribute, cameraPosition, cos, distance, fract, mix, normalize, positionGeometry, select, sin, smoothstep, step, transformNormalToView, varying, vec2, vec3 } = tsl;

/** Matas de lechuguín (instanciadas) que flotan con la corriente; `carried` es lo que ha derivado el agua (m). */
export class HyacinthMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'HyacinthMaterial';
  }

  constructor(
    private readonly cfg: GameConfig['water'],
    time: Node,
    waterY: number,
  ) {
    super({ roughness: cfg.hyacinth.roughness, side: THREE.DoubleSide }, { ...WATER_MAPS });
    const { hyacinth: h, flow } = cfg;
    const { plants: p } = h;
    /** x, z en la deriva, giro y tamaño. */
    const plant = attribute('aPlant', 'vec4');
    this.positionNode = Fn(() => {
      const at = plant.xy.add(vec2(flow[0], flow[1]).mul(time.mul(h.drift))).toVar();
      const presence = raftPresence(cfg, waterNoise.sample(plant.xy.div(h.presence.size)).level(0).x);
      const room = raftRoom(waterBedAt(at).level(0));
      const near = smoothstep(p.distance, p.distance - p.fade, distance(cameraPosition.xz, at));
      const size = plant.w.mul(presence).mul(room).mul(near).toVar();
      const turn = plant.z;
      const local = positionGeometry.mul(size).toVar();
      // La espiga de flor solo en unas pocas matas.
      const flowering = step(fract(plant.z.mul(7.13)), p.flowerShare);
      local.mulAssign(select(attribute('aPart', 'float').greaterThan(0.5), flowering, 1));
      const [c, s] = [cos(turn), sin(turn)];
      const bob = sin(time.mul(1.1).add(at.x.mul(0.9)).add(at.y.mul(0.6))).mul(p.bob);
      return vec3(at.x.add(local.x.mul(c)).sub(local.z.mul(s)), local.y.add(bob).add(waterY), at.y.add(local.x.mul(s)).add(local.z.mul(c)));
    })();
  }

  protected surface(): Surface {
    const { hyacinth: h } = this.cfg;
    const { base, a, b, c, flower } = bake({
      base: { value: new THREE.Color(h.base) },
      a: { value: new THREE.Color(h.colors[0]) },
      b: { value: new THREE.Color(h.colors[1]) },
      c: { value: new THREE.Color(h.colors[2]) },
      flower: { value: new THREE.Color(h.plants.flower) },
    });
    const plant = attribute('aPlant', 'vec4');
    const turn = plant.z;
    const n = attribute('normal', 'vec3');
    const [cs, sn] = [cos(turn), sin(turn)];
    // Una sola normal por hoja, hacia el cielo: la luz también las atraviesa.
    const up = varying(vec3(n.x.mul(cs).sub(n.z.mul(sn)), n.y, n.x.mul(sn).add(n.z.mul(cs))));
    const pick = varying(fract(turn.mul(3.7)));
    const wide = varying(waterNoise.sample(plant.xy.div(h.pattern * 90)).level(0).y);
    const lift = varying(positionGeometry.y.div(h.plants.height[1]));
    const tone = mix(mix(a, b, smoothstep(0.1, 0.6, wide)), c, smoothstep(0.55, 1, pick.mul(0.5).add(wide.mul(0.5))));
    const leaf = mix(base, tone, smoothstep(0.05, 0.75, lift)).mul(pick.mul(0.3).add(0.85));
    return {
      color: mix(leaf, flower, varying(attribute('aPart', 'float'))),
      normal: normalize(transformNormalToView(up)),
    };
  }
}
