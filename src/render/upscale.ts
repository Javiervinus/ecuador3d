import type * as THREE from 'three/webgpu';
import { type Node, sharedTexture, tsl } from './tsl';

const { Fn, abs, clamp, exp2, float, floor, fract, ivec2, max, min, select, sqrt, vec2, vec3, vec4 } = tsl;

const FAINT = 1 / 65536;

/**
 * FSR 1.0 (EASU, AMD, MIT; adaptado del `FSR1Node` de three.js): agranda una imagen ya terminada con 12
 * lecturas, con un filtro que se estira a lo largo de los bordes para que no salgan dentados ni borrosos.
 * `pixel` es el de la pantalla y `size`, su resolución.
 */
export function enlargeEdges(image: THREE.Texture, pixel: Node, size: Node): Node {
  const source = sharedTexture(image);
  return Fn(() => {
    const from = vec2(source.size(tsl.int(0))).toVar();
    const last = ivec2(from).sub(1).toVar();
    const at = pixel.div(size).mul(from).sub(0.5).toVar();
    const base = ivec2(floor(at)).toVar();
    const f = fract(at).toVar();
    const tap = (x: number, y: number): Node => source.load(clamp(base.add(ivec2(x, y)), ivec2(0), last)).rgb.toVar();
    const [b, c] = [tap(0, -1), tap(1, -1)];
    const [e, g0, g, h] = [tap(-1, 0), tap(0, 0), tap(1, 0), tap(2, 0)];
    const [i, j, k, l] = [tap(-1, 1), tap(0, 1), tap(1, 1), tap(2, 1)];
    const [n, o] = [tap(0, 2), tap(1, 2)];
    const luma = (s: Node): Node => s.dot(vec3(0.5, 1, 0.5)).toVar();
    const [bL, cL, eL, fL, gL, hL] = [b, c, e, g0, g, h].map(luma);
    const [iL, jL, kL, lL, nL, oL] = [i, j, k, l, n, o].map(luma);

    // Hacia dónde va el borde y qué tan marcado es, en los cuatro cuadrantes.
    const dir = vec2(0).toVar();
    const len = float(0).toVar();
    const edge = (w: Node, up: Node, left: Node, mid: Node, right: Node, down: Node): void => {
      const along = (p: Node, q: Node): { d: Node; l: Node } => {
        const d = q.sub(p).toVar();
        const s = clamp(abs(d).div(max(max(abs(q.sub(mid)), abs(mid.sub(p))), FAINT)), 0, 1).toVar();
        return { d, l: s.mul(s) };
      };
      const [x, y] = [along(left, right), along(up, down)];
      dir.addAssign(vec2(x.d, y.d).mul(w));
      len.addAssign(x.l.add(y.l).mul(w));
    };
    edge(f.x.oneMinus().mul(f.y.oneMinus()), bL, eL, fL, gL, jL);
    edge(f.x.mul(f.y.oneMinus()), cL, fL, gL, hL, kL);
    edge(f.x.oneMinus().mul(f.y), fL, iL, jL, kL, nL);
    edge(f.x.mul(f.y), gL, jL, kL, lL, oL);
    const strength = dir.dot(dir).toVar();
    dir.assign(select(strength.lessThan(1 / 32768), vec2(1, 0), dir.div(sqrt(max(strength, 1 / 32768)))));
    len.assign(len.mul(0.5));
    len.mulAssign(len);
    const stretch = float(1).div(max(abs(dir.x), abs(dir.y)));
    const scale = vec2(stretch.sub(1).mul(len).add(1), len.mul(-0.5).add(1)).toVar();
    const lobe = len.mul(0.25 - 0.04 - 0.5).add(0.5).toVar();
    const limit = float(1).div(lobe).toVar();

    const sum = vec4(0).toVar();
    const add = (x: number, y: number, s: Node): void => {
      const d = vec2(x, y).sub(f).toVar();
      const v = vec2(d.dot(dir), d.dot(vec2(dir.y.negate(), dir.x))).mul(scale).toVar();
      const d2 = min(v.dot(v), limit).toVar();
      const wB = d2.mul(2 / 5).sub(1).toVar();
      const wA = d2.mul(lobe).sub(1).toVar();
      sum.addAssign(vec4(s, 1).mul(wB.mul(wB).mul(25 / 16).sub(25 / 16 - 1).mul(wA).mul(wA)));
    };
    const taps: [number, number, Node][] = [
      [0, -1, b], [1, -1, c], [-1, 0, e], [0, 0, g0], [1, 0, g], [2, 0, h],
      [-1, 1, i], [0, 1, j], [1, 1, k], [2, 1, l], [0, 2, n], [1, 2, o],
    ];
    for (const [x, y, s] of taps) add(x, y, s);
    // Sin pasarse de los cuatro vecinos: no deja halos.
    const low = min(min(g0, g), min(j, k));
    const high = max(max(g0, g), max(j, k));
    return vec4(clamp(sum.rgb.div(sum.a), low, high), 1);
  })();
}

/** RCAS (la segunda mitad de FSR 1.0): afila sin pasarse de los vecinos. `amount`: 0 = lo más, +1 = la mitad. */
export function sharpen(image: THREE.Texture, pixel: Node, amount: number): Node {
  const source = sharedTexture(image);
  return Fn(() => {
    const last = ivec2(source.size(tsl.int(0))).sub(1).toVar();
    const tap = (x: number, y: number): Node => clamp(source.load(clamp(ivec2(pixel).add(ivec2(x, y)), ivec2(0), last)).rgb, 0, 1).toVar();
    const [e, b, d, f, h] = [tap(0, 0), tap(0, -1), tap(-1, 0), tap(1, 0), tap(0, 1)];
    const low = min(min(b, d), min(f, h)).toVar();
    const high = max(max(b, d), max(f, h)).toVar();
    const hitLow = min(low, e).div(max(high.mul(4), FAINT));
    const hitHigh = max(high, e).oneMinus().div(min(low.mul(4).sub(4), -FAINT));
    const lobes = max(hitLow.negate(), hitHigh).toVar();
    const lobe = max(-(0.25 - 1 / 16), min(max(lobes.r, max(lobes.g, lobes.b)), 0)).mul(exp2(-amount)).toVar();
    return vec4(b.add(d).add(f).add(h).mul(lobe).add(e).div(lobe.mul(4).add(1)), 1);
  })();
}
