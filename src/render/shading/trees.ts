import * as THREE from 'three/webgpu';
import type { GameConfig } from '../../core/types';
import { fogLight } from '../fog';
import { instanceOrigin, instanceVector } from '../three/instancing';
import { type Surface, SurfaceMaterial } from '../surfaceMaterial';
import { type Node, sharedTexture, tsl } from '../tsl';

const { Fn, If, abs, attribute, clamp, cross, dFdx, dFdy, diffuseColor, distance, dot, float, fwidth, hash, length, max, mix, modelWorldMatrix, normalViewGeometry, normalWorld, normalize, positionGeometry, positionLocal, positionView, positionViewDirection, positionWorld, pow, select, smoothstep, uv, varying, vec3, vec4 } =
  tsl;

type TreesConfig = GameConfig['trees'];

/** Distancia (m) de la cámara a cada árbol: `cut` = cámara (x, y, z) y radio de los cercanos. */
const treeDistance = (cut: Node): Node => distance(modelWorldMatrix.mul(vec4(instanceOrigin, 1)).xyz, cut.xyz);

/** 0…1: cuánto hay ya de árbol lejano; a 0 solo está el cercano y a 1 solo el lejano. */
const farShare = (cfg: TreesConfig, cut: Node): Node => {
  const start = cut.w.mul(1 - cfg.near.blend);
  return clamp(treeDistance(cut).sub(start).div(max(cut.w.sub(start), 0.01)), 0, 1);
};

/** Troncos lejanos (instanciados): los cercanos traen el suyo. */
export class TrunkMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'TrunkMaterial';
  }

  constructor(cfg: TreesConfig, cut: Node) {
    super({ color: cfg.trunkColor, roughness: 1 });
    // El tronco cercano sale entero al final del cambio: hasta ahí este no se dibuja.
    this.positionNode = select(treeDistance(cut).lessThan(cut.w), instanceOrigin, positionLocal);
  }

  protected surface(): Surface {
    return {};
  }
}

/**
 * Luz del sol y del cielo que atraviesa las hojas: la cara de la copa que no mira a la luz recibe
 * parte de ella desde el otro lado, teñida por el color de la hoja. Sin esto, vista desde la calle
 * (desde abajo) la copa es una sombra negra.
 */
const throughLeaves = (cfg: TreesConfig, builder: Node, open: Node): Surface['ambient'] => {
  const { sun, sky } = cfg.canopyTransmission;
  const map = builder.environmentNode?.value as THREE.Texture | undefined;
  return (reflected) => {
    const light = reflected as Node;
    const leaf = tsl.BRDF_Lambert({ diffuseColor: tsl.diffuseContribution }).toVar();
    light.indirectDiffuse.mulAssign(open);
    light.indirectSpecular.mulAssign(open.mul(cfg.crown.shine));
    // La normal es la de la masa: en las hojas que se ven por detrás daría un brillo de canto.
    light.directSpecular.mulAssign(smoothstep(0, 0.5, dot(tsl.normalView, positionViewDirection)).mul(cfg.crown.shine));
    const behind = max(dot(normalWorld, fogLight.sunDirection).negate(), 0);
    light.directDiffuse.addAssign(fogLight.sunColor.mul(behind.mul(sun)).mul(leaf).mul(open));
    if (!map) return;
    const irradiance = tsl.pmremTexture(map, normalWorld.negate(), float(1)).mul(tsl.materialEnvIntensity).mul(Math.PI);
    light.indirectDiffuse.addAssign(irradiance.mul(sky).mul(leaf).mul(open));
  };
};

const aCenter = attribute('aCenter', 'vec4');
const aLeaf = attribute('aLeaf', 'vec4');
const aTree = attribute('aTree', 'vec2');

/** Azar 0…1 por árbol y por masa de hojas (`salt` da valores distintos del mismo par). */
const clusterRandom = (salt: number): Node => hash(aTree.y.mul(64).add(aCenter.w).add(salt * 7919));

/**
 * Un árbol en su sitio: su tronco del alto que le toca y sus masas de hojas, algo distintas en cada
 * uno. Al cambiar la distancia, las tarjetas del cercano se encogen por turnos mientras crecen las del
 * lejano (`far`); la madera del cercano espera al final.
 */
const crownPosition = (cfg: TreesConfig, cut: Node, far: boolean): Node =>
  Fn(() => {
    const cc = cfg.crown;
    const share = farShare(cfg, cut).toVar();
    const present = far ? share : share.oneMinus().toVar();
    const turn = aLeaf.y;
    // Unos árboles más ralos que otros (de lejos, con tan pocas tarjetas, se verían rotos).
    const kept = far ? true : turn.lessThan(mix(cc.fullness[0], cc.fullness[1], hash(aTree.y)));
    const grown = smoothstep(turn.mul(0.6), turn.mul(0.6).add(0.4), present);
    const size = select(tsl.bool(kept), grown.mul(mix(cc.sizeVariation[0], cc.sizeVariation[1], clusterRandom(4))), 0);
    const shift = vec3(clusterRandom(1), clusterRandom(2), clusterRandom(3)).sub(0.5).mul(2 * cc.clusterShift);
    const p = mix(aCenter.xyz, positionGeometry, size).toVar();
    if (!far) {
      // Las ramas adelgazan hasta perderse, y el tronco no.
      const tube = mix(aCenter.xyz, positionGeometry, mix(1, present, aLeaf.w));
      const stem = vec3(tube.x, mix(aLeaf.z.sub(1).mul(aTree.x), tube.y, aLeaf.w), tube.z);
      p.assign(select(turn.lessThan(0), stem, p));
    }
    return select(present.greaterThan(0), instanceOrigin.add(instanceVector(p.add(shift.mul(aLeaf.w)))), instanceOrigin);
  })();

/**
 * Copas (instanciadas, ver world/treeShape.ts): tarjetas con ramas de hojas pintadas (`map`), y el
 * tronco con sus ramas en las cercanas. Cada tarjeta se ilumina con la normal de su masa y con la luz
 * que le llega entre las demás; las hojas dejan pasar el sol. Su sombra también es calada.
 */
export class CrownMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'CrownMaterial';
  }

  private readonly sample: Node;
  private readonly wood: Node;

  constructor(
    private readonly cfg: TreesConfig,
    cut: Node,
    map: THREE.Texture,
    private readonly far: boolean,
  ) {
    super({ roughness: cfg.crown.roughness, side: THREE.DoubleSide, alphaToCoverage: true });
    this.sample = sharedTexture(map).sample(uv());
    this.positionNode = crownPosition(cfg, cut, far);
    this.wood = varying(select(aLeaf.y.lessThan(0), 1, 0)).greaterThan(0.5);
    this.maskShadowNode = this.sample.a.greaterThan(cfg.leafTexture.cut).or(this.wood);
  }

  customProgramCacheKey(): string {
    return `${super.customProgramCacheKey()}${this.far}`;
  }

  protected surface(builder: Node): Surface {
    const cc = this.cfg.crown;
    const wc = this.cfg.wood;
    const wood = this.wood.toVar();
    const texel = this.sample.toVar();
    const view = positionViewDirection.toVar();
    // Las tarjetas de canto se ven como rayas y las pegadas a la cámara tapan todo: pierden sus hojas
    // una por una (el tono de cada hoja da el turno).
    const plane = normalize(cross(dFdx(positionView), dFdy(positionView)));
    const facing = smoothstep(cc.edgeOn[0], cc.edgeOn[1], abs(dot(plane, view)));
    const away = smoothstep(cc.close[0], cc.close[1], length(positionView));
    const kept = clamp(facing.mul(away).mul(1.2).sub(texel.b).mul(8), 0, 1);
    const soft = texel.a.sub(this.cfg.leafTexture.cut).div(max(fwidth(texel.a), 1e-3)).add(0.5);
    const a = select(wood, 1, clamp(soft, 0, 1).mul(kept)).toVar();
    a.lessThanEqual(0.02).discard();
    diffuseColor.a.assign(a);

    const open = varying(aLeaf.x).toVar();
    const shade = mix(cc.innerShade, 1, open).toVar();
    // Cada masa con su tono: hojas nuevas, más claras y amarillas, y viejas.
    const age = varying(clusterRandom(5).sub(0.5).mul(2 * cc.clusterTone)).toVar();
    const tone = texel.b.sub(0.5).mul(2 * cc.leafTone).add(age).toVar();
    const young = new THREE.Color(cc.youngTint);
    const green = diffuseColor.rgb.mul(max(tone.add(1), 0.1)).mul(mix(vec3(1), vec3(young.r, young.g, young.b), clamp(tone, 0, 1))).mul(shade);
    const bark = new THREE.Color(this.cfg.trunkColor);
    const grain = float(1).toVar();
    If(wood, () => {
      grain.addAssign(tsl.mx_noise_float(positionWorld.mul(vec3(...wc.grain))).mul(wc.variation));
    });
    const smooth = normalize(normalViewGeometry);
    const tilted = normalize(smooth.add(vec3(texel.rg.mul(2).sub(1).mul(cc.leafTilt), 0)));
    const { direct } = this.cfg.canopyTransmission;
    const leaf = select(wood, 0, 1).toVar();
    return {
      color: select(wood, vec3(bark.r, bark.g, bark.b).mul(grain).mul(shade), green),
      normal: select(wood, smooth, tilted),
      roughness: select(wood, 1, this.cfg.crown.roughness),
      ambient: throughLeaves(this.cfg, builder, mix(cc.innerSky, 1, open)),
      direct: ({ direction, color, reflected }) => {
        // Contra el sol las hojas se encienden, sobre todo mirando hacia él.
        const through = max(dot(tsl.normalView, direction).negate(), 0).mul(direct.back);
        const glow = pow(max(dot(view, direction).negate(), 0), direct.glowPower).mul(direct.glow);
        const tint = new THREE.Color(direct.tint);
        reflected.directDiffuse.addAssign(
          color.mul(through.add(glow)).mul(leaf).mul(tsl.BRDF_Lambert({ diffuseColor: tsl.diffuseContribution })).mul(vec3(tint.r, tint.g, tint.b)),
        );
      },
    };
  }
}
