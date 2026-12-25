import type * as THREE from 'three/webgpu';
import { drawToCanvas } from './three/canvasSamples';
import type { Cockpit } from './cockpit';
import type { GpuTimer } from './gpuTimer';
import type { Post } from './post';
import { drawUnseen } from './warmup';

interface Parts {
  renderer: THREE.WebGPURenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  cockpit: Cockpit;
  /** `null`: se dibuja directo en la pantalla. */
  post: Post | null;
  gpuTimer: GpuTimer | null;
}

/** La imagen entera de un cuadro: el mundo, y encima la cabina si se maneja desde adentro. */
export class Picture {
  constructor(private readonly parts: Parts) {}

  /** Un programa que falta no la detiene: lo suyo aparece unos cuadros después. */
  paint(): void {
    const { renderer, scene, camera, cockpit, post, gpuTimer } = this.parts;
    const drawWorld = (): void => renderer.render(scene, camera);
    const drawCockpit = (): void => cockpit.render(renderer, scene, camera);
    if (post) post.render(camera, drawWorld, drawCockpit);
    else if (cockpit.active) drawToCanvas(drawWorld, drawCockpit);
    else drawToCanvas(drawWorld);
    gpuTimer?.end();
  }

  /** Dibuja una vez, sin que se note, lo que se preparó sin verse. */
  debut(): void {
    drawUnseen(this.parts.scene, () => this.paint());
  }
}
