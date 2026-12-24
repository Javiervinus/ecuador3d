import * as THREE from 'three/webgpu';
import type { GameConfig } from '../../core/types';
import { bake, type Node, own, ownTexture, tsl } from '../tsl';

const { clamp, dot, float, length, max, mix, smoothstep, vec2, vec3 } = tsl;

type WaterConfig = GameConfig['water'];

/** Oleaje, manchas, balsas y fondo (world/waterMaps.ts): los llevan el agua y los lechuguines. */
export const WATER_MAPS = { waterRipples: null, waterNoise: null, waterRafts: null, waterBed: null, waterBedRect: new THREE.Vector4(0, 0, 1, 1) };
/** Alturas de la orilla (world/shoreHeights.ts): solo las lee el agua. */
export const SHORE_MAPS = { waterShore: null, waterShoreRect: new THREE.Vector4(0, 0, 1, 1) };

const ripples = ownTexture('waterRipples');
export const waterNoise = ownTexture('waterNoise');
export const waterRafts = ownTexture('waterRafts');
const bed = ownTexture('waterBed');
/** Esquina del primer texel (x, z) y el inverso del tamaño del mapa (1/m). */
const bedRect = own('waterBedRect', 'vec4');

/** Fondo en un punto del mundo: x = altura sobre el agua (0…1, 0.5 = a ras), y = paso libre de lechuguines. */
export const waterBedAt = (xz: Node): Node => bed.sample(xz.sub(bedRect.xy).mul(bedRect.zw));

const shoreMap = ownTexture('waterShore');
const shoreRect = own('waterShoreRect', 'vec4');

/**
 * Cuánto de la orilla (relieve y edificios) ve reflejada el agua en `from`, a `height` m sobre el río, hacia
 * `direction`, en vez de cielo: el rayo avanza sobre el mapa de alturas con pasos que crecen, cada uno en el mipmap de su largo.
 */
export function shoreSeen(cfg: WaterConfig, from: Node, height: Node, direction: Node): Node {
  const r = cfg.reflection;
  const flat = max(length(direction.xz), 1e-3).toVar();
  const heading = direction.xz.div(flat).toVar();
  const rise = max(direction.y, 0).div(flat).toVar();
  const seen = float(0).toVar();
  const cell = (r.step * 10) / Math.SQRT2;
  for (let k = 0; k < r.steps; k++) {
    const far = r.first * r.growth ** k;
    const level = Math.max(Math.log2((far * (r.growth - 1)) / cell), 0);
    const top = shoreMap.sample(from.add(heading.mul(far)).sub(shoreRect.xy).mul(shoreRect.zw)).level(level).x.mul(r.range);
    const soft = r.soft[0] + r.soft[1] * far;
    seen.assign(max(seen, smoothstep(-soft, soft, top.sub(height).sub(rise.mul(far)).sub(soft))));
  }
  return seen;
}

/** Coordenadas de una mancha estirada con la corriente, de `size` m a lo largo y a lo ancho. */
export function alongFlow(cfg: WaterConfig, p: Node, size: readonly number[]): Node {
  const flow = new THREE.Vector2(cfg.flow[0], cfg.flow[1]).normalize();
  return vec2(dot(p, vec2(flow.x, flow.y)).div(size[0]), dot(p, vec2(-flow.y, flow.x)).div(size[1]));
}

/** Cuánto hay de lechuguín en un punto de la deriva: la baldosa de balsas, con zonas enteras sin ninguna. */
export function raftPresence(cfg: WaterConfig, noise: Node): Node {
  const [low, high] = cfg.hyacinth.presence.edge;
  return smoothstep(low, high, noise);
}

/**
 * Pendiente del oleaje (xy: dh/dx, dh/dz) y la varianza que no cabe en el píxel (z), que pasa a
 * rugosidad: capas de la misma mancha de ondas a varias escalas, cada una con su rumbo y su paso.
 */
export function waveSlope(cfg: WaterConfig, p: Node, time: Node): Node {
  const { waves: w } = cfg;
  // Torcidas de a poco: si no, de lejos se nota la baldosa.
  const bent = p.add(waterNoise.sample(p.div(w.bend.size)).level(3).xy.sub(0.5).mul(w.bend.amount)).toVar();
  const total = vec3(0).toVar();
  for (const layer of w.layers) {
    const angle = THREE.MathUtils.degToRad(w.windDeg + layer.turnDeg);
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const at = vec2(dot(bent, vec2(c, s)).sub(time.mul(layer.speed)), dot(bent, vec2(-s, c))).div(layer.size);
    const texel = ripples.sample(at).toVar();
    const local = texel.xy.mul(2).sub(1).mul(w.range).toVar();
    const lost = max(texel.z.mul(w.range * w.range).sub(dot(local, local)), 0);
    const slope = vec2(local.x.mul(c).sub(local.y.mul(s)), local.x.mul(s).add(local.y.mul(c)));
    total.addAssign(vec3(slope.mul(layer.strength), lost.mul(layer.strength * layer.strength)));
  }
  return total;
}

/** Color del agua: sedimento en vetas a lo largo de la corriente, más verde donde está más quieta. */
export function siltColor(cfg: WaterConfig, body: Node, p: Node): { color: Node; vein: Node } {
  const { silt } = cfg;
  const { clear } = bake({ clear: { value: new THREE.Color(silt.clear) } });
  const at = alongFlow(cfg, p, silt.size).toVar();
  const bend = waterNoise.sample(at.mul(0.31)).xy.sub(0.5).mul(silt.warp).toVar();
  const vein = waterNoise.sample(at.add(bend)).x.toVar();
  const fine = waterNoise.sample(alongFlow(cfg, p, silt.fine.size).add(bend.mul(4))).y;
  const tone = vein.sub(0.5).mul(silt.amount).add(fine.sub(0.5).mul(silt.fine.amount)).add(1);
  return { color: mix(body, clear, smoothstep(0.75, 0.1, vein).mul(silt.clearMix)).mul(tone), vein };
}

/** Líneas de espuma que junta la corriente, rotas en burbujas de cerca. */
export function foamLines(cfg: WaterConfig, p: Node, bubbles: Node): Node {
  const { foam } = cfg;
  const at = alongFlow(cfg, p, foam.size).toVar();
  const bend = waterNoise.sample(at.mul(0.7).add(0.37)).yx.sub(0.5).mul(foam.bend);
  const line = waterNoise.sample(at.add(bend)).w;
  const where = smoothstep(0.42, 0.8, waterNoise.sample(p.div(foam.patches).add(0.21)).y);
  // Cuánto cubre la línea decide qué burbujas y qué grumos quedan: se rompe en vez de aclararse.
  const cover = line.mul(where).mul(foam.cover).toVar();
  const grain = bubbles.mul(0.45).add(waterNoise.sample(p.div(foam.clumps)).x.mul(0.55));
  return smoothstep(cover.oneMinus().sub(0.12), cover.oneMinus().add(0.12), grain).mul(smoothstep(0, 0.15, cover)).mul(foam.amount);
}

/** Lechuguín visto de lejos: rosetas claras sobre el hueco oscuro entre hojas. */
export function leafColor(cfg: WaterConfig, p: Node, distance: Node): Node {
  const h = cfg.hyacinth;
  const { base, a, b, c } = bake({
    base: { value: new THREE.Color(h.base) },
    a: { value: new THREE.Color(h.colors[0]) },
    b: { value: new THREE.Color(h.colors[1]) },
    c: { value: new THREE.Color(h.colors[2]) },
  });
  const fine = waterNoise.sample(p.div(h.rosette * cfg.noise.bubbles)).z.toVar();
  const clump = waterNoise.sample(p.div(h.pattern * 16)).y;
  const wide = waterNoise.sample(p.div(h.pattern * 90)).y;
  const tone = mix(mix(a, b, smoothstep(0.1, 0.6, wide)), c, smoothstep(0.55, 1, wide.mul(0.5).add(clump.mul(0.5))));
  // Bajo las matas con volumen queda la sombra entre las hojas.
  const { distance: far, fade } = h.plants;
  return mix(base, tone, smoothstep(0.25, 0.75, fine)).mul(mix(h.underPlants, 1, smoothstep(far - fade, far, distance)));
}

/** Cuánto pasa de lechuguín según el fondo: agua honda, dulce y sin nada en medio. */
export const raftRoom = (at: Node): Node => smoothstep(0.45, 0.95, at.y);

/** Metros de agua que hay debajo (`half`: lo que vale el mapa a ras del agua, `range` en metros). */
export const depthOf = (at: Node, range: number): Node => clamp(float(0.5).sub(at.x).mul(2 * range), 0, range);
