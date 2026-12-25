import * as THREE from 'three/webgpu';
import config from '../../../config/pavement.json';
import { lighting } from '../lightingUniforms';
import { nightLight } from '../nightLight';
import { type Node, tsl } from '../tsl';
import { repeatUpTo } from '../unroll';
import { lampAt, lampTint, wallAt, wallsAround, wetLight } from '../wetLight';

const { Fn, If, atan, cameraPosition, dot, exp, float, int, inverseSqrt, length, luminance, max, min, mix, normalize, normalWorldGeometry, positionWorld, smoothstep, step, vec2, vec3 } = tsl;
export const { film } = config.rain;
const { puddle, lamps, horizon } = config.rain;

/** El agua llena los poros: el suelo se ve más oscuro y más liso (`wet` pasa de 1 en la orilla empapada de un charco: más oscura, no más lisa). */
export const soakShade = (wet: Node, pool: Node): Node => mix(mix(1, film.shade, wet), puddle.shade, pool);
export const soakRoughness = (dry: Node, wet: Node, pool: Node): Node => mix(mix(dry, film.roughness, min(wet, 1)), puddle.roughness, pool);

/** Cuánta agua lleva lo que mira al cielo; `open` = 0 bajo techo. */
const rained = (share: number, open: Node | number = 1): Node => normalWorldGeometry.y.smoothstep(0.7, 0.95).mul(lighting.uWet).mul(share).mul(open);

/** Moja un piso que no lleva charcos (adoquín, tableros de puente, veredas con baldosa). */
export const soak = (color: Node, roughness: Node, share: number, open?: Node): { color: Node; roughness: Node } => {
  const wet = rained(share, open).toVar();
  return { color: color.mul(soakShade(wet, 0)), roughness: soakRoughness(roughness, wet, 0) };
};

/** El destello de un farol en el suelo mojado, visto desde un punto. Función del shader: se llama una vez por farol y se escribe una sola vez. */
const lampGlint = Fn(([lamp, tint, at, toEye, ahead, lean, slope, scale]: Node[]) => {
  const toLamp = lamp.xyz.sub(at).toVar();
  const far2 = dot(toLamp, toLamp).toVar();
  // La cara del agua que devuelve esa luz a la cámara: qué tan inclinada, a lo largo y a lo ancho.
  const half = normalize(toLamp.mul(inverseSqrt(far2)).add(toEye)).toVar();
  const rise = max(half.y, 0.2).toVar();
  const tilt = half.xz.div(rise).sub(lean).toVar();
  const miss = vec2(dot(tilt, ahead), tilt.x.mul(ahead.y).sub(tilt.y.mul(ahead.x))).div(slope).toVar();
  const light = lamp.w.mul(scale).mul(exp(dot(miss, miss).mul(-0.5))).div(rise.pow(4).mul(far2));
  const fresnel = dot(half, toEye).oneMinus().pow(5).mul(0.98).add(0.02);
  return tint.mul(min(light, puddle.brightest)).mul(fresnel).mul(step(0, toLamp.y));
}, { lamp: 'vec4', tint: 'vec3', at: 'vec3', toEye: 'vec3', ahead: 'vec2', lean: 'vec2', slope: 'vec2', scale: 'float', return: 'vec3' });

/**
 * Los faroles reflejados en el suelo mojado, sin dibujar nada otra vez: el destello de cada uno, con la
 * fórmula del reflejo en el río (world/waterGlints.ts). `slope`: cuánto se inclina el agua hacia quien mira y
 * hacia los costados. Al ras, un poco de inclinación devuelve la luz desde muy lejos a lo largo y desde muy
 * cerca a lo ancho: sale la franja larga y angosta que viene hacia quien mira. Con tope en lo que brilla la
 * propia luminaria. Se suma a los reflejos del cielo: en un charco, el post-proceso cambia los dos por la
 * imagen de verdad (render/post.ts).
 */
export const lampReflection = (normal: Node, wet: Node, pool: Node): Node =>
  Fn(() => {
    const out = vec3(0).toVar();
    // El pasto se moja, pero no guarda agua lisa encima: con menos de `mirror` no hay espejo.
    const water = max(wet.mul(film.shine).mul(smoothstep(film.mirror[0], film.mirror[1], wet)), pool).mul(nightLight.uLightsOn).toVar();
    If(water.greaterThan(0.01), () => {
      const toEye = normalize(cameraPosition.sub(positionWorld)).toVar();
      const ahead = normalize(toEye.xz).toVar();
      const up = normalize(mix(normal, vec3(0, 1, 0), lamps.calm)).toVar();
      const lean = up.xz.div(up.y).toVar();
      const slope = mix(vec2(film.slope[0], film.slope[1]), vec2(puddle.slope[0], puddle.slope[1]), pool).toVar();
      const scale = float(1 / (8 * Math.PI)).div(slope.x.mul(slope.y).mul(max(dot(up, toEye), lamps.lowest))).toVar();
      repeatUpTo(lamps.most, wetLight.uLamps, (k) => {
        out.addAssign(lampGlint(lampAt(int(k)), lampTint(int(k)), positionWorld, toEye, ahead, lean, slope, scale));
      });
      out.mulAssign(water);
      // Donde se juntan muchas franjas (una avenida entera de frente), la suma no blanquea el suelo.
      out.divAssign(luminance(out).div(mix(film.brightest, puddle.brightest, pool)).add(1));
    });
    return out;
  })();

/** Lo mismo en un piso sin charcos que mira al cielo (tableros de puente). */
export const lampSheen = (share: number): Node => lampReflection(normalWorldGeometry, rained(share), float(0));

const facade = new THREE.Color(horizon.tint);

/**
 * Cuánto cambia el cielo que refleja el suelo mojado por las fachadas que lo tapan: el reflejo sigue el mismo
 * rumbo de la vista, así que basta saber, por rumbo, qué tan alta es la que se levanta detrás. Con forma en
 * los charcos; en la capa fina, que dispersa, apenas una sombra sin bordes, juntando los rumbos de al lado.
 */
export const facadeReflection = (wet: Node, pool: Node): Node =>
  Fn(() => {
    const seen = float(0).toVar();
    const thin = wet.min(1).mul(horizon.film).toVar();
    If(max(thin, pool).greaterThan(0.01), () => {
      const view = positionWorld.sub(cameraPosition).toVar();
      const flat = max(length(view.xz), 0.5).toVar();
      const turn = atan(view.z, view.x).div(2 * Math.PI).add(1).toVar();
      /** Cuánto de lo que se refleja aquí es esa fachada, con el borde de `soft` de alto. */
      const covers = (wall: Node, soft: number): Node =>
        smoothstep(-soft, soft, max(wall.x.sub(positionWorld.y).div(max(wall.y.sub(flat), 2)), horizon.low).add(view.y.div(flat)));
      const spread = float(0).toVar();
      for (const { wall, weight } of wallsAround(turn)) spread.addAssign(covers(wall, horizon.soft[0]).mul(weight));
      seen.assign(mix(spread.mul(thin), covers(wallAt(turn).toVar(), horizon.soft[1]), pool));
    });
    return mix(vec3(1), vec3(facade.r, facade.g, facade.b), seen);
  })();
