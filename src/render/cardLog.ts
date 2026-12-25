import type * as THREE from 'three/webgpu';

interface Queue {
  submit(commands: Iterable<unknown>): void;
  onSubmittedWorkDone(): Promise<undefined>;
}

interface CardError {
  message?: string;
}

interface Device {
  queue: Queue;
  popErrorScope(): Promise<CardError | null>;
}

/**
 * Lo que la tarjeta gráfica alcanzó a decir antes de perderse, para el aviso (ui/bootNotice.ts): Safari no da ningún
 * mensaje con la pérdida. El último error de WebGPU, si hubo, y cuánto trabajo le quedaba sin terminar mientras carga:
 * Safari 27.1 y 27.2 cortan el proceso gráfico si un envío no acaba en 3 s (bugs.webkit.org 333642).
 * Nada de esto sale del dispositivo.
 */
export class CardLog {
  private readonly device: Device | null;
  private error = '';
  private sent = 0;
  private finished = 0;
  /** Desde cuándo espera el aviso de ahora (ms): uno a la vez, y cubre todo lo enviado hasta que se pidió. */
  private since: number | null = null;
  private watching = false;

  constructor(
    renderer: THREE.WebGPURenderer,
    /** Hasta cuántas letras se guardan de un error: los de un shader traen el código entero. */
    private readonly length: number,
  ) {
    // Los tipos de three.js dicen que llega un texto; llega esto.
    const inner = renderer as unknown as { onError(info: CardError): void; backend: { device?: Device | null } };
    const { onError } = inner;
    inner.onError = (info) => {
      this.note(info.message ?? '');
      onError.call(renderer, info);
    };
    this.device = inner.backend.device ?? null;
    const { device } = this;
    if (!device) return;
    // three.js recoge aquí los errores de sus programas, y entonces no llegan a `onError`.
    const { popErrorScope } = device;
    device.popErrorScope = async () => {
      const error = await popErrorScope.call(device);
      if (error) this.note(error.message ?? '');
      return error;
    };
    this.watch(device.queue);
  }

  /** Ya se entró: deja de contar envíos. Antes de que mida la calidad, que también se pone aquí (gpuLatency.ts). */
  rest(): void {
    if (!this.watching) return;
    this.watching = false;
    // Vuelve el del navegador, que está en el prototipo.
    delete (this.device?.queue as Partial<Queue>).submit;
  }

  /** «4 envíos sin terminar, hace 2,9 s · último error: …»; vacío si no hay nada que contar. */
  describe(): string {
    const left = this.sent - this.finished;
    const seconds = this.since === null ? 0 : (performance.now() - this.since) / 1000;
    const work = this.watching && left > 0 ? `${left} envíos sin terminar, hace ${seconds.toFixed(1).replace('.', ',')} s` : '';
    return [work, this.error && `último error: ${this.error}`].filter(Boolean).join(' · ');
  }

  private note(message: string): void {
    this.error = message.trim().replace(/\s+/g, ' ').slice(0, this.length);
  }

  private watch(queue: Queue): void {
    const { submit } = queue;
    this.watching = true;
    queue.submit = (commands) => {
      submit.call(queue, commands);
      this.sent++;
      this.ask(queue);
    };
  }

  private ask(queue: Queue): void {
    if (this.since !== null || !this.watching || this.sent === this.finished) return;
    const covers = this.sent;
    this.since = performance.now();
    queue.onSubmittedWorkDone().then(
      () => {
        this.finished = covers;
        this.since = null;
        this.ask(queue);
      },
      // Se perdió la tarjeta: queda como estaba, que es lo que se quiere contar.
      () => {},
    );
  }
}
