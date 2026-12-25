import type * as THREE from 'three/webgpu';
import type { Quality } from '../render/quality';

/** Lo que hizo el juego en un cuadro. */
export interface Glance {
  /** Lo que tomó el procesador en armarlo (ms). */
  cpu: number;
  draws: number;
  uploadedKB: number;
  /** Se rehízo la sombra lejana (render/cityShadow.ts). */
  farShadow: boolean;
  /** Geometrías y programas que no estaban. */
  pieces: number;
  programs: number;
  pixelRatio: number;
  yielding: number;
}

interface Queue {
  writeBuffer(buffer: unknown, at: number, data: ArrayBuffer | ArrayBufferView, from?: number, size?: number): void;
  onSubmittedWorkDone(): Promise<undefined>;
}

interface Backend {
  device?: { queue: Queue } | null;
  gl?: WebGL2RenderingContext;
}

type Draw = Parameters<THREE.WebGPURenderer['setRenderObjectFunction']>[0];

/**
 * Mira cada cuadro para la prueba que camina sola (route.ts). Se engancha a la cola de la tarjeta mientras dura y la
 * deja como estaba: jugando sin medir, nada de esto corre.
 */
export class Glances {
  private bytes = 0;
  private far: number;
  private geometries: number;
  private programs: number;
  private done = 0;
  private on = true;
  private readonly undo: (() => void)[] = [];

  constructor(
    private readonly renderer: THREE.WebGPURenderer,
    private readonly quality: Quality,
    private readonly farDraws: () => number,
    /** Lo que tardó la tarjeta en terminar un cuadro ya armado (ms). Solo WebGPU lo dice. */
    private readonly finished: (ms: number) => void,
    /** Dibuja una cosa sí y otra no: para saber si el freno son los dibujos. */
    half: boolean,
  ) {
    const { device, gl } = this.backend;
    const count = (data: unknown, size?: number): void => {
      const view = data as { byteLength?: number; BYTES_PER_ELEMENT?: number } | null;
      this.bytes += size ? size * (view?.BYTES_PER_ELEMENT ?? 1) : (view?.byteLength ?? 0);
    };
    if (device) {
      const { queue } = device;
      this.wrap(queue, 'writeBuffer', (args) => count(args[2], args[4] as number | undefined));
    } else if (gl) {
      this.wrap(gl, 'bufferSubData', (args) => count(args[2], args[4] as number | undefined));
      this.wrap(gl, 'bufferData', (args) => count(args[1]));
    }
    if (half) {
      const before = renderer.getRenderObjectFunction() as Draw;
      renderer.setRenderObjectFunction((object, ...rest) => {
        if (object.id % 2) renderer.renderObject(object, ...rest);
      });
      this.undo.push(() => renderer.setRenderObjectFunction(before));
    }
    const { memory } = renderer.info;
    [this.far, this.geometries, this.programs] = [farDraws(), memory.geometries, memory.programs];
  }

  /** Al terminar de armar cada cuadro. */
  take(cpu: number): Glance {
    const { renderer, quality, backend } = this;
    const { memory, render } = renderer.info;
    const { pixelRatio, yielding } = quality.current;
    const far = this.farDraws();
    const glance: Glance = {
      cpu,
      draws: render.drawCalls,
      uploadedKB: this.bytes / 1024,
      farShadow: far !== this.far,
      pieces: Math.max(0, memory.geometries - this.geometries),
      programs: Math.max(0, memory.programs - this.programs),
      pixelRatio,
      yielding: yielding ?? 0,
    };
    this.bytes = 0;
    [this.far, this.geometries, this.programs] = [far, memory.geometries, memory.programs];
    const sent = performance.now();
    backend.device?.queue.onSubmittedWorkDone().then(
      () => {
        const now = performance.now();
        if (this.on) this.finished(now - Math.max(sent, this.done));
        this.done = now;
      },
      // Se perdió la tarjeta: lo avisa render/three/deviceLost.ts.
      () => {},
    );
    return glance;
  }

  stop(): void {
    this.on = false;
    for (const undo of this.undo.splice(0)) undo();
  }

  private get backend(): Backend {
    return this.renderer.backend as unknown as Backend;
  }

  /** Mira los argumentos de una función del navegador, que sigue haciendo lo suyo. */
  private wrap<T extends object, K extends keyof T>(owner: T, name: K, look: (args: unknown[]) => void): void {
    const mine = Object.hasOwn(owner, name);
    const real = owner[name] as (...args: unknown[]) => unknown;
    owner[name] = ((...args: unknown[]) => {
      look(args);
      return real.apply(owner, args);
    }) as T[K];
    this.undo.push(() => {
      if (mine) owner[name] = real as T[K];
      else delete owner[name];
    });
  }
}
