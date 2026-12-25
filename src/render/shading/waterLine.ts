import * as THREE from 'three/webgpu';
import waterConfig from '../../../config/water.json';
import { bake, type Node, shared, tsl } from '../tsl';

const { Fn, dot, float, floor, fract, max, mix, mul, positionWorld, smoothstep, sub, vec2, vec3 } = tsl;

/** Altura del agua (m): la pone world/water.ts. */
export const waterLine = shared(0);

const hash = Fn(([p]: Node[]) => {
  const p3 = fract(vec3(p.xyx).mul(0.1031)).toVar();
  p3.addAssign(dot(p3, p3.yzx.add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
}, { p: 'vec2', return: 'float' });

const noise = Fn(([p]: Node[]) => {
  const i = floor(p).toVar();
  const f = fract(p).toVar();
  f.assign(f.mul(f).mul(sub(3, mul(2, f))));
  return mix(mix(hash(i), hash(i.add(vec2(1, 0))), f.x), mix(hash(i.add(vec2(0, 1))), hash(i.add(vec2(1, 1))), f.x), f.y);
}, { p: 'vec2', return: 'float' });

const line = waterConfig.waterline;

/**
 * Lo que la marea deja en la orilla: lodo hasta `mudTop` m sobre el agua y, más abajo, la franja
 * mojada, oscura y brillante. `share` = cuánto aplica (0 en las calles).
 */
export function tideMark(color: Node, roughness: Node, share: Node, stain: 'bank' | 'wall'): { color: Node; roughness: Node } {
  const cfg = line[stain];
  const { mud } = bake({ mud: { value: new THREE.Color(cfg.color) } });
  const above = positionWorld.y.sub(waterLine).toVar();
  // Con la altura dentro, las manchas de un muro no salen en rayas verticales.
  const at = positionWorld.xz.add(positionWorld.y.mul(0.7)).toVar();
  const wide = noise(at.div(line.patch)).toVar();
  const ragged = above.add(wide.sub(0.5).mul(line.ragged)).add(noise(at.div(line.grain)).sub(0.5).mul(line.ragged * 0.4)).toVar();
  const covered = smoothstep(cfg.top, cfg.top * cfg.full, ragged).mul(share).mul(cfg.amount).toVar();
  const wet = smoothstep(line.wetTop, line.wetTop * 0.4, ragged).mul(share).toVar();
  const tone = mud.mul(mix(0.8, 1.2, noise(at.div(line.grain * 0.3))));
  return {
    color: mix(color, tone, covered).mul(mix(1, line.wetShade, wet)),
    roughness: mix(max(roughness, float(0)), line.wetRoughness, wet),
  };
}
