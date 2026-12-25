import * as THREE from 'three/webgpu';
import game from '../../../config/game.json';
import renderConfig from '../../../config/render.json';
import { config } from '../../core/config';
import type { WorldManifest } from '../../core/types';
import { Cockpit } from '../../render/cockpit';
import { Environment } from '../../render/environment';
import { GpuTimer, timesTheCard } from '../../render/gpuTimer';
import { Picture } from '../../render/picture';
import { Post } from '../../render/post';
import { Programs } from '../../render/programs';
import { AdaptiveQuality, type Quality } from '../../render/quality';
import { SteadyQuality } from '../../render/steadyQuality';
import { TimeOfDay } from '../../render/timeOfDay';

/** Con qué se dibuja la ciudad, antes de que haya nada que dibujar. */
export interface Stage {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  programs: Programs;
  /** Hora del día (mañana, mediodía, tarde, noche): el sol y la luna reales sobre la ciudad. */
  daytime: TimeOfDay;
  env: Environment;
  /** La cabina, cuando se maneja desde adentro. */
  cockpit: Cockpit;
  gpuTimer: GpuTimer | null;
  post: Post | null;
  quality: Quality;
  picture: Picture;
}

/** `size`: el tamaño del marco de la ciudad en la página. */
export function openStage(renderer: THREE.WebGPURenderer, { origin }: Pick<WorldManifest, 'origin'>, size: { clientWidth: number; clientHeight: number }): Stage {
  const { fov, near, far, maxPixelRatio } = renderConfig;
  const scene = new THREE.Scene();
  // Con ella encendida, three.js recalcula en cada cuadro el lugar de todo lo que hay adentro, aunque nada se mueva.
  scene.matrixAutoUpdate = false;
  const camera = new THREE.PerspectiveCamera(fov, size.clientWidth / size.clientHeight, near, far);
  const programs = new Programs(renderer, scene, camera, game.prewarm.shadowMapSize);
  const daytime = new TimeOfDay(renderConfig.timeOfDay, origin.lat, origin.lon);
  const env = new Environment(scene, renderer, renderConfig, origin, daytime.celestial, daytime.instant);
  const gpuTimer = timesTheCard(game.quality.gpuTimer) ? new GpuTimer(renderer) : null;
  const cockpit = new Cockpit(renderConfig.cockpit, scene, env.sun.shadow);
  // El frame puede tener dos pasadas (mundo y cabina): las estadísticas se reinician por frame.
  renderer.info.autoReset = false;
  // Antes de compilar cualquier material: decide en qué imagen se dibuja el mundo.
  const post = renderConfig.post.enabled ? new Post(renderer, renderConfig.post, renderConfig.grading) : null;
  const quality: Quality = post
    ? new AdaptiveQuality(renderer, post, env.sun, game.quality, maxPixelRatio, gpuTimer)
    : new SteadyQuality(renderer, env.sun, game.quality, maxPixelRatio, gpuTimer, config);
  const picture = new Picture({ renderer, scene, camera, cockpit, post, gpuTimer });
  return { scene, camera, programs, daytime, env, cockpit, gpuTimer, post, quality, picture };
}
