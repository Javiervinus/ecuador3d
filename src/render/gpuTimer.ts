import type * as THREE from 'three/webgpu';
import type { GameConfig } from '../core/types';
import type { Node } from './tsl';

/**
 * Lo que trabajó la tarjeta gráfica en el último cuadro (ms). Las gráficas de los teléfonos empiezan una pasada (sus
 * vértices) mientras pintan la anterior: sumar lo que dura cada una, como hace three.js, cuenta dos veces ese rato.
 * `times` son el comienzo y el final de cada pasada (ns), en el orden de `uids`; el nombre termina en el número de cuadro.
 */
export function busyMs(times: BigUint64Array, uids: readonly string[]): number {
  const frame = uids.at(-1)?.split(':').at(-1);
  const passes = uids
    .map((uid, i) => ({ uid, from: Number(times[i * 2] - times[0]) / 1e6, to: Number(times[i * 2 + 1] - times[0]) / 1e6 }))
    .filter(({ uid }) => uid.split(':').at(-1) === frame)
    .sort((a, b) => a.from - b.from);
  let busy = 0;
  let end = -Infinity;
  for (const { from, to } of passes) {
    busy += Math.max(0, to - Math.max(from, end));
    end = Math.max(end, to);
  }
  return busy;
}

/**
 * ¿Se le pide a la tarjeta que se cronometre? En Safari, no: para leer las marcas WebKit deja la orden esperando a que
 * la tarjeta acabe (`encodeWaitForEvent`, bugs.webkit.org/show_bug.cgi?id=283385), y al mostrar el cuadro la página
 * espera a que esa orden salga. El procesador y la tarjeta trabajaban por turnos en vez de a la vez.
 */
export const timesTheCard = (cfg: GameConfig['quality']['gpuTimer']): boolean => cfg.enabled && !navigator.userAgent.includes(cfg.avoidIn);

/**
 * Tiempo real de GPU de cada frame (marcas de tiempo de WebGPU, o la extensión equivalente en
 * WebGL2): cubre todas las pasadas del frame (mundo, sombras y cabina). Los resultados llegan unos
 * frames después; donde no hay medida solo queda el tiempo de frame (y `GpuLatency` en los celulares).
 */
export class GpuTimer {
  private readonly listeners: ((ms: number) => void)[] = [];
  private reading = false;
  /** De dónde lee three.js las marcas de tiempo, y las últimas que leyó. */
  private pool: Node | null = null;
  private times: BigUint64Array | null = null;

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
    this.watch();
    this.renderer
      .resolveTimestampsAsync('render')
      .then((sum) => {
        const ms = this.busy() ?? sum;
        if (ms) for (const fn of this.listeners) fn(ms);
      })
      .catch((err: unknown) => console.warn('[gpu]', err))
      .finally(() => {
        this.reading = false;
      });
  }

  /** Se queda con una copia de las marcas de cada pasada: three.js 0.186.1 solo guarda cuánto duró. Con WebGL2 no hay. */
  private watch(): void {
    const pool = (this.renderer.backend as Node).timestampQueryPool?.render;
    if (!pool?.resultBuffer?.getMappedRange || pool === this.pool) return;
    this.pool = pool;
    const { resultBuffer } = pool;
    const read = resultBuffer.getMappedRange;
    resultBuffer.getMappedRange = (...asked: number[]): ArrayBuffer => {
      const range: ArrayBuffer = read.apply(resultBuffer, asked);
      this.times = new BigUint64Array(range).slice();
      return range;
    };
  }

  private busy(): number | null {
    const { times, pool } = this;
    this.times = null;
    const uids: string[] = pool ? [...pool.timestamps.keys()] : [];
    return times && uids.length && times.length === uids.length * 2 ? busyMs(times, uids) : null;
  }
}
