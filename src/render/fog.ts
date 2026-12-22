import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { type Node, once, shared, tsl } from './tsl';

const { Fn, abs, cameraPosition, dot, exp, length, max, mix, normalize, pow, select, vec4 } = tsl;

type FogConfig = GameConfig['render']['fog'];

/** Color de la bruma y luz principal (la del sol o de la luna), que la hace brillar mirando hacia ella. */
export const fogLight = {
  color: shared(new THREE.Color()),
  /** Hacia la luz principal, en el mundo. */
  sunDirection: shared(new THREE.Vector3(0, 1, 0)),
  sunColor: shared(new THREE.Color(0, 0, 0)),
};

/**
 * Densidad media de la bruma (relativa a la del nivel del mar) a lo largo del rayo cámara → punto
 * (`ray`, en el mundo), con densidad ∝ exp(-altura / escala).
 */
const meanDensity = once((cfg: FogConfig) =>
  Fn(([ray]: Node[]) => {
    const rho = exp(cameraPosition.y.sub(cfg.baseHeight).div(cfg.scaleHeight).negate()).toVar();
    const k = ray.y.div(cfg.scaleHeight).toVar();
    // El divisor nunca es 0: `select` calcula las dos ramas.
    const safe = select(abs(k).greaterThan(1e-3), k, 1).toVar();
    return select(abs(k).greaterThan(1e-3), rho.mul(exp(safe.negate()).oneMinus()).div(safe), rho);
  }),
);

/**
 * Bruma del trópico húmedo para todos los materiales (reemplaza la niebla lineal de three.js):
 * - Densidad exponencial con la altura: el aire húmedo pesa abajo, así que desde el ala delta
 *   la ciudad lejana se ve lechosa pero el cielo de arriba no; `fog.far` es la visibilidad a
 *   nivel del mar (el contraste cae al 5 %) y `fog.near`, la distancia sin bruma.
 * - Color: el del cielo cerca del horizonte (lo calcula la iluminación para cada hora, ver
 *   `fogLight`) más la luz del sol dispersada hacia adelante, así que mirando al sol la bruma
 *   brilla dorada y de espaldas queda del color del cielo. Los materiales sin iluminación llevan
 *   solo el color de la bruma.
 * Se aplica en luz lineal, antes del tone mapping (ver render/output.ts).
 */
export function fogNode(cfg: FogConfig): Node {
  return Fn((_: Node, builder: Node) => {
    const color = tsl.output;
    const ray = tsl.positionWorld.sub(cameraPosition).toVar();
    const dist = length(ray).toVar();
    const tau = max(dist.sub(cfg.near), 0).mul(3 / cfg.far).mul(meanDensity(cfg)(ray));
    const factor = exp(tau.negate()).oneMinus();
    let tint = fogLight.color;
    if (builder.material.lights) {
      const cos = max(dot(normalize(ray), fogLight.sunDirection), 0).toVar();
      const glow = pow(cos, cfg.sunGlowPower).mul(cfg.sunGlow).add(pow(cos, cfg.sunHaloPower).mul(cfg.sunHalo));
      tint = tint.add(fogLight.sunColor.mul(glow));
    }
    return vec4(mix(color.rgb, tint, factor), color.a);
  })();
}

/**
 * Cuánto de la luz de un punto del mundo llega a la cámara a través de la bruma (1 = nada se
 * pierde). Para lo que se suma sobre la imagen, como los halos de los postes, que no pueden
 * mezclarse con el color de la bruma.
 */
export const fogTransmittance = once((cfg: FogConfig) =>
  Fn(([world]: Node[]) => {
    const ray = world.sub(cameraPosition).toVar();
    return exp(max(length(ray).sub(cfg.near), 0).mul(-3 / cfg.far).mul(meanDensity(cfg)(ray)));
  }),
);


/** TEMPORAL (A1): los materiales que siguen en GLSL no se dibujan hasta portarlos. */
export const fogTransmittanceGLSL = (_cfg: FogConfig): string => '';
