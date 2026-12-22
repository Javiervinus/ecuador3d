import * as THREE from 'three/webgpu';
import game from '../../../config/game.json';
import file from '../../../config/statues.json';
import { nightLight } from '../nightLight';
import { type Surface, SurfaceMaterial } from '../surfaceMaterial';
import { type Node, sharedTexture, tsl } from '../tsl';

const { Fn, abs, attribute, cos, float, floor, int, max, mix, mod, positionGeometry, select, sin, smoothstep, transformNormalToView, uv, varying, vec3, vec4 } = tsl;

const TAU = Math.PI * 2;

/**
 * Lo que trae cada vértice además de su lugar (pipeline/build_statues.ts): capa del dibujo (2 bits), si va
 * espejado (1), si es de mármol (1) y su giro (12).
 */
const place = Fn(() => {
  const code = floor(attribute('aPlace', 'vec4').w.mul(65535).add(0.5)).toVar();
  const turn = floor(code.div(16)).mul(TAU / 4096).toVar();
  return vec4(mod(code, 16), cos(turn), sin(turn), 0);
})();
const vPlace = varying(place).setInterpolation('flat', 'either');

/**
 * Bronces ya hechos de un monumento, con sus adornos de mármol: la forma fina está en el dibujo (rgb, la normal en
 * el marco de la pieza; alfa, cuánto cielo le llega). `min` y `size`: la caja de la malla (m), que la
 * agranda su matriz.
 */
export class BronzeMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'BronzeMaterial';
  }

  constructor(private readonly relief: THREE.Texture, private readonly min: number[], private readonly size: number[]) {
    super({ roughness: 1, metalness: 1 });
    this.name = 'bronze';
    this.metalnessNode = select(vPlace.x.greaterThan(7.5), float(0), float(file.look.metalness));
  }

  protected surface(): Surface {
    const { look } = file;
    const [bronze, patina, stone] = [look.bronze, look.patina, look.stone].map((c) => new THREE.Color(c)).map((c) => vec3(c.r, c.g, c.b));
    const vHeight = varying(positionGeometry.y.mul(this.size[1]).add(this.min[1]));
    const kind = vPlace.x.toVar();
    const marble = kind.greaterThan(7.5).toVar();
    const texel = sharedTexture(this.relief).sample(uv()).depth(int(mod(kind, 4).add(0.5))).toVar();
    const n = texel.xyz.mul(2).sub(1).toVar();
    n.z.assign(select(mod(kind, 8).greaterThan(3.5), n.z.negate(), n.z));
    // En el marco del monumento, que está de pie: su `y` es cuánto mira al cielo.
    const turned = vec3(n.x.mul(vPlace.y).sub(n.z.mul(vPlace.z)), n.y, n.x.mul(vPlace.z).add(n.z.mul(vPlace.y))).normalize().toVar();
    // Al mármol le rebota luz también en lo hondo.
    const open = select(marble, mix(look.stoneOpen, 1, texel.a), texel.a).toVar();
    // La pátina clara se queda en los huecos y donde da la lluvia; las aristas las pule la gente.
    const wet = smoothstep(0.2, 0.95, turned.y).mul(look.rain).add(smoothstep(0.75, 0.25, open).mul(look.hollow)).min(1).toVar();
    const color = select(marble, stone.mul(mix(look.stoneShade, 1, open)), mix(bronze, patina, wet));
    // De noche los reflectores alumbran la columnata, su remate bastante menos, y las estatuas quedan a contraluz.
    const { flood } = look;
    const light = new THREE.Color(flood.color);
    const [up, side, down] = game.monuments.flood.aim;
    const aim = max(turned.y, 0).mul(up).add(abs(turned.y).oneMinus().mul(side)).add(max(turned.y.negate(), 0).mul(down));
    const level = select(marble, select(vHeight.greaterThan(flood.crownFrom), float(flood.crown), float(flood.marble)), float(flood.bronze));
    return {
      color,
      roughness: select(marble, float(look.stoneRoughness), mix(look.roughness[0], look.roughness[1], wet)),
      emissive: color.mul(vec3(light.r, light.g, light.b)).mul(level).mul(aim).mul(open).mul(nightLight.uLightsOn),
      normal: transformNormalToView(turned.mul(vec3(...this.size))).normalize(),
      ambient: ({ indirectDiffuse, indirectSpecular }: { indirectDiffuse: Node; indirectSpecular: Node }) => {
        indirectDiffuse.mulAssign(open);
        indirectSpecular.mulAssign(open);
      },
    };
  }
}
