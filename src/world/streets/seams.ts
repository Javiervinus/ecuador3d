/** Más torcidas que esto (seno del ángulo entre sus ejes), las baldosas de dos calles no calzan una con otra. */
const BENT = 0.09;

/** Distancia (m) del medio de dos texeles vecinos en una fila a los de alrededor: `w` por fila, desde (−n, −n). */
function disc(n: number, t: number): { w: number; d: Float32Array } {
  const w = 2 * n + 2;
  const d = new Float32Array(w * w);
  for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) d[j * w + i] = Math.hypot(i - n - 0.5, j - n) * t;
  return { w, d };
}

/**
 * Dónde se encuentran, en una vereda, las baldosas de dos calles que no van en la misma dirección: baja `junction` (la
 * distancia al cruce) a lo que hay hasta esa línea, en cada texel a menos de `reach` m de ella, y devuelve los que cambió.
 * Los datos traen el cruce de casi todas las esquinas, pero no de las que hacen dos calles que no comparten un punto (una
 * avenida de dos calzadas, un retorno); las que ya lo traen (a menos de `known` m) quedan como están.
 * `ground`: 2 en la vereda, 1 en lo que la rodea, 0 donde no se toca.
 */
export function seams(owner: Float32Array, bearing: Float32Array, ground: Uint8Array, junction: Float32Array, side: number, t: number, reach: number, known: number): number[] {
  const n = Math.ceil(reach / t);
  const { w, d } = disc(n, t);
  const touched: number[] = [];
  for (let p = 0; p + side < ground.length; p++) {
    if (ground[p] < 2) continue;
    const col = p % side;
    for (let down = 0; down < 2; down++) {
      const q = down ? p + side : p + 1;
      if (ground[q] < 2 || owner[q] === owner[p] || (!down && col === side - 1)) continue;
      if ((junction[p] < known && junction[q] < known) || Math.abs(Math.sin(bearing[q] - bearing[p])) < BENT) continue;
      const row = (p - col) / side;
      // El medio cae entre los dos: a lo largo, `n + 1` texeles a cada lado; a lo ancho, `n`.
      for (let b = -n; b <= n; b++) {
        for (let a = -n; a <= n + 1; a++) {
          const [i, j] = down ? [col + b, row + a] : [col + a, row + b];
          if (i < 0 || j < 0 || i >= side || j >= side) continue;
          const o = j * side + i;
          const far = d[(b + n) * w + a + n];
          if (far >= reach || far >= junction[o] || !ground[o]) continue;
          junction[o] = far;
          touched.push(o);
        }
      }
    }
  }
  return touched;
}
