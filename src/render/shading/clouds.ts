import * as THREE from 'three/webgpu';
import type { GameConfig } from '../../core/types';
import { type Node, shared, sharedTexture, tsl } from '../tsl';
import { repeat } from '../unroll';

const { Fn, Loop, cameraPosition, clamp, dot, exp, float, floor, fract, int, length, log2, max, min, mix, mod, pow, smoothstep, sqrt, uv, vec2, vec3, vec4 } = tsl;

type CloudConfig = GameConfig['render']['lighting']['sky']['clouds'];

/** Punto al azar en una esquina de la grilla (hash sin seno: las mismas nubes en cualquier GPU). */
const corner = Fn(([i]: Node[]) => {
  const p = fract(i.xyx.mul(vec3(0.1031, 0.103, 0.0973))).toVar();
  p.addAssign(dot(p, p.yzx.add(33.33)));
  return fract(p.xx.add(p.yz).mul(p.zy));
}, { i: 'vec2', return: 'vec2' });

/** Ruido de gradiente (−1…1) que se repite cada `period` celdas. */
const gradientNoise = Fn(([p, period, seed]: Node[]) => {
  const i = floor(p).toVar();
  const f = fract(p).toVar();
  const u = f.mul(f).mul(f).mul(f.mul(f.mul(6).sub(15)).add(10)).toVar();
  const at = (x: number, y: number): Node => dot(corner(mod(i.add(vec2(x, y)), period).add(seed)).mul(2).sub(1), f.sub(vec2(x, y)));
  return mix(mix(at(0, 0), at(1, 0), u.x), mix(at(0, 1), at(1, 1), u.x), u.y).mul(1.6);
}, { p: 'vec2', period: 'float', seed: 'float', return: 'float' });

/** Bultos redondos (1 en el centro de cada uno, 0 en las grietas) que se repiten cada `period` celdas. */
const billowNoise = Fn(([p, period, seed]: Node[]) => {
  const i = floor(p).toVar();
  const f = fract(p).toVar();
  const nearest = float(1).toVar();
  Loop({ start: int(-1), end: int(1), type: 'int', condition: '<=', name: 'x' }, ({ x }: Node) => {
    Loop({ start: int(-1), end: int(1), type: 'int', condition: '<=', name: 'y' }, ({ y }: Node) => {
      const cell = vec2(float(x), float(y)).toVar();
      const d = cell.add(corner(mod(i.add(cell).add(period), period).add(seed))).sub(f).toVar();
      nearest.assign(min(nearest, dot(d, d)));
    });
  });
  return sqrt(nearest).oneMinus();
}, { p: 'vec2', period: 'float', seed: 'float', return: 'float' });

function octaves(noise: Node, position: Node, period: number, count: number, seed: number, gain = 0.5): Node {
  let sum: Node = float(0);
  let total = 0;
  for (let k = 0; k < count; k++) {
    const scale = period * 2 ** k;
    sum = sum.add(noise(position.mul(scale), float(scale), float(seed + k * 17)).mul(gain ** k));
    total += gain ** k;
  }
  return sum.div(total);
}

/**
 * Ruido de las nubes, dibujado una sola vez en una imagen que se repite sin costura: leerla cuesta
 * mucho menos que calcularlo por píxel, y sus versiones reducidas evitan el grano a lo lejos.
 * R = masas (manchas de Perlin infladas con bultos), G = borde de coliflor, B = velo alto
 * rizado, A = dónde hay bancos y dónde claros.
 */
export function bakeCloudNoise(renderer: THREE.WebGPURenderer, size: number): THREE.Texture {
  const target = new THREE.RenderTarget(size, size, {
    type: THREE.HalfFloatType,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: true,
    depthBuffer: false,
  });
  const material = new THREE.NodeMaterial();
  material.name = 'cloud-noise';
  material.depthTest = false;
  material.depthWrite = false;
  material.fragmentNode = Fn(() => {
    const p = uv().toVar();
    const warp = vec2(octaves(gradientNoise, p, 4, 3, 101), octaves(gradientNoise, p, 4, 3, 211)).toVar();
    const q = p.add(warp.mul(0.035)).toVar();
    const mass = octaves(gradientNoise, q, 6, 6, 3).mul(0.5).add(0.5);
    const billow = octaves(billowNoise, q, 12, 3, 47);
    const shape = mass.mul(0.72).add(billow.mul(0.28));
    const detail = octaves(billowNoise, p.add(warp.mul(0.02)), 14, 4, 83, 0.6);
    const veil = octaves(gradientNoise, p.mul(vec2(1, 2)).add(warp.mul(0.12)), 6, 6, 131, 0.62).mul(0.5).add(0.5);
    const banks = octaves(gradientNoise, p, 3, 3, 167).mul(0.5).add(0.5);
    return vec4(shape, detail, veil, banks);
  })();
  const previous = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  new THREE.QuadMesh(material).render(renderer);
  renderer.setRenderTarget(previous);
  material.dispose();
  return target.texture;
}

export function cloudUniforms(noise: THREE.Texture) {
  return {
    noise: sharedTexture(noise),
    time: shared(0),
    /** Fracción del cielo cubierta por las nubes bajas y por el velo alto. */
    coverage: shared(new THREE.Vector2()),
    /** Luz del sol que devuelve una nube, luz del cielo que la rodea y la que le llega desde abajo. */
    sun: shared(new THREE.Color()),
    ambient: shared(new THREE.Color()),
    below: shared(new THREE.Color()),
  };
}

/**
 * Nubes de un cielo húmedo: cúmulos y estratocúmulos con espesor (se recorren unos pocos cortes
 * entre la base y el tope: de abajo se ve la base gris, y de lado, las cimas iluminadas) y encima
 * un velo alto y delgado. Devuelve el cielo `behind` ya tapado por ellas y, en el alfa, cuánto deja
 * ver el sol. `sky` es el cielo despejado en esa dirección. `pixel` es el tamaño angular del píxel; `ahead`, el coseno hacia el sol.
 */
export function cloudShading(u: ReturnType<typeof cloudUniforms>, cfg: CloudConfig, size: number) {
  const { low, high } = cfg;
  /** Lee el ruido en el punto `p` (km); `texelsPerPixel` evita el grano sin derivadas (van dentro de un `If`). */
  const read = (p: Node, tile: number, footprint: Node): Node => u.noise.sample(p.div(tile)).level(max(log2(footprint.mul(size / tile)), 0));

  return (direction: Node, sunDirection: Node, ahead: Node, pixel: Node, sky: Node, behind: Node): Node => {
    // Distancia a cada altura; la curvatura evita que las nubes del horizonte se estiren en rayas.
    const slant = float(1).div(max(direction.y, 0).add(cfg.curvature)).toVar();
    const eye = cameraPosition.xz.mul(1e-3).toVar();
    const ground = direction.xz.mul(slant).toVar();
    const spread = pixel.mul(slant).mul(sqrt(slant)).toVar();
    // Hacia el sol, en el plano de las nubes (con el sol bajo el corrimiento tiene un tope).
    const toSun = sunDirection.xz.div(max(sunDirection.y, 0.3)).toVar();
    const forward = clamp(float(0.51).div(pow(float(1.49).sub(ahead.mul(1.4)), 1.5)), 0, 3).toVar();

    // Nubes bajas.
    const drift = vec2(...low.wind).mul(u.time).mul(1e-3).toVar();
    const footprint = spread.mul(low.base).toVar();
    const middle = eye.add(drift).add(ground.mul(low.base + low.thickness * 0.4)).toVar();
    const banks = read(middle, low.banks.tile, footprint).a.sub(0.5).mul(low.banks.amount);
    const cover = u.coverage.x.add(banks).toVar();
    const threshold = mix(low.threshold[0], low.threshold[1], cover).toVar();
    const detail = read(middle.mul(vec2(1, -1)).add(drift.mul(0.6)), low.detail.tile, footprint).g.oneMinus().mul(low.detail.amount).toVar();
    // Cuánta nube hay en el camino del sol: la del lado de la luz da sombra a esta.
    const sunward = read(middle.add(toSun.mul(low.thickness * 0.5)), low.tile, footprint.add(low.softness)).r.sub(threshold).toVar();

    // Lejos los cortes se verían como láminas sueltas: se juntan para que no se separen más que `reach` km.
    const thickness = min(float(low.reach).div(max(length(ground), 1e-3)), low.thickness).toVar();
    const through = float(1).toVar();
    const light = float(0).toVar();
    const lift = float(0).toVar();
    repeat(low.steps, (k) => {
      const h = float((k + 0.5) / low.steps);
      const p = eye.add(drift).add(ground.mul(h.mul(thickness).add(low.base)));
      // Base plana y cima redonda: solo las masas densas llegan arriba.
      const body = read(p, low.tile, footprint).r.sub(threshold).sub(detail.mul(h.mul(0.7).add(0.3))).sub(h.mul(h).mul(low.dome)).toVar();
      const alpha = exp(max(body, 0).mul(low.density / low.steps).negate()).oneMinus().toVar();
      const shade = max(sunward, 0).mul(h.oneMinus().mul(0.75).add(0.25)).add(max(body, 0).mul(0.6)).add(detail.mul(low.relief)).mul(low.shadow).add(1);
      const weight = through.mul(alpha).toVar();
      light.addAssign(weight.div(shade));
      lift.addAssign(weight.mul(h));
      through.mulAssign(alpha.oneMinus());
    });
    const covered = max(through.oneMinus(), 1e-4).toVar();
    light.divAssign(covered);
    lift.divAssign(covered);
    // Contraluz: el borde delgado deja pasar la luz del sol que tiene detrás.
    const rim = through.mul(covered).mul(4).mul(forward).mul(cfg.silver);
    const lowColor = u.sun.mul(mix(cfg.shade, 1, light).add(rim)).add(u.ambient.mul(lift.mul(0.5).add(0.5))).add(u.below).toVar();

    // Velo alto, visto a través de los claros.
    const above = eye.add(vec2(...high.wind).mul(u.time).mul(1e-3)).add(ground.mul(high.base)).toVar();
    const highPrint = spread.mul(high.base).toVar();
    const veil = read(above, high.tile, highPrint).b.mul(0.65).add(read(above.mul(vec2(-1, 1)), high.tile * 0.37, highPrint).b.mul(0.35)).toVar();
    const highThreshold = mix(high.threshold[0], high.threshold[1], u.coverage.y);
    const highAlpha = smoothstep(highThreshold, highThreshold.add(high.softness), veil).mul(high.opacity).toVar();
    const highColor = u.sun.mul(float(0.8).add(forward.mul(cfg.silver))).add(u.ambient).add(u.below);

    // El aire húmedo entre medio: las lejanas se disuelven en el color del horizonte.
    const clear = (km: number): Node => exp(slant.mul(-km / cfg.visibility));
    const color = mix(behind, mix(sky, highColor, clear(high.base)), highAlpha).toVar();
    const lowAlpha = covered.mul(smoothstep(0, cfg.horizonFade, direction.y)).toVar();
    return vec4(mix(color, mix(sky, lowColor, clear(low.base)), lowAlpha), lowAlpha.oneMinus().mul(highAlpha.oneMinus()));
  };
}
