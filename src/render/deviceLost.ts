import type * as THREE from 'three/webgpu';

interface Lost {
  reason: string;
  message: string;
}

/** Suelta la tarjeta a propósito, con todo lo que ocupa. three.js se entera como de cualquier pérdida y no dibuja más. */
export function letGo(renderer: THREE.WebGPURenderer): void {
  const { device, gl } = renderer.backend as { device?: { destroy(): void } | null; gl?: WebGL2RenderingContext };
  if (device) device.destroy();
  else gl?.getExtension('WEBGL_lose_context')?.loseContext();
}

/**
 * three.js 0.186.1 no avisa si el motivo de la pérdida es `destroyed`: según la norma, solo pasa al soltar la
 * tarjeta a propósito. Safari da ese mismo motivo cuando iOS mata el proceso gráfico por falta de memoria, y la
 * imagen quedaba congelada sin explicación (github.com/mrdoob/three.js/issues/35903, cerrado sin arreglo). Aquí ese
 * caso llega también a `renderer.onDeviceLost`, salvo que el renderer se haya soltado con `dispose`. Con WebGL2 no
 * hace falta: three.js avisa siempre.
 */
export function reportEveryLoss(renderer: THREE.WebGPURenderer): void {
  const { device } = renderer.backend as { device?: { lost: Promise<Lost> } | null };
  if (!device) return;
  let released = false;
  const { dispose } = renderer;
  renderer.dispose = () => {
    released = true;
    return dispose.call(renderer);
  };
  // Al salir de la página el navegador también la suelta. Si vuelve con «atrás» ya sin ella, ahí sí se avisa.
  let left: Promise<void> | null = null;
  let back = (): void => {};
  window.addEventListener('pagehide', () => (left = new Promise((resolve) => (back = resolve))));
  window.addEventListener('pageshow', () => {
    left = null;
    back();
  });
  void device.lost.then(async (info) => {
    if (info.reason !== 'destroyed' || released) return;
    await left;
    renderer.onDeviceLost({ api: 'WebGPU', message: info.message || 'Unknown reason', reason: info.reason, originalEvent: info as unknown as Event });
  });
}
