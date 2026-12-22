import * as THREE from 'three/webgpu';
import kit from '../../config/grounds/structures/kit.json';
import { lighting } from './lightingUniforms';
import { materialLayer, sampleMaterial } from './materialArray';
import { nightLight } from './nightLight';
import { pixelsPerMeter } from './screen';
import { type Surface, SurfaceMaterial } from './surfaceMaterial';
import { type Node, once, tsl } from './tsl';

const { Fn, If, abs, attribute, cameraPosition, cameraViewMatrix, clamp, cross, dFdx, dFdy, float, floor, fract, fwidth, int, max, min, mix, modelWorldMatrix, normalLocal, normalWorldGeometry, positionGeometry, positionView, positionWorld, select, sin, smoothstep, varying, varyingProperty, vec2, vec3, vec4 } = tsl;

interface Finish {
  /** Material con relieve (config/materials.json) y cuánto pesa: color, relieve y tamaño del dibujo. */
  layer?: string;
  tint?: number;
  bump?: number;
  scale?: number;
  roughness: number;
  metalness?: number;
  /** Tablones atravesados: ancho, luz entre ellos y largo (m). */
  planks?: [width: number, gap: number, length: number];
  /** Luz propia de noche (el globo de un farol). */
  glow?: number;
  /** Cuánto sol deja pasar hacia abajo (policarbonato, lona). */
  through?: number;
}

const FINISHES = Object.entries(kit.finishes) as [string, Finish][];

export const finishIndex = (name: string): number => {
  const k = FINISHES.findIndex(([id]) => id === name);
  if (k < 0) throw new Error(`config/grounds/structures/kit.json no tiene el acabado "${name}"`);
  return k;
};

const STRIDE = 3;
const table = once((_: object) =>
  tsl.uniformArray(
    FINISHES.flatMap(([, f]) => [
      new THREE.Vector4(f.layer ? materialLayer(f.layer as never) : -1, f.tint ?? 0, f.bump ?? 0, f.roughness),
      new THREE.Vector4(f.metalness ?? 0, 1 / (f.scale ?? 1), f.glow ?? 0, f.through ?? 0),
      new THREE.Vector4(...(f.planks ?? [0, 0, 1]), 0),
    ]),
    'vec4',
  ),
);
const SHARED = {};
const D = kit.draw;

/** Color por vértice o por barra (guardado como raíz) y fila de su acabado. */
const look = varying(attribute('aLook', 'vec4'));
const albedo = look.rgb.mul(look.rgb);
const row = int(look.a.mul(255).add(0.5)).mul(STRIDE);
const info = table(SHARED);
const globe = new THREE.Color(kit.draw.globe);
/** Luz del globo encendido. */
const glowing = vec3(globe.r, globe.g, globe.b).mul(nightLight.uLightsOn);

/** Lo macizo: pisos de tablón, vigas, mástiles, muros, cubiertas. */
class StructureMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'StructureMaterial';
  }

  constructor() {
    super({ roughness: 1, metalness: 0 });
    this.metalnessNode = info.element(row.add(1)).x;
  }

  protected surface(): Surface {
    const own = info.element(row).toVar();
    const more = info.element(row.add(1)).toVar();
    const planks = info.element(row.add(2)).toVar();
    const seat = varying(attribute('aAt', 'vec3'));
    const at = seat.xy.toVar();
    const [dx, dy] = [dFdx(at).toVar(), dFdy(at).toVar()];
    const wide = max(fwidth(at.x), 1e-4).toVar();
    const dist = positionView.z.negate().toVar();
    const normal = normalWorldGeometry.toVar();
    const color = albedo.toVar();
    const rough = own.w.toVar();
    const occlusion = float(1).toVar();
    // Ejes del dibujo sobre la cara, de cómo cambian la posición y los metros entre píxeles vecinos.
    const [px, py] = [dFdx(positionWorld).toVar(), dFdy(positionWorld).toVar()];
    const det = dx.x.mul(dy.y).sub(dy.x.mul(dx.y)).toVar();
    const along = px.mul(dy.y).sub(py.mul(dx.y)).mul(tsl.sign(det)).toVar();
    const up = py.mul(dx.x).sub(px.mul(dy.x)).mul(tsl.sign(det)).toVar();
    along.divAssign(max(along.length(), 1e-9));
    up.divAssign(max(up.length(), 1e-9));
    const near = smoothstep(D.detail / 2, D.detail, dist).oneMinus().toVar();
    const slope = vec2(0).toVar();
    const wood = planks.x.greaterThan(0).toVar();
    // Los tablones: su tono, la luz entre ellos y el canto rozado.
    const board = floor(at.x.div(max(planks.x, 0.01))).toVar();
    const tone = fract(sin(board.mul(12.9898)).mul(4375.5453)).toVar();
    If(wood, () => {
      const run = at.y.div(planks.z).add(tone.mul(7)).toVar();
      const piece = fract(sin(board.mul(12.9898).add(floor(run).mul(78.233))).mul(4375.5453)).toVar();
      const cut = min(fract(run), fract(run).oneMinus()).mul(planks.z).toVar();
      const within = fract(at.x.div(planks.x)).mul(planks.x).toVar();
      const edge = min(within, planks.x.sub(within)).toVar();
      // Cuánto del píxel es luz entre tablones: de lejos queda el promedio, sin titilar.
      const half = planks.y.mul(0.5);
      const gap = clamp(half.sub(edge).div(wide).add(0.5), 0, 1).mul(min(float(1), planks.y.div(wide)));
      const butt = clamp(half.mul(0.7).sub(cut).div(max(fwidth(at.y), 1e-4)).add(0.5), 0, 1).mul(near);
      const fade = clamp(planks.x.div(wide).sub(1).div(3), 0, 1).toVar();
      color.mulAssign(mix(1, piece.sub(0.5).mul(D.plankTone).add(1), fade));
      const open = max(gap, butt).toVar();
      color.mulAssign(mix(1, D.gapShade, open));
      occlusion.mulAssign(mix(1, D.gapShade, open));
      const lip = smoothstep(half, half.add(D.lip), edge).oneMinus().mul(fade);
      slope.x.addAssign(select(within.lessThan(planks.x.mul(0.5)), float(-1), float(1)).mul(lip).mul(D.lipTilt));
    });
    If(own.x.greaterThan(-0.5).and(dist.lessThan(D.detail)), () => {
      // La veta corre a lo largo del tablón.
      const grain = vec2(D.grain, 1).toVar();
      const scale = select(wood, grain.yx.mul(more.y), vec2(more.y)).toVar();
      const from = select(wood, vec2(tone.mul(3.7), tone.mul(11.3)), vec2(0));
      const m = sampleMaterial(int(own.x.add(0.5)), at.mul(scale).add(from), { dx: dx.mul(scale), dy: dy.mul(scale) }, false);
      color.mulAssign(mix(vec3(1), m.tint, own.y.mul(near)).max(0.05));
      slope.addAssign(m.slope.mul(own.z).mul(near));
      rough.mulAssign(mix(1, m.roughness.mul(0.5).add(0.6), near));
      occlusion.mulAssign(mix(1, m.occlusion, near));
    });
    normal.assign(normal.add(along.mul(slope.x)).add(up.mul(slope.y)).normalize());
    // Bajo una cubierta clara el sol que la atraviesa la enciende por debajo.
    const lit = more.w.mul(max(normal.y.negate(), 0)).toVar();
    return {
      color,
      roughness: rough.clamp(0.06, 1),
      normal: cameraViewMatrix.mul(vec4(normal, 0)).xyz.normalize(),
      above: max(seat.z, 0),
      emissive: color.mul(lighting.uSelfLight).mul(lit).add(glowing.mul(more.z)),
      ambient: ({ indirectDiffuse, indirectSpecular }) => {
        indirectDiffuse.mulAssign(occlusion);
        indirectSpecular.mulAssign(occlusion);
      },
    };
  }
}

/** Malla de alambre soldado: de cerca, sus hilos; de lejos, lo que tapan en promedio. */
class MeshMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'MeshMaterial';
  }

  constructor() {
    super({ roughness: 0.7, metalness: 0, alphaToCoverage: true, side: THREE.DoubleSide });
  }

  protected surface(): Surface {
    const at = varying(attribute('aAt', 'vec3')).xy;
    const { wire, gap, share } = D.net;
    const thread = (v: Node, step: number): Node => {
      const px = max(fwidth(v), 1e-4).toVar();
      const off = abs(fract(v.div(step)).sub(0.5)).mul(step);
      const sharp = clamp(float(wire / 2).sub(off).div(px).add(0.5), 0, 1);
      return mix(sharp, float(share), smoothstep(step * 0.2, step * 0.5, px));
    };
    return { color: albedo, roughness: float(0.7), above: float(1), alpha: max(thread(at.x, gap[0]), thread(at.y, gap[1])) };
  }
}

type ThinKind = 'tubes' | 'bars';

/**
 * Tubos, cables y barrotes, uno por instancia. Ninguno baja de un píxel de ancho: si es más fino se dibuja de
 * un píxel y cubre esa parte, así de lejos una baranda se apaga en vez de titilar. En la sombra van a su tamaño.
 */
class ThinMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'ThinMaterial';
  }

  constructor(private readonly kind: ThinKind) {
    super({ roughness: 1, metalness: 0, alphaToCoverage: true });
    this.metalnessNode = info.element(row.add(1)).x;
    this.positionNode = place(kind, true);
    this.castShadowPositionNode = place(kind, false);
  }

  customProgramCacheKey(): string {
    return `${super.customProgramCacheKey()}|${this.kind}`;
  }

  protected surface(): Surface {
    const more = info.element(row.add(1));
    const cover = varyingProperty('float', 'vCover').toVar();
    return {
      color: albedo,
      roughness: info.element(row).w,
      above: float(1),
      emissive: glowing.mul(more.z),
      alpha: cover.mul(smoothstep(D.vanish[0], D.vanish[1], cover)),
    };
  }
}

function place(kind: ThinKind, thicken: boolean): Node {
  return Fn(() => {
    const from = attribute('aFrom', 'vec4');
    const to = attribute('aTo', 'vec4');
    const turn = attribute('aTurn', 'float');
    const axis = to.xyz.sub(from.xyz).normalize().toVar();
    const side = select(abs(axis.y).greaterThan(0.999), vec3(tsl.cos(turn), 0, tsl.sin(turn)), cross(axis, vec3(0, 1, 0))).normalize().toVar();
    const up = cross(axis, side).toVar();
    const t = positionGeometry.z;
    const spine = mix(from.xyz, to.xyz, t).toVar();
    const size = (kind === 'tubes' ? vec2(mix(from.w, to.w, t)) : vec2(from.w, to.w)).toVar();
    const drawn = size.toVar();
    if (thicken) {
      const away = modelWorldMatrix.mul(vec4(spine, 1)).xyz.sub(cameraPosition).length();
      const half = max(away, 0.1).div(pixelsPerMeter).mul(0.5);
      drawn.assign(max(size, vec2(half)));
      const share = size.div(drawn);
      varyingProperty('float', 'vCover').assign(kind === 'tubes' ? share.x : share.x.mul(share.y));
    }
    const n = attribute('normal', 'vec3').toVar();
    normalLocal.assign(side.mul(n.x).add(up.mul(n.y)).add(axis.mul(n.z)));
    // La punta redonda de un tubo sobresale un poco: tapa la junta con el que sigue.
    const tip = kind === 'tubes' ? axis.mul(n.z).mul(size.x).mul(D.tip) : vec3(0);
    return spine.add(side.mul(positionGeometry.x.mul(drawn.x))).add(up.mul(positionGeometry.y.mul(drawn.y))).add(tip);
  })();
}

let solid: THREE.Material | null = null;
let nets: THREE.Material | null = null;
const thin = new Map<ThinKind, THREE.Material>();

export const structureMaterial = (): THREE.Material => (solid ??= new StructureMaterial() as unknown as THREE.Material);
export const meshMaterial = (): THREE.Material => (nets ??= new MeshMaterial() as unknown as THREE.Material);
export function thinMaterial(kind: ThinKind): THREE.Material {
  let material = thin.get(kind);
  if (!material) thin.set(kind, (material = new ThinMaterial(kind) as unknown as THREE.Material));
  return material;
}

/** Medio ancho (m) de lo más fino que todavía se ve a `distance` m, con `pixels` píxeles por metro a un metro. */
export const thinnest = (distance: number, pixels: number): number => (D.vanish[0] * distance * 0.5) / pixels;
