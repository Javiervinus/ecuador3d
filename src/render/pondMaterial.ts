import * as THREE from 'three/webgpu';
import file from '../../config/grounds/ponds.json';
import type { GameConfig } from '../core/types';
import { waveSlope } from './shading/water';
import { type Surface, SurfaceMaterial } from './surfaceMaterial';
import { bake, type Node, shared, tsl } from './tsl';

const { attribute, cameraViewMatrix, mix, normalViewGeometry, normalize, positionWorld, varying, vec4 } = tsl;

const { pond, pool } = file.kinds;
const mirror = ([r, g, b]: number[]): { value: THREE.Color } => ({ value: new THREE.Color(r, g, b) });

/**
 * Agua de lagunas y piletas (world/grounds/): quieta, con las ondas finas del río muy bajas. `aSurface`: 0
 * laguna turbia, 1 pileta de azulejo. Refleja menos cielo que el río: alrededor hay árboles y muros.
 */
export class PondMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'PondMaterial';
  }

  readonly time = shared(0);

  constructor(
    private readonly cfg: GameConfig['water'],
    maps: Record<string, unknown>,
  ) {
    super({ roughness: 1, metalness: 0 }, maps);
    this.name = 'pond';
  }

  protected surface(): Surface {
    const c = bake({ pond: { value: new THREE.Color(pond.color) }, pool: { value: new THREE.Color(pool.color) }, dark: mirror(pond.mirror), clear: mirror(pool.mirror) });
    const kind = varying(attribute('aSurface', 'float')).toVar();
    // Solo las ondas chicas: en una laguna no entra el oleaje del río.
    const slope = waveSlope({ ...this.cfg, waves: { ...this.cfg.waves, layers: this.cfg.waves.layers.slice(-2) } }, positionWorld.xz, this.time).mul(file.ripple).toVar();
    return {
      color: mix(c.pond, c.pool, kind),
      roughness: mix(pond.roughness, pool.roughness, kind),
      normal: normalize(normalViewGeometry.add(cameraViewMatrix.mul(vec4(slope.x.negate(), 0, slope.y.negate(), 0)).xyz)),
      ambient: ({ indirectSpecular }: { indirectSpecular: Node }) => indirectSpecular.mulAssign(mix(c.dark, c.clear, kind)),
    };
  }
}
