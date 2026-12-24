/**
 * Las esquinas de las manzanas, redondeadas. La distancia al borde de la calzada es la menor de las que dan
 * las calles de alrededor: donde se juntan dos, la vereda terminaría en punta. Aquí se guardan, por texel,
 * las dos calzadas más cercanas que no van en la misma dirección, y con ellas se redondea la punta.
 */
export type CornerConfig = Record<string, number>;

/** Más juntas que esto (coseno entre lo que se aleja de cada una) son la misma calle, o una curva suya. */
const SAME = 0.94;
/** Cuánto se come una esquina recta, por metro de radio: en una punta más cerrada el radio baja y se come lo mismo. */
const BITE = Math.SQRT2 - 1;

/** Radio de la esquina que hace una calle de cada prioridad (m); lo que no está en la lista, el de la anterior. */
export function cornerRadius(cfg: CornerConfig, priority: number): number {
  let radius = 0;
  for (const [from, r] of Object.entries(cfg)) if (priority >= Number(from)) radius = r;
  return radius;
}

/** Con la casa cerca, la esquina se redondea menos: que le queden `room` m de vereda por delante. Sin vereda no se sabe dónde está la casa. */
export function roomyRadius(radius: number, walk: number, room: number): number {
  return walk > 0 ? Math.min(radius, Math.max(0, (Math.SQRT2 * walk - room) / BITE)) : radius;
}

export class Corners {
  /** De cada una de las dos: distancia a su borde, hacia dónde se aleja (x, z) y radio. */
  private readonly first: Float32Array;
  private readonly second: Float32Array;

  constructor(private readonly count: number) {
    this.first = new Float32Array(count * 4);
    this.second = new Float32Array(count * 4);
    this.clear();
  }

  clear(): void {
    this.first.fill(Infinity);
    this.second.fill(Infinity);
  }

  /**
   * Una calzada a `d` m (negativa adentro) del texel `p`: el tramo va hacia (ex, ez), el texel está en (rx, rz)
   * desde su comienzo, más cerca de la fracción `u`, y el medio de la calzada queda `middle` m a la derecha del eje.
   */
  add(p: number, d: number, ex: number, ez: number, rx: number, rz: number, u: number, middle: number, radius: number): void {
    const { first, second } = this;
    // Hacia dónde se aleja de ella: desde el medio de lo dibujado, o desde su punta.
    const len = Math.hypot(ex, ez) || 1;
    const off = (ex * rz - ez * rx) / len - middle;
    const past = (rx * ex + rz * ez) / len - u * len;
    const far = Math.hypot(off, past) * len || 1;
    const [gx, gz] = [(ex * past - ez * off) / far, (ez * past + ex * off) / far];
    const o = p * 4;
    const twin = first[o] < Infinity && first[o + 1] * gx + first[o + 2] * gz > SAME;
    if (d < first[o]) {
      // La que era la más cercana pasa a segunda, si no es la misma calle; la segunda se queda solo si sigue siendo otra.
      if (!twin && first[o] < Infinity) for (let k = 0; k < 4; k++) second[o + k] = first[o + k];
      else if (second[o] < Infinity && second[o + 1] * gx + second[o + 2] * gz > SAME) second[o] = Infinity;
      [first[o], first[o + 1], first[o + 2], first[o + 3]] = [d, gx, gz, radius];
    } else if (!twin && d < second[o]) [second[o], second[o + 1], second[o + 2], second[o + 3]] = [d, gx, gz, radius];
  }

  /** Distancia al borde ya redondeado en cada texel donde cambia. */
  round(set: (p: number, d: number) => void): void {
    const { first, second } = this;
    for (let p = 0; p < this.count; p++) {
      const o = p * 4;
      if (second[o] === Infinity) continue;
      const c = Math.max(-1, first[o + 1] * second[o + 1] + first[o + 2] * second[o + 2]);
      // Seno de medio ángulo de la punta.
      const half = Math.sqrt((1 + c) / 2);
      if (half < 0.05) continue;
      const r = Math.min(first[o + 3], second[o + 3]) * Math.min(1, BITE / (1 / half - 1 || BITE));
      const [a, b] = [r - first[o], r - second[o]];
      // Solo en el pedazo de la punta que queda fuera del círculo que toca los dos bordes.
      if (a <= b * c || b <= a * c || a <= 0 || b <= 0) continue;
      const d = r - Math.sqrt((a * a + b * b - 2 * a * b * c) / (1 - c * c));
      if (d < first[o]) set(p, d);
    }
  }
}
