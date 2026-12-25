/** Baja las tandas que recibe y entrega cada archivo entero (ver core/downloads.ts). El segundo mensaje deja pasar a la segunda tanda. */
let letPass = (): void => {};
const passed = new Promise<void>((resolve) => (letPass = resolve));

async function get(url: string): Promise<Blob | null> {
  try {
    const res = await fetch(url, { priority: 'low' });
    return res.ok ? await res.blob() : null;
  } catch {
    // Sin archivo: lo pide otra vez quien lo necesita.
    return null;
  }
}

async function bring(batches: string[][], atOnce: number): Promise<void> {
  for (const [n, urls] of batches.entries()) {
    if (n === 1) await passed;
    let next = 0;
    const work = async (): Promise<void> => {
      while (next < urls.length) {
        const url = urls[next++];
        postMessage({ url, file: await get(url) });
      }
    };
    await Promise.all(Array.from({ length: atOnce }, work));
  }
}

self.onmessage = ({ data }: MessageEvent<{ batches: string[][]; atOnce: number } | null>): void => {
  if (data) void bring(data.batches, data.atOnce);
  else letPass();
};
