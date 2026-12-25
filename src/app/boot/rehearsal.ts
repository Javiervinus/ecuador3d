import type * as THREE from 'three/webgpu';
import { nextFrame } from '../../core/pace';
import type { Environment } from '../../render/environment';
import type { Picture } from '../../render/picture';
import { fitScreen } from '../../render/screen';

interface Parts {
  renderer: THREE.WebGPURenderer;
  camera: THREE.PerspectiveCamera;
  env: Environment;
  picture: Picture;
  /** A cuánto del suelo está la cámara (m). */
  height: number;
}

/**
 * Safari termina cada programa en su primer dibujo (render/firstDraws.ts): hasta que se juega (`over`), se dibuja lo que
 * ya está puesto mientras baja el resto, y al final solo se estrena lo que faltaba.
 */
export async function rehearse({ renderer, camera, env, picture, height }: Parts, over: () => boolean): Promise<void> {
  for (await nextFrame(); !over(); await nextFrame()) {
    fitScreen(camera, renderer);
    env.update(0, camera, height);
    picture.debut();
  }
}
