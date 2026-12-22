type Numbers = Float32Array | Uint8Array | Uint32Array;

/**
 * Lista de números que crece sola sobre un arreglo tipado. Se vuelve a usar (`length = 0`): una lista común
 * de cientos de miles de números deja basura en cada `push` y al copiarla, y limpiarla traba la imagen.
 */
export class Growable<T extends Numbers> {
  length = 0;

  constructor(private array: T) {}

  /** Lugar para `count` números más; devuelve el arreglo donde escribirlos, desde `length`. */
  reserve(count: number): T {
    const need = this.length + count;
    if (need > this.array.length) {
      const bigger = new (this.array.constructor as new (n: number) => T)(Math.max(need, this.array.length * 2));
      bigger.set(this.array.subarray(0, this.length));
      this.array = bigger;
    }
    return this.array;
  }

  /** Una copia justa de lo escrito. */
  cut(): T {
    return this.array.slice(0, this.length) as T;
  }
}
