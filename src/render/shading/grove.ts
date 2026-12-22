import type { PlantsConfig } from '../../world/grounds/plants/format';
import { fogLight } from '../fog';
import { type Node, tsl } from '../tsl';

const { cross, distance, dot, hash, length, max, mix, normalize, positionWorld, smoothstep, vec2, vec3 } = tsl;

type Grove = PlantsConfig['look']['grove'];

const from = (g: Grove): Node => positionWorld.sub(vec3(g.at[0], 0, g.at[1]));

/**
 * ¿Pasa por acá un claro de sol? Son columnas a lo largo de los rayos: atraviesan la copa entera y llegan al
 * suelo como manchas redondas.
 */
export function fleck(g: Grove): Node {
  const sun = fogLight.sunDirection;
  const across = normalize(cross(sun, vec3(0, 0, 1)));
  const p = vec2(dot(from(g), across), dot(from(g), cross(across, sun))).div(g.size).add(512);
  const cell = p.floor();
  const random = (salt: number): Node => hash(cell.x.mul(1024).add(cell.y).add(salt * 1048576));
  const center = vec2(random(0), random(1)).mul(0.5).add(0.25);
  return length(from(g).xz).lessThan(g.radius[1]).and(distance(p.sub(cell), center).lessThan(mix(g.open[0], g.open[1], random(2))));
}

/** La luz del sol que rebota bajo las copas, en el bosquecito; afuera, nada. */
export function bounce(g: Grove): Node {
  return fogLight.sunColor.mul(max(fogLight.sunDirection.y, 0)).mul(smoothstep(g.radius[1], g.radius[0], length(from(g).xz))).mul(g.bounce);
}
