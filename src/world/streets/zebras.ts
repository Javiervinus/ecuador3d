import type { StripFields } from './strips';

/** Cuánto de la calle se mira a cada lado de un paso cebra para saber hacia dónde va (m): lo de más cerca cuenta más. */
const LOOK = 10;
/** Los pedazos de calle que van juntos (coseno): uno corto y atravesado, en un cruce mal alineado, no cuenta. */
const ALIKE = 0.9;
/** Hasta dónde se endereza desde su medio: el paso, su línea de pare y lo que mezcla el filtrado (m). */
const REACH = 4.8;
/** Lo que tiene que quedar derecho: la mitad del paso y un texel (m). */
const BAND = 2.9;
/** Desde esta desviación se ven dobladas las franjas (m). */
const BENT = 0.04;
/** Si otra calle tapa más que esta parte del paso, no se pinta el pedazo que asoma. */
const COVERED = 0.5;

export interface ZebraRoad {
  xz: number[];
  s: number[];
  crossings: number[];
  /** Lo más que hay del eje al borde de la calzada (m). */
  half: number;
  /** Cuánto se aparta del eje el medio de la calzada en `s` (m). */
  shift: (s: number) => number;
}

export interface ZebraFields extends StripFields {
  /** Lugar a lo largo de su calle y distancia al paso cebra más cercano. */
  along: Float32Array;
  crossing: Float32Array;
  /** La misma distancia, donde el bordillo baja a la calzada. */
  ramp: Float32Array;
}

/** El punto de la línea en `at`; antes y después de ella, sigue derecho. */
function pointAt(xz: number[], s: number[], at: number): [number, number] {
  let k = 1;
  while (k < s.length - 1 && s[k] < at) k++;
  const u = (at - s[k - 1]) / (s[k] - s[k - 1] || 1);
  return [xz[k * 2 - 2] + (xz[k * 2] - xz[k * 2 - 2]) * u, xz[k * 2 - 1] + (xz[k * 2 + 1] - xz[k * 2 - 1]) * u];
}

/** Hacia dónde va la calle alrededor de `at`: el rumbo en que va la mayor parte (0, 0 = no hay calle). */
function headingAt(xz: number[], s: number[], at: number): [number, number] {
  const parts: [number, number, number][] = [];
  for (let k = 1; k < s.length; k++) {
    const long = s[k] - s[k - 1];
    if (!(long > 0)) continue;
    // De este lado y del otro, cada uno con su distancia media.
    let weight = 0;
    for (const [from, to] of [[at - LOOK, at], [at, at + LOOK]]) {
      const [a, b] = [Math.max(from, s[k - 1]), Math.min(to, s[k])];
      if (b > a) weight += (b - a) * (1 - Math.abs((a + b) / 2 - at) / LOOK);
    }
    if (weight > 0) parts.push([(xz[k * 2] - xz[k * 2 - 2]) / long, (xz[k * 2 + 1] - xz[k * 2 - 1]) / long, weight]);
  }
  let [most, x, z] = [0, 0, 0];
  for (const [ux, uz] of parts) {
    const alike = parts.filter(([vx, vz]) => ux * vx + uz * vz > ALIKE);
    const weight = alike.reduce((sum, part) => sum + part[2], 0);
    if (weight <= most) continue;
    most = weight;
    [x, z] = [0, 1].map((e) => alike.reduce((sum, part) => sum + part[e] * part[2], 0));
  }
  const long = Math.hypot(x, z) || 1;
  return [x / long, z / long];
}

/**
 * Las franjas de un paso cebra van derechas. Cada texel mide su lugar en la línea de su calle y desde el medio de su calzada, así que
 * un quiebre de la línea o un medio que se corre dentro del paso las doblaba. Los texeles de un paso así se miden desde una sola
 * recta: la que lleva la calle a su alrededor.
 */
export function straightZebras({ curb, owner, across, along, crossing, ramp }: ZebraFields, roads: ZebraRoad[], grid: { x0: number; z0: number; t: number; side: number }, far: number): void {
  const { x0, z0, t, side } = grid;
  for (const [n, { xz, s, crossings, half, shift }] of roads.entries()) {
    const [first, last] = [s[0], s[s.length - 1]];
    for (const at of crossings) {
      const [x, z] = pointAt(xz, s, at);
      // El ajuste de la calle la ensancha algo más allá de su medio ancho.
      const reach = REACH + half + 4;
      if (x < x0 - reach || z < z0 - reach || x > x0 + side * t + reach || z > z0 + side * t + reach) continue;
      const [dx, dz] = headingAt(xz, s, at);
      if (!dx && !dz) continue;
      const mid = shift(at);
      // Lo que se aparta cada franja de una recta que pasa por el medio del paso.
      const off = (q: number): number => {
        const [px, pz] = pointAt(xz, s, q);
        return dx * (pz - z) - dz * (px - x) + shift(q) - mid;
      };
      // De un borde al otro, cuánto del paso es de su calle. Si se sale del tramo no se sabe.
      let [own, other, out] = [0, 0, 0];
      for (let w = mid - half + t / 2; w < mid + half; w += t) {
        const [i, j] = [Math.round((x - dz * w - x0) / t + 0.5), Math.round((z + dx * w - z0) / t + 0.5)];
        if (i < 0 || j < 0 || i >= side || j >= side) out++;
        else if (curb[j * side + i] < 0) owner[j * side + i] === n ? own++ : other++;
      }
      const covered = !out && other > COVERED * (own + other);
      let bent = covered || at - first < BAND || last - at < BAND;
      for (const q of [-1, -0.5, 0.5, 1]) bent ||= Math.abs(off(at + q * BAND)) > BENT;
      if (!bent) continue;
      const [i0, i1] = [Math.max(0, Math.floor((x - reach - x0) / t)), Math.min(side - 1, Math.ceil((x + reach - x0) / t) + 1)];
      const [j0, j1] = [Math.max(0, Math.floor((z - reach - z0) / t)), Math.min(side - 1, Math.ceil((z + reach - z0) / t) + 1)];
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const p = j * side + i;
          if (owner[p] !== n || curb[p] > 1.5 * t) continue;
          const here = Math.abs(along[p] - at);
          // Solo los que tienen este paso como el más cercano.
          if ((here > 2 * REACH && !covered) || Math.abs(here - crossing[p]) > 1e-3) continue;
          const [rx, rz] = [x0 + (i - 0.5) * t - x, z0 + (j - 0.5) * t - z];
          const ahead = rx * dx + rz * dz;
          if (covered) {
            crossing[p] = crossings.reduce((d, c) => (c === at ? d : Math.min(d, Math.abs(along[p] - c))), far);
            continue;
          }
          if (Math.abs(ahead) > REACH && here > REACH) continue;
          across[p] = dx * rz - dz * rx - mid;
          along[p] = at + ahead;
          crossing[p] = Math.abs(ahead);
          if (Math.abs(here - ramp[p]) < 1e-3) ramp[p] = crossing[p];
        }
      }
    }
  }
}
