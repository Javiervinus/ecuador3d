import * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import { nightLight } from './nightLight';
import { type Surface, SurfaceMaterial } from './surfaceMaterial';
import { ownTexture, tsl } from './tsl';

const photo = ownTexture('photo');

/** Fachada con la foto real: la foto es el color del muro, y sobre el techo se recorta contra el cielo. */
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
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      },
      { photo: map },
    );
  }

  protected surface(): Surface {
    const { color, uv } = tsl;
    const texel = photo.sample(uv()).toVar();
    texel.a.lessThan(this.cfg.alphaTest).discard();
    const wall = texel.rgb.mul(color(new THREE.Color(this.cfg.tint)));
    return {
      color: wall,
      // De noche la foto se aclara apenas: es la luz de las ventanas que no trae.
      emissive: wall.mul(color(new THREE.Color(this.cfg.nightColor))).mul(nightLight.uLightsOn.mul(this.cfg.nightGlow)),
    };
  }
}

export function createPhotoFacadeMaterial(cfg: GameConfig['facades'], map: THREE.Texture): THREE.Material {
  return new PhotoFacadeMaterial(cfg, map);
}
