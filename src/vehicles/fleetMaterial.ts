import * as THREE from 'three/webgpu';
import config from '../../config/vehicles.json';
import { instanceOrigin, instanceVector } from '../render/three/instancing';
import { nightLight } from '../render/nightLight';
import { type Surface, SurfaceMaterial } from '../render/surfaceMaterial';
import { type Node, shared, tsl } from '../render/tsl';
import { PAINT_STEPS } from './meshBuilder';
import { skins, skinTexels } from './skinTexture';

const look = config.look;

/** Reloj de las direccionales (s). */
export const fleetClock = shared(0);

/** Con capa transparente encima de la pintura y de los vidrios: el reflejo nítido del barniz. */
class CoatedLighting extends THREE.PhysicalLightingModel {
  constructor(private readonly ambient: Surface['ambient']) {
    super(true);
  }

  indirect(builder: THREE.NodeBuilder): void {
    super.indirect(builder);
    this.ambient?.((builder as Node).context.reflectedLight);
  }
}

/** Lo que calcula el dibujo y no cabe en `Surface`. */
interface Coat {
  metalness: Node;
  clearcoat: Node;
  clearcoatRoughness: Node;
}

/**
 * Un solo material para todos los vehículos, circulando o estacionados. Por vértice llega el acabado de cada
 * pieza o dónde leer el dibujo de la carrocería (skin.ts); por vehículo, su color y su estado (`aState`):
 * giro de las ruedas, volante, señales (freno 0..1 + 2 si pone la direccional izquierda, 4 la derecha,
 * 8 si circula, 16 si va con las luces encendidas aunque sea de día) y el polvo que lleva encima (con la semilla en la parte entera).
 */
class FleetMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'FleetMaterial';
  }

  constructor() {
    super({ roughness: 0.5, metalness: 0 });
    this.name = 'fleet';
    (this as Node).positionNode = placeVertex();
  }

  customProgramCacheKey(): string {
    return `${super.customProgramCacheKey()}|fleet`;
  }

  protected surface(builder: Node): Surface {
    const { attribute, clamp, dFdx, dFdy, float, floor, fract, int, length, max, mix, mx_noise_float, positionGeometry, normalGeometry, smoothstep, step, varying, vec3, vec4 } = tsl;
    // Color y metal; pintura, aspereza, luz propia y capa del dibujo (ver MeshBuilder.build).
    const coat = attribute('aTint', 'vec4');
    const packed = attribute('aLook', 'vec4');
    const texel = varying(vec3(attribute('aTexel', 'vec2'), packed.w.mul(255).sub(1))).toVar();
    const tint = varying(coat.xyz);
    const finish = varying(vec4(packed.x.mul(255 / PAINT_STEPS).sub(1), packed.y, coat.w, packed.z.mul(255))).toVar();
    const state = varying(attribute('aState', 'vec4')).toVar();
    const place = varying(positionGeometry).toVar();
    const facing = varying(normalGeometry).toVar();

    // Dibujo de la carrocería. Ampliado, el borde de cada zona se afila: no se ven los texeles.
    const drawn = step(-0.5, texel.z).toVar();
    const spread = clamp(max(length(dFdx(texel.xy)), length(dFdy(texel.xy))).mul(skinTexels), 0.08, 1).toVar();
    const skin = skins.sample(texel.xy).depth(int(max(texel.z, 0).add(0.5))).toVar();
    const mask = clamp(skin.rgb.sub(0.5).div(spread).add(0.5), 0, 1).mul(drawn).toVar();
    const [glass, part, lamp] = [mask.x, mask.y, mask.z];
    const tone = skin.a;
    const plain = drawn.oneMinus();
    const painted = max(glass.add(part).add(lamp).oneMinus(), 0).mul(drawn).toVar();

    // Señales.
    const flags = floor(state.z.mul(0.5).add(1e-3)).toVar();
    const bit = (k: number): Node => step(0.5, fract(floor(flags.div(2 ** k).add(1e-3)).mul(0.5)));
    const driven = bit(2).toVar();
    const brake = state.z.sub(flags.mul(2)).toVar();
    const seed = floor(state.w.add(1e-3)).toVar();
    const dust = max(state.w.sub(seed), 0).toVar();

    // Color de cada cosa.
    const body = tsl.instanceColor;
    const hue = fract(seed.mul(0.618)).toVar();
    const cloth = mix(mix(color(look.cloth[0]), color(look.cloth[1]), step(0.34, hue)), color(look.cloth[2]), step(0.67, hue));
    const loose = tint.mul(mix(mix(vec3(1), body, clamp(finish.x, 0, 1)), cloth, clamp(finish.x.negate(), 0, 1)));
    // Quien maneja: sin nadie, se ve el asiento de atrás.
    const someone = smoothstep(0.7, 0.8, tone).toVar();
    const driver = someone.mul(driven);
    const cabin = mix(color(look.glass.tint).mul(mix(clamp(tone, 0, 0.6), 0.3, someone).mul(look.glass.inside).add(look.glass.base)), color(look.glass.driver), driver);
    const grey = tone.mul(tone).toVar();
    const front = step(0, place.x).toVar();
    const amber = smoothstep(0.36, 0.28, tone).toVar();
    const lens = mix(mix(color(look.lamps.tailLens), color(look.lamps.headLens), front).mul(tone), color(look.lamps.amberLens), amber);
    const plastic = smoothstep(0.58, 0.64, tone).mul(smoothstep(0.86, 0.8, tone)).toVar();
    const albedo = loose.mul(plain).add(body.mul(tone).mul(painted)).add(cabin.mul(glass)).add(grey.mul(part)).add(lens.mul(lamp)).toVar();

    // Polvo: en lo horizontal y en los bajos, a manchas.
    const blotch = mx_noise_float(place.mul(look.dust.scale).add(seed)).mul(0.5).add(0.5);
    const lying = max(smoothstep(0.45, 0.95, facing.y), smoothstep(look.dust.low, 0.15, place.y));
    const cover = clamp(dust.mul(mix(0.35, 1, lying)).mul(blotch.add(0.45)), 0, 0.85).mul(mix(1, 0.6, glass)).toVar();
    const dusty = mix(albedo, color(look.dust.color), cover);

    const isPaint = clamp(painted.add(plain.mul(step(0.5, finish.x))), 0, 1).toVar();
    const chrome = plastic.mul(part).toVar();
    const metalness = mix(finish.z.mul(plain).add(chrome), float(look.paint.metalness), isPaint).mul(cover.oneMinus());
    const roughness = clamp(
      finish.y.mul(plain).add(painted.mul(look.paint.roughness)).add(glass.mul(look.glass.roughness)).add(part.mul(mix(look.part.roughness, 0.16, plastic))).add(lamp.mul(0.12)).add(cover.mul(0.4)),
      0.04,
      1,
    );
    builder.context.coat = {
      metalness,
      clearcoat: clamp(isPaint.mul(look.paint.coat).add(glass).add(lamp), 0, 1).mul(cover.mul(1.1).oneMinus()),
      clearcoatRoughness: clamp(cover.mul(0.5).add(look.paint.coatRoughness), 0.04, 1),
    } satisfies Coat;

    // Luces: faros y luces de atrás de noche, freno y direccionales siempre.
    const night = max(nightLight.uLightsOn, bit(3)).mul(driven).toVar();
    const code = finish.w;
    const is = (k: number): Node => step(k - 0.5, code).mul(step(code, k + 0.5)).mul(plain);
    const blink = step(0.5, fract(fleetClock.mul(look.lamps.blinkHz)));
    const side = step(0, place.z);
    const turning = mix(bit(0), bit(1), side).mul(blink);
    // Los focos encandilan; el resto del faro apenas se alumbra por dentro.
    const white = lamp.mul(front).mul(amber.oneMinus()).mul(mix(look.lamps.shell, 1, smoothstep(0.6, 0.95, tone))).add(is(1));
    const red = lamp.mul(front.oneMinus()).mul(amber.oneMinus()).mul(tone).add(is(2));
    const orange = lamp.mul(amber).add(is(3));
    const emissive = color(look.lamps.head)
      .mul(white.mul(night).mul(look.lamps.headGlow))
      .add(color(look.lamps.tail).mul(red.mul(night.mul(look.lamps.tailGlow).add(brake.mul(look.lamps.brakeGlow)))))
      .add(color(look.lamps.amber).mul(orange.mul(turning).mul(look.lamps.amberGlow)))
      .add(tint.mul(is(4)).mul(night).mul(look.lamps.signGlow));

    // Los bajos reciben menos cielo: el suelo y el propio carro los tapan.
    const shade = mix(look.lowLight, 1, smoothstep(0, look.lowLightTop, place.y.add(max(facing.y, 0)))).toVar();
    return {
      color: dusty,
      roughness,
      emissive,
      ambient: ({ indirectDiffuse, indirectSpecular }) => {
        indirectDiffuse.mulAssign(shade);
        indirectSpecular.mulAssign(shade);
      },
    };
  }

  setup(builder: Node): void {
    builder.context.setupClearcoatNormal = () => tsl.normalView;
    (super.setup as (b: Node) => void).call(this, builder);
  }

  setupVariants(builder: Node): void {
    const coat = builder.context.coat as Coat;
    this.metalnessNode = coat.metalness;
    super.setupVariants(builder);
    this.metalnessNode = null;
    tsl.clearcoat.assign(coat.clearcoat);
    tsl.clearcoatRoughness.assign(coat.clearcoatRoughness);
  }

  setupLightingModel(builder?: Node): THREE.PhysicalLightingModel {
    return new CoatedLighting((builder.context.surface as Surface).ambient);
  }
}

const color = (hex: string): Node => {
  const { r, g, b } = new THREE.Color(hex);
  return tsl.vec3(r, g, b);
};

/** Gira cada rueda sobre su eje y las de adelante con el volante, y lleva el vértice a su vehículo. */
function placeVertex(): Node {
  const { Fn, attribute, cos, normalGeometry, normalLocal, positionGeometry, sin, step, vec3 } = tsl;
  return Fn(() => {
    const wheel = attribute('aWheel', 'vec4');
    const state = attribute('aState', 'vec4');
    const mode = wheel.w;
    const spin = state.x.mul(step(0.5, mode).mul(step(mode, 2.5))).toVar();
    const steer = state.y.mul(step(1.5, mode)).toVar();
    const [cs, ss, ct, st] = [cos(spin).toVar(), sin(spin).toVar(), cos(steer).toVar(), sin(steer).toVar()];
    const turn = (v: Node): Node => {
      const rolled = vec3(v.x.mul(cs).add(v.y.mul(ss)), v.y.mul(cs).sub(v.x.mul(ss)), v.z).toVar();
      return vec3(rolled.x.mul(ct).add(rolled.z.mul(st)), rolled.y, rolled.z.mul(ct).sub(rolled.x.mul(st)));
    };
    normalLocal.assign(instanceVector(turn(normalGeometry)));
    return instanceOrigin.add(instanceVector(turn(positionGeometry.sub(wheel.xyz)).add(wheel.xyz)));
  })();
}

export const createFleetMaterial = (): THREE.MeshStandardMaterial => new FleetMaterial() as unknown as THREE.MeshStandardMaterial;

/** Mancha oscura bajo cada vehículo (o persona): el sol en sombras gruesas no llega a apoyarlo en el suelo. */
export function createContactMaterial(
  c: { opacity: number; soft: number[]; far: number } = look.contact,
  name = 'vehicle-contact',
): THREE.MeshBasicNodeMaterial {
  const { abs, cameraPosition, clamp, length, max, positionGeometry, positionWorld, smoothstep, varying, vec2 } = tsl;
  const material = new THREE.MeshBasicNodeMaterial();
  material.name = name;
  material.transparent = true;
  material.depthWrite = false;
  material.polygonOffset = true;
  material.polygonOffsetFactor = -2;
  material.polygonOffsetUnits = -2;
  const at = varying(positionGeometry.xz).mul(2);
  const q = max(abs(at).sub(vec2(1 - c.soft[0], 1 - c.soft[1])).div(vec2(c.soft[0], c.soft[1])), 0);
  const fade = smoothstep(c.far, c.far * 0.6, length(positionWorld.sub(cameraPosition)));
  material.fog = false;
  (material as Node).colorNode = tsl.vec3(0);
  (material as Node).opacityNode = smoothstep(1, 0, clamp(length(q), 0, 1)).mul(c.opacity).mul(fade);
  return material;
}
