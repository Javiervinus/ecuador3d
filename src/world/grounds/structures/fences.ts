import kit from '../../../../config/grounds/structures/kit.json';
import type { Point } from '../format';
import type { FenceName, FenceStyle, Vec } from './format';
import type { Shapes } from './shapes';
import type { Walkable } from './walk';

const STYLES = kit.fences as unknown as Record<FenceName, FenceStyle>;

/** Una cerca de malla a lo largo de una línea: postes, tubos y un paño por tramo entre postes. */
export function buildFence(shapes: Shapes, walk: Walkable, name: FenceName, line: readonly Point[], ground: (x: number, z: number) => number): void {
  const style = STYLES[name];
  const { post, height, look } = style;
  for (let k = 1; k < line.length; k++) {
    const [a, b] = [line[k - 1], line[k]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.round(long / post.every));
    const feet = Array.from({ length: n + 1 }, (_, i): Vec => {
      const [x, z] = [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n];
      return [x, ground(x, z), z];
    });
    feet.forEach((p, i) => {
      if (k > 1 && !i) return;
      shapes.tube([p[0], p[1] - 0.1, p[2]], [p[0], p[1] + height, p[2]], post.r, look);
    });
    for (let i = 1; i <= n; i++) {
      const [p, q] = [feet[i - 1], feet[i]];
      shapes.floor = p[1];
      shapes.net(p, q, style.mesh[0], style.mesh[1], look);
      for (const y of style.bars) shapes.tube([p[0], p[1] + y, p[2]], [q[0], q[1] + y, q[2]], style.bar, look);
    }
    const { pickets } = style;
    if (pickets) {
      const m = Math.round(long / pickets.every);
      const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
      // Del lado de afuera: a la izquierda de la línea.
      const [ox, oz] = [Math.sin(turn) * (post.r + pickets.depth / 2), -Math.cos(turn) * (post.r + pickets.depth / 2)];
      for (let i = 0; i < m; i++) {
        const f = (i + 0.5) / m;
        const [x, z] = [a[0] + (b[0] - a[0]) * f + ox, a[1] + (b[1] - a[1]) * f + oz];
        const y = ground(x, z);
        shapes.bar([x, y + pickets.foot, z], [x, y + pickets.heights[i % pickets.heights.length], z], pickets.width, pickets.depth, pickets.look, turn);
      }
    }
    walk.wall(a, b, [feet[0][1], feet[n][1]], height);
  }
}
