import * as THREE from 'three/webgpu';
import type { GameConfig } from '../../core/types';
import { bake, type Node, once, tsl } from '../tsl';

const { Fn, cos, dot, float, floor, fract, int, min, mix, mul, sin, smoothstep, sub, vec2, vec3 } = tsl;

const GRAVITY = 9.81;
const GOLDEN_ANGLE = 2.39996323;
const TAU = Math.PI * 2;

// Hash sin seno (Dave Hoskins) y ruido de valor, estables con coordenadas grandes.
const waterHash = Fn(([p]: Node[]) => {
  const p3 = fract(vec3(p.xyx).mul(0.1031)).toVar();
  p3.addAssign(dot(p3, p3.yzx.add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
}, { p: 'vec2', return: 'float' });

export const waterNoise = Fn(([p]: Node[]) => {
  const i = floor(p).toVar();
  const f = fract(p).toVar();
  f.assign(f.mul(f).mul(sub(3, mul(2, f))));
  return mix(mix(waterHash(i), waterHash(i.add(vec2(1, 0))), f.x), mix(waterHash(i.add(vec2(0, 1))), waterHash(i.add(vec2(1, 1))), f.x), f.y);
}, { p: 'vec2', return: 'float' });

/** Oleaje y lechuguines del río (los usa render/waterMaterial.ts). */
export const waterShading = once((cfg: GameConfig['water']) => {
  const { waves: w, hyacinth: h, flow } = cfg;
  const spread = THREE.MathUtils.degToRad(w.spreadDeg);

  // Pendiente del oleaje (xy: dh/dx, dh/dz) de ondas de aguas profundas en varias direcciones,
  // cada escala más corta. La que ya no cabe en el píxel (aa, en metros) se apaga y su pendiente
  // pasa a rugosidad (z: varianza perdida, Toksvig/LEAN): de lejos el agua es un reflejo borroso
  // y no rayas.
  const waveSlope = Fn(([p, t, aa, strength]: Node[]) => {
    const slope = vec2(0).toVar();
    const lost = float(0).toVar();
    for (let k = 0; k < w.octaves; k++) {
      const len = w.length * w.lengthFalloff ** k;
      const wn = TAU / len;
      const speed = Math.sqrt(GRAVITY / wn) * w.speed;
      const amp = strength.mul(w.amplitudeFalloff ** k).toVar();
      const fine = smoothstep(w.fade[0], w.fade[1], aa.div(len)).oneMinus().toVar();
      // Dos trenes por escala, abiertos a ambos lados de su dirección y cortados en grupos a lo
      // largo de la cresta: sin grupos, unas pocas ondas planas iguales forman rosetas y anillos.
      for (let j = 0; j < 2; j++) {
        const angle = k * GOLDEN_ANGLE + (j - 0.5) * spread;
        const d = vec2(Math.cos(angle), Math.sin(angle));
        const across = vec2(-Math.sin(angle), Math.cos(angle));
        const phase = (k * 2 + j) * GOLDEN_ANGLE;
        const group = sin(dot(across, p).mul(wn * w.groups.frequency).add(phase)).mul(0.5).add(0.5).mul(w.groups.depth).oneMinus();
        const wave = cos(dot(d, p).mul(wn).sub(t.mul(wn * speed * (1 + 0.07 * j))).add(phase));
        slope.addAssign(d.mul(wave.mul(amp).mul(group).mul(fine)));
        // Varianza de la pendiente de un coseno: amplitud² / 2.
        lost.addAssign(amp.mul(amp).mul(0.5).mul(fine.oneMinus()));
      }
    }
    return vec3(slope, lost);
  }, { p: 'vec2', t: 'float', aa: 'float', strength: 'float', return: 'vec3' });

  // Lechuguines: matas a la deriva (1 dentro), estiradas a lo largo de la corriente, con bordes
  // irregulares (coordenadas torcidas) y matas sueltas más chicas alrededor de las grandes.
  const along = new THREE.Vector2(flow[0] + 1e-5, flow[1]).normalize();
  const hyacinth = Fn(([p]: Node[]) => {
    const q = vec2(dot(p, vec2(along.x, along.y)).div(h.stretch), dot(p, vec2(-along.y, along.x))).toVar();
    const ragged = q.div(h.scale * 0.5).toVar();
    q.addAssign(vec2(waterNoise(ragged), waterNoise(ragged.add(7.7))).sub(0.5).mul(h.scale * h.ragged));
    const n = waterNoise(q.div(h.scale)).mul(0.55)
      .add(waterNoise(q.div(h.scale * 0.37).add(13.1)).mul(0.3))
      .add(waterNoise(q.div(h.scale * 0.12).add(5.3)).mul(0.15));
    return smoothstep(1 - h.coverage - h.edge, 1 - h.coverage + h.edge, n);
  }, { p: 'vec2', return: 'float' });

  const { palette, rim } = bake({
    palette: { value: h.colors.map((hex) => new THREE.Color(hex)) },
    rim: { value: new THREE.Color(h.rim) },
  });
  const last = h.colors.length - 1;
  // Color de las matas: `leaf` es cuánto cubren y `clump` su ruido, de 0 a 1.
  const leafColor = Fn(([p, leaf, clump]: Node[]) => {
    const pick = waterNoise(p.div(h.clumpScale * 7).add(3.7)).mul(h.colors.length).toVar();
    const tone = mix(palette.element(int(min(pick, last))), palette.element(int(min(pick.add(1), last))), fract(pick)).mul(clump.mul(0.5).add(0.75));
    // Borde oscuro (raíces y sombra sobre el agua).
    return mix(rim, tone, smoothstep(0, h.rimWidth, leaf));
  });

  // Relieve de las matas: gradiente del ruido de matas en el mundo (diferencias centrales).
  const leafSlope = Fn(([p, aa]: Node[]) => {
    const e = h.clumpScale * 0.25;
    const slope = (x: number, z: number): Node =>
      waterNoise(p.add(vec2(x, z)).div(h.clumpScale)).sub(waterNoise(p.sub(vec2(x, z)).div(h.clumpScale)));
    const fine = smoothstep(0.25, 0.6, aa.div(h.clumpScale)).oneMinus();
    return vec2(slope(e, 0), slope(0, e)).div(2 * e).mul(h.clumpScale * h.bump).mul(fine);
  }, { p: 'vec2', aa: 'float', return: 'vec2' });

  return { waveSlope, hyacinth, leafColor, leafSlope };
});
