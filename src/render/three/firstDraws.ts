import type * as THREE from 'three/webgpu';
import { wait } from '../../core/retry';
import { inTheBackground } from './shortcuts';
import type { Node } from '../tsl';

/** config/render.json → firstDraws */
export interface FirstDraws {
  /** Cuántos programas se dibujan por primera vez en un cuadro, a lo más. */
  perFrame: number;
  /** Cuánto espera un programa a que termine el anterior, a lo más (s): si uno no vuelve, los demás siguen. */
  waitSeconds: number;
  /** Solo en el navegador cuyo nombre lleva esto (todos los de iPhone usan el motor de Safari); vacío, en todos. */
  only: string;
}

let held = 0;
let limited = false;
/** Si cada cuadro estrena pocos programas: entonces conviene empezar a dibujar cuanto antes. */
export const debutsAreSlow = (): boolean => limited;
/** Cuántos dibujos quedaron para el cuadro siguiente porque estrenaban un programa de más. */
export const heldDraws = (): number => held;

/**
 * Hasta Safari 27.2, `createRenderPipelineAsync` traba igual que la otra: el programa se compila en la misma fila que
 * atiende las subidas y los cuadros, y se termina de armar en su primer dibujo (bugs.webkit.org 324043, arreglado en
 * la 27.3). Aquí se piden de a uno, y en cada cuadro se estrena a lo más `perFrame`: lo demás sale en los que siguen.
 * Lo que no puede faltar en su dibujo (`drawAtOnce`, los pases de pantalla completa) no espera.
 */
export function installFirstDraws(renderer: THREE.WebGPURenderer, cfg: FirstDraws): void {
  const { backend, _pipelines: pipelines, _nodes: nodes } = renderer as unknown as Node;
  if (!backend.isWebGPUBackend || cfg.perFrame <= 0 || !navigator.userAgent.includes(cfg.only)) return;
  limited = true;
  const { device } = backend;
  const ask = device.createRenderPipelineAsync;
  let last: Promise<unknown> = Promise.resolve();
  device.createRenderPipelineAsync = (descriptor: Node): Promise<unknown> => {
    // three.js vuelve a usar el mismo pedido para el siguiente: `multisample` lo cambia adentro.
    const own = { ...descriptor, multisample: { ...descriptor.multisample } };
    const job = last.then(() => ask.call(device, own));
    // La espera cuenta desde que le toca: contada desde el pedido, a los cinco segundos se soltaban todos los de la fila juntos.
    last = last.then(() => Promise.race([job.catch(() => {}), wait(cfg.waitSeconds)]));
    return job;
  };

  const { isReady } = pipelines;
  const drawn = new WeakSet<object>();
  let frame = -1;
  let left = 0;
  pipelines.isReady = function (renderObject: Node): boolean {
    if (!isReady.call(this, renderObject)) return false;
    const program = this.get(renderObject).pipeline;
    if (drawn.has(program)) return true;
    const { frameId } = nodes.nodeFrame;
    if (frame !== frameId) {
      frame = frameId;
      left = cfg.perFrame;
    }
    if (left <= 0 && inTheBackground()) {
      held++;
      return false;
    }
    left--;
    drawn.add(program);
    return true;
  };
}
