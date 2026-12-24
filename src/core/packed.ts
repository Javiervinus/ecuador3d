/**
 * Cómo viajan los archivos grandes del mapa que hacen falta para entrar. El mapa los guarda como los leen sus
 * pasos; al publicar (server/packWorld.ts) se reescriben así, sin perder ni un dato: cada número de 16 bits como
 * diferencia con el de la fila anterior, los bytes bajos juntos y los altos juntos, y gzip.
 */

/** Largo del archivo (bytes), números por fila y si van por columnas. */
const HEAD = 12;

/** `row`: cuántos números de 16 bits tiene una fila. `byColumn`: cada columna de corrido (registros), y no cada fila (imágenes). */
export function pack(bytes: Uint8Array, row: number, byColumn: boolean): Uint8Array<ArrayBuffer> {
  const n = bytes.length >> 1;
  const values = new Uint16Array(n);
  new Uint8Array(values.buffer).set(bytes.subarray(0, n * 2));
  const out = new Uint8Array(HEAD + bytes.length);
  new Uint32Array(out.buffer, 0, 3).set([bytes.length, row, +byColumn]);
  let o = HEAD;
  const put = (k: number): void => {
    const d = ((values[k] - (k < row ? 0 : values[k - row])) << 16) >> 16;
    const zig = (d << 1) ^ (d >> 15);
    out[o + n] = zig >> 8;
    out[o++] = zig;
  };
  if (byColumn) for (let c = 0; c < row; c++) for (let k = c; k < n; k += row) put(k);
  else for (let k = 0; k < n; k++) put(k);
  if (bytes.length & 1) out[out.length - 1] = bytes[bytes.length - 1];
  return out;
}

export function unpack(buffer: ArrayBuffer): ArrayBuffer {
  const [length, row, byColumn] = new Uint32Array(buffer, 0, 3);
  const n = length >> 1;
  const low = new Uint8Array(buffer, HEAD, n);
  const high = new Uint8Array(buffer, HEAD + n, n);
  const out = new Uint8Array(length);
  const values = new Uint16Array(out.buffer, 0, n);
  const step = byColumn ? row : 1;
  let o = 0;
  for (let c = 0; c < step; c++) {
    for (let k = c; k < n; k += step, o++) {
      const zig = low[o] | (high[o] << 8);
      values[k] = (k < row ? 0 : values[k - row]) + ((zig >> 1) ^ -(zig & 1));
    }
  }
  if (length & 1) out[length - 1] = new Uint8Array(buffer)[HEAD + length - 1];
  return out.buffer;
}

export const gunzip = (res: Response): Promise<ArrayBuffer> => new Response(res.body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();

/** El contenido de un archivo del mapa, haya viajado como haya viajado. */
export const contentOf = async (res: Response, packed: boolean | undefined): Promise<ArrayBuffer> => (packed ? unpack(await gunzip(res)) : res.arrayBuffer());
