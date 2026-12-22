import type { Point } from '../format';
import type { Vec } from './format';

/** Líneas en planta: largos, desvíos y esquinas redondeadas. */

export const distance = (a: Vec | Point, b: Vec | Point): number => Math.hypot(b[0] - a[0], b[b.length - 1] - a[a.length - 1]);

const lerp = (a: Vec, b: Vec, t: number): Vec => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Dirección en planta de a a b. */
export const heading = (a: Vec, b: Vec): Point => {
  const l = distance(a, b) || 1;
  return [(b[0] - a[0]) / l, (b[2] - a[2]) / l];
};

/** Cuánto dobla la línea en el punto k (rad, 0 en las puntas). */
export function turnAt(line: readonly Vec[], k: number): number {
  if (k <= 0 || k >= line.length - 1) return 0;
  const [u, v] = [heading(line[k - 1], line[k]), heading(line[k], line[k + 1])];
  return Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]);
}

/** La línea con sus esquinas redondeadas hasta `reach` m antes de cada una, en pasos de `step` m. */
export function rounded(line: readonly Vec[], reach: number, step: number): Vec[] {
  const out: Vec[] = [line[0]];
  for (let k = 1; k < line.length - 1; k++) {
    const [a, b, c] = [line[k - 1], line[k], line[k + 1]];
    const d = Math.min(reach, distance(a, b) * 0.49, distance(b, c) * 0.49);
    if (d < 0.05 || Math.abs(turnAt(line, k)) < 0.01) {
      out.push(b);
      continue;
    }
    const [p, q] = [lerp(b, a, d / distance(a, b)), lerp(b, c, d / distance(b, c))];
    const n = Math.max(2, Math.ceil((d * 2) / step));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      out.push(lerp(lerp(p, b, t), lerp(b, q, t), t));
    }
  }
  out.push(line[line.length - 1]);
  return out;
}

/** La línea con un punto cada `step` m como máximo. */
export function resampled(line: readonly Vec[], step: number): Vec[] {
  const out: Vec[] = [];
  for (let k = 0; k + 1 < line.length; k++) {
    const n = Math.max(1, Math.ceil(distance(line[k], line[k + 1]) / step));
    for (let i = 0; i < n; i++) out.push(lerp(line[k], line[k + 1], i / n));
  }
  out.push(line[line.length - 1]);
  return out;
}

/** Un punto de la línea a `s` m de su comienzo, y hacia dónde va ahí. */
export function pointAt(line: readonly Vec[], s: number): { at: Vec; dir: Point } {
  let left = s;
  for (let k = 0; k + 1 < line.length; k++) {
    const l = distance(line[k], line[k + 1]);
    if (left <= l || k + 2 === line.length) return { at: lerp(line[k], line[k + 1], l ? Math.min(1, Math.max(0, left / l)) : 0), dir: heading(line[k], line[k + 1]) };
    left -= l;
  }
  throw new Error('Línea de un solo punto');
}

export const lengthOf = (line: readonly Vec[]): number => line.reduce((sum, p, k) => (k ? sum + distance(line[k - 1], p) : 0), 0);

/** Los tramos de la línea donde `open` es falso, mirada cada `step` m. */
export function pieces(line: readonly Vec[], open: (at: Vec) => boolean, step = 0.1): Vec[][] {
  const out: Vec[][] = [];
  let run: Vec[] = [];
  const flush = (): void => {
    if (run.length > 1 && lengthOf(run) > 0.3) out.push(run);
    run = [];
  };
  let last: Vec | null = null;
  for (let k = 0; k + 1 < line.length; k++) {
    const [a, b] = [line[k], line[k + 1]];
    const n = Math.max(1, Math.ceil(distance(a, b) / step));
    for (let i = k ? 1 : 0; i <= n; i++) {
      const p = lerp(a, b, i / n);
      if (open(p)) {
        if (last && run.length && run[run.length - 1] !== last) run.push(last);
        flush();
        last = null;
        continue;
      }
      // Solo los vértices de la línea y las puntas del tramo.
      if (!run.length || i === n) run.push(p);
      last = p;
    }
  }
  flush();
  return out;
}
