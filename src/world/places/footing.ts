import type { PlaceKit } from '../placeKit';

/** En cuántos círculos y en cuántas direcciones se mide el suelo bajo un lugar. */
export interface FootingSamples {
  rings: number;
  angles: number;
}

/** Suelo bajo un círculo de radio `radius` alrededor del origen: el más alto (donde se asienta) y el más bajo (hasta donde baja). */
export function footing({ root, terrain }: PlaceKit, radius: number, { rings, angles }: FootingSamples): { top: number; bottom: number } {
  let top = terrain(0, 0);
  let bottom = top;
  for (let i = 1; i <= rings; i++) {
    const r = (radius * i) / rings;
    for (let k = 0; k < angles; k++) {
      // Las direcciones son las del mundo: se deshace el giro del lugar.
      const a = (k / angles) * Math.PI * 2 + root.rotation.y;
      const h = terrain(r * Math.cos(a), r * Math.sin(a));
      top = Math.max(top, h);
      bottom = Math.min(bottom, h);
    }
  }
  return { top, bottom };
}
