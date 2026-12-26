import config from '../../../config/pavement.json';
import { type Node, once, tsl } from '../tsl';
import type { GroundValues } from '../materials';
import { finishLayer, finishLook, linear, type Skin } from './pavement';

const { Fn, If, abs, add, clamp, dot, floor, fract, int, max, mix, mul, select, smoothstep, step, sqrt, sub, vec2, vec3 } = tsl;

const lum = (v: Node): Node => dot(v, vec3(0.2126, 0.7152, 0.0722));

/** Cuánto verde y cuánta tierra tiene un color de la foto. */
const chroma = (c: Node): { green: Node; soil: Node } => {
  const s = sqrt(max(c, 0.0)).toVar();
  const sum = max(s.r.add(s.g).add(s.b), 1e-3).toVar();
  return { green: mul(2.0, s.g).sub(s.r).sub(s.b).div(sum), soil: s.r.sub(s.b).div(sum) };
};

/** El verde de la foto se vuelve azulado y brillante con la luz del juego: se acerca al del pasto de cerca, con su misma claridad. */
export const fieldGreen = (photo: Node, low: number, high: number): Node => {
  const grass = linear(config.ground.grass.color);
  return mix(photo, grass.mul(lum(photo).div(lum(grass))), smoothstep(low, high, chroma(photo).green).mul(config.ground.fieldShare));
};

/**
 * Suelo fuera de las calles. De lejos es la foto satelital; de cerca la foto (borrosa, sin los carros ni
 * las sombras que trae) solo decide si ahí hay pasto, tierra o cemento y le da el tono.
 */
export const groundShading = once((values: GroundValues) => {
  const { uGroundClass } = values;
  const G = config.ground;
  const [greenLow, greenHigh, soilLow, soilHigh] = uGroundClass.value.toArray();

  const gyeGroundHash = Fn(([p]: Node[]) => {
    const p3 = fract(vec3(p.xyx).mul(0.1031)).toVar();
    p3.addAssign(dot(p3, p3.yzx.add(33.33)));
    return fract(p3.x.add(p3.y).mul(p3.z));
  }, { p: 'vec2', return: 'float' });

  const gyeGroundNoise = Fn(([p]: Node[]) => {
    const i = floor(p).toVar();
    const f = fract(p).toVar();
    f.assign(f.mul(f).mul(sub(3.0, mul(2.0, f))));
    return mix(mix(gyeGroundHash(i), gyeGroundHash(i.add(vec2(1.0, 0.0))), f.x), mix(gyeGroundHash(i.add(vec2(0.0, 1.0))), gyeGroundHash(i.add(vec2(1.0, 1.0))), f.x), f.y);
  }, { p: 'vec2', return: 'float' });

  /**
   * Color del suelo; `piece` es de qué es toda la pieza (formats/pieces.ts → `pieceValue`): solo donde no se
   * sabe (un campo) decide la foto. Escribe `skin` con su material, `green` y `near` (0 = manda la foto).
   */
  const groundCover = (photo: Node, blurred: Node, piece: Node, local: Node, dist: Node, green: Node, near: Node, skin: Skin): Node => {
    const field = fieldGreen(photo, greenLow, greenHigh);
    const out = field.toVar();
    green.assign(smoothstep(greenLow, greenHigh, chroma(photo).green));
    near.assign(sub(1.0, smoothstep(G.near.start, G.near.end, dist)));
    If(near.greaterThan(0.0), () => {
      const c = chroma(blurred);
      const big = gyeGroundNoise(local.div(6.0)).toVar();
      const mid = gyeGroundNoise(local.div(1.7).add(11.0)).toVar();
      const small = gyeGroundNoise(local.div(0.35).add(5.0)).toVar();
      const rag = mid.mul(0.6).add(small.mul(0.4)).sub(0.5).mul(G.edge).toVar();
      // El borde entre dos suelos es una mancha, no un degradado.
      const grass = smoothstep(0.47, 0.53, smoothstep(tsl.float(greenLow * 0.4), greenHigh * 0.8, c.green).add(rag)).toVar();
      const dirt = smoothstep(0.45, 0.55, smoothstep(tsl.float(soilLow * 0.7), soilHigh * 0.75, c.soil).add(rag)).mul(sub(1.0, grass)).toVar();
      const kind = floor(abs(piece).sub(0.5)).toVar();
      grass.assign(select(kind.lessThan(0.5), grass, step(2.5, kind)));
      dirt.assign(select(kind.lessThan(0.5), dirt, step(1.5, kind).mul(step(kind, 2.5))));
      const cover = mix(linear(G.cement.color), linear(G.dirt.color), dirt).toVar();
      const blades = mix(vec3(1.0), vec3(1.25, 1.1, 0.75), smoothstep(0.45, 0.8, big));
      // El pasto de un parque se seca donde la foto trae tierra.
      const dry = step(3.5, kind).mul(smoothstep(tsl.float(soilLow * 0.7), soilHigh, c.soil.add(mid.sub(0.5).mul(0.1)))).toVar();
      const blade = mix(linear(G.grass.color).mul(blades), linear(G.dryGrass), dry);
      cover.assign(mix(cover, blade.mul(add(0.75, small.mul(0.5))), grass));
      cover.mulAssign(add(1.0, big.sub(0.5).mul(0.3)).mul(add(1.0, mid.sub(0.5).mul(0.2))));
      // La foto da el tono general de la cuadra, dentro de un rango: sus sombras no pasan.
      const gain = clamp(lum(blurred).div(max(lum(cover), 0.01)), G.photoRange[0], G.photoRange[1]);
      cover.mulAssign(mix(1.0, gain, G.photoShare));
      out.assign(mix(field, cover, near));
      green.assign(mix(green, grass, near));
      skin.layer.assign(int(finishLayer(G.cement)));
      skin.look.assign(finishLook(G.cement));
      If(dirt.greaterThan(0.5), () => {
        skin.layer.assign(int(finishLayer(G.dirt)));
        skin.look.assign(finishLook(G.dirt));
      });
      If(grass.greaterThan(0.5), () => {
        skin.layer.assign(int(finishLayer(G.grass)));
        skin.look.assign(finishLook(G.grass));
      });
      skin.look.x.mulAssign(near);
      skin.look.y.mulAssign(near);
      const { cement, dirt: mud, grass: lawn, open } = config.rain.film;
      skin.film.assign(mix(open, mix(mix(cement, mud, dirt), lawn, grass), near));
    });
    return out;
  };

  return { groundCover };
});
