/**
 * Una textura comprimida (.ktx2) guarda la imagen en todos sus tamaños, del más chico al más grande, y el grande solo pesa
 * tres cuartas partes. Al publicar (server/packWorld.ts) viaja en dos: una que se abre sola, a la mitad de tamaño, y el resto.
 * Con las dos se vuelve a armar el archivo, igual byte por byte.
 */

/** Dónde está cada cosa en la cabecera (khronos.org/ktx). */
const AT = { width: 20, height: 24, levels: 40, scheme: 44, index: 48, extra: 64, level: 80 } as const;
/** Lo que ocupa cada tamaño en el índice: dónde empieza, cuánto pesa y cuánto pesa abierto. */
const ENTRY = 24;
const ZSTD = 2;

export const halfOf = (file: string): string => file.replace(/\.ktx2$/, '-half.ktx2');
export const restOf = (file: string): string => file.replace(/\.ktx2$/, '-rest.bin');

const viewOf = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** `null` si ese archivo no se puede partir así. */
export function splitKtx2(file: Uint8Array): { half: Uint8Array; rest: Uint8Array } | null {
  const from = viewOf(file);
  const levels = from.getUint32(AT.levels, true);
  const starts = Array.from({ length: levels }, (_, k) => Number(from.getBigUint64(AT.level + k * ENTRY, true)));
  const [cut] = starts;
  const head = Math.min(...starts);
  const last = cut + Number(from.getBigUint64(AT.level + 8, true)) === file.length && starts.every((at, k) => !k || at < cut);
  if (levels < 2 || !last || from.getUint32(AT.scheme, true) !== ZSTD || from.getBigUint64(AT.extra, true)) return null;

  const half = new Uint8Array(cut - ENTRY);
  half.set(file.subarray(0, AT.level));
  half.set(file.subarray(AT.level + ENTRY, cut), AT.level);
  const to = viewOf(half);
  for (const at of [AT.width, AT.height]) to.setUint32(at, Math.max(1, from.getUint32(at, true) >> 1), true);
  to.setUint32(AT.levels, levels - 1, true);
  // El índice tiene un tamaño menos: todo lo que sigue se corre.
  for (const at of [AT.index, AT.index + 8]) if (from.getUint32(at, true)) to.setUint32(at, from.getUint32(at, true) - ENTRY, true);
  for (let k = 0; k < levels - 1; k++) to.setBigUint64(AT.level + k * ENTRY, BigInt(starts[k + 1] - ENTRY), true);

  const rest = new Uint8Array(4 + head + file.length - cut);
  viewOf(rest).setUint32(0, head, true);
  rest.set(file.subarray(0, head), 4);
  rest.set(file.subarray(cut), 4 + head);
  return { half, rest };
}

export function joinKtx2(half: Uint8Array, rest: Uint8Array): Uint8Array<ArrayBuffer> {
  const head = viewOf(rest).getUint32(0, true);
  const small = half.subarray(head - ENTRY);
  const file = new Uint8Array(rest.length - 4 + small.length);
  file.set(rest.subarray(4, 4 + head));
  file.set(small, head);
  file.set(rest.subarray(4 + head), head + small.length);
  return file;
}
