/** Un punto del eje: posición, metros recorridos y dirección. */
export interface Station {
  x: number;
  z: number;
  s: number;
  tx: number;
  tz: number;
}

type Point = readonly number[];

/** Las esquinas de un trazado, cambiadas por curvas de hasta `round` m por lado. */
function rounded(points: readonly Point[], round: number): Point[] {
  const out: Point[] = [points[0]];
  for (let i = 1; i + 1 < points.length; i++) {
    const [a, b, c] = [points[i - 1], points[i], points[i + 1]];
    const [la, lc] = [Math.hypot(a[0] - b[0], a[1] - b[1]), Math.hypot(c[0] - b[0], c[1] - b[1])];
    const r = Math.min(round, la * 0.48, lc * 0.48);
    const from = [b[0] + ((a[0] - b[0]) * r) / la, b[1] + ((a[1] - b[1]) * r) / la];
    const to = [b[0] + ((c[0] - b[0]) * r) / lc, b[1] + ((c[1] - b[1]) * r) / lc];
    const steps = Math.max(2, Math.ceil(r / 2));
    for (let k = 0; k <= steps; k++) {
      const [t, u] = [k / steps, 1 - k / steps];
      out.push([u * u * from[0] + 2 * u * t * b[0] + t * t * to[0], u * u * from[1] + 2 * u * t * b[1] + t * t * to[1]]);
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

const CELL = 12;

/** Eje de un túnel: suave, en filas parejas, con los metros contados desde su boca de entrada. */
export class Line {
  readonly rows: Station[] = [];
  /** Metros en la boca de salida. */
  readonly length: number;
  private readonly cells = new Map<number, number[]>();
  /** Resultado de `project`: metros a lo largo y hacia la derecha del eje. */
  readonly at = { s: 0, side: 0 };

  constructor(before: readonly Point[], axis: readonly Point[], after: readonly Point[], round: number, step: number, private readonly reach: number) {
    const points = rounded([...before, ...axis, ...after], round);
    const arc = [0];
    for (let i = 1; i < points.length; i++) arc.push(arc[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
    const nearest = (p: Point): number => {
      let [best, s] = [Infinity, 0];
      for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]];
        const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
        const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (dx * dx + dz * dz || 1)));
        const d = Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dz * t);
        if (d < best) [best, s] = [d, arc[i - 1] + (arc[i] - arc[i - 1]) * t];
      }
      return s;
    };
    const [zero, end, total] = [nearest(axis[0]), nearest(axis[axis.length - 1]), arc[arc.length - 1]];
    this.length = end - zero;
    // Una fila justo en cada boca.
    const marks = new Set<number>();
    for (const [a, b] of [[0, zero], [zero, end], [end, total]]) {
      const n = Math.max(1, Math.round((b - a) / step));
      for (let k = 0; k <= n; k++) marks.add(a + ((b - a) * k) / n);
    }
    let i = 1;
    for (const m of [...marks].sort((a, b) => a - b)) {
      if (this.rows.length && m - zero - this.rows[this.rows.length - 1].s < 0.01) continue;
      while (i < points.length - 1 && arc[i] < m) i++;
      const t = (m - arc[i - 1]) / (arc[i] - arc[i - 1] || 1);
      this.rows.push({ x: points[i - 1][0] + (points[i][0] - points[i - 1][0]) * t, z: points[i - 1][1] + (points[i][1] - points[i - 1][1]) * t, s: m - zero, tx: 0, tz: 0 });
    }
    this.rows.forEach((r, k) => {
      const [a, b] = [this.rows[Math.max(0, k - 1)], this.rows[Math.min(this.rows.length - 1, k + 1)]];
      const d = Math.hypot(b.x - a.x, b.z - a.z);
      [r.tx, r.tz] = [(b.x - a.x) / d, (b.z - a.z) / d];
    });
    for (let k = 0; k + 1 < this.rows.length; k++) {
      const [a, b] = [this.rows[k], this.rows[k + 1]];
      for (let u = Math.floor((Math.min(a.x, b.x) - reach) / CELL); u <= Math.floor((Math.max(a.x, b.x) + reach) / CELL); u++) {
        for (let v = Math.floor((Math.min(a.z, b.z) - reach) / CELL); v <= Math.floor((Math.max(a.z, b.z) + reach) / CELL); v++) {
          const key = u * 100003 + v;
          const list = this.cells.get(key);
          if (list) list.push(k);
          else this.cells.set(key, [k]);
        }
      }
    }
  }

  get start(): number {
    return this.rows[0].s;
  }

  get end(): number {
    return this.rows[this.rows.length - 1].s;
  }

  /** Deja en `at` dónde cae el punto; falso si está lejos del eje o pasado de sus puntas. */
  project(x: number, z: number): boolean {
    const list = this.cells.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL));
    if (!list) return false;
    let best = this.reach * this.reach;
    let found = false;
    for (const k of list) {
      const a = this.rows[k];
      const b = this.rows[k + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const l2 = dx * dx + dz * dz;
      const raw = ((x - a.x) * dx + (z - a.z) * dz) / l2;
      const t = Math.min(1, Math.max(0, raw));
      const ex = x - a.x - dx * t;
      const ez = z - a.z - dz * t;
      const d2 = ex * ex + ez * ez;
      if (d2 >= best || (k === 0 && raw < 0) || (k === this.rows.length - 2 && raw > 1)) continue;
      best = d2;
      found = true;
      this.at.s = a.s + (b.s - a.s) * t;
      this.at.side = Math.sqrt(d2) * (dx * ez - dz * ex > 0 ? 1 : -1);
    }
    return found;
  }

  /** Fila en que empieza el tramo de `s` y cuánto falta para la siguiente. */
  row(s: number): [number, number] {
    let [lo, hi] = [0, this.rows.length - 1];
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.rows[mid].s <= s) lo = mid;
      else hi = mid;
    }
    return [lo, Math.min(1, Math.max(0, (s - this.rows[lo].s) / (this.rows[hi].s - this.rows[lo].s)))];
  }

  /** El punto a `side` m a la derecha del eje, con su dirección. */
  point(s: number, side: number): Station {
    const [k, t] = this.row(s);
    const [a, b] = [this.rows[k], this.rows[k + 1]];
    let [tx, tz] = [a.tx + (b.tx - a.tx) * t, a.tz + (b.tz - a.tz) * t];
    const l = Math.hypot(tx, tz);
    [tx, tz] = [tx / l, tz / l];
    return { x: a.x + (b.x - a.x) * t - tz * side, z: a.z + (b.z - a.z) * t + tx * side, s, tx, tz };
  }
}
