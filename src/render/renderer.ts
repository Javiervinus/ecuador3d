import * as THREE from 'three/webgpu';
import { SunLight } from 'three/addons/lights/SunLight.js';
import type { GameConfig } from '../core/types';
import { CockpitFill, CockpitFillNode } from './cockpit';
import { reportEveryLoss } from './deviceLost';
import { installInstancing } from './instancing';
import { NightLight, NightLightNode } from './nightLight';
import { installObserver } from './observer';
import { installOutput } from './output';
import { keepShaders, releaseWithGeometry } from './shaderCache';
import { installSendOnce } from './sendOnce';
import { setTextureRenderer } from './textureFiles';
import { installShortcuts } from './shortcuts';
import { CitySunNode } from './sunLight';
import { installTextureFlip } from './textureFlip';

type LightNodeClass = Parameters<THREE.WebGPURenderer['library']['addLight']>[0];

/**
 * El renderer del juego: WebGPU y, donde el navegador no lo tiene, WebGL2 con los mismos materiales
 * (los dos salen de los mismos shaders en TSL). `?renderer=webgl2` fuerza el respaldo para probarlo.
 */
export async function createRenderer(
  container: HTMLElement,
  cfg: GameConfig['render'],
  timestamps: boolean,
): Promise<THREE.WebGPURenderer> {
  const forceWebGL = new URLSearchParams(location.search).get('renderer') === 'webgl2';
  const renderer = new THREE.WebGPURenderer({
    // Con post-proceso el suavizado va en la imagen del mundo (render/post.ts).
    antialias: !cfg.post.enabled,
    powerPreference: 'high-performance',
    trackTimestamp: timestamps,
    forceWebGL,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, cfg.maxPixelRatio));
  renderer.setSize(container.clientWidth, container.clientHeight);
  installOutput(renderer, cfg.grading);
  installInstancing();
  installObserver();
  installTextureFlip();
  renderer.library.addLight(CitySunNode as unknown as LightNodeClass, SunLight);
  renderer.library.addLight(NightLightNode as unknown as LightNodeClass, NightLight);
  renderer.library.addLight(CockpitFillNode as unknown as LightNodeClass, CockpitFill);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  await renderer.init();
  reportEveryLoss(renderer);
  keepShaders(renderer);
  releaseWithGeometry(renderer);
  installShortcuts(renderer, cfg);
  installSendOnce(renderer);
  setTextureRenderer(renderer);
  container.append(renderer.domElement);
  return renderer;
}
