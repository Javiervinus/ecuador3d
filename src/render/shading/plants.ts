import * as THREE from 'three/webgpu';
import { LEAF, REACH, SMOOTH, type PlantsConfig } from '../../world/grounds/plants/format';
import { fogLight } from '../fog';
import { bounce, fleck } from './grove';
import { instanceOrigin, instanceVector } from '../instancing';
import { type Surface, SurfaceMaterial } from '../surfaceMaterial';
import { type Node, sharedTexture, tsl } from '../tsl';

const { Fn, abs, attribute, clamp, cross, dFdx, dFdy, diffuseColor, distance, dot, float, fwidth, hash, length, max, mix, modelWorldMatrix, normalWorld, normalize, positionGeometry, positionView, positionViewDirection, positionWorld, pow, select, sin, smoothstep, transformNormalToView, uv, varying, vec2, vec3 } =
  tsl;

/** Lo que cambia por cuadro, común a todas las plantas. */
export interface PlantView {
  /** Cámara y radio de las detalladas. */
  cut: Node;
  time: Node;
}

/** Cómo se dibujan: `near`, repetidas y detalladas; `far`, un cuadro entero ya en su sitio; `tuft`, la hierba de los pies, que no tiene versión lejana. */
export type PlantMode = 'near' | 'far' | 'tuft';

const aOffset = attribute('aOffset', 'vec4');
const aShape = attribute('aShape', 'vec4');
const aLeaf = attribute('aLeaf', 'vec4');
const aLow = attribute('aLow', 'vec4');
const aHigh = attribute('aHigh', 'vec4');
/** Metros de más del tallo, semilla, tono y corrimiento de las masas. */
const aPlant = attribute('aPlant', 'vec4');

const cluster = aLeaf.z.mul(255).round();
/** Azar 0…1 de una masa de hojas de una planta (`salt` da valores distintos). */
const clusterRandom = (salt: number): Node => hash(aPlant.y.mul(64).add(cluster).add(salt * 7919));
const clustered = select(cluster.greaterThan(0.5), 1, 0);

/**
 * Plantas (world/grounds/plants/): tarjetas y tiras con hojas pintadas, y su madera. Cada pieza se encoge
 * hacia donde nace mientras crece la de la otra versión, según la distancia de la pieza (no de la planta):
 * una copa ancha cambia de a poco. El color va por vértice, entre uno oscuro y uno claro.
 */
export class PlantMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'PlantMaterial';
  }

  private readonly sample: Node;
  private readonly leafy: Node;

  constructor(
    private readonly cfg: PlantsConfig,
    { cut, time }: PlantView,
    sheet: THREE.Texture,
    private readonly mode: PlantMode,
  ) {
    super({ roughness: cfg.look.roughness, side: THREE.DoubleSide, alphaToCoverage: true });
    this.sample = sharedTexture(sheet).sample(uv());
    this.leafy = varying(aLeaf.w).greaterThan((SMOOTH + LEAF) / 510);
    const { view, wind } = cfg;
    const far = mode === 'far';
    this.positionNode = Fn(() => {
      // Lo lejano viene en partes de su cuadro (ver `FarArrays`).
      const origin = far ? modelWorldMatrix.element(3).xyz.toVar() : null;
      const span = far ? modelWorldMatrix.element(0).x.toVar() : null;
      const center = (far ? positionGeometry.mul(span).add(origin) : positionGeometry).toVar();
      const reach = (far ? aOffset.xyz.mul(abs(aOffset.xyz)) : aOffset.xyz).mul(REACH).toVar();
      if (!far) {
        const shift = vec3(clusterRandom(1), clusterRandom(2), clusterRandom(3)).sub(0.5).mul(aPlant.w.mul(2)).mul(clustered);
        center.assign(instanceOrigin.add(instanceVector(center.add(shift).add(vec3(0, aOffset.w.mul(aPlant.x), 0)))));
        reach.assign(instanceVector(reach));
      }
      const away = distance(center, cut.xyz).toVar();
      const turn = aLeaf.x;
      const leaf = aLeaf.w.greaterThan((SMOOTH + LEAF) / 510);
      const close = cut.w.mul(aLow.w).toVar();
      const share = clamp(away.sub(close.mul(1 - view.blend)).div(max(close.mul(view.blend), 0.01)), 0, 1);
      const present = (far ? share : share.oneMinus()).toVar();
      const grown = smoothstep(turn.mul(0.6), turn.mul(0.6).add(0.4), present).toVar();
      // De lejos, cada especie hasta donde se distingue.
      if (far) {
        const last = aHigh.w.mul(view.range).toVar();
        grown.mulAssign(smoothstep(last, last.mul(0.88), away));
      }
      const core = leaf.not().and(turn.greaterThan(0.99));
      // El cuerpo de una mata se aparta antes que las hojas que se borran al pegarse la cámara.
      if (!far) grown.mulAssign(select(core, smoothstep(cfg.look.close[1], cfg.look.close[1] * 2, away), 1));
      const size = select(leaf.or(core), grown, select(grown.greaterThan(0), 1, 0));
      const at = center.add(reach.mul(size)).toVar();
      if (!far) {
        const phase = dot(center.xz, vec2(0.61, 0.43));
        const beat = time.mul(wind.speed);
        const push = vec3(sin(beat.add(phase)), sin(beat.mul(1.7).add(phase.mul(1.9))).mul(0.4), sin(beat.mul(1.27).add(phase.mul(1.4))).mul(0.7));
        at.addAssign(push.mul(aLeaf.y.mul(aLeaf.y).mul(wind.sway)));
      }
      return far ? at.sub(origin).div(span) : at;
    })();
    this.maskShadowNode = this.sample.a.greaterThan(cfg.sheet.cut).and(fleck(cfg.look.grove).not()).or(this.leafy.not());
  }

  customProgramCacheKey(): string {
    return `${super.customProgramCacheKey()}${this.mode}`;
  }

  protected surface(builder: Node): Surface {
    const { look, sheet } = this.cfg;
    const far = this.mode === 'far';
    const leafy = this.leafy.toVar();
    const texel = this.sample.toVar();
    const view = positionViewDirection.toVar();
    // Las tarjetas de canto se ven como rayas y las pegadas a la cámara tapan todo: pierden sus hojas
    // una por una (el tono de cada hoja da el turno).
    const plane = normalize(cross(dFdx(positionView), dFdy(positionView)));
    const facing = this.mode === 'tuft' ? float(1) : smoothstep(look.edgeOn[0], look.edgeOn[1], abs(dot(plane, view)));
    const away = smoothstep(look.close[0], look.close[1], length(positionView));
    const kept = clamp(facing.mul(away).mul(1.2).sub(texel.b).mul(8), 0, 1);
    const soft = texel.a.sub(sheet.cut).div(max(fwidth(texel.a), 1e-3)).add(0.5);
    const a = select(leafy, clamp(soft, 0, 1).mul(kept), 1).toVar();
    a.lessThanEqual(0.02).discard();
    diffuseColor.a.assign(a);

    const open = varying(aShape.w).toVar();
    const wood = varying(aLeaf.w).lessThan(SMOOTH / 510).toVar();
    const low = varying(aLow.xyz);
    const high = varying(aHigh.xyz);
    // Cada planta y cada masa con su tono (en la de lejos ya viene en el color).
    const light = far ? float(1) : varying(aPlant.z.add(clusterRandom(5).sub(0.5).mul(2 * look.clusterTone).mul(clustered)).add(1));
    // Veta de la corteza, y los anillos que dejan las hojas en el tronco de las palmas (`uv.x`).
    const grain = tsl.mx_noise_float(positionWorld.mul(vec3(...look.grain))).toVar();
    const turns = uv().y.mul(32 * look.rings[0]).toVar();
    const rings = smoothstep(0.72, 1, abs(turns.fract().sub(0.5)).mul(2)).mul(clamp(fwidth(turns).mul(1.6).oneMinus(), 0, 1)).mul(uv().x);
    const barkTone = clamp(grain.mul(look.grainDepth).add(0.5), 0, 1).sub(rings.mul(look.rings[1]));
    const tone = select(leafy, texel.b, select(wood, barkTone, 0.5));
    const root = mix(low, high, clamp(tone, 0, 1));
    const shade = mix(look.innerShade, 1, open).toVar();
    const color = root.mul(root).mul(max(light, 0.1)).mul(shade).mul(select(wood, clamp(barkTone.add(1), 0.4, 1), 1));

    const own = aShape.xyz.mul(2).sub(1);
    const world = varying(far ? own : instanceVector(own));
    const smooth = normalize(transformNormalToView(world));
    const tilted = normalize(smooth.add(vec3(texel.rg.mul(2).sub(1).mul(look.leafTilt), 0)));
    const { sun, sky, back, glow, glowPower, tint } = look.transmission;
    const leaf = select(leafy, 1, 0).toVar();
    const map = builder.environmentNode?.value as THREE.Texture | undefined;
    const sunTint = new THREE.Color(tint);
    return {
      color,
      normal: select(leafy, tilted, smooth),
      roughness: select(wood, look.woodRoughness, look.roughness),
      // Luz del sol y del cielo que atraviesa las hojas (como en shading/trees.ts).
      ambient: (reflected) => {
        const lit = reflected as Node;
        const diffuse = tsl.BRDF_Lambert({ diffuseColor: tsl.diffuseContribution }).toVar();
        const inside = mix(look.innerSky, 1, open).toVar();
        lit.indirectDiffuse.addAssign(bounce(look.grove).mul(diffuse));
        lit.indirectDiffuse.mulAssign(this.mode === 'tuft' ? inside.mul(look.tuftSky) : inside);
        lit.indirectSpecular.mulAssign(inside.mul(look.shine));
        lit.directSpecular.mulAssign(smoothstep(0, 0.5, dot(tsl.normalView, positionViewDirection)).mul(look.shine));
        const behind = max(dot(normalWorld, fogLight.sunDirection).negate(), 0);
        lit.directDiffuse.addAssign(fogLight.sunColor.mul(behind.mul(sun)).mul(diffuse).mul(inside).mul(leaf));
        if (!map) return;
        const irradiance = tsl.pmremTexture(map, normalWorld.negate(), float(1)).mul(tsl.materialEnvIntensity).mul(Math.PI);
        lit.indirectDiffuse.addAssign(irradiance.mul(sky).mul(diffuse).mul(inside).mul(leaf));
      },
      direct: ({ direction, color: sunlight, reflected }) => {
        // Contra el sol las hojas se encienden, sobre todo mirando hacia él.
        const through = max(dot(tsl.normalView, direction).negate(), 0).mul(back);
        const halo = pow(max(dot(view, direction).negate(), 0), glowPower).mul(glow);
        reflected.directDiffuse.addAssign(sunlight.mul(through.add(halo)).mul(leaf).mul(tsl.BRDF_Lambert({ diffuseColor: tsl.diffuseContribution })).mul(vec3(sunTint.r, sunTint.g, sunTint.b)));
      },
    };
  }
}
