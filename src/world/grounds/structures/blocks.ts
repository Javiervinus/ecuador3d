import letters from '../../../../config/grounds/letters.json';
import type { Point } from '../format';
import type { BlockSite, Vec } from './format';
import type { Shapes } from './shapes';
import type { Walkable } from './walk';

const STROKES = letters.strokes as unknown as Record<string, { width: number; lines: Point[][] }>;

/** Un conjunto de volúmenes rectos (un portal, un muro) en su propio marco: `s` a lo largo, `t` hacia atrás, y sobre el suelo. */
export function buildBlocks(shapes: Shapes, walk: Walkable, site: BlockSite, ground: (x: number, z: number) => number): void {
  const turn = (site.turn * Math.PI) / 180;
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const floor = (shapes.floor = ground(site.at[0], site.at[1]));
  const at = (x: number, z: number, y: number): Vec => [site.at[0] + c * x - s * z, floor + y, site.at[1] + s * x + c * z];
  for (const { box, look } of site.boxes) {
    const [x0, x1, y0, y1, z0, z1] = box;
    const foot = y0 > 0 ? y0 : -0.6;
    shapes.box(at((x0 + x1) / 2, (z0 + z1) / 2, foot), [x1 - x0, y1 - foot, z1 - z0], turn, look, y0 > 0);
    if (y0 > 2) continue;
    const ring = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]].map(([x, z]): Point => {
      const p = at(x, z, 0);
      return [p[0], p[2]];
    });
    walk.deck(ring, ring.map(() => floor + y1), true);
  }
  for (const sign of site.signs ?? []) {
    const { size, stroke, depth, gap } = sign;
    const glyphs = [...sign.text].map((k) => STROKES[k] ?? { width: letters.space, lines: [] });
    // Se lee desde el lado de adelante (t negativo), donde la derecha es la `s` que baja o la que sube según `mirror`.
    const way = sign.mirror ? -1 : 1;
    const total = glyphs.reduce((sum, g) => sum + (g.width + gap) * size, -gap * size);
    let x = -total / 2;
    for (const glyph of glyphs) {
      for (const line of glyph.lines) {
        for (let k = 1; k < line.length; k++) {
          const [a, b] = [line[k - 1], line[k]].map(([u, v]) => at(sign.at[0] + way * (x + u * size), sign.at[2] - depth / 2, sign.at[1] + v * size));
          shapes.beam(a, b, depth, stroke, sign.look);
        }
      }
      x += (glyph.width + gap) * size;
    }
  }
}
