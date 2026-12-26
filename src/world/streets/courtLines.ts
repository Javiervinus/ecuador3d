import { PITCH_SPORT, PITCH_SURFACE } from '../../formats/ground';
import type { Court } from './courtSeams';

/** En cuántos puntos de cada lado se mira cuánto le falta al contorno. */
const SAMPLES = 64;
/** Qué parte de cada línea tiene que caer dentro del contorno, y lo más que se mete un lado (parte de su distancia al centro): en un contorno que no es casi rectangular no se achica más. */
const WHOLE = 0.9;
const MOST = 0.15;

/** Cuánto se queda el contorno `ring` (de a pares, `along` primero) antes de `far` m en el sentido de `sign`, a lo largo de un lado de medio largo `half`: de menos a más. */
function shortfalls(along: Float64Array, across: Float64Array, sign: number, far: number, half: number): Float64Array {
  const reach = new Float64Array(SAMPLES).fill(-far);
  for (let k = 0, n = along.length; k < n; k++) {
    const next = (k + 1) % n;
    const run = across[next] - across[k];
    if (!run) continue;
    for (let i = 0; i < SAMPLES; i++) {
      const t = (((i + 0.5) / SAMPLES) * 2 - 1) * half;
      const share = (t - across[k]) / run;
      if (share >= 0 && share <= 1) reach[i] = Math.max(reach[i], sign * (along[k] + (along[next] - along[k]) * share));
    }
  }
  return reach.map((v) => far - v).sort();
}

/**
 * El rectángulo de las líneas de una cancha: el que envuelve su contorno (`court`) sobresale donde un lado va torcido o una esquina
 * es redonda, y ahí la línea quedaba fuera del piso. Cada lado se mete hasta que casi toda su línea caiga dentro.
 */
export function courtLines([x, z, ax, az, long, wide]: Court, ring: readonly number[]): Court {
  const n = ring.length / 2;
  const [u, v] = [new Float64Array(n), new Float64Array(n)];
  for (let k = 0; k < n; k++) {
    const [dx, dz] = [ring[k * 2] - x, ring[k * 2 + 1] - z];
    u[k] = dx * ax + dz * az;
    v[k] = dz * ax - dx * az;
  }
  const inset = (along: Float64Array, across: Float64Array, sign: number, far: number, half: number): number =>
    Math.min(MOST * far, Math.max(0, shortfalls(along, across, sign, far, half)[Math.ceil(WHOLE * SAMPLES) - 1]));
  const [right, left] = [1, -1].map((sign) => long - inset(u, v, sign, long, wide));
  const [bottom, top] = [1, -1].map((sign) => wide - inset(v, u, sign, wide, long));
  const [along, across] = [(right - left) / 2, (bottom - top) / 2];
  return [x + ax * along - az * across, z + az * along + ax * across, ax, az, (right + left) / 2, (bottom + top) / 2];
}

/** ¿Es de cemento o pintada? Sin etiqueta, las de básquet, vóley y tenis. */
export function hardCourt(sport: number, surface: number): boolean {
  const { photo, hard, blue, teal } = PITCH_SURFACE;
  return surface === hard || surface === blue || surface === teal || (surface === photo && sport >= PITCH_SPORT.basketball);
}
