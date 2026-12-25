/**
 * Archivos que van a hacer falta, bajados antes de que les toque: por tandas, para que lo que más trabajo da llegue
 * antes sin repartirse la red con lo que sigue. Se guardan como viajan, comprimidos, y cada uno se entrega una sola vez.
 */

/** Un archivo entero, o `null` si no llegó. */
export type Taken = (url: string, file: Blob | null) => void;

/** Quien los baja. La segunda tanda espera también a `beside`, que baja por su cuenta a la vez que la primera. */
type Bring = (batches: string[][], atOnce: number, beside: Promise<unknown>, take: Taken) => void;

const known = new Map<string, Promise<Blob | null>>();

/** Baja las tandas de `batches`, una detrás de otra y cada una de a `atOnce`; con 0 no hay fila, y cada quien pide lo suyo. */
export function fetchAhead(batches: string[][], atOnce: number, beside: Promise<unknown>, bring: Bring): void {
  if (atOnce <= 0) return;
  const arrived = new Map<string, (file: Blob | null) => void>();
  const asked = batches.map((urls) =>
    urls.filter((url) => {
      if (known.has(url)) return false;
      known.set(url, new Promise((resolve) => arrived.set(url, resolve)));
      return true;
    }),
  );
  bring(asked, atOnce, beside, (url, file) => arrived.get(url)?.(file));
}

/** Ese archivo, cuando le toque llegar; `null` si no estaba en la fila o falló: lo pide quien lo necesita, con sus reintentos. */
export async function takeAhead(url: string): Promise<Blob | null> {
  const file = known.get(url);
  if (!file) return null;
  known.delete(url);
  return file;
}
