/**
 * Archivos que van a hacer falta enseguida, bajados antes de que les toque: en orden y de a pocos, para que los
 * primeros lleguen antes y lo que se espera ahora no se quede sin red. Se guardan como viajan, comprimidos, y cada
 * uno se entrega una sola vez.
 */

let waiting: string[] = [];
const arriving = new Map<string, Promise<Blob | null>>();

async function fetchOne(url: string): Promise<Blob | null> {
  try {
    const res = await fetch(url, { priority: 'low' });
    return res.ok ? await res.blob() : null;
  } catch {
    // Quien lo necesite lo pide otra vez, con sus reintentos.
    return null;
  }
}

/** Empieza a bajar `urls`, de a `atOnce`. */
export function fetchAhead(urls: string[], atOnce: number): void {
  waiting.push(...urls);
  const work = async (): Promise<void> => {
    for (let url = waiting.shift(); url; url = waiting.shift()) {
      const file = fetchOne(url);
      arriving.set(url, file);
      await file;
    }
  };
  for (let n = 0; n < atOnce; n++) void work();
}

/** Lo que ya llegó de ese archivo, o está llegando; `null` si no se pidió, todavía no le tocaba o falló. */
export async function takeAhead(url: string): Promise<Blob | null> {
  // Si espera su turno, lo baja quien ya lo necesita.
  waiting = waiting.filter((other) => other !== url);
  const file = arriving.get(url);
  if (!file) return null;
  arriving.delete(url);
  return file;
}
