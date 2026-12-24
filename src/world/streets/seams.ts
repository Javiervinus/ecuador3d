/** Más torcidas que esto (seno del ángulo entre sus ejes), las baldosas de dos calles no calzan una con otra. */
const BENT = 0.09;

/**
 * Dónde se encuentran, en una vereda, las baldosas de dos calles que no van en la misma dirección: llama a `put` con
 * cada texel a menos de `reach` m de esa línea, y su distancia a ella. `ground`: 2 en la vereda, 1 en lo que la rodea. Los datos traen el cruce de casi todas
 * las esquinas, pero no de las que hacen dos calles que no comparten un punto (una avenida de dos calzadas, un retorno).
 */
export function seams(owner: Float32Array, bearing: Float32Array, ground: Uint8Array, side: number, t: number, reach: number, put: (p: number, d: number) => void): void {
  const n = Math.ceil(reach / t);
  const near = (x: number, z: number): void => {
    for (let j = Math.max(0, Math.floor(z) - n); j <= Math.min(side - 1, Math.ceil(z) + n); j++) {
      for (let i = Math.max(0, Math.floor(x) - n); i <= Math.min(side - 1, Math.ceil(x) + n); i++) {
        const d = Math.hypot(i - x, j - z) * t;
        if (d < reach && ground[j * side + i]) put(j * side + i, d);
      }
    }
  };
  for (let j = 0; j + 1 < side; j++) {
    for (let i = 0; i + 1 < side; i++) {
      const p = j * side + i;
      if (ground[p] < 2) continue;
      for (const q of [p + 1, p + side]) {
        if (ground[q] < 2 || owner[q] === owner[p] || Math.abs(Math.sin(bearing[q] - bearing[p])) < BENT) continue;
        near(q === p + 1 ? i + 0.5 : i, q === p + 1 ? j : j + 0.5);
      }
    }
  }
}
