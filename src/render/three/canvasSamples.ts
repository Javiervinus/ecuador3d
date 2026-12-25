import type * as THREE from 'three/webgpu';
import { drawInBackground } from './shortcuts';
import type { Node } from '../tsl';

/** Pasadas a la pantalla que faltan en este cuadro después de la que se dibuja. */
let toCome = 0;
/** Si el cuadro de ahora lleva más de una pasada a la pantalla. */
let layered = false;

/** Dibuja en la pantalla, sin post-proceso, las pasadas de un cuadro: cada una encima de la anterior. */
export function drawToCanvas(...passes: (() => void)[]): void {
  layered = passes.length > 1;
  try {
    passes.forEach((draw, k) => {
      toCome = passes.length - 1 - k;
      drawInBackground(draw);
    });
  } finally {
    toCome = 0;
    layered = false;
  }
}

/**
 * La pantalla se suaviza con cuatro muestras por píxel, de color y de profundidad: unos 45 MB en un teléfono. Solo
 * hacen falta mientras se dibuja, y la gráfica de un teléfono dibuja por baldosas, dentro de su propia memoria. Pero
 * three.js 0.186.1 las guarda al final de cada pasada, o sea que salen enteras a la memoria del aparato en cada cuadro
 * (a una imagen propia se le puede decir que no, `storeMultisampledColorBuffer`; a la pantalla, no). Aquí:
 * - Solo se guardan si falta una pasada que dibuja encima (la cabina).
 * - Si el cuadro es de una sola pasada y el navegador lo permite (`TRANSIENT_ATTACHMENT`), ni siquiera se les aparta
 *   sitio en la memoria del aparato. En los Safari que fallan con eso, no se pide (memoryless.ts).
 *
 * `render.phoneCard.enabled` se puede apagar jugando, para comparar (con onePass.ts): entonces se guardan, como en three.js.
 */
export function dropCanvasSamples(renderer: THREE.WebGPURenderer, cfg: { enabled: boolean }): void {
  const { backend } = renderer as unknown as Node;
  if (!backend.isWebGPUBackend) return;
  const { _getDefaultRenderPassDescriptor: describe, device, textureUtils, utils } = backend;
  const { getColorBuffer, getDepthBuffer } = textureUtils;
  const { RENDER_ATTACHMENT, TRANSIENT_ATTACHMENT = 0 } = (globalThis as Node).GPUTextureUsage;
  const smooth = (): boolean => renderer.currentSamples > 1;
  /** Las muestras de este cuadro van a la memoria del aparato. */
  const keeps = (): boolean => layered || !cfg.enabled;

  /** Las muestras del tamaño de la pantalla de ahora: las mismas mientras no cambien el tamaño ni el uso. */
  const samples = (label: string, format: () => string): (() => Node) => {
    let texture: Node = null;
    return () => {
      const { width, height } = backend.getDrawingBufferSize();
      const usage = keeps() ? RENDER_ATTACHMENT : RENDER_ATTACHMENT | TRANSIENT_ATTACHMENT;
      if (texture?.width === width && texture.height === height && texture.usage === usage) return texture;
      texture?.destroy();
      texture = device.createTexture({ label, size: { width, height }, sampleCount: utils.getSampleCount(renderer.currentSamples), format: format(), usage });
      return texture;
    };
  };
  const color = samples('canvas-color', () => utils.getPreferredCanvasFormat());
  const depth = samples('canvas-depth', () => utils.getCurrentDepthStencilFormat({ depth: true, depthTexture: null, stencil: renderer.stencil }));
  textureUtils.getColorBuffer = () => (smooth() ? color() : getColorBuffer.call(textureUtils));
  textureUtils.getDepthBuffer = (...asked: boolean[]) => (smooth() ? depth() : getDepthBuffer.apply(textureUtils, asked));

  const store = { get: () => (toCome > 0 || !cfg.enabled ? 'store' : 'discard'), set: () => {} };
  let described: Node = null;
  let kept = false;
  backend._getDefaultRenderPassDescriptor = function () {
    // Sin muestras se dibuja en la pantalla misma: esa sí se guarda.
    if (!smooth()) return describe.call(this);
    if (kept !== keeps() && TRANSIENT_ATTACHMENT) backend.get(renderer.getCanvasTarget()).descriptor = undefined;
    kept = keeps();
    const descriptor = describe.call(this);
    if (descriptor !== described) {
      Object.defineProperty(descriptor.colorAttachments[0], 'storeOp', store);
      if (descriptor.depthStencilAttachment) Object.defineProperty(descriptor.depthStencilAttachment, 'depthStoreOp', store);
      described = descriptor;
    }
    return descriptor;
  };
}
