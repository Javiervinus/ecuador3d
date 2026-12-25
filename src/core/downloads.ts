import type { Taken } from './ahead';
import Downloader from './downloadWorker?worker&inline';

/**
 * Bajar en un worker, que lleva la fila entera. Con el hilo principal ocupado armando la ciudad, Chrome deja de recibir lo
 * que él pidió apenas se llena un búfer de medio mega, y lo que falta por pedir espera a que se desocupe: la red quedaba
 * casi quieta justo cuando más falta hacía.
 */
export function downloadAside(batches: string[][], atOnce: number, beside: Promise<unknown>, take: Taken): void {
  const left = new Set(batches.flat());
  if (!left.size) return;
  const worker = new Downloader();
  // Si no arranca, nada llega por aquí: cada archivo lo pide quien lo necesita.
  worker.onerror = () => {
    worker.terminate();
    for (const url of left) take(url, null);
  };
  worker.onmessage = ({ data: { url, file } }: MessageEvent<{ url: string; file: Blob | null }>) => {
    left.delete(url);
    take(url, file);
    if (!left.size) worker.terminate();
  };
  worker.postMessage({ batches, atOnce });
  const open = (): void => worker.postMessage(null);
  beside.then(open, open);
}
