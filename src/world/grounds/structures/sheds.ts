import type { Point } from '../format';
import type { ShedSite, Vec } from './format';
import type { Shapes } from './shapes';
import type { Walkable } from './walk';

/** Cuánto sale una puerta o ventana de su pared (m). */
const OUT = 0.05;

/**
 * Una nave o casa de techo a dos aguas (o a cuatro, con `hip`), en su marco: `s` a lo largo de la cumbrera, `t` a lo
 * ancho y las alturas sobre su piso.
 */
export function buildShed(shapes: Shapes, walk: Walkable, site: ShedSite, ground: (x: number, z: number) => number): void {
  const turn = (site.turn * Math.PI) / 180;
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const { eave, ridge, looks } = site;
  const [l, w] = [site.size[0] / 2, site.size[1] / 2];
  const flat = (a: number, b: number): Point => [site.at[0] + c * a - s * b, site.at[1] + s * a + c * b];
  const lands = [[-l, -w], [l, -w], [l, w], [-l, w], [0, 0]].map(([a, b]) => ground(...flat(a, b)));
  const floor = (shapes.floor = (site.floor ?? Math.max(...lands)) + (site.plinth ?? 0));
  const foot = Math.min(...lands) - floor - 0.4;
  const at = (a: number, b: number, y: number): Vec => {
    const [x, z] = flat(a, b);
    return [x, floor + y, z];
  };
  const dir = (a: number, b: number, y = 0): Vec => [c * a - s * b, y, s * a + c * b];
  const slope = (ridge - eave) / w;
  const hip = site.hip ?? 0;

  // Paredes: la franja de abajo, el resto y los hastiales.
  const band = site.base?.height ?? 0;
  for (const k of [1, -1]) {
    // En la cara, primero el alto: así las tablas de una pared corren acostadas.
    const lay = (half: number, y0: number, y1: number): Point[] => [[y0, 0], [y0, half * 2], [y1, half * 2], [y1, 0]];
    const long = (y0: number, y1: number, look: ShedSite['looks']['wall']): void => shapes.face([at(-l, w * k, y0), at(l, w * k, y0), at(l, w * k, y1), at(-l, w * k, y1)], dir(0, k), look, lay(l, y0, y1));
    const wide = (y0: number, y1: number, look: ShedSite['looks']['wall']): void => shapes.face([at(l * k, -w, y0), at(l * k, w, y0), at(l * k, w, y1), at(l * k, -w, y1)], dir(k, 0), look, lay(w, y0, y1));
    if (site.base) for (const side of [long, wide]) side(foot, band, site.base.look);
    for (const side of [long, wide]) side(band || foot, eave, looks.wall);
    if (!hip) shapes.face([at(l * k, -w, eave), at(l * k, w, eave), at(l * k, 0, ridge)], dir(k, 0), looks.wall, [[eave, 0], [eave, w * 2], [ridge, w]]);
  }

  // El techo vuela sobre las paredes con su misma pendiente.
  const o = site.over;
  const low = eave - slope * o;
  const roof = (a0: number, a1: number, b0: number, h0: number, h1: number, pull: number): void => {
    for (const k of [1, -1]) {
      const eaves: Vec[] = [at(a0, b0 * k, h0), at(a1, b0 * k, h0)];
      shapes.face([...eaves, at(a1 - pull, 0, h1), at(a0 + pull, 0, h1)], dir(0, k * slope, 1), looks.roof);
      shapes.face([at(a0, b0 * k, h0 - 0.12), at(a1, b0 * k, h0 - 0.12), at(a1 - pull, 0, h1 - 0.12), at(a0 + pull, 0, h1 - 0.12)], dir(0, -k * slope, -1), looks.edge);
      shapes.face([...eaves, at(a1, b0 * k, h0 - 0.12), at(a0, b0 * k, h0 - 0.12)], dir(0, k), looks.edge);
      const end = k > 0 ? a1 : a0;
      const top = end - pull * k;
      if (pull) {
        shapes.face([at(end, -b0, h0), at(end, b0, h0), at(top, 0, h1)], dir(k, 0, pull / (h1 - h0)), looks.roof);
        shapes.face([at(end, -b0, h0), at(end, b0, h0), at(end, b0, h0 - 0.12), at(end, -b0, h0 - 0.12)], dir(k, 0), looks.edge);
      } else for (const b of [b0, -b0]) shapes.face([at(end, b, h0), at(end, 0, h1), at(end, 0, h1 - 0.22), at(end, b, h0 - 0.22)], dir(k, 0), looks.edge);
    }
  };
  roof(-l - o, l + o, w + o, low, ridge, hip);
  if (site.monitor) {
    // La linterna: una nave angosta sobre la cumbrera, abierta a los lados para que salga el calor.
    const { wide, rise } = site.monitor;
    const sill = ridge - (slope * wide) / 2 - 0.1;
    const top = ridge + rise - (slope * wide) / 2;
    for (const k of [1, -1]) {
      shapes.face([at(-l, (wide / 2) * k, sill), at(l, (wide / 2) * k, sill), at(l, (wide / 2) * k, top), at(-l, (wide / 2) * k, top)], dir(0, k), looks.dark ?? looks.wall);
      shapes.face([at(l * k, -wide / 2, sill), at(l * k, wide / 2, sill), at(l * k, wide / 2, top), at(l * k, 0, ridge + rise), at(l * k, -wide / 2, top)], dir(k, 0), looks.wall);
    }
    roof(-l - o, l + o, wide / 2 + 0.5, top - slope * 0.5, ridge + rise, 0);
  }
  const ring = [flat(-l, -w), flat(l, -w), flat(l, w), flat(-l, w)];
  walk.deck(ring, ring.map(() => floor + eave), true);

  // Puertas, ventanas y vanos: `on` dice en qué pared y `at` su centro, contando desde el medio de ella.
  for (const d of site.holes ?? []) {
    const [along, side] = [d.on === 'left' || d.on === 'right', d.on === 'left' || d.on === 'start' ? -1 : 1];
    const p = (e: number, y: number, out: number): Vec => (along ? at(e, (w + out) * side, y) : at((l + out) * side, e, y));
    const out = along ? dir(0, side) : dir(side, 0);
    const n = d.count ?? 1;
    for (let k = 0; k < n; k++) {
      const m = d.at + (k - (n - 1) / 2) * (d.every ?? 0);
      const [a, b] = [m - d.wide / 2, m + d.wide / 2];
      if (d.frame) shapes.face([p(a - 0.14, Math.max(0, d.y[0] - 0.14), OUT / 2), p(b + 0.14, Math.max(0, d.y[0] - 0.14), OUT / 2), p(b + 0.14, d.y[1] + 0.14, OUT / 2), p(a - 0.14, d.y[1] + 0.14, OUT / 2)], out, d.frame);
      shapes.face([p(a, d.y[0], OUT), p(b, d.y[0], OUT), p(b, d.y[1], OUT), p(a, d.y[1], OUT)], out, d.look);
      // Las cruces de una ventana de palillería.
      for (let i = 1; i < (d.grid?.[0] ?? 0); i++) shapes.bar(p(a + ((b - a) * i) / d.grid![0], d.y[0], OUT + 0.02), p(a + ((b - a) * i) / d.grid![0], d.y[1], OUT + 0.02), 0.05, 0.05, d.frame ?? looks.edge);
      for (let i = 1; i < (d.grid?.[1] ?? 0); i++) shapes.bar(p(a, d.y[0] + ((d.y[1] - d.y[0]) * i) / d.grid![1], OUT + 0.02), p(b, d.y[0] + ((d.y[1] - d.y[0]) * i) / d.grid![1], OUT + 0.02), 0.05, 0.05, d.frame ?? looks.edge);
    }
  }

  // Portal: un techo más bajo sobre postes con sus tornapuntas, y su piso con gradas.
  for (const e of site.porches ?? []) {
    const k = e.on === 'left' ? -1 : 1;
    const [a, b] = e.span;
    const [near, far] = [w * k, (w + e.depth) * k];
    const lift = 0.45;
    const roofAt = (t: number): number => e.y[0] + ((e.y[1] - e.y[0]) * t) / e.depth;
    const quad = (y: number, over: number): Vec[] => [at(a - over, near, e.y[0] + y), at(b + over, near, e.y[0] + y), at(b + over, far + lift * k, roofAt(e.depth + lift) + y), at(a - over, far + lift * k, roofAt(e.depth + lift) + y)];
    shapes.face(quad(0, 0.4), dir(0, 0, 1), looks.roof);
    shapes.face(quad(-0.12, 0.4), dir(0, 0, -1), looks.edge);
    const [, , q, r] = quad(0, 0.4);
    const [, , q1, r1] = quad(-0.2, 0.4);
    shapes.face([r, q, q1, r1], dir(0, k), looks.edge);
    const count = Math.max(1, Math.round((b - a) / e.every));
    for (let i = 0; i <= count; i++) {
      const x = a + ((b - a) * i) / count;
      const y = roofAt(e.depth) - 0.15;
      shapes.bar(at(x, far - 0.15 * k, 0), at(x, far - 0.15 * k, y), 0.18, 0.18, e.look, turn);
      shapes.bar(at(x, far - 0.15 * k, y - 0.08), at(x, near, e.y[0] - 0.25), 0.1, 0.16, e.look);
      shapes.bar(at(x, far - 0.15 * k, y - 1.3), at(x, far - 1.25 * k, roofAt(e.depth - 1.25) - 0.25), 0.1, 0.1, e.look);
      walk.post(flat(x, far - 0.15 * k), 0.12, floor, 2.5);
    }
    // El piso del portal y sus tres gradas, que bajan hasta el suelo.
    const slabs = e.steps ?? 0;
    for (let i = 0; i <= slabs; i++) {
      const y = -i * 0.16;
      const [t0, t1] = [i ? w + e.depth + 0.1 + (i - 1) * 0.36 : w, w + e.depth + 0.1 + i * 0.36];
      shapes.face([at(a, t0 * k, y), at(b, t0 * k, y), at(b, t1 * k, y), at(a, t1 * k, y)], dir(0, 0, 1), e.floor);
      shapes.face([at(a, t1 * k, y), at(b, t1 * k, y), at(b, t1 * k, i < slabs ? y - 0.16 : foot), at(a, t1 * k, i < slabs ? y - 0.16 : foot)], dir(0, k), e.floor);
      for (const [x, way] of [[a, -1], [b, 1]] as const) shapes.face([at(x, t0 * k, foot), at(x, t1 * k, foot), at(x, t1 * k, y), at(x, t0 * k, y)], dir(way, 0), e.floor);
      const deck = [flat(a, t0 * k), flat(b, t0 * k), flat(b, t1 * k), flat(a, t1 * k)];
      walk.deck(deck, deck.map(() => floor + y), true);
    }
  }
}
