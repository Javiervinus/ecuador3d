import * as THREE from 'three/webgpu';
import file from '../../config/grounds/ponds.json';
import type { GameConfig } from '../core/types';
import { waveSlope } from './shading/water';
import { type Surface, SurfaceMaterial } from './surfaceMaterial';
import { bake, type Node, shared, tsl } from './tsl';

const { attribute, cameraViewMatrix, float, mix, normalViewGeometry, normalize, positionWorld, varying, vec4 } = tsl;

const { pond, pool, fountain } = file.kinds;
/** Las aguas quietas, en el orden de `aSurface`. */
const ORDER = ['pond', 'pool', 'fountain'];
/** Qué agua va sobre un fondo (config/grounds/ponds.json → floors). */
export const pondIndex = (floor: string): number => ORDER.indexOf((file.floors as Partial<Record<string, string>>)[floor] ?? 'pond');
const mirror = ([r, g, b]: number[]): { value: THREE.Color } => ({ value: new THREE.Color(r, g, b) });

/**
 * Agua de lagunas y piletas (world/grounds/): quieta, con las ondas finas del río muy bajas. `aSurface`: 0
 * laguna turbia, 1 pileta de azulejo, 2 fuente pintada de claro. Refleja menos cielo que el río: alrededor hay árboles y muros.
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
    const c = bake({
      pond: { value: new THREE.Color(pond.color) },
      pool: { value: new THREE.Color(pool.color) },
      fountain: { value: new THREE.Color(fountain.color) },
      dark: mirror(pond.mirror),
      clear: mirror(pool.mirror),
      bright: mirror(fountain.mirror),
    });
    const kind = varying(attribute('aSurface', 'float')).toVar();
    const pick = (a: Node, b: Node, d: Node): Node => mix(mix(a, b, kind.min(1)), d, kind.sub(1).max(0));
    // Solo las ondas chicas: en una laguna no entra el oleaje del río.
    const slope = waveSlope({ ...this.cfg, waves: { ...this.cfg.waves, layers: this.cfg.waves.layers.slice(-2) } }, positionWorld.xz, this.time).mul(file.ripple).toVar();
    return {
      color: pick(c.pond, c.pool, c.fountain),
      roughness: pick(float(pond.roughness), float(pool.roughness), float(fountain.roughness)),
      normal: normalize(normalViewGeometry.add(cameraViewMatrix.mul(vec4(slope.x.negate(), 0, slope.y.negate(), 0)).xyz)),
      ambient: ({ indirectSpecular }: { indirectSpecular: Node }) => indirectSpecular.mulAssign(pick(c.dark, c.clear, c.bright)),
    };
  }
}
