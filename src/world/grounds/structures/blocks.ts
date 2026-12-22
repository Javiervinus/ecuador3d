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
  for (const { box, look, clad } of site.boxes) {
    const [x0, x1, y0, y1, z0, z1] = box;
    const foot = y0 > 0 ? y0 : -0.6;
    if (clad) {
      const lay = (a: Point, b: Point, out: Vec): void => {
        const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const rows = Math.max(1, Math.round((y1 - foot) / clad.size[1]));
        for (let r = 0; r < rows; r++) {
          const [h0, h1] = [foot + ((y1 - foot) * r) / rows, foot + ((y1 - foot) * (r + 1)) / rows];
          // Trabadas: una hilada sí y otra no empieza con media losa.
          const cuts = [0];
          for (let l = clad.size[0] * (r % 2 ? 0.5 : 1); l < long - 0.12; l += clad.size[0]) cuts.push(l);
          cuts.push(long);
          for (let k = 1; k < cuts.length; k++) {
            const [p, q] = [cuts[k - 1] / long, cuts[k] / long].map((f): Point => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
            const pick = Math.abs(Math.sin((p[0] + 31.7) * 12.9898 + (p[1] + r * 7.31) * 78.233) * 4375.5453) % 1;
            shapes.face([at(p[0], p[1], h0), at(q[0], q[1], h0), at(q[0], q[1], h1), at(p[0], p[1], h1)], out, clad.looks[Math.floor(pick * clad.looks.length)]);
          }
        }
      };
      lay([x0, z0], [x1, z0], [s, 0, -c]);
      lay([x0, z1], [x1, z1], [-s, 0, c]);
      lay([x0, z0], [x0, z1], [-c, 0, -s]);
      lay([x1, z0], [x1, z1], [c, 0, s]);
      shapes.face([at(x0, z0, y1), at(x1, z0, y1), at(x1, z1, y1), at(x0, z1, y1)], [0, 1, 0], look);
      if (y0 > 0) shapes.face([at(x0, z0, y0), at(x1, z0, y0), at(x1, z1, y0), at(x0, z1, y0)], [0, -1, 0], look);
    } else shapes.box(at((x0 + x1) / 2, (z0 + z1) / 2, foot), [x1 - x0, y1 - foot, z1 - z0], turn, look, y0 > 0);
    if (y0 > 2) continue;
    const ring = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]].map(([x, z]): Point => {
      const p = at(x, z, 0);
      return [p[0], p[2]];
    });
    walk.deck(ring, ring.map(() => floor + y1), true);
  }
  for (const tile of site.tiles ?? []) shapes.face(tile.ring.map(([u, v]) => at(u, tile.t, v)), [s, 0, -c], tile.look);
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
          // En cada quiebre los dos trazos se alargan hasta juntar sus esquinas de afuera.
          const miter = (from: Point, corner: Point, to?: Point): Point => {
            if (!to) return corner;
            const [p, q] = [[corner[0] - from[0], corner[1] - from[1]], [to[0] - corner[0], to[1] - corner[1]]];
            const l = Math.hypot(p[0], p[1]) || 1;
            const bend = Math.abs(Math.atan2(p[0] * q[1] - p[1] * q[0], p[0] * q[0] + p[1] * q[1]));
            const more = ((stroke / size) * 0.5 * Math.min(1, Math.tan(Math.min(bend, 2.4) / 2))) / l;
            return [corner[0] + p[0] * more, corner[1] + p[1] * more];
          };
          const shut = line.length > 3 && line[0][0] === line[line.length - 1][0] && line[0][1] === line[line.length - 1][1];
          const [before, after] = [line[k - 2] ?? (shut ? line[line.length - 2] : undefined), line[k + 1] ?? (shut ? line[1] : undefined)];
          const ends = [miter(line[k], line[k - 1], before), miter(line[k - 1], line[k], after)];
          const [a, b] = ends.map(([u, v]) => at(sign.at[0] + way * (x + u * size), sign.at[2] - depth / 2, sign.at[1] + v * size));
          shapes.beam(a, b, depth, stroke, sign.look);
        }
      }
      x += (glyph.width + gap) * size;
    }
  }
}
