import * as THREE from 'three/webgpu';
import type { GameConfig } from '../../core/types';
import { type Surface, SurfaceMaterial } from '../surfaceMaterial';
import { type Node, tsl } from '../tsl';
import { instanceOrigin, instancePoint } from './instancedModel';

const { Fn, clamp, dot, positionGeometry, sin, vec2, vec3 } = tsl;

/**
 * Palmeras (InstancedModel) con color por vértice y caras planas, que se mecen con la brisa: más
 * cuanto más arriba (la base queda quieta) y cada una con su propio ritmo. `time` en segundos. Su
 * sombra queda quieta.
 */
export class PalmMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'PalmMaterial';
  }

  constructor(cfg: GameConfig['palms'], time: Node) {
    super({ vertexColors: true, roughness: cfg.roughness, side: THREE.DoubleSide, flatShading: true });
    const { amplitude, speed } = cfg.sway;
    this.positionNode = Fn(() => {
      const up = clamp(positionGeometry.y.div(cfg.reference), 0, 1.2).toVar();
      const phase = dot(instanceOrigin.xz, vec2(0.37, 0.23)).toVar();
      const beat = time.mul(speed);
      const x = sin(beat.add(phase));
      const z = sin(beat.mul(1.3).add(phase.mul(1.7))).mul(0.6);
      return instancePoint(positionGeometry.add(vec3(x, 0, z).mul(up.mul(up).mul(amplitude))));
    })();
    this.castShadowPositionNode = instancePoint(positionGeometry);
  }

  protected surface(): Surface {
    return {};
  }
}
