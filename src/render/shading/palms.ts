import * as THREE from 'three/webgpu';
import type { GameConfig } from '../../core/types';
import { instanceOrigin, instanceVector } from '../three/instancing';
import { type Surface, SurfaceMaterial } from '../surfaceMaterial';
import { type Node, tsl } from '../tsl';

const { Fn, clamp, dot, modelWorldMatrix, normalLocal, normalWorld, normalize, positionGeometry, positionLocal, positionWorld, sin, varying, vec2, vec3 } = tsl;

/**
 * Palmeras (instanciadas) con color por vértice y caras planas, que se mecen con la brisa: más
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
      return positionLocal.add(instanceVector(vec3(x, 0, z).mul(up.mul(up).mul(amplitude))));
    })();
    this.castShadowPositionNode = positionLocal;
  }

  protected surface(builder: Node): Surface {
    // La sombra que reciben se busca un poco afuera de la hoja, según su normal suave y no la de la
    // cara plana, que es la que usa three.js.
    const sun = builder.lightsNode.getLights().find((light: THREE.Light) => light.castShadow);
    if (sun) {
      const smooth = normalize(varying(normalLocal.transformDirection(modelWorldMatrix)));
      builder.context.shadowPositionWorld = positionWorld.add(smooth.sub(normalWorld).mul(sun.shadow.normalBias));
    }
    return {};
  }
}
