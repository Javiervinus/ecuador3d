/** Segmentos en una grilla (listas compactas por celda) para encontrar los que pasan cerca de un punto. */
export class SegmentGrid {
  private readonly start: Int32Array;
  private readonly items: Int32Array;
  private readonly x0: number;
  private readonly z0: number;
  private readonly cols: number;
  private readonly rows: number;

  /** `data`: ax, az, bx, bz (y lo que siga) cada `stride` números. */
  constructor(
    readonly data: ArrayLike<number>,
    stride: number,
    private readonly cell: number,
  ) {
    let [x0, z0, x1, z1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let o = 0; o < data.length; o += stride) {
      x0 = Math.min(x0, data[o], data[o + 2]);
      x1 = Math.max(x1, data[o], data[o + 2]);
      z0 = Math.min(z0, data[o + 1], data[o + 3]);
      z1 = Math.max(z1, data[o + 1], data[o + 3]);
    }
    [this.x0, this.z0] = [x0, z0];
    this.cols = Math.max(1, Math.ceil((x1 - x0) / cell) || 1);
    this.rows = Math.max(1, Math.ceil((z1 - z0) / cell) || 1);
    const count = new Int32Array(this.cols * this.rows + 1);
    const visit = (each: (cell: number, o: number) => void): void => {
      for (let o = 0; o < data.length; o += stride) {
        const [i0, i1] = this.range(data[o], data[o + 2], this.x0, this.cols);
        const [j0, j1] = this.range(data[o + 1], data[o + 3], this.z0, this.rows);
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) each(j * this.cols + i, o);
      }
    };
    visit((c) => count[c + 1]++);
    for (let k = 0; k < this.cols * this.rows; k++) count[k + 1] += count[k];
    this.items = new Int32Array(count[this.cols * this.rows]);
    this.start = count.slice();
    visit((c, o) => (this.items[count[c]++] = o));
  }

  private range(a: number, b: number, origin: number, n: number): [number, number] {
    const c = (v: number): number => Math.min(n - 1, Math.max(0, Math.floor((v - origin) / this.cell)));
    return [c(Math.min(a, b)), c(Math.max(a, b))];
  }

  /** Los segmentos (con repetidos) de las celdas que toca el recuadro. */
  each(ax: number, az: number, bx: number, bz: number, visit: (o: number) => void): void {
    const [i0, i1] = this.range(ax, bx, this.x0, this.cols);
    const [j0, j1] = this.range(az, bz, this.z0, this.rows);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const c = j * this.cols + i;
      for (let k = this.start[c]; k < this.start[c + 1]; k++) visit(this.items[k]);
    }
  }
}
