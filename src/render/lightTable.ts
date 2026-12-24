import * as THREE from 'three/webgpu';
import { halfFloats } from './halfFloats';
import { tsl } from './tsl';

const { attribute, int, ivec2, textureLoad, uint } = tsl;

/** Lados de la tabla (texels, potencias de dos): cada luz ocupa dos, uno al lado del otro. */
const WIDTH_BITS = 8;
const WIDTH = 1 << WIDTH_BITS;
const HEIGHT = 64;
const ROOM = (WIDTH * HEIGHT) / 2;

const table = new Float32Array(WIDTH * HEIGHT * 4);
const texture = new THREE.DataTexture(table, WIDTH, HEIGHT, THREE.RGBAFormat, THREE.FloatType);
texture.magFilter = THREE.NearestFilter;
texture.minFilter = THREE.NearestFilter;
texture.generateMipmaps = false;
texture.name = 'place-lights';
texture.needsUpdate = true;

const known = new Map<string, number>();

/**
 * El número de una luz: el color de la luz propia (r, g, b), la fuerza de los reflectores, de qué altura suben y hasta
 * dónde (m). En todo el mapa hay unas 700 distintas y se repiten en millones de vértices: cada uno lleva solo el número.
 */
export function lightIndex(numbers: readonly number[]): number {
  // En 16 bits, como siempre fueron: las que solo cambian en lo que no se ve son la misma.
  const light = halfFloats(Float32Array.from(numbers));
  const key = light.join();
  const found = known.get(key);
  if (found !== undefined) return found;
  const index = known.size;
  if (index >= ROOM) throw new Error(`Más de ${ROOM} luces distintas en los lugares: agrandar HEIGHT en render/lightTable.ts`);
  known.set(key, index);
  table.set(light, index * 8);
  texture.needsUpdate = true;
  return index;
}

/** Lo que dice la tabla de la luz de este vértice; `half`: 0 = color y fuerza de los reflectores, 1 = sus alturas. */
const read = (half: 0 | 1) => {
  const at = attribute('aLight', 'uint').mul(uint(2)).add(uint(half));
  return textureLoad(texture, ivec2(int(at.bitAnd(uint(WIDTH - 1))), int(at.shiftRight(uint(WIDTH_BITS)))));
};

/** Color de la luz propia y, en w, la fuerza de los reflectores. Solo en el vértice. */
export const glowOf = read(0);
/** De qué altura suben los reflectores y hasta dónde (m). Solo en el vértice. */
export const floodOf = read(1);
