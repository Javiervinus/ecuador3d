import * as THREE from 'three/webgpu';
import { SunLight } from 'three/addons/lights/SunLight.js';
import type { GameConfig } from '../core/types';
import { dropCanvasSamples } from './three/canvasSamples';
import { countCardMemory } from './three/cardMemory';
import { CockpitFill, CockpitFillNode } from './cockpit';
import { reportEveryLoss } from './three/deviceLost';
import { drawSolidFirst } from './drawOrder';
import { installFirstDraws } from './three/firstDraws';
import { forgetGroups } from './three/forgetGroups';
import { installFreshViews } from './three/freshViews';
import { installInstancing } from './three/instancing';
import { avoidMemoryless } from './three/memoryless';
import { NightLight, NightLightNode } from './nightLight';
import { installObserver } from './three/observer';
import { installOnePass } from './three/onePass';
import { installOutput } from './output';
import { installPlainBuffers } from './three/plainBuffers';
import { keepShaders, releaseModules, releaseWithGeometry } from './three/shaderCache';
import { installSendOnce } from './three/sendOnce';
import { setTextureRenderer } from './textureFiles';
import { installShortcuts } from './three/shortcuts';
import { CitySunNode } from './sunLight';
import { installTextureFlip } from './three/textureFlip';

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
  avoidMemoryless(cfg.phoneCard.memoryless);
  const forceWebGL = new URLSearchParams(location.search).get('renderer') === 'webgl2';
  const renderer = new THREE.WebGPURenderer({
    // Con post-proceso el suavizado va en la imagen del mundo (render/post.ts).
    antialias: !cfg.post.enabled,
    // Detrás del lienzo no hay nada que ver: el borde de una hoja va recortado con su transparencia y dejaba asomar
    // el fondo de la página. Con WebGL2 three.js no hace caso; lo resuelve el fondo negro de `#world canvas`.
    alpha: false,
    powerPreference: 'high-performance',
    trackTimestamp: timestamps,
    forceWebGL,
  });
  // Sin `alpha` three.js empezaría cada imagen opaca, también las que no van a la pantalla.
  renderer.setClearAlpha(0);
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
  countCardMemory(renderer);
  keepShaders(renderer);
  releaseWithGeometry(renderer);
  if (!cfg.keepShaderModules) releaseModules(renderer);
  installShortcuts(renderer, cfg);
  dropCanvasSamples(renderer, cfg.phoneCard);
  installOnePass(renderer, cfg.phoneCard);
  forgetGroups(renderer);
  installFreshViews(renderer, cfg.freshViews);
  installPlainBuffers(renderer, cfg.plainBuffers);
  installFirstDraws(renderer, cfg.firstDraws);
  drawSolidFirst(renderer, cfg.solidFirst);
  installSendOnce(renderer);
  setTextureRenderer(renderer);
  container.append(renderer.domElement);
  return renderer;
}
