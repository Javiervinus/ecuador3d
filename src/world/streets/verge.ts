import type { VergeFile } from '../../formats/districts';
import { VERGE } from '../../formats/streets';

/**
 * El borde de un parterre (config/avenues/<avenida>-verge.json y config/districts/<barrio>/verge.json): dónde el
 * bordillo va pintado y dónde, detrás de él, hay una franja de grava roja con medias lunas blancas. Cómo se ven está en
 * config/pavement.json → verge: los colores se ajustaron en el juego contra la foto de Mapillary 3400260546914138,
 * comparando los dos con su asfalto; `line` es la línea amarilla de la calzada, a cuántos metros del bordillo va y su
 * ancho (la misma foto, 986217702325808 y 1131004801628136). El worker de calles lo guarda por texel en el canal del código
 * de las canchas, en negativo y solo lejos de ellas, y el shader (render/shading/roads.ts) lo dibuja con la distancia
 * al borde de la calzada: así sigue el bordillo del juego y no el de la imagen satelital.
 */
export type VergeConfig = Required<VergeFile>;

/** ¿Está (x, z) dentro del anillo [x, z, x, z…]? */
function inside(ring: readonly number[], x: number, z: number): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    if (ring[i + 1] > z !== ring[j + 1] > z && x < ((ring[j] - ring[i]) * (z - ring[i + 1])) / (ring[j + 1] - ring[i + 1]) + ring[i]) hit = !hit;
  }
  return hit;
}

/** Llama a `put` con cada texel (su lugar en la fila, y su x y z) que cae dentro del anillo. `corner`: el borde del tramo; hay un texel de margen por lado. */
function cover(ring: readonly number[], corner: readonly [number, number], t: number, side: number, put: (p: number, z: number) => void): void {
  const range = (axis: 0 | 1): [number, number] => {
    let [lo, hi] = [Infinity, -Infinity];
    for (let k = axis; k < ring.length; k += 2) [lo, hi] = [Math.min(lo, ring[k]), Math.max(hi, ring[k])];
    return [Math.max(0, Math.ceil((lo - corner[axis]) / t + 0.5)), Math.min(side - 1, Math.floor((hi - corner[axis]) / t + 0.5))];
  };
  const [i0, i1] = range(0);
  const [j0, j1] = range(1);
  for (let j = j0; j <= j1; j++) {
    const z = corner[1] + (j - 0.5) * t;
    for (let i = i0; i <= i1; i++) if (inside(ring, corner[0] + (i - 0.5) * t, z)) put(j * side + i, z);
  }
}

/** Escribe los códigos en el canal `channel` de `ground` (4 números por texel) donde `free` dice que no hay cancha. */
export function paintVerge(cfg: VergeConfig, ground: Float32Array, channel: number, free: (p: number) => boolean, corner: readonly [number, number], t: number, side: number): void {
  for (const { ring, white } of cfg.beds) {
    cover(ring, corner, t, side, (p, z) => {
      if (!free(p)) return;
      // Media luna: entra más en su centro y se cierra en las puntas.
      const turn = (z - white.centre) / white.period;
      const u = 2 * (turn - Math.round(turn));
      ground[p * 4 + channel] = -(VERGE.bed + white.depth * Math.max(0, 1 - u * u));
    });
  }
  for (const { ring } of cfg.paint) {
    cover(ring, corner, t, side, (p) => {
      if (!free(p)) return;
      const o = p * 4 + channel;
      ground[o] = ground[o] <= -VERGE.bed ? ground[o] - (VERGE.both - VERGE.bed) : -VERGE.paint;
    });
  }
}
