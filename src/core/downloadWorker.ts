/** Baja un archivo entero y lo entrega (ver core/downloads.ts). */
self.onmessage = async ({ data: { id, url } }: MessageEvent<{ id: number; url: string }>): Promise<void> => {
  let file: Blob | null = null;
  try {
    const res = await fetch(url, { priority: 'low' });
    if (res.ok) file = await res.blob();
  } catch {
    // Sin archivo: lo pide otra vez quien lo necesita.
  }
  postMessage({ id, file });
};
