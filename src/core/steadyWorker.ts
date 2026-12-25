import cfg from '../../config/retry.json';
import { arrives, outdated, reopen, tellWaiting, wait } from './retry';

/** Un mensaje y lo que se entrega con él en vez de copiarse. */
export type Parcel = readonly [message: unknown, transfer?: Transferable[]];

const codes = new Map<string, Promise<string>>();

/**
 * El código de un worker, bajado una sola vez para todos los suyos. El navegador pide ese archivo con la prioridad más
 * baja de todas: con la red llena llegaba detrás del mapa entero, y nadie armaba las casas ni las calles.
 */
function codeOf(url: string): Promise<string> {
  let code = codes.get(url);
  if (!code) {
    code = fetch(url, { priority: 'high' }).then(async (res) => {
      if (!res.ok || res.headers.get('content-type')?.includes('text/html')) throw new Error(`HTTP ${res.status} ${url}`);
      return URL.createObjectURL(new Blob([await res.blob()], { type: 'text/javascript' }));
    });
    codes.set(url, code);
    code.catch(() => codes.delete(url));
  }
  return code;
}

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
    // En desarrollo ese código importa otros archivos, y desde la memoria no los encuentra.
    if (import.meta.env.DEV || !cfg.codeFirst) this.start(this.url);
    // Si no llegó, lo pide el propio worker, con sus reintentos.
    else void codeOf(this.url).then((code) => this.start(code), () => this.start(this.url));
  }

  private start(url: string): void {
    if (this.closed) return;
    const worker = new Worker(url, { type: 'module' });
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
