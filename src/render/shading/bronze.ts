import * as THREE from 'three/webgpu';
import { look } from '../../../config/rotonda.json';
import { nightLight } from '../nightLight';
import { type Surface, SurfaceMaterial } from '../surfaceMaterial';
import { type Node, sharedTexture, tsl } from '../tsl';

const { Fn, If, abs, attribute, cos, dot, float, floor, fract, fwidth, int, max, min, mix, mod, normalGeometry, positionGeometry, select, sin, smoothstep, transformNormalToView, uv, varying, vec3, vec4 } = tsl;

const TAU = Math.PI * 2;
/** El valor de la capa que dice «sin dibujo»: lo de color liso. */
const PLAIN = 3;

/**
 * Qué es cada vértice (pipeline/sculpture/build_rotonda.ts), en 16 bits: la capa de su dibujo (2 bits), y si es un bronce o un
 * adorno de mármol, si va espejado (1), si es de mármol (1) y su giro (12); si es de color liso, su color en la
 * paleta (6) y su tono (6).
 */
const vPiece = varying(
  Fn(() => {
    const code = floor(attribute('aPiece', 'vec4').w.mul(65535).add(0.5)).toVar();
    const turn = floor(code.div(16)).mul(TAU / 4096).toVar();
    const plain = mod(code, 4).greaterThan(PLAIN - 0.5);
    return select(plain, vec4(PLAIN, mod(floor(code.div(16)), 64), floor(code.div(1024)).div(63), 0), vec4(mod(code, 16), cos(turn), sin(turn), 0));
  })(),
).setInterpolation('flat', 'either');

const hash = Fn(([p]: Node[]) => {
  const q = fract(p.mul(0.3183099).add(0.1)).mul(17).toVar();
  return fract(q.x.mul(q.y).mul(q.z).mul(q.x.add(q.y).add(q.z)));
}, { p: 'vec3', return: 'float' });
const noise = Fn(([p]: Node[]) => {
  const i = floor(p).toVar();
  const f = fract(p).toVar();
  f.assign(f.mul(f).mul(f.mul(-2).add(3)));
  const at = (x: number, y: number, z: number): Node => hash(i.add(vec3(x, y, z)));
  const side = (z: number): Node => mix(mix(at(0, 0, z), at(1, 0, z), f.x), mix(at(0, 1, z), at(1, 1, z), f.x), f.y);
  return mix(side(0), side(1), f.z);
}, { p: 'vec3', return: 'float' });

const paint = (hex: string): Node => {
  const c = new THREE.Color(hex);
  return vec3(c.r, c.g, c.b);
};

/**
 * Un monumento ya hecho: bronces y adornos de mármol, con la forma fina en su dibujo (rgb, la normal en el marco de la
 * pieza; alfa, cuánto cielo le llega), y piezas de color liso, la primera de la paleta de mármol veteado. `min` y
 * `size`: la caja de la malla (m), que la agranda su matriz.
 */
export class BronzeMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'BronzeMaterial';
  }

  constructor(
    private readonly relief: THREE.Texture,
    private readonly palette: Node,
    private readonly box: { min: number[]; size: number[] },
    thin: boolean,
  ) {
    super({ roughness: 1, metalness: 1, side: thin ? THREE.DoubleSide : THREE.FrontSide });
    this.name = 'bronze';
    const kind = vPiece.x;
    this.metalnessNode = select(kind.greaterThan(7.5).or(mod(kind, 4).greaterThan(PLAIN - 0.5)), float(0), float(look.metalness));
  }

  protected surface(): Surface {
    const { veins: V, lamps: L } = look;
    const { min: low, size } = this.box;
    const kind = vPiece.x.toVar();
    const plain = mod(kind, 4).greaterThan(PLAIN - 0.5).toVar();
    const marble = kind.greaterThan(7.5).toVar();
    const at = varying(positionGeometry.mul(vec3(...size)).add(vec3(...low))).toVar();
    const pair = uv().toVar();

    const texel = sharedTexture(this.relief).sample(pair).depth(int(min(mod(kind, 4), 2).add(0.5))).toVar();
    const n = texel.xyz.mul(2).sub(1).toVar();
    n.z.assign(select(mod(kind, 8).greaterThan(3.5), n.z.negate(), n.z));
    // Cuánto mira al cielo y a los lados, en el marco del monumento, que está de pie.
    const turned = vec3(n.x.mul(vPiece.y).sub(n.z.mul(vPiece.z)), n.y, n.x.mul(vPiece.z).add(n.z.mul(vPiece.y))).normalize().mul(vec3(...size));
    const normal = select(plain, varying(normalGeometry), turned).toVar();
    // Al mármol le rebota luz también en lo hondo.
    const open = select(plain, pair.y, select(marble, mix(look.bounce, 1, texel.a), texel.a)).toVar();

    const color = vec3(0).toVar();
    const rough = float(look.plainRoughness).toVar();
    const glow = float(0).toVar();
    If(plain, () => {
      color.assign(this.palette.element(int(vPiece.y.add(0.5))));
      glow.assign(pair.x);
      If(vPiece.y.lessThan(0.5), () => {
        // Vetas finas donde un ruido estirado en diagonal pasa por su medio, torcidas por otro más grande que además
        // apaga tramos enteros, y nubes suaves. El tono corre el dibujo de cada pieza.
        const q = at.add(vPiece.z.mul(41)).div(V.size).toVar();
        const bend = noise(q.mul(0.8)).toVar();
        const fine = noise(vec3(q.x.add(q.y.mul(0.6)), q.y.mul(1.3), q.z.sub(q.y.mul(0.5))).mul(2.3).add(bend.mul(V.warp))).toVar();
        const soft = fwidth(fine).mul(0.7).toVar();
        const crack = abs(fine.sub(0.5)).toVar();
        const line = smoothstep(0, soft.add(V.width), crack).oneMinus().mul(float(V.width).div(soft.add(V.width))).mul(smoothstep(0.42, 0.68, bend));
        const halo = smoothstep(0, V.width * 5, crack).oneMinus().mul(0.3).mul(bend);
        color.mulAssign(mix(vec3(1), paint(V.tint), max(line, halo).mul(V.strength)).mul(bend.mul(V.cloud).oneMinus()));
        rough.assign(look.stoneRoughness);
      }).Else(() => {
        color.mulAssign(mix(look.shade[0], look.shade[1], vPiece.z));
      });
    }).Else(() => {
      const up = turned.y.div(size[1]).toVar();
      // La pátina clara se queda en los huecos y donde da la lluvia; las aristas las pule la gente.
      const wet = smoothstep(0.2, 0.95, up).mul(look.rain).add(smoothstep(0.75, 0.25, open).mul(look.hollow)).min(1).toVar();
      color.assign(select(marble, paint(look.marble), mix(paint(look.bronze), paint(look.patina), wet)));
      rough.assign(select(marble, float(look.stoneRoughness), mix(look.roughness[0], look.roughness[1], wet)));
      // De noche los reflectores alumbran la columnata, su remate bastante menos, y a los bronces apenas uno
      // desde el piso, de lado, que les marca el relieve.
      const aim = max(up, 0).mul(L.aim[0]).add(abs(up).oneMinus().mul(L.aim[1])).add(max(up.negate(), 0).mul(L.aim[2]));
      const lit = dot(turned.div(vec3(...size)), vec3(...L.bronzeFrom).normalize()).max(0).pow(L.bronzeSpot).add(L.bronzeFill).mul(L.bronze);
      const crowned = at.y.greaterThan(L.crownFrom);
      glow.assign(select(marble, select(crowned, float(L.crown), float(L.marble)).mul(aim), select(crowned, lit.mul(L.crown), lit)));
    });
    return {
      color,
      roughness: rough,
      emissive: color.mul(paint(L.color)).mul(glow).mul(open).mul(nightLight.uLightsOn),
      normal: transformNormalToView(normal).normalize(),
      ambient: ({ indirectDiffuse, indirectSpecular }: { indirectDiffuse: Node; indirectSpecular: Node }) => {
        indirectDiffuse.mulAssign(open);
        indirectSpecular.mulAssign(open);
      },
    };
  }
}
