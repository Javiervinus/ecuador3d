import type { Heightmap } from '../heightmap';

/** En cuántos círculos y en cuántas direcciones se mide el suelo bajo un lugar. */
export interface FootingSamples {
  rings: number;
  angles: number;
}

/** El suelo bajo un círculo de radio `radius`: el más alto (donde se asienta lo que va encima) y el más bajo (hasta donde baja su pie). */
export function footing(heightmap: Pick<Heightmap, 'sample'>, { x, z }: { x: number; z: number }, radius: number, { rings, angles }: FootingSamples): { top: number; bottom: number } {
  let top = heightmap.sample(x, z);
  let bottom = top;
  for (let i = 1; i <= rings; i++) {
    const r = (radius * i) / rings;
    for (let k = 0; k < angles; k++) {
      const a = (k / angles) * Math.PI * 2;
      const h = heightmap.sample(x + r * Math.cos(a), z + r * Math.sin(a));
      top = Math.max(top, h);
      bottom = Math.min(bottom, h);
    }
  }
  return { top, bottom };
}

/** Un contorno en planta: sus puntos (x, z). */
export type Outline = readonly (readonly number[])[];

/** El suelo en que se apoya un contorno: ni el más alto de sus puntos ni el más bajo, el del medio. */
export function middle(terrain: (x: number, z: number) => number, outline: Outline): number {
  const heights = outline.map(([x, z]) => terrain(x, z)).sort((a, b) => a - b);
  return heights[Math.floor(heights.length / 2)];
}
