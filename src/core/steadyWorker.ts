import cfg from '../../config/retry.json';
import { arrives, outdated, reopen, tellWaiting, wait } from './retry';

/** Un mensaje y lo que se entrega con él en vez de copiarse. */
export type Parcel = readonly [message: unknown, transfer?: Transferable[]];

/**
 * Un worker que se vuelve a pedir si su archivo no llega. El navegador lo avisa después de haberle entregado los
 * primeros mensajes, que se pierden con él: por eso no se le da el mensaje sino cómo armarlo, y se guarda hasta que
 * conteste por primera vez.
 */
export class SteadyWorker {
  onmessage: (event: MessageEvent) => void = () => {};
  /** Un error dentro del worker, ya andando. */
  onerror: ((event: ErrorEvent) => void) | null = null;

  private worker: Worker | null = null;
  private unanswered: (() => Parcel)[] | null = [];
  private closed = false;
  private tries = 0;

  constructor(
    /** De `import url from './x?worker&url'`. */
    private readonly url: string,
    /** Se agotaron los intentos: no va a contestar nunca. */
    private readonly lost: (reason: Error) => void,
  ) {
    this.open();
  }

  post(make: () => Parcel): void {
    this.unanswered?.push(make);
    if (this.worker) this.send(this.worker, make);
  }

  terminate(): void {
    this.closed = true;
    this.worker?.terminate();
  }

  private send(worker: Worker, make: () => Parcel): void {
    const [message, transfer = []] = make();
    worker.postMessage(message, transfer);
  }

  private open(): void {
    const worker = new Worker(this.url, { type: 'module' });
    this.worker = worker;
    worker.onmessage = (event) => {
      this.unanswered = null;
      this.onmessage(event);
    };
    worker.onerror = (event) => {
      // Un error del código trae su mensaje (ErrorEvent); el del archivo que no llegó, no.
      if (event instanceof ErrorEvent) {
        this.onerror?.(event);
        return;
      }
      worker.terminate();
      this.worker = null;
      void this.recover();
    };
    for (const make of this.unanswered ?? []) this.send(worker, make);
  }

  private async recover(): Promise<void> {
    const file = this.url.slice(this.url.lastIndexOf('/') + 1);
    console.warn('[retry]', file);
    while (this.tries < cfg.waitSeconds.length) {
      await wait(cfg.waitSeconds[this.tries++]);
      if (this.closed) return;
      if (await arrives(this.url)) return this.open();
      tellWaiting();
      if (!(await outdated())) continue;
      // Se publicó otra versión: ese archivo ya no existe. Entrando, se abre la nueva; a quien ya juega se le ofrece.
      if (!document.querySelector('.loading.done') && reopen()) return;
      break;
    }
    this.lost(new Error(`No llegó ${file}`));
  }
}
