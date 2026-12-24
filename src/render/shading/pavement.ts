import * as THREE from 'three/webgpu';
import config from '../../../config/pavement.json';
import { lighting } from '../lightingUniforms';
import { materialLayer, sampleMaterial } from '../materialArray';
import { type Node, tsl } from '../tsl';
import { soakRoughness, soakShade } from './rain';

const { If, dFdx, dFdy, dot, float, int, mix, select, vec2, vec3 } = tsl;

/** Lo que cambia de un acabado a otro (config/pavement.json → surfaces, sidewalk y ground). */
export interface Finish {
  layer: string;
  /** Cuánto pesa el dibujo de la textura sobre el color, y su relieve. */
  tint: number;
  bump: number;
  roughness: number;
  scale?: number;
}

export const linear = (hex: string): Node => {
  const c = new THREE.Color(hex);
  return vec3(c.r, c.g, c.b);
};

/** El valor que toca según un índice, sin gastar un búfer: `values` escritos en el shader. */
export const pick = (index: Node, values: Node[]): Node => values.slice(1).reduce((out, v, k) => select(index.greaterThan(k + 0.5), v, out), values[0]);

/**
 * Qué material se ve en un punto del suelo. Cada zona (calzada, vereda, patio) escribe el suyo y al
 * final se lee una sola vez: el suelo gasta lo mismo tenga lo que tenga.
 */
export interface Skin {
  layer: Node;
  /** Posición sobre el material (m) y hacia dónde va su eje en el mundo (x, z). */
  at: Node;
  axis: Node;
  /** Dibujo, relieve, rugosidad y escala. */
  look: Node;
  /** Agua encima, si llovió: la capa fina que moja el piso y los charcos (0…1). */
  film: Node;
  damp: Node;
}

export function createSkin(at: Node): Skin {
  return {
    layer: int(materialLayer('concrete')).toVar(),
    at: at.toVar(),
    axis: vec2(1, 0).toVar(),
    look: tsl.vec4(0, 0, 1, 1).toVar(),
    film: float(config.rain.film.open).toVar(),
    damp: float(0).toVar(),
  };
}

export const finishLook = (f: Finish): Node => tsl.vec4(f.tint, f.bump, f.roughness, 1 / (f.scale ?? 1));
export const finishLayer = (f: Finish): number => materialLayer(f.layer as never);

/** Moja el suelo si llovió, salvo donde algo tapa el cielo. */
export function wetSkin(skin: Skin, sky: Node): void {
  const { shelter } = config.rain;
  const rained = lighting.uWet.mul(sky.smoothstep(shelter[0], shelter[1])).toVar();
  skin.film.mulAssign(rained);
  skin.damp.mulAssign(rained);
}

/** Lee el material elegido: cuánto cambia el color, la normal del mundo, la rugosidad y la oclusión. */
export function readSkin(skin: Skin, world: Node, normal: Node, dist: Node): { tint: Node; normal: Node; roughness: Node; occlusion: Node; height: Node } {
  const dx = dFdx(world).toVar();
  const dy = dFdy(world).toVar();
  const tint = vec3(1).toVar();
  const bent = normal.toVar();
  const roughness = skin.look.z.toVar();
  const occlusion = float(1).toVar();
  const height = float(0.5).toVar();
  const side = vec2(skin.axis.y.negate(), skin.axis.x).toVar();
  If(dist.lessThan(config.relief.near * 2), () => {
    const turn = (d: Node): Node => vec2(dot(d, skin.axis), dot(d, side)).mul(skin.look.w).toVar();
    const m = sampleMaterial(skin.layer, skin.at.mul(skin.look.w), { dx: turn(dx), dy: turn(dy) });
    const fade = dist.smoothstep(config.relief.near, config.relief.near * 2).oneMinus().toVar();
    tint.assign(mix(vec3(1), m.tint, skin.look.x.mul(fade)).max(0.05));
    const slope = m.slope.mul(skin.look.y).mul(config.relief.bump).mul(fade).mul(skin.film.mul(config.rain.film.level).oneMinus()).mul(skin.damp.oneMinus()).toVar();
    const across = skin.axis.mul(slope.x).add(side.mul(slope.y));
    bent.assign(normal.add(vec3(across.x, 0, across.y)).normalize());
    // La rugosidad de la textura mueve la del acabado; nunca tanto como para verse mojado.
    roughness.assign(roughness.mul(mix(1, m.roughness.mul(0.35).add(0.72), fade)).clamp(0.55, 1));
    occlusion.assign(mix(1, m.occlusion, fade));
    height.assign(m.height);
  });
  tint.mulAssign(soakShade(skin.film, skin.damp));
  roughness.assign(soakRoughness(roughness, skin.film, skin.damp));
  return { tint, normal: bent, roughness, occlusion, height };
}
