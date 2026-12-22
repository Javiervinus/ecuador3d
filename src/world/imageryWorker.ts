import { type BlockFormat, compress, type PhotoLevel } from './photoBlocks';

/** Lo mínimo del ámbito de un worker (el proyecto compila con la lib DOM, no WebWorker). */
interface WorkerScope {
  onmessage: ((event: MessageEvent<ImageryRequest>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}
const scope = self as unknown as WorkerScope;

/**
 * Worker: arma la imagen satelital de un chunk. Pide los tiles Web Mercator (al proxy o a la
 * fuente, según `template`), los decodifica y los pega en un OffscreenCanvas recortado al
 * rectángulo que cubre el chunk (más un margen para el filtrado), y lo devuelve comprimido para
 * la GPU (o como ImageBitmap, si la tarjeta no lee ningún formato de bloques).
 * Así la descarga, la decodificación y el pegado no tocan el hilo principal, y la textura
 * no carga con los pedazos de tiles que caen fuera del chunk (cerca de la mitad del área).
 * Guarda los tiles decodificados (LRU): los chunks vecinos comparten tiles del borde.
 */

export interface ImageryRequest {
  id: number;
  /** URL de cada tile, con {z}, {x} e {y} para completar. */
  template: string;
  zoom: number;
  tileSize: number;
  /** Rectángulo a componer, en píxeles globales del zoom. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Tiles decodificados que se conservan para reusar. */
  cacheSize: number;
  /** Formato que lee la tarjeta (null: ninguno). */
  format: BlockFormat | null;
}

export interface ImageryResult {
  id: number;
  ok: true;
  photo: ImageBitmap | PhotoLevel[];
}

export interface ImageryError {
  id: number;
  ok: false;
  error: string;
}

const tiles = new Map<string, Promise<ImageBitmap>>();

async function download(url: string): Promise<ImageBitmap> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return createImageBitmap(await res.blob());
}

function tile(req: ImageryRequest, x: number, y: number): Promise<ImageBitmap> {
  const k = `${req.zoom}/${x}/${y}`;
  const hit = tiles.get(k);
  if (hit) {
    // Reinsertar = marcar como usado recientemente (LRU por orden de inserción).
    tiles.delete(k);
    tiles.set(k, hit);
    return hit;
  }
  const url = req.template.replace('{z}', String(req.zoom)).replace('{x}', String(x)).replace('{y}', String(y));
  const job = download(url);
  tiles.set(k, job);
  // El que falla no se guarda: la próxima vez se vuelve a pedir.
  job.catch(() => tiles.get(k) === job && tiles.delete(k));
  while (tiles.size > req.cacheSize) {
    const oldest = tiles.keys().next().value as string;
    tiles.get(oldest)?.then((bmp) => bmp.close(), () => {});
    tiles.delete(oldest);
  }
  return job;
}

scope.onmessage = async (event: MessageEvent<ImageryRequest>) => {
  const req = event.data;
  const canvas = new OffscreenCanvas(req.width, req.height);
  try {
    const ts = req.tileSize;
    // Comprimida se vuelve a leer desde el procesador: el lienzo se queda en su memoria.
    const ctx = canvas.getContext('2d', { willReadFrequently: req.format !== null });
    if (!ctx) throw new Error('OffscreenCanvas 2D no disponible');
    const tx0 = Math.floor(req.x / ts);
    const ty0 = Math.floor(req.y / ts);
    const tx1 = Math.floor((req.x + req.width - 1) / ts);
    const ty1 = Math.floor((req.y + req.height - 1) / ts);
    const jobs: Promise<void>[] = [];
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        jobs.push(tile(req, tx, ty).then((bmp) => ctx.drawImage(bmp, tx * ts - req.x, ty * ts - req.y)));
      }
    }
    await Promise.all(jobs);
    if (req.format) {
      const levels = compress(ctx.getImageData(0, 0, req.width, req.height).data, req.width, req.height, req.format);
      const result: ImageryResult = { id: req.id, ok: true, photo: levels };
      scope.postMessage(result, [levels[0].data.buffer]);
    } else {
      const bitmap = canvas.transferToImageBitmap();
      const result: ImageryResult = { id: req.id, ok: true, photo: bitmap };
      scope.postMessage(result, [bitmap]);
    }
  } catch (err) {
    const error: ImageryError = { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) };
    scope.postMessage(error);
  } finally {
    // Sin esperar al recolector: Safari cuenta la memoria de cada lienzo mientras exista.
    canvas.width = canvas.height = 0;
  }
};
