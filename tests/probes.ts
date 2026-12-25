/** Los puntos donde preguntarle a la física de un lugar: salen de sus piezas, porque un poste de 10 cm no lo toca ninguna cuadrícula. */
import type { Monuments } from '../src/world/monuments';
import { sitesOf } from './places';

type Shape = Monuments['sites'][number]['shapes'][number];

export interface Probe {
  x: number;
  z: number;
  /** Alturas donde una condición mal copiada se equivoca. */
  heights: number[];
}

/** Cuánto (m) adentro y afuera de cada borde, y arriba y abajo de cada tope. */
export const STEP = 0.05;
const sides = [-STEP, STEP];

/** Hacia dónde queda cada borde de una pieza y a qué distancia: el rumbo (rad) y los metros desde su centro. */
function edgesOf({ kind, a, b, angle, halfArc }: Shape): [number, number][] {
  const quarter = Math.PI / 2;
  if (kind === 'circle') return [0, 1, 2, 3].map((k) => [k * quarter, a]);
  if (kind === 'box') return [0, 1, 2, 3].map((k) => [angle + k * quarter, k % 2 ? b : a]);
  const middle = (a + b) / 2;
  return [[angle, a], [angle, b], [angle + halfArc, middle], [angle - halfArc, middle]];
}

function pointsOf(shape: Shape): [number, number][] {
  const { x, z, kind, outline, angle, halfArc } = shape;
  const polar = (turn: number, away: number): [number, number] => [x + Math.cos(turn) * away, z + Math.sin(turn) * away];
  if (kind === 'poly' && outline) {
    const points: [number, number][] = [[x, z]];
    for (let k = 0, m = outline.length - 2; k < outline.length; m = k, k += 2) {
      const [ax, az, bx, bz] = [outline[m], outline[m + 1], outline[k], outline[k + 1]];
      const length = Math.hypot(bx - ax, bz - az) || 1;
      for (const s of sides) points.push([(ax + bx) / 2 - ((bz - az) / length) * s, (az + bz) / 2 + ((bx - ax) / length) * s]);
    }
    return points;
  }
  const around = edgesOf(shape).flatMap(([turn, away]) => sides.map((s) => polar(turn, away + s)));
  // Las dos puntas de un sector se cruzan girando, no alejándose.
  if (kind === 'ring') {
    const middle = (shape.a + shape.b) / 2;
    for (const end of [-1, 1]) for (const s of sides) around.push(polar(angle + end * (halfArc + s / Math.max(middle, 1)), middle));
  }
  return [[x, z], ...around];
}

/** `clearance`: lo que mide quien pasa por debajo de algo. */
export function probesOf(monuments: Monuments, sample: (x: number, z: number) => number, clearance: number): Probe[] {
  return sitesOf(monuments).flatMap(({ shapes }) =>
    shapes.flatMap((shape) => {
      const { kind, top, bottom } = shape;
      return pointsOf(shape).map(([x, z]) => {
        const levels = [kind === 'poly' ? sample(x, z) + top : top, bottom, bottom - clearance].filter(Number.isFinite);
        return { x, z, heights: levels.flatMap((y) => sides.map((s) => y + s)) };
      });
    }),
  );
}
