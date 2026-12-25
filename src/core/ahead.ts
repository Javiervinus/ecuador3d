/**
 * Archivos que van a hacer falta, bajados antes de que les toque: en orden y de a pocos, para que los primeros lleguen
 * antes. Se guardan como viajan, comprimidos, y cada uno se entrega una sola vez.
 */

/** Baja un archivo entero; `null` si no llegó. */
type Get = (url: string) => Promise<Blob | null>;

interface Ahead {
  url: string;
  file: Promise<Blob | null>;
  arrived: (file: Blob | null) => void;
}

const waiting: Ahead[] = [];
const known = new Map<string, Ahead>();
let running = 0;

/** Pone `urls` al final de la fila, que baja de a `atOnce`. */
export function fetchAhead(urls: string[], atOnce: number, get: Get): void {
  for (const url of urls) {
    if (known.has(url)) continue;
    let arrived!: Ahead['arrived'];
    const file = new Promise<Blob | null>((resolve) => (arrived = resolve));
    const one = { url, file, arrived };
    known.set(url, one);
    waiting.push(one);
  }
  const next = (): void => {
    const one = waiting.shift();
    if (!one) return;
    running++;
    void get(one.url).then((file) => {
      one.arrived(file);
      running--;
      next();
    });
  };
  while (running < atOnce && waiting.length) next();
}

/** Ese archivo, cuando le toque llegar; `null` si no estaba en la fila o falló: lo pide quien lo necesita, con sus reintentos. */
export async function takeAhead(url: string): Promise<Blob | null> {
  const one = known.get(url);
  if (!one) return null;
  known.delete(url);
  return one.file;
}
