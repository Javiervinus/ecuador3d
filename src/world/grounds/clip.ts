import type { Point } from './format';

/** Área con signo de un polígono (positiva si gira de x hacia z). */
export function area(poly: readonly Point[]): number {
  let sum = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) sum += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  return sum / 2;
}

/** Más chico que esto no se dibuja (m²). */
const SLIVER = 1e-4;

/** Parte de un polígono convexo a un lado de la recta a→b (`side` = 1: donde queda adentro de un triángulo positivo). */
function half(poly: readonly Point[], a: Point, b: Point, side: 1 | -1): Point[] {
  const out: Point[] = [];
  const [ax, az] = a;
  const [ux, uz] = [b[0] - ax, b[1] - az];
  let p = poly[0];
  let dp = side * (ux * (p[1] - az) - uz * (p[0] - ax));
  for (let i = 0; i < poly.length; i++) {
    const q = poly[i + 1 < poly.length ? i + 1 : 0];
    const dq = side * (ux * (q[1] - az) - uz * (q[0] - ax));
    if (dp >= 0) out.push(p);
    if (dp > 0 !== dq > 0 && dp !== dq) {
      const t = dp / (dp - dq);
      if (t > 0 && t < 1) out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
    p = q;
    dp = dq;
  }
  return out;
}

/** ¿Queda un polígono fuera de un triángulo de área positiva, entero al otro lado de uno de sus lados? */
function apart(poly: readonly Point[], triangle: readonly Point[]): boolean {
  for (let k = 0; k < 3; k++) {
    const a = triangle[k];
    const b = triangle[k < 2 ? k + 1 : 0];
    const [ux, uz] = [b[0] - a[0], b[1] - a[1]];
    let inside = false;
    for (const p of poly) if (ux * (p[1] - a[1]) - uz * (p[0] - a[0]) > 0) inside = true;
    if (!inside) return true;
  }
  return false;
}

/** Lo que queda de unos polígonos convexos al quitarles un triángulo de área positiva: también polígonos convexos. */
export function subtract(pieces: readonly Point[][], triangle: readonly Point[]): Point[][] {
  const out: Point[][] = [];
  for (const piece of pieces) {
    // Casi ninguno se toca: se ve antes de armar nada.
    if (apart(piece, triangle)) {
      out.push(piece);
      continue;
    }
    let rest: Point[] = piece;
    const cut: Point[][] = [];
    for (let k = 0; k < 3 && rest.length >= 3; k++) {
      const [a, b] = [triangle[k], triangle[(k + 1) % 3]];
      const away = half(rest, a, b, -1);
      if (away.length >= 3 && Math.abs(area(away)) > SLIVER) cut.push(away);
      rest = half(rest, a, b, 1);
    }
    // Si no se tocaban, sigue entero: no se parte por gusto.
    if (rest.length < 3 || Math.abs(area(rest)) <= SLIVER) out.push(piece);
    else out.push(...cut);
  }
  return out;
}

/** La parte de un polígono convexo donde un valor lineal (uno por vértice) está entre dos límites. */
export function band(poly: readonly Point[], value: readonly number[], low: number, high: number): Point[] {
  let [points, values] = [[...poly], [...value]];
  for (const [limit, side] of [[low, 1], [high, -1]] as const) {
    const [p2, v2]: [Point[], number[]] = [[], []];
    for (let i = 0; i < points.length; i++) {
      const j = (i + 1) % points.length;
      const [dp, dq] = [side * (values[i] - limit), side * (values[j] - limit)];
      if (dp >= 0) {
        p2.push(points[i]);
        v2.push(values[i]);
      }
      if (dp > 0 !== dq > 0 && dp !== dq) {
        const t = dp / (dp - dq);
        if (t > 0 && t < 1) {
          p2.push([points[i][0] + (points[j][0] - points[i][0]) * t, points[i][1] + (points[j][1] - points[i][1]) * t]);
          v2.push(limit);
        }
      }
    }
    [points, values] = [p2, v2];
  }
  return points.length >= 3 && Math.abs(area(points)) > SLIVER ? points : [];
}
