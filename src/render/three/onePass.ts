import type * as THREE from 'three/webgpu';
import type { Node } from '../tsl';

interface Joined {
  target: object;
  /** La pasada que quedó abierta. */
  context: Node | null;
}
let joined: Joined | null = null;
/** `render.phoneCard`. */
let settings = { enabled: false };

/**
 * Lo que `draw` dibuje en `target` (varias llamadas a `render`, sin limpiar en medio) va en una sola pasada de la
 * gráfica. En un teléfono, empezar otra es traer de la memoria la imagen entera y terminarla es devolverla: el mapa
 * de sombras (allá, 2048 × 1024) son 10 MB de ida y 10 de vuelta, dos veces por cuadro. Los valores comunes (la cámara) valen los
 * últimos para todas: sirve solo si las primeras no los usan. Con WebGL2, sin efecto.
 */
export function inOnePass(renderer: THREE.WebGPURenderer, target: object, draw: () => void): void {
  const { backend } = renderer as unknown as Node;
  if (!backend.isWebGPUBackend || joined || !settings.enabled) return draw();
  const own: Joined = { target, context: null };
  joined = own;
  try {
    draw();
  } finally {
    joined = null;
    if (own.context) backend.finishRender(own.context);
  }
}

/** Sobre `beginRender` y `finishRender` del backend de WebGPU de three.js 0.186.1. */
export function installOnePass(renderer: THREE.WebGPURenderer, cfg: { enabled: boolean }): void {
  settings = cfg;
  const { backend } = renderer as unknown as Node;
  if (!backend.isWebGPUBackend) return;
  const { beginRender, finishRender } = backend;
  backend.beginRender = function (context: Node) {
    if (joined === null || joined.target !== context.renderTarget) return beginRender.call(this, context);
    if (joined.context === context && !context.clearColor && !context.clearDepth) {
      if (context.viewport) this.updateViewport(context);
      this._resetRenderContextData(this.get(context));
      return;
    }
    // La primera, o una que no puede seguir en la abierta.
    if (joined.context) finishRender.call(this, joined.context);
    joined.context = context;
    beginRender.call(this, context);
  };
  backend.finishRender = function (context: Node) {
    if (joined === null || joined.context !== context) finishRender.call(this, context);
  };
}
