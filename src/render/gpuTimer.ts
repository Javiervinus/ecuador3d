import type * as THREE from 'three/webgpu';

/**
 * Tiempo real de GPU de cada frame (marcas de tiempo de WebGPU, o la extensión equivalente en
 * WebGL2): cubre todas las pasadas del frame (mundo, sombras y cabina). Los resultados llegan unos
 * frames después; no hay medida donde el navegador no la expone: ahí solo queda el tiempo de frame.
 */
export class GpuTimer {
  private readonly listeners: ((ms: number) => void)[] = [];
  private reading = false;

  constructor(private readonly renderer: THREE.WebGPURenderer) {}

  get available(): boolean {
    return this.renderer.hasFeature('timestamp-query');
  }

  onSample(listener: (ms: number) => void): void {
    this.listeners.push(listener);
  }

  /** Llamar al terminar el frame. Mientras llega una lectura no se pide otra. */
  end(): void {
    if (this.reading || !this.available) return;
    this.reading = true;
    this.renderer
      .resolveTimestampsAsync('render')
      .then((ms) => {
        if (ms) for (const fn of this.listeners) fn(ms);
      })
      .catch((err: unknown) => console.warn('[gpu]', err))
      .finally(() => {
        this.reading = false;
      });
  }
}
