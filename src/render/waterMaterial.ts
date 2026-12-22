import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { nightIrradiance } from './nightLight';
import { waterNoise, waterShading } from './shading/water';
import { type Surface, SurfaceMaterial } from './surfaceMaterial';
import { bake, type Node, own, ownTexture, shared, tsl } from './tsl';

const { If, attribute, cameraPosition, cameraViewMatrix, clamp, dot, float, fwidth, length, materialRoughness, max, mix, normalView, normalViewGeometry, normalize, positionViewDirection, positionWorld, pow, smoothstep, sqrt, vec2, vec4 } = tsl;

type WaterConfig = GameConfig['water'];

/** Rectángulo del mundo que cubre la foto satelital general (x0, z0, ancho, fondo). */
export interface PhotoRect {
  x0: number;
  z0: number;
  width: number;
  depth: number;
}

/** Cobertura de lechuguines (0…1) desde la que ya no se ve agua entre las hojas. */
const LEAF_FULL = 0.25;

/** La foto satelital general, el rectángulo del mundo que cubre y cuánto pesa (0 mientras no llega). */
const photo = ownTexture('waterPhoto');
const photoRect = own('photoRect', 'vec4');
const photoMix = own('photoMix', 'float');

/**
 * Agua del Guayas, el Daule, el Babahoyo y los esteros:
 * - Color de cuerpo: el río es opaco de sedimento ("café con leche"); se mezcla el color de la
 *   foto satelital (las plumas de sedimento y los canales reales) con el de la configuración,
 *   más oscuro y verdoso en los esteros y brazos de mar.
 * - Oleaje: varias escalas de ondas (de decenas de metros a uno) que viajan con la corriente,
 *   más o menos picadas por zonas; las que ya no caben en un píxel se apagan (sin centelleo).
 *   El reflejo del cielo y el brillo del sol los pone el material físico (Fresnel).
 * - Lechuguines: manchas de jacinto de agua a la deriva con la corriente, solo en los ríos de
 *   agua dulce (atributo `aFresh`), con matas, borde oscuro y superficie rugosa.
 * - De noche, las luces de la orilla brillan sobre el agua (reflejo en las olas).
 */
export class WaterMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'WaterMaterial';
  }

  /** Reloj de las olas y la deriva (s). */
  readonly time = shared(0);

  constructor(private readonly cfg: WaterConfig) {
    super({ roughness: cfg.roughness, metalness: 0 }, { waterPhoto: null, photoRect: new THREE.Vector4(0, 0, 1, 1), photoMix: 0 });
    this.name = 'water';
  }

  /** La foto satelital general (color del agua) y el rectángulo del mundo que cubre. */
  setPhoto(texture: THREE.Texture, rect: PhotoRect): void {
    this.setData('waterPhoto', texture);
    this.setData('photoRect', new THREE.Vector4(rect.x0, rect.z0, rect.width, rect.depth));
    this.setData('photoMix', this.cfg.photoMix);
  }

  protected surface(builder: Node): Surface {
    const { cfg } = this;
    const { waves: w, hyacinth: h } = cfg;
    const { waveSlope, hyacinth, leafColor, leafSlope } = waterShading(cfg);
    const { river, sea } = bake({ river: { value: new THREE.Color(cfg.riverColor) }, sea: { value: new THREE.Color(cfg.seaColor) } });

    const world = positionWorld.toVar();
    const fresh = attribute('aFresh', 'float').toVar();
    const carried = vec2(cfg.flow[0], cfg.flow[1]).mul(this.time);
    const drift = world.xz.sub(carried).toVar();
    const aa = length(fwidth(world.xz)).toVar();
    // Oleaje más o menos picado por zonas, con las crestas torcidas (sin grilla regular).
    const patchy = waterNoise(drift.div(w.patchScale)).sub(0.5).mul(w.patchAmount).add(1);
    const bend = drift.div(w.warpScale).toVar();
    const warp = vec2(waterNoise(bend), waterNoise(bend.add(17.3))).sub(0.5);
    const wave = waveSlope(drift.add(warp.mul(w.warp)), this.time, aa, patchy.mul(w.strength)).toVar();

    // Color de cuerpo: el de la foto satelital (sedimento, canales) mezclado con el configurado.
    const uv = world.xz.sub(photoRect.xy).div(photoRect.zw).toVar();
    const seen = photo.sample(vec2(uv.x, uv.y.oneMinus())).rgb.mul(cfg.photoGain);
    const color = mix(mix(sea, river, fresh), seen, photoMix).toVar();

    // Lechuguines (solo en los ríos de agua dulce), a la deriva un poco más lento que el agua.
    const leafAt = world.xz.sub(carried.mul(h.drift)).toVar();
    const leaf = float(0).toVar();
    If(fresh.greaterThan(0.01), () => {
      leaf.assign(hyacinth(leafAt).mul(fresh));
    });
    const covered = smoothstep(0, LEAF_FULL, leaf).toVar();

    // Mirando al ras, las caras de las olas que dan la espalda quedan tapadas por las crestas
    // (enmascaramiento): la pendiente visible se aplana, y ninguna refleja por debajo del
    // horizonte (el reflejo de una cara inclinada baja el doble de su inclinación).
    const toEye = normalize(cameraPosition.sub(world)).toVar();
    const slope = wave.xy.mul(mix(w.graze.keep, 1, smoothstep(w.graze.from, w.graze.to, toEye.y))).toVar();
    const eyeDir = normalize(toEye.xz.add(vec2(1e-5, 0))).toVar();
    const room = max(toEye.y.sub(w.graze.minReflection), 0).mul(0.5);
    slope.subAssign(eyeDir.mul(max(dot(slope, eyeDir).sub(room), 0)));

    If(leaf.greaterThan(0), () => {
      const clump = waterNoise(leafAt.div(h.clumpScale));
      color.assign(mix(color, leafColor(leafAt, leaf, clump), covered));
      slope.assign(mix(slope, leafSlope(leafAt, aa), covered));
    });

    // Rugosidad del GGX (alpha = rugosidad²) con la varianza de las ondas que no se ven: alpha² += 2σ².
    const rough = sqrt(sqrt(pow(materialRoughness, 4).add(wave.z.mul(2))));
    return {
      color,
      roughness: mix(rough, h.roughness, covered),
      normal: normalize(normalViewGeometry.add(cameraViewMatrix.mul(vec4(slope.x.negate(), 0, slope.y.negate(), 0)).xyz)),
      // De noche: las luces de la orilla brillan en las olas.
      ambient: ({ indirectSpecular }) => {
        const fresnel = pow(clamp(dot(normalView, positionViewDirection), 0, 1).oneMinus(), 5);
        indirectSpecular.addAssign(nightIrradiance(builder).mul(fresnel.mul(covered.oneMinus()).mul(cfg.nightSpecular)));
      },
    };
  }
}
