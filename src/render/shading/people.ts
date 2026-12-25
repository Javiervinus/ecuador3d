import * as THREE from 'three/webgpu';
import config from '../../../config/people.json';
import { instanceOrigin, instanceVector } from '../three/instancing';
import { type Surface, SurfaceMaterial } from '../surfaceMaterial';
import { type Node, sharedTexture, tsl } from '../tsl';

const { Fn, If, abs, attribute, clamp, dot, float, int, interleavedGradientNoise, ivec2, max, min, mix, normalLocal, positionGeometry, screenCoordinate, smoothstep, step, textureLoad, uint, uvec4, varyingProperty, vec2, vec3, vec4 } = tsl;

/** Atributos por persona (los escribe world/people.ts en cada cuadro). */
export const PEOPLE_ATTRIBUTES = [
  /** cuadro de la animación, el otro cuadro con el que se mezcla, cuánto de ese otro y cuánto se ve (tramado) */
  'aPose',
  /** primera esquina y cuántas tiene, primera capa de sus texturas y qué lleva consigo (0 nada) */
  'aSource',
  /** color de la prenda de arriba (rojo negativo: la suya) y tono de piel */
  'aTop',
  /** color de la prenda de abajo y, en un solo número, el de la mochila o la funda que lleva (0xRRGGBB) */
  'aBottom',
] as const;
export type PeopleAttribute = (typeof PEOPLE_ATTRIBUTES)[number];

/** Ancho de las texturas de datos: potencia de dos, para leerlas por índice. */
export const DATA_WIDTH_BITS = 11;

export interface PeopleTextures {
  /** Ocho enteros por vértice, en dos texeles. */
  vertices: THREE.DataTexture;
  /** Qué vértice va en cada esquina de cada triángulo, cuatro por texel. */
  corners: THREE.DataTexture;
  /** Una columna por cuadro de animación y tres filas por hueso. */
  bones: THREE.DataTexture;
  color: THREE.Texture;
}

const [aPose, aSource, aTop, aBottom] = PEOPLE_ATTRIBUTES.map((name) => attribute(name, 'vec4'));

/** Coordenadas en el dibujo, capa y si es de lo que cubre las piernas. */
const vSkin = varyingProperty('vec4', 'vPersonSkin');
/** Qué parte es: 0 cuerpo, 1 cabeza, 2 pelo suelto, 3 lo que lleva (de color liso, en vPersonSkin.xyz). */
const vPart = varyingProperty('float', 'vPersonPart');

const texelOf = (map: THREE.Texture, i: Node): Node => textureLoad(map, ivec2(int(i.bitAnd(uint((1 << DATA_WIDTH_BITS) - 1))), int(i.shiftRight(uint(DATA_WIDTH_BITS)))));
const low = (v: Node): Node => float(v.bitAnd(uint(0xffff))).div(65535);
const high = (v: Node): Node => float(v.shiftRight(uint(16))).div(65535);
const byte = (v: Node, k: number): Node => v.shiftRight(uint(k * 8)).bitAnd(uint(0xff));

/**
 * Coloca un vértice: la malla de todas las personas es una lista de números (0, 1, 2…), y de qué persona
 * y nivel de detalle es cada triángulo lo dice la instancia. Así cualquier mezcla de gente es un solo dibujo.
 */
function placeVertex(textures: PeopleTextures, box: { min: number[]; size: number }, drawn: boolean): Node {
  return Fn(() => {
    // Lo que sobra de la lista repite la última esquina: triángulos sin área.
    const corner = uint(min(positionGeometry.x, aSource.y.sub(1)).add(aSource.x).add(0.5)).toVar();
    const four = uvec4(texelOf(textures.corners, corner.shiftRight(uint(2)))).toVar();
    const vertex = four.element(int(corner.bitAnd(uint(3)))).mul(uint(2)).toVar();
    const a = uvec4(texelOf(textures.vertices, vertex)).toVar();
    const b = uvec4(texelOf(textures.vertices, vertex.add(uint(1)))).toVar();
    const rest = vec3(low(a.x), high(a.x), low(a.y)).mul(box.size).add(vec3(...box.min)).toVar();

    const rows = Array.from({ length: 3 }, () => vec4(0).toVar());
    const pose = (frame: Node, share: Node): void => {
      const x = int(frame.add(0.5)).toVar();
      for (let k = 0; k < 4; k++) {
        const weight = float(byte(b.y, k)).div(255).mul(share).toVar();
        If(weight.greaterThan(0), () => {
          const y = int(byte(b.x, k)).mul(3).toVar();
          rows.forEach((row, r) => row.addAssign(textureLoad(textures.bones, ivec2(x, y.add(r))).mul(weight)));
        });
      }
    };
    // Lo que no lleva queda sin huesos: plegado en un punto.
    const kind = a.w.shiftRight(uint(3)).toVar();
    const held = step(abs(float(kind).sub(aSource.w)), 0.5).add(step(float(kind), 0.5)).min(1).toVar();
    pose(aPose.x, aPose.z.oneMinus().mul(held));
    If(aPose.z.greaterThan(0), () => pose(aPose.y, aPose.z.mul(held)));
    const turn = (v: Node): Node => vec3(...rows.map((row) => dot(row, v)));

    if (drawn) {
      const o = vec2(float(byte(a.y, 2)), float(byte(a.y, 3))).div(255).mul(2).sub(1).toVar();
      const z = abs(o.x).add(abs(o.y)).oneMinus().toVar();
      const fold = max(z.negate(), 0).toVar();
      const n = vec3(o.x.sub(fold.mul(step(0, o.x).mul(2).sub(1))), o.y.sub(fold.mul(step(0, o.y).mul(2).sub(1))), z).toVar();
      normalLocal.assign(instanceVector(turn(vec4(n, 0))).normalize());
      const part = float(a.w.bitAnd(uint(3))).toVar();
      const tint = uint(aBottom.w.add(0.5)).toVar();
      const plain = vec3(...[0, 1, 2].map((k) => float(byte(a.z, k)).div(255))).mul(mix(vec3(1), vec3(...[2, 1, 0].map((k) => float(byte(tint, k)).div(255))), step(3.5, float(kind))));
      const lower = float(a.w.shiftRight(uint(2)).bitAnd(uint(1)));
      vSkin.assign(mix(vec4(low(a.z), high(a.z), aSource.z.add(part), lower), vec4(plain, 0), step(2.5, part)));
      vPart.assign(part);
    }
    return instanceVector(turn(vec4(rest, 1))).add(instanceOrigin);
  })();
}

/**
 * Peatones realistas (Microsoft Rocketbox): todos comparten material, malla y texturas, con una capa de
 * color por parte. En el alfa del cuerpo viene qué es piel (0) y qué es tela que se puede teñir (1).
 */
export class PeopleMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'PeopleMaterial';
  }

  constructor(private readonly textures: PeopleTextures, box: { min: number[]; size: number }) {
    super({ metalness: 0, side: THREE.DoubleSide }, { cuts: true });
    this.name = 'people';
    this.positionNode = placeVertex(textures, box, true);
    this.castShadowPositionNode = placeVertex(textures, box, false);
  }

  protected surface(): Surface {
    const { roughness } = config.look;
    const texel = sharedTexture(this.textures.color).sample(vSkin.xy).depth(int(vSkin.z.add(0.5))).toVar();
    const body = step(vPart, 0.5).toVar();
    const carried = step(2.5, vPart).toVar();
    const loose = step(1.5, vPart).mul(carried.oneMinus()).toVar();

    // Se ve o no según el tramado: al cambiar de nivel se funden los dos, sin salto.
    const noise = interleavedGradientNoise(screenCoordinate.xy).toVar();
    const share = aPose.w;
    const gone = mix(step(noise.add(share), 0), step(share, noise), step(0, share));
    gone.greaterThan(0.5).or(loose.greaterThan(0.5).and(texel.a.lessThan(0.45))).discard();

    const cloth = smoothstep(0.62, 0.9, texel.a).mul(body).toVar();
    const bare = mix(float(1), clamp(texel.a.mul(-2.4).add(1.1), 0, 1), body).mul(loose.oneMinus()).mul(carried.oneMinus()).toVar();
    const dye = mix(aTop.rgb, aBottom.rgb, step(0.5, vSkin.w)).toVar();
    const shade = dot(texel.rgb, vec3(0.2126, 0.7152, 0.0722));
    const person = mix(texel.rgb, min(dye.mul(shade), 0.92), cloth.mul(step(0, dye.r))).mul(mix(float(1), aTop.w, bare));
    const color = mix(person, vSkin.xyz.mul(vSkin.xyz), carried);
    return { color, roughness: mix(mix(float(roughness.cloth), roughness.skin, bare), roughness.hair, loose.add(carried)) };
  }
}
