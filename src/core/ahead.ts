/**
 * Archivos que van a hacer falta, bajados antes de que les toque: por tandas, para que lo que más trabajo da llegue
 * antes sin repartirse la red con lo que sigue. Se guardan como viajan, comprimidos, y cada uno se entrega una sola vez.
 */

/** Baja un archivo entero; `null` si no llegó. */
type Get = (url: string) => Promise<Blob | null>;

const known = new Map<string, Promise<Blob | null>>();

/** Baja las tandas de `batches`, cada una de a `atOnce`. La segunda espera también a `beside`, que baja por su cuenta a la vez que la primera. */
export function fetchAhead(batches: string[][], atOnce: number, get: Get, beside: Promise<unknown> = Promise.resolve()): void {
  let before: Promise<unknown> = Promise.resolve();
  batches.forEach((urls, n) => {
    const asked = urls.filter((url) => !known.has(url));
    let next = 0;
    const lines = Array.from({ length: atOnce }, () => (n === 1 ? Promise.all([before, beside.catch(() => {})]) : before) as Promise<unknown>);
    const files = asked.map((url) => {
      let arrived!: (file: Blob | null) => void;
      known.set(url, new Promise((resolve) => (arrived = resolve)));
      return { url, arrived };
    });
    const work = async (turn: Promise<unknown>): Promise<void> => {
      await turn;
      while (next < files.length) {
        const { url, arrived } = files[next++];
        arrived(await get(url));
      }
    };
    before = Promise.all(lines.map(work));
  });
}

/** Ese archivo, cuando le toque llegar; `null` si no estaba en la fila o falló: lo pide quien lo necesita, con sus reintentos. */
export async function takeAhead(url: string): Promise<Blob | null> {
  const file = known.get(url);
  if (!file) return null;
  known.delete(url);
  return file;
}
