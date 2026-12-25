/**
 * Archivos que van a hacer falta, bajados antes de que les toque: por tandas, para que lo que más trabajo da llegue
 * antes sin repartirse la red con lo que sigue. Se guardan como viajan, comprimidos, y cada uno se entrega una sola vez.
 */

/** Un archivo entero, o `null` si no llegó. */
export type Taken = (url: string, file: Blob | null) => void;

/** Quien los baja. La segunda tanda espera también a `beside`, que baja por su cuenta a la vez que la primera. */
type Bring = (batches: string[][], atOnce: number, beside: Promise<unknown>, take: Taken) => void;

/** Lo que index.html pidió antes de que llegara el código. */
const page = globalThis as { early?: Record<string, Promise<Blob | null>> };
const known = new Map<string, Promise<Blob | null>>(Object.entries(page.early ?? {}));
page.early = undefined;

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
  bring(asked, atOnce, beside, (url, file) => {
    arrived.get(url)?.(file);
    // Con esto se queda el archivo entero, y en el teléfono es memoria.
    arrived.delete(url);
  });
}

/** Ese archivo, cuando le toque llegar; `null` si no estaba en la fila o falló: lo pide quien lo necesita, con sus reintentos. */
export async function takeAhead(url: string): Promise<Blob | null> {
  const file = known.get(url);
  if (!file) return null;
  known.delete(url);
  return file;
}

/** Lo que un worker recibe de la fila de la página: qué archivos esperar, y cada uno cuando llega. */
type Lent = { coming: string[] } | { came: string; file: Blob | null };

/**
 * Archivos de la fila que usan la página y también cada uno de sus workers, que si no los bajaban otra vez. Se llama antes de
 * que la página los use. El que no llega se vuelve a pedir aquí, una vez para todos, con `insist`; si tampoco, lo pide quien lo
 * necesita. Nada queda guardado: cada worker recibe el suyo, y la página suelta el propio al usarlo.
 */
export function lendAhead(urls: string[], workers: { post(make: () => readonly [Lent]): void }[], insist: (url: string) => Promise<Blob>): void {
  const coming = urls.filter((url) => known.has(url));
  if (!coming.length) return;
  for (const worker of workers) worker.post(() => [{ coming }]);
  for (const url of coming) {
    const job = known.get(url)!.then((file) => file ?? insist(url).catch(() => null));
    known.set(url, job);
    void job.then((file) => {
      for (const worker of workers) worker.post(() => [{ came: url, file }]);
    });
  }
}

let arrive: Taken = () => {};

/** Del lado del worker: guarda lo prestado para `takeAhead`. Devuelve si el mensaje era eso. */
export function borrow(message: object): boolean {
  const lent = message as Partial<{ coming: string[]; came: string; file: Blob | null }>;
  if (lent.coming) fetchAhead([lent.coming], 1, Promise.resolve(), (_urls, _atOnce, _beside, take) => (arrive = take));
  else if (lent.came) arrive(lent.came, lent.file ?? null);
  else return false;
  return true;
}
