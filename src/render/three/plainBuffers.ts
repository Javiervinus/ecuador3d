import type * as THREE from 'three/webgpu';
import type { Node } from '../tsl';

/** GPUBufferUsage.COPY_DST (TypeScript no trae los valores): se le puede escribir después de creado. */
const COPY_DST = 0x8;

/** config/game.json → render.plainBuffers */
export interface PlainBuffers {
  /** Solo en el navegador cuyo nombre lleva esto (todos los de iPhone usan el motor de Safari); vacío, en todos. */
  only: string;
  /** Cada cuántos MB escritos se le pide a la gráfica que los copie y suelte la memoria de paso. */
  flushMegabytes: number;
}

/**
 * three.js 0.186.1 llena cada búfer nuevo con `getMappedRange()`, y Safari detiene ahí la página hasta que la gráfica
 * termina lo que tenga en fila: hasta medio segundo por malla en un iPhone (bugs.webkit.org 334312,
 * github.com/mrdoob/three.js/issues/35904). Aquí lo escribe en memoria de la página y se manda con `writeBuffer`,
 * que no espera. Se quita con three.js 0.188, que ya lo hace así.
 *
 * Con la gráfica ocupada, Safari guarda una copia de cada escritura hasta el próximo envío, y la guarda en el proceso
 * gráfico, que en un iPhone tiene mucho menos lugar que la página: al llegar mucho junto, se envía cada tanto.
 */
export function installPlainBuffers(renderer: THREE.WebGPURenderer, cfg: PlainBuffers): void {
  const { backend } = renderer as unknown as Node;
  if (!backend.isWebGPUBackend || !navigator.userAgent.includes(cfg.only)) return;
  const device: GPUDevice = backend.device;
  const create = device.createBuffer.bind(device);
  let waiting = 0;
  device.createBuffer = (descriptor) => {
    if (!descriptor.mappedAtCreation || !(descriptor.usage & COPY_DST)) return create(descriptor);
    const { label, size, usage } = descriptor;
    const buffer = create({ label, size, usage });
    const bytes = new ArrayBuffer(size);
    buffer.getMappedRange = () => bytes;
    buffer.unmap = () => {
      // Como cualquier otro desde aquí: quien lo lea de vuelta usa los suyos.
      const own: Partial<GPUBuffer> = buffer;
      delete own.getMappedRange;
      delete own.unmap;
      device.queue.writeBuffer(buffer, 0, bytes);
      waiting += size;
      if (waiting < cfg.flushMegabytes * 1e6) return;
      waiting = 0;
      device.queue.submit([]);
    };
    return buffer;
  };
}
