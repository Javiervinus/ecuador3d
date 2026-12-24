import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { lighting } from './lightingUniforms';
import { nightLight } from './nightLight';
import { reliefGrowth } from './shading/relief';
import { type Surface, SurfaceMaterial } from './surfaceMaterial';
import { ownTexture, tsl } from './tsl';

const photo = ownTexture('photo');
const vPhoto = tsl.attribute('aPhoto', 'vec4');
const vSky = tsl.varying(tsl.attribute('aRelief', 'vec4').w);

/**
 * Fachada con la foto real, repartida sobre su volumen (world/relief/photo.ts). aPhoto = (lugar en la
 * foto, azar de la ventana o 0 si es muro); lo que queda sobre el techo se recorta contra el cielo.
 */
class PhotoFacadeMaterial extends SurfaceMaterial {
  static get type(): string {
    return 'PhotoFacadeMaterial';
  }

  constructor(
    private readonly cfg: GameConfig['facades'],
    map: THREE.Texture,
  ) {
    super(
      {
        roughness: cfg.roughness,
        metalness: 0,
        envMapIntensity: cfg.envMapIntensity,
        flatShading: true,
        shadowSide: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      },
      { photo: map, cuts: true },
    );
    this.positionNode = reliefGrowth;
  }

  protected surface(): Surface {
    const { color, dot, float, materialRoughness, mix, step, vec3 } = tsl;
    const texel = photo.sample(vPhoto.xy).toVar();
    texel.a.lessThan(this.cfg.alphaTest).discard();
    const wall = texel.rgb.mul(color(new THREE.Color(this.cfg.tint))).toVar();
    const glass = step(0.005, vPhoto.z).toVar();
    const { night } = this.cfg;
    // Una ventana encendida: su vidrio se ilumina parejo, con algo de lo que la foto muestra adentro.
    const on = glass.mul(step(vPhoto.z, lighting.uWindowLit));
    const tone = mix(lighting.uWindowWarm, lighting.uWindowCool, step(float(1).sub(lighting.uWindowCoolShare), vPhoto.z.mul(37.7).fract()));
    const room = dot(wall, vec3(0.2126, 0.7152, 0.0722)).mul(night.detail).add(night.base);
    return {
      color: wall,
      roughness: mix(materialRoughness, this.cfg.glassRoughness, glass),
      emissive: wall
        .mul(color(new THREE.Color(this.cfg.nightColor)))
        .mul(nightLight.uLightsOn.mul(this.cfg.nightGlow))
        .add(tone.mul(room).mul(on).mul(lighting.uWindowGlow)),
      ambient: (light) => {
        light.indirectDiffuse.mulAssign(vSky);
        light.indirectSpecular.mulAssign(vSky);
      },
    };
  }
}

export function createPhotoFacadeMaterial(cfg: GameConfig['facades'], map: THREE.Texture): THREE.Material {
  return new PhotoFacadeMaterial(cfg, map);
}
