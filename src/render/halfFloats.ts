/** `Float16Array` todavía no está en todos los navegadores ni en los tipos de esta versión de TypeScript. */
const HalfArray = (globalThis as unknown as { Float16Array?: Float32ArrayConstructor }).Float16Array ?? Float32Array;

/**
 * Números de 16 bits para un atributo; donde no existen, de 32. Van en un `Float16Array`: el
 * `Float16BufferAttribute` de three.js (enteros de 16 bits) llega mal a WebGPU, que los convierte a
 * 32. En WebGPU un atributo así va de a dos o de a cuatro, nunca de a tres.
 */
export function halfFloats(from: number | Float32Array | ArrayBuffer): Float32Array {
  return typeof from === 'number' ? new HalfArray(from) : new HalfArray(from as Float32Array);
}
