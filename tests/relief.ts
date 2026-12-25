/** Un relieve inventado: el de verdad sale del mapa, que no está en git. */
import { Heightmap } from '../src/world/heightmap';
import city from './city.json';

/** Metros entre puntos, como el del mapa. */
const SPACING = 10;

interface Box {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/** El rectángulo que ocupan unos puntos, con `margin` m más por lado. */
export function boxAround(points: readonly (readonly number[])[], margin: number): Box {
  const [xs, zs] = [points.map((p) => p[0]), points.map((p) => p[1])];
  return { x0: Math.min(...xs) - margin, z0: Math.min(...zs) - margin, x1: Math.max(...xs) + margin, z1: Math.max(...zs) + margin };
}

/** Una ladera ondulada, de 1 a 5 m. */
const waves = (x: number, z: number): number => 3 + Math.sin(x * 0.01) + Math.cos(z * 0.01);

export function reliefOver({ x0, z0, x1, z1 }: Box, heightOf = waves): Heightmap {
  const [xmin, zmin] = [x0, z0].map((v) => Math.floor(v / SPACING) * SPACING);
  const [width, height] = [Math.ceil((x1 - xmin) / SPACING) + 1, Math.ceil((z1 - zmin) / SPACING) + 1];
  const data = Float32Array.from({ length: width * height }, (_, k) => heightOf(xmin + (k % width) * SPACING, zmin + Math.floor(k / width) * SPACING));
  return new Heightmap({ width, height, spacing: SPACING, xmin, zmin }, data);
}

const { size, nx, nz, xmin, zmin } = city.chunks;
const whole = reliefOver({ x0: xmin, z0: zmin, x1: xmin + nx * size, z1: zmin + nz * size });

/** El de toda la ciudad, para quien no dice dónde está. Cada quien recibe el suyo: las zonas lo hunden y lo emparejan. */
export const cityRelief = (): Heightmap => new Heightmap(whole, whole['data'].slice());
