import { APRON, COURT_APRON, COURT_JOINT, COURT_SEAM } from '../../formats/ground';

/**
 * Entre dos canchas pegadas, cuatro texeles vecinos guardan el marco de una y de otra, y mezclarlos pinta una cancha
 * entera en miniatura. Suma `COURT_SEAM` al código (canal 2 de `ground`) de los cuatro: ahí el shader los lee sin mezclar
 * (render/shading/courtSeam.ts). `owner`: el número de la cancha más cercana de cada texel, desde 1; 0 = ninguna.
 */
export function markCourtSeams(owner: Uint16Array, ground: Float32Array, side: number): void {
  const marked = new Set<number>();
  for (let p = 0; p + side < owner.length; p++) {
    if (p % side === side - 1) continue;
    const four = [p, p + 1, p + side, p + side + 1];
    const near = four.filter((q) => owner[q]);
    if (near.some((q) => owner[q] !== owner[near[0]])) for (const q of near) marked.add(q);
  }
  for (const q of marked) ground[q * 4 + 2] += COURT_SEAM;
}

/** Centro, eje, medio largo y medio ancho de una cancha. */
export type Court = readonly [x: number, z: number, ax: number, az: number, long: number, wide: number];

/** Cuánto falta (m) para entrar a la cancha por el lado que más y por el que menos; negativo, adentro. */
function outside([x, z, ax, az, long, wide]: Court, px: number, pz: number): [number, number] {
  const u = Math.abs((px - x) * ax + (pz - z) * az) - long;
  const v = Math.abs((pz - z) * ax - (px - x) * az) - wide;
  return [Math.max(u, v), Math.min(u, v)];
}

interface Raster {
  x0: number;
  z0: number;
  t: number;
  side: number;
}
type Reach = readonly [most: number, least: number];
/** Cada texel cerca de dos canchas a menos de `gap` m una de otra: cuánto falta para entrar a cada una (ver `outside`). */
function between(courts: readonly Court[], gap: number, { x0, z0, t, side }: Raster, visit: (p: number, a: Reach, b: Reach) => void): void {
  for (const [n, a] of courts.entries()) {
    const reach = Math.hypot(a[4], a[5]) + gap;
    const [i0, i1] = [a[0] - reach, a[0] + reach].map((x) => Math.min(side - 1, Math.max(0, Math.round((x - x0) / t + 0.5))));
    const [j0, j1] = [a[1] - reach, a[1] + reach].map((z) => Math.min(side - 1, Math.max(0, Math.round((z - z0) / t + 0.5))));
    for (const b of courts.slice(n + 1)) {
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) > reach + Math.hypot(b[4], b[5])) continue;
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const at = [x0 + (i - 0.5) * t, z0 + (j - 0.5) * t] as const;
          const toA = outside(a, ...at);
          if (toA[0] > gap) continue;
          const toB = outside(b, ...at);
          if (toA[0] + toB[0] < gap) visit(j * side + i, toA, toB);
        }
      }
    }
  }
}

/**
 * Sigue el piso entre dos canchas casi pegadas: baja la distancia al borde (canal 1 de `ground`) en la tira que las separa, y a los
 * texeles que ya marcó `markCourtSeams` les suma otro `COURT_SEAM`, para que el shader sepa que ahí las dos son un solo piso.
 */
export function joinCourts(courts: readonly Court[], ground: Float32Array, raster: Raster): void {
  between(courts, COURT_JOINT, raster, (p, [, endA], [, endB]) => {
    if (endA >= 0 || endB >= 0) return;
    ground[p * 4 + 1] = Math.min(ground[p * 4 + 1], Math.max(endA, endB, -raster.t));
    if (ground[p * 4 + 2] % 1 === COURT_SEAM) ground[p * 4 + 2] += COURT_SEAM;
  });
}

/** Entre dos canchas duras vecinas hay piso, no el pasto que inventa la foto: lo marca en el canal 3 de `ground`, hasta un texel adentro de cada una para que la mezcla no deje un filo. */
export function paveBetween(courts: readonly Court[], ground: Float32Array, raster: Raster): void {
  const { t } = raster;
  between(courts, COURT_APRON, raster, (p, [toA, endA], [toB, endB]) => {
    if (Math.min(toA, toB) > -1.5 * t && Math.max(endA, endB) < t) ground[p * 4 + 3] = APRON.mark;
  });
}
