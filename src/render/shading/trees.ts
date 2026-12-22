import * as THREE from 'three/webgpu';
import type { GameConfig } from '../../core/types';
import { fogLight } from '../fog';
import { type Surface, SurfaceMaterial } from '../surfaceMaterial';
import { type Node, once, tsl } from '../tsl';
import { instanceNormal, instanceOrigin, instancePoint } from './instancedModel';

const { Fn, If, attribute, cross, dFdx, dFdy, distance, dot, float, floor, fract, length, max, mix, modelWorldMatrix, normalGeometry, normalLocal, normalViewGeometry, normalWorld, normalize, positionGeometry, positionView, positionWorld, select, sign, smoothstep, sub, vec2, vec4 } = tsl;

type TreesConfig = GameConfig['trees'];

/** Árbol entero, sin el corte: su sombra la dan siempre los de los chunks. */
const whole = instancePoint(positionGeometry);

/**
 * Árbol con el corte cerca/lejos: con `cut` = (x, z de la cámara, radio, lado), lado 1 dibuja solo
 * los árboles fuera del radio y −1 los de adentro; los demás se reducen a un punto (no se dibujan).
 */
const cutTree = (cut: Node): Node =>
  Fn(() => {
    normalLocal.assign(instanceNormal(normalGeometry));
    const away = distance(modelWorldMatrix.mul(vec4(instanceOrigin, 1)).xz, cut.xy).sub(cut.z);
    return select(away.mul(cut.w).lessThan(0), instanceOrigin, whole);
  })();

/** Troncos (InstancedModel), con el corte cerca/lejos. */
export class TrunkMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'TrunkMaterial';
  }

  constructor(cfg: TreesConfig, cut: Node) {
    super({ color: cfg.trunkColor, roughness: 1 });
    this.positionNode = cutTree(cut);
    this.castShadowPositionNode = whole;
  }

  protected surface(): Surface {
    return {};
  }
}

/** Lado de la textura de ruido de las hojas (valores al azar que se repiten cada tantas celdas). */
const LEAF_NOISE_SIZE = 32;

/** Textura 3D de ruido de valor para las hojas (una para todas las copas), filtrada y repetida. */
function leafNoise(): THREE.Data3DTexture {
  const n = LEAF_NOISE_SIZE;
  const data = new Uint8Array(n * n * n);
  let seed = 1;
  for (let i = 0; i < data.length; i++) {
    seed = (seed * 16807) % 2147483647;
    data[i] = Math.floor((seed / 2147483647) * 256);
  }
  const texture = new THREE.Data3DTexture(data, n, n, n);
  texture.format = THREE.RedFormat;
  texture.type = THREE.UnsignedByteType;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.wrapR = THREE.RepeatWrapping;
  texture.generateMipmaps = false;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

/** Las hojas de una config: su altura (0…1), cómo tiñen la copa y cómo inclinan la normal. */
const leaves = once((cfg: TreesConfig) => {
  const lc = cfg.leaves;
  const noiseMap = leafNoise();

  // Ruido de valor 3D: una textura de valores al azar que se repite; el filtrado del hardware
  // interpola entre ellos (una lectura por octava en vez de ocho hashes). La posición dentro de la
  // celda pasa por smoothstep: con la interpolación lineal sola, el relieve de las hojas (que usa
  // la pendiente del ruido) marca la grilla. Se lee en su único nivel: va dentro de una rama.
  const gyeLeafNoise = Fn(([p]: Node[]) => {
    const i = floor(p);
    const f = fract(p).toVar();
    f.assign(f.mul(f).mul(sub(3, f.mul(2))));
    return tsl.texture3D(noiseMap, i.add(f).add(0.5).div(LEAF_NOISE_SIZE), 0).r;
  });

  /** Racimos y grano fino, en metros del mundo; de lejos se funden (sin centelleo) y ni se leen. */
  const height = Fn(() => {
    const world = positionWorld.toVar();
    const near = smoothstep(lc.fade[0], lc.fade[1], length(positionView)).oneMinus().toVar();
    const h = float(0.5).toVar();
    If(near.greaterThan(0), () => {
      const clusters = gyeLeafNoise(world.div(lc.cluster));
      const grain = gyeLeafNoise(world.div(lc.fine).add(17));
      h.assign(mix(0.5, clusters.mul(0.65).add(grain.mul(0.35)), near));
    });
    return h;
  });

  /** Más oscuros los pliegues entre bultos y la base de la copa (la tapan sus propias hojas). */
  const tint = (h: Node): Node =>
    attribute('aHollow', 'float').mul(-lc.hollowShade).add(1)
      .mul(h.sub(0.5).mul(2 * lc.variation).add(1))
      .mul(mix(lc.underShade, 1, smoothstep(-0.6, 0.55, positionGeometry.y)));

  /** Relieve de las hojas: la normal se inclina según cambia su altura en pantalla. */
  const relief = (h: Node): Node => {
    const sx = dFdx(positionView).toVar();
    const sy = dFdy(positionView).toVar();
    const normal = normalViewGeometry;
    const r1 = cross(sy, normal).toVar();
    const r2 = cross(normal, sx).toVar();
    const det = dot(sx, r1).toVar();
    const dh = vec2(dFdx(h), dFdy(h)).mul(lc.bump).toVar();
    return normalize(normal.mul(det.abs()).sub(r1.mul(dh.x).add(r2.mul(dh.y)).mul(sign(det))));
  };

  return { height, tint, relief };
});

/**
 * Copas (InstancedModel con aColor por árbol y aHollow, ver world/trees.ts → canopyGeometry), con
 * el corte cerca/lejos:
 *
 * - Luz que atraviesa las hojas: la cara de la copa que no mira al sol (o al cielo) recibe parte de
 *   esa luz desde el otro lado, teñida por el color de la hoja. Sin esto, vista desde la calle
 *   (desde abajo) la copa es una sombra negra.
 * - Hojas: racimos y grano fino que varían el color y, con su relieve, la normal (ver `leaves`).
 */
export class CanopyMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'CanopyMaterial';
  }

  constructor(
    private readonly cfg: TreesConfig,
    cut: Node,
  ) {
    super({ roughness: cfg.roughness });
    this.positionNode = cutTree(cut);
    this.castShadowPositionNode = whole;
  }

  protected surface(builder: Node): Surface {
    const { canopyTransmission } = this.cfg;
    const { height, tint, relief } = leaves(this.cfg);
    const h = height().toVar();
    const sky = builder.environmentNode?.value as THREE.Texture | undefined;
    return {
      color: attribute('aColor', 'vec3').mul(tint(h)),
      normal: relief(h),
      ambient: (reflected) => {
        const light = reflected as Node;
        const leaf = tsl.BRDF_Lambert({ diffuseColor: tsl.diffuseContribution }).toVar();
        const behind = max(dot(normalWorld, fogLight.sunDirection).negate(), 0);
        light.directDiffuse.addAssign(fogLight.sunColor.mul(behind.mul(canopyTransmission.sun)).mul(leaf));
        if (!sky) return;
        const irradiance = tsl.pmremTexture(sky, normalWorld.negate(), float(1)).mul(tsl.materialEnvIntensity).mul(Math.PI);
        light.indirectDiffuse.addAssign(irradiance.mul(canopyTransmission.sky).mul(leaf));
      },
    };
  }
}
