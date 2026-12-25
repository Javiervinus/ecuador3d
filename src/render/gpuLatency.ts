import type * as THREE from 'three/webgpu';

interface Queue {
  submit(commands: Iterable<unknown>): void;
  onSubmittedWorkDone(): Promise<undefined>;
}

/**
 * Cuánto trabaja la tarjeta gráfica en cada cuadro donde WebGPU no da marcas de tiempo (GpuTimer): desde el
 * primer pedido del cuadro, o desde que terminó el anterior si todavía iba con él, hasta que la cola avisa que
 * acabó. Con la tarjeta llena es su tiempo real; si le sobra, cuenta también lo que esperó al procesador. Pide
 * un aviso por cuadro: se enciende solo para medir.
 */
export class GpuLatency {
  private readonly queue: Queue | null;
  private began = 0;
  private done = 0;
  private on = false;

  constructor(
    renderer: THREE.WebGPURenderer,
    private readonly onSample: (ms: number) => void,
  ) {
    const { device } = renderer.backend as { device?: { queue: Queue } | null };
    this.queue = device?.queue ?? null;
  }

  /** Solo con WebGPU. */
  get available(): boolean {
    return this.queue !== null;
  }

  start(): void {
    const { queue } = this;
    if (!queue || this.on) return;
    this.on = true;
    this.began = 0;
    const { submit } = queue;
    queue.submit = (commands) => {
      this.began ||= performance.now();
      submit.call(queue, commands);
    };
  }

  /** Llamar al terminar cada cuadro. */
  end(): void {
    const { queue, began } = this;
    if (!queue || !this.on || !began) return;
    this.began = 0;
    queue.onSubmittedWorkDone().then(
      () => {
        const now = performance.now();
        if (this.on) this.onSample(now - Math.max(began, this.done));
        this.done = now;
      },
      // Se perdió la tarjeta: lo avisa render/three/deviceLost.ts.
      () => {},
    );
  }

  stop(): void {
    if (!this.on) return;
    this.on = false;
    // Vuelve el del navegador, que está en el prototipo.
    delete (this.queue as Partial<Queue>).submit;
  }
}
