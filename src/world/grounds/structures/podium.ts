import type { Point } from '../format';
import type { PodiumSite, Vec } from './format';
import type { Shapes } from './shapes';
import type { Walkable } from './walk';

const rad = (deg: number): number => (deg * Math.PI) / 180;
const area = (ring: readonly Point[]): number => ring.reduce((sum, p, k) => sum + p[0] * ring[(k + 1) % ring.length][1] - ring[(k + 1) % ring.length][0] * p[1], 0);

/** El mismo contorno, `d` m más adentro; en las puntas agudas no se aleja más del doble. */
function inset(ring: readonly Point[], d: number): Point[] {
  const way = Math.sign(area(ring));
  const n = ring.length;
  const normal = (a: Point, b: Point): Point => {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(-(b[1] - a[1]) / l) * way, ((b[0] - a[0]) / l) * way];
  };
  return ring.map((p, k) => {
    const [u, v] = [normal(ring[(k + n - 1) % n], p), normal(p, ring[(k + 1) % n])];
    const m = d / Math.max(0.5, 1 + u[0] * v[0] + u[1] * v[1]);
    return [p[0] + (u[0] + v[0]) * m, p[1] + (u[1] + v[1]) * m];
  });
}

/**
 * Un edificio bajo con el techo de terraza: portal de columnas y vidrio alrededor, losa de borde visto y escaleras
 * que bajan a la calle. Las alturas son las del mundo.
 */
export function buildPodium(shapes: Shapes, walk: Walkable, site: PodiumSite, ground: (x: number, z: number) => number): void {
  const { ring, floor, top, slab, looks } = site;
  const n = ring.length;
  const wall = inset(ring, site.arcade);
  const at = (p: Point, y: number): Vec => [p[0], y, p[1]];
  const way = Math.sign(area(ring));
  const edges = (line: readonly Point[], low: number, high: number, look: PodiumSite['looks']['wall'], out = 1): void =>
    line.forEach((p, k) => {
      const q = line[(k + 1) % n];
      shapes.face([at(p, low), at(q, low), at(q, high), at(p, high)], [(q[1] - p[1]) * way * out, 0, -(q[0] - p[0]) * way * out], look);
    });
  shapes.floor = floor;
  shapes.flat(ring, floor, 1, looks.walk);
  edges(ring, floor - site.foot, floor, looks.slab);
  shapes.flat(ring, floor - site.foot, -1, looks.slab);
  edges(wall, floor, floor + 0.4, looks.base);
  edges(wall, floor + 0.4, top - slab, looks.wall);
  shapes.flat(ring, top - slab, -1, looks.slab);
  edges(ring, top - slab, top, looks.edge);
  // Los parantes de las vitrinas.
  wall.forEach((p, k) => {
    const q = wall[(k + 1) % n];
    const count = Math.max(1, Math.round(Math.hypot(q[0] - p[0], q[1] - p[1]) / site.mullion));
    for (let i = 0; i < count; i++) {
      const c: Point = [p[0] + ((q[0] - p[0]) * i) / count, p[1] + ((q[1] - p[1]) * i) / count];
      shapes.bar(at(c, floor + 0.4), at(c, top - slab), 0.14, 0.14, looks.edge, Math.atan2(q[1] - p[1], q[0] - p[0]));
    }
  });
  const row = inset(ring, site.column.inset);
  row.forEach((p, k) => {
    const q = row[(k + 1) % n];
    const count = Math.max(1, Math.round(Math.hypot(q[0] - p[0], q[1] - p[1]) / site.column.every));
    for (let i = 0; i < count; i++) {
      const c: Point = [p[0] + ((q[0] - p[0]) * i) / count, p[1] + ((q[1] - p[1]) * i) / count];
      shapes.tube(at(c, floor), at(c, top - slab), site.column.r, looks.column);
      if (site.column.foot) shapes.tube(at(c, floor), at(c, floor + site.column.foot), site.column.r + 0.03, looks.stairs);
      walk.post(c, site.column.r, floor, top - slab - floor);
      // Hacia el agua, el piso vuela sobre pilotes.
      const land = ground(...c);
      if (land < floor - site.foot) shapes.tube(at(c, land - 0.5), at(c, floor - site.foot + 0.05), site.piles, looks.slab);
    }
  });
  // Arriba, el suelo es la terraza: la luz de sus faroles cuenta desde ahí.
  shapes.floor = top;
  shapes.flat(ring, top, 1, looks.floor);
  const level = (line: readonly Point[], y: number, solid: boolean): void => {
    // El plano sale de los tres primeros puntos: que no estén en línea.
    const k = line.findIndex((p, i) => {
      const [q, r] = [line[(i + 1) % n], line[(i + 2) % n]];
      return Math.abs((q[0] - p[0]) * (r[1] - p[1]) - (r[0] - p[0]) * (q[1] - p[1])) > 1;
    });
    const turned = [...line.slice(k), ...line.slice(0, k)];
    walk.deck(turned, turned.map(() => y), solid);
  };
  level(ring, floor, true);
  level(ring, top, false);
  level(wall, top - 0.02, true);
  for (const s of site.stairs) {
    const d: Point = [Math.cos(rad(s.turn)), Math.sin(rad(s.turn))];
    const w: Point = [(-d[1] * s.width) / 2, (d[0] * s.width) / 2];
    const spot = (r: number, side: number): Point => [s.at[0] + d[0] * r + w[0] * side, s.at[1] + d[1] * r + w[1] * side];
    let count = 1;
    while (top - count * s.rise > ground(...spot(count * s.tread, 0)) && count < 80) count++;
    const long = count * s.tread;
    const low = top - count * s.rise;
    shapes.floor = low;
    for (let k = 1; k < count; k++) {
      const y = top - k * s.rise;
      const [a, b, c, e] = [spot((k - 1) * s.tread, -1), spot((k - 1) * s.tread, 1), spot(k * s.tread, 1), spot(k * s.tread, -1)];
      shapes.face([at(a, y), at(b, y), at(c, y), at(e, y)], [0, 1, 0], looks.stairs);
      shapes.face([at(e, y - s.rise), at(c, y - s.rise), at(c, y), at(e, y)], [d[0], 0, d[1]], looks.stairs);
      for (const [p, q, side] of [[a, e, -1], [b, c, 1]] as const) shapes.face([at(p, low - 0.6), at(q, low - 0.6), at(q, y), at(p, y)], [w[0] * side, 0, w[1] * side], looks.slab);
    }
    walk.deck([spot(0, -1), spot(0, 1), spot(long, 1), spot(long, -1)], [top, top, low, low], true);
  }
}
