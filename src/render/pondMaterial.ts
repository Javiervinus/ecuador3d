import * as THREE from 'three/webgpu';
import file from '../../config/grounds/ponds.json';
import type { GameConfig } from '../core/types';
import { waveSlope } from './shading/water';
import { type Surface, SurfaceMaterial } from './surfaceMaterial';
import { bake, type Node, shared, tsl } from './tsl';

const { attribute, cameraViewMatrix, float, mix, normalViewGeometry, normalize, positionWorld, varying, vec4 } = tsl;

/** Las aguas quietas, en el orden de `aSurface`; la primera es la de una laguna. */
const ORDER = Object.keys(file.kinds);
const KINDS = Object.values(file.kinds);
/** Qué agua va sobre un fondo (config/grounds/ponds.json → floors). */
export const pondIndex = (floor: string): number => ORDER.indexOf((file.floors as Partial<Record<string, string>>)[floor] ?? ORDER[0]);

/**
 * Agua de lagunas y piletas (world/grounds/): quieta, con las ondas finas del río muy bajas. `aSurface`:
 * cuál de config/grounds/ponds.json. Refleja menos cielo que el río: alrededor hay árboles y muros.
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
    const kind = varying(attribute('aSurface', 'float')).toVar();
    // Un piso lleva la misma en todos sus vértices: de la suma solo queda esa.
    const pick = (values: readonly Node[]): Node => values.slice(1).reduce((all, value, k) => mix(all, value, kind.sub(k).clamp(0, 1)), values[0]);
    const colors = (of: (k: (typeof KINDS)[number]) => THREE.Color): Node[] => Object.values(bake(Object.fromEntries(KINDS.map((k, i) => [ORDER[i], { value: of(k) }]))));
    // Solo las ondas chicas: en una laguna no entra el oleaje del río.
    const slope = waveSlope({ ...this.cfg, waves: { ...this.cfg.waves, layers: this.cfg.waves.layers.slice(-2) } }, positionWorld.xz, this.time).mul(file.ripple).toVar();
    return {
      color: pick(colors((k) => new THREE.Color(k.color))),
      roughness: pick(KINDS.map((k) => float(k.roughness))),
      normal: normalize(normalViewGeometry.add(cameraViewMatrix.mul(vec4(slope.x.negate(), 0, slope.y.negate(), 0)).xyz)),
      ambient: ({ indirectSpecular }: { indirectSpecular: Node }) => indirectSpecular.mulAssign(pick(colors((k) => new THREE.Color(...(k.mirror as [number, number, number]))))),
    };
  }
}
