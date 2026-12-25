/**
 * Cuentas del suelo, que se hacen cientos de miles de veces por tramo: dan los mismos bits que las de siempre
 * (`Math.hypot` de V8 y `DataUtils.toHalfFloat` de three.js), varias veces más rápido.
 */

/** `Math.hypot` de dos números: la del navegador acepta cualquier cantidad, y por eso tarda. */
export function hypot(x: number, y: number): number {
  const a = Math.abs(x);
  const b = Math.abs(y);
  const most = a > b ? a : b;
  if (most === 0) return 0;
  const less = (a > b ? b : a) / most;
  return Math.sqrt(1 + less * less) * most;
}

/** Tablas de medio float por signo y exponente: el valor base y cuánto se corre la mantisa. */
const BASE = new Uint16Array(512);
const SHIFT = new Uint8Array(512);
for (let i = 0; i < 256; i++) {
  const e = i - 127;
  const [base, shift] = e < -27 ? [0, 24] : e < -14 ? [0x0400 >> (-e - 14), -e - 1] : e <= 15 ? [(e + 15) << 10, 13] : [0x7bff, 24];
  BASE[i] = base;
  BASE[i | 256] = base | 0x8000;
  SHIFT[i] = SHIFT[i | 256] = shift;
}

/** Los números de `from` en medio float, recortados como three.js (lo que no cabe queda en el mayor). Se escriben en uno de `spare` si mide lo mismo. */
export function halves(from: Float32Array, spare?: ArrayBuffer[]): Uint16Array<ArrayBuffer> {
  const bits = new Uint32Array(from.buffer, from.byteOffset, from.length);
  const old = spare?.pop();
  const to = old?.byteLength === from.length * 2 ? new Uint16Array(old) : new Uint16Array(from.length);
  for (let k = 0; k < bits.length; k++) {
    const f = bits[k];
    const e = f >>> 23;
    to[k] = BASE[e] + ((f & 0x007fffff) >> SHIFT[e]);
  }
  return to;
}

/**
 * La memoria de trabajo de un tramo (unos 25 MB en arreglos): se usa otra vez en el siguiente, en el mismo orden,
 * en lugar de pedirla y soltarla cada vez. Cuando pasan unos segundos sin tramos, se suelta.
 */
export class Scratch {
  private kept: (Float32Array | Uint8Array | Int8Array)[] = [];
  private next = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly idleMs: number) {}

  /** Empieza un tramo: lo pedido para el anterior ya no se usa. */
  start(): void {
    this.next = 0;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => (this.kept = []), this.idleMs);
  }

  take<T extends Float32Array | Uint8Array | Int8Array>(Kind: new (length: number) => T, length: number, value = 0): T {
    const at = this.next++;
    const old = this.kept[at];
    if (old instanceof Kind && old.length === length) return old.fill(value) as T;
    const made = new Kind(length);
    this.kept[at] = made;
    return value ? (made.fill(value) as T) : made;
  }
}
