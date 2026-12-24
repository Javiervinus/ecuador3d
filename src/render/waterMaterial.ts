import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { DEPTH_RANGE } from '../world/waterMaps';
import { nightIrradiance, nightLight } from './nightLight';
import { depthOf, foamLines, leafColor, raftPresence, raftRoom, SHORE_MAPS, shoreSeen, siltColor, WATER_MAPS, waterBedAt, waterNoise, waterRafts, waveSlope } from './shading/water';
import { waterLine } from './shading/waterLine';
import { type Surface, SurfaceMaterial } from './surfaceMaterial';
import { bake, type Node, own, ownTexture, shared, tsl } from './tsl';

const { attribute, cameraPosition, cameraViewMatrix, clamp, distance, dot, luminance, materialRoughness, max, mix, normalView, normalViewGeometry, normalize, positionViewDirection, positionWorld, pow, smoothstep, sqrt, vec2, vec3, vec4 } = tsl;

type WaterConfig = GameConfig['water'];

/** Rectángulo del mundo que cubre la foto satelital general (x0, z0, ancho, fondo). */
export interface PhotoRect {
  x0: number;
  z0: number;
  width: number;
  depth: number;
}

/** La foto satelital general, el rectángulo del mundo que cubre y cuánto pesa (0 mientras no llega). */
const photo = ownTexture('waterPhoto');
const photoRect = own('photoRect', 'vec4');
const photoMix = own('photoMix', 'float');

/**
 * Agua del Guayas, el Daule, el Babahoyo y los esteros:
 * - Color de cuerpo: el río es opaco de sedimento; se mezcla el color de la foto satelital (las plumas
 *   y los canales reales) con el de la configuración, con vetas a lo largo de la corriente.
 * - Oleaje corto de viento en parches: donde no sopla el agua queda lisa y refleja el cielo. Lo que no
 *   cabe en un píxel pasa a rugosidad (sin centelleo). El reflejo del cielo y el brillo del sol los
 *   pone el material físico (Fresnel).
 * - Líneas de espuma, y en la orilla agua más clara, un borde de lodo y espuma sucia.
 * - Lechuguines a la deriva, solo en agua dulce; de cerca encima van las matas (world/hyacinth.ts).
 * - De noche, las luces de la orilla brillan sobre el agua (reflejo en las olas).
 */
export class WaterMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'WaterMaterial';
  }

  /** Reloj de las olas y la deriva (s). */
  readonly time = shared(0);

  constructor(private readonly cfg: WaterConfig) {
    super({ roughness: cfg.roughness, metalness: 0 }, { ...WATER_MAPS, ...SHORE_MAPS, waterPhoto: null, photoRect: new THREE.Vector4(0, 0, 1, 1), photoMix: 0 });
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
    const { waves: w, hyacinth: h, shore, foam } = cfg;
    const { river, sea, mud, shallow, froth, bank } = bake({
      bank: { value: new THREE.Color(cfg.reflection.tint) },
      river: { value: new THREE.Color(cfg.riverColor) },
      sea: { value: new THREE.Color(cfg.seaColor) },
      mud: { value: new THREE.Color(shore.mud) },
      shallow: { value: new THREE.Color(shore.shallow) },
      froth: { value: new THREE.Color(foam.color) },
    });

    const world = positionWorld.toVar();
    const fresh = attribute('aFresh', 'float').toVar();
    const carried = vec2(cfg.flow[0], cfg.flow[1]).mul(this.time);
    const drift = world.xz.sub(carried).toVar();
    const floor = waterBedAt(world.xz).toVar();
    const depth = depthOf(floor, DEPTH_RANGE).toVar();

    // Color de cuerpo: el de la foto satelital (sedimento, canales) mezclado con el configurado.
    const uv = world.xz.sub(photoRect.xy).div(photoRect.zw).toVar();
    const plain = mix(sea, river, fresh).toVar();
    const seen = photo.sample(vec2(uv.x, uv.y.oneMinus())).rgb.mul(cfg.photoGain).toVar();
    // Con un tope de brillo: donde la foto tenía un techo o un barco y aquí hay río, no queda una mancha clara.
    seen.divAssign(max(luminance(seen).div(luminance(plain).mul(cfg.photoBright)), 1));
    const { color: silty, vein } = siltColor(cfg, mix(plain, seen, photoMix), drift);
    const color = silty.toVar();
    color.assign(mix(color, shallow, smoothstep(shore.shallowDepth, 0, depth).mul(shore.shallowMix)));

    // El viento riza por parches; pegado a la orilla y en las vetas quietas el agua va más lisa.
    const gust = waterNoise.sample(vec2(dot(world.xz, vec2(0.6, 0.8)).div(w.patches.size[0]), dot(world.xz, vec2(-0.8, 0.6)).div(w.patches.size[1])).sub(this.time.mul(0.0012)));
    const wind = mix(w.patches.low, w.patches.high, smoothstep(w.patches.edge[0], w.patches.edge[1], gust.x.mul(0.7).add(vein.mul(0.3))))
      .mul(mix(shore.calm, 1, smoothstep(0, shore.calmDepth, depth)))
      .toVar();
    const wave = waveSlope(cfg, world.xz, this.time).toVar();
    wave.xy.mulAssign(wind);
    wave.z.mulAssign(wind.mul(wind).mul(w.lostGain));

    // Mirando al ras, las caras de las olas que dan la espalda quedan tapadas por las crestas
    // (enmascaramiento): la pendiente visible se aplana, y ninguna refleja por debajo del
    // horizonte (el reflejo de una cara inclinada baja el doble de su inclinación).
    const toEye = normalize(cameraPosition.sub(world)).toVar();
    const slope = wave.xy.mul(mix(w.graze.keep, 1, smoothstep(w.graze.from, w.graze.to, toEye.y))).toVar();
    const eyeDir = normalize(toEye.xz.add(vec2(1e-5, 0))).toVar();
    const room = max(toEye.y.sub(w.graze.minReflection), 0).mul(0.5);
    // Se dobla de a poco: con un corte, muchas caras quedarían iguales y saldrían manchas lisas.
    const away = max(dot(slope, eyeDir), 0).toVar();
    slope.subAssign(eyeDir.mul(away.sub(away.mul(room).div(away.add(room).add(1e-4)))));
    // Las olas que ya no caben en un píxel también muestran más sus caras de frente: de lejos el río
    // refleja cielo más alto y deja ver su color, en vez de ser un espejo del horizonte blanco.
    const hidden = wave.z.mul(0.5).toVar();
    slope.subAssign(eyeDir.mul(hidden.mul(w.graze.lean).div(max(toEye.y, 0).add(sqrt(hidden)).add(1e-3))));

    // Espuma: líneas de la corriente y la que se junta en la orilla, sobre un borde de lodo.
    const bubbles = waterNoise.sample(drift.div(foam.bubbles)).z.toVar();
    const ragged = gust.y.sub(0.5).add(bubbles.sub(0.5).mul(0.5)).mul(shore.edgeDepth);
    const scum = smoothstep(shore.foamDepth, shore.edgeDepth * 0.5, depth.add(ragged)).mul(smoothstep(0.35, 0.8, bubbles)).mul(shore.foamAmount);
    const foamy = max(foamLines(cfg, drift, bubbles), scum).toVar();
    color.assign(mix(color, mud, smoothstep(shore.edgeDepth, 0, depth.add(ragged))));
    color.assign(mix(color, froth, foamy));

    // Lechuguines, a la deriva con el agua.
    const leafAt = world.xz.sub(carried.mul(h.drift)).toVar();
    const presence = raftPresence(cfg, waterNoise.sample(leafAt.div(h.presence.size)).x);
    const covered = waterRafts.sample(leafAt.div(h.tile)).x.mul(presence).mul(raftRoom(floor)).toVar();
    color.assign(mix(color, leafColor(cfg, leafAt, distance(cameraPosition.xz, world.xz)), covered));
    slope.mulAssign(covered.oneMinus());

    const facing = normalize(vec3(slope.x.negate(), 1, slope.y.negate())).toVar();
    const mirrored = facing.mul(dot(facing, toEye).mul(2)).sub(toEye).toVar();

    // La luz que refleja la superficie no entra al agua: mirando al ras casi no se ve su color, solo cielo.
    const turned = pow(clamp(dot(facing, toEye), 0, 1).oneMinus(), 5).mul(0.98).add(0.02).mul(covered.oneMinus()).mul(foamy.oneMinus()).toVar();
    color.mulAssign(turned.mul(w.graze.body).oneMinus());

    // Rugosidad del GGX (alpha = rugosidad²) con la varianza de las ondas que no se ven.
    const rough = sqrt(sqrt(pow(materialRoughness, 4).add(wave.z)));
    return {
      color,
      roughness: mix(mix(rough, foam.roughness, foamy), h.roughness, covered),
      normal: normalize(normalViewGeometry.add(cameraViewMatrix.mul(vec4(slope.x.negate(), 0, slope.y.negate(), 0)).xyz)),
      // La orilla tapa parte del cielo que se refleja; de noche, sus luces brillan en las olas.
      ambient: ({ indirectSpecular }) => {
        indirectSpecular.mulAssign(turned.mul(cfg.reflection.sky).add(1));
        indirectSpecular.mulAssign(mix(1, mix(bank, cfg.reflection.night, nightLight.uLightsOn), shoreSeen(cfg, world.xz, max(world.y.sub(waterLine), 0), mirrored)));
        const fresnel = pow(clamp(dot(normalView, positionViewDirection), 0, 1).oneMinus(), 5);
        indirectSpecular.addAssign(nightIrradiance(builder).mul(fresnel.mul(covered.oneMinus()).mul(cfg.nightSpecular)));
      },
    };
  }
}
