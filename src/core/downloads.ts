import Downloader from './downloadWorker?worker&inline';

/**
 * Bajar en un worker. Con el hilo principal ocupado armando la ciudad, Chrome deja de recibir lo que él pidió apenas se
 * llena un búfer de medio mega: la red quedaba casi quieta los nueve segundos que más falta hacía.
 */
let worker: Worker | null = null;
let nextId = 0;
const pending = new Map<number, (file: Blob | null) => void>();

/** Si el worker no arranca, nada llega por aquí: cada archivo lo pide quien lo necesita. */
function lose(): void {
  worker = null;
  for (const done of pending.values()) done(null);
  pending.clear();
}

export function downloadAside(url: string): Promise<Blob | null> {
  if (!worker) {
    worker = new Downloader();
    worker.onerror = lose;
    worker.onmessage = ({ data }: MessageEvent<{ id: number; file: Blob | null }>) => {
      pending.get(data.id)?.(data.file);
      pending.delete(data.id);
      // Al terminar la fila se cierra; si después hay más, se abre otro.
      setTimeout(() => {
        if (pending.size || !worker) return;
        worker.terminate();
        worker = null;
      }, 0);
    };
  }
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    worker!.postMessage({ id, url });
  });
}
