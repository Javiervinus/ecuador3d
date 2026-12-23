import letters from '../../../../config/grounds/letters.json';
import type { Point } from '../format';
import type { Light, LookName, StadiumCurve, StadiumSite, StadiumTier, StandsStyle, Vec } from './format';
import type { Shapes } from './shapes';
import type { Walkable } from './walk';

const STROKES = letters.strokes as unknown as Record<string, { width: number; lines: Point[][] }>;

const lerp = (a: number, b: number, e: number): number => a + (b - a) * e;
const mid = (p: Point, q: Point, e = 0.5): Point => [lerp(p[0], q[0], e), lerp(p[1], q[1], e)];
const span = (p: Point, q: Point): number => Math.hypot(q[0] - p[0], q[1] - p[1]);

/** Una línea del plano: los vértices que trae, o un tramo de óvalo (a·b con esquinas de exponente n) entre dos ángulos. */
function trace(curve: StadiumCurve): Point[] {
  if ('line' in curve) return curve.line;
  const [a, b, n] = curve.ring;
  const [from, to] = curve.arc ?? [0, 360];
  const [cx, cz] = curve.at ?? [0, 0];
  return Array.from({ length: 241 }, (_, k): Point => {
    const e = (lerp(from, to, k / 240) * Math.PI) / 180;
    const [c, s] = [Math.cos(e), Math.sin(e)];
    const r = (Math.abs(c / a) ** n + Math.abs(s / b) ** n) ** (-1 / n);
    return [cx + c * r, cz + s * r];
  });
}

const lengthOf = (line: readonly Point[]): number => line.reduce((sum, p, k) => sum + (k ? span(line[k - 1], p) : 0), 0);

/** La misma línea en `n` partes iguales. */
function split(line: readonly Point[], n: number): Point[] {
  const step = lengthOf(line) / n;
  const out: Point[] = [line[0]];
  let [k, gone] = [1, 0];
  for (let i = 1; i < n; i++) {
    while (k < line.length - 1 && gone + span(line[k - 1], line[k]) < i * step) gone += span(line[k - 1], line[k++]);
    out.push(mid(line[k - 1], line[k], (i * step - gone) / (span(line[k - 1], line[k]) || 1)));
  }
  out.push(line[line.length - 1]);
  return out;
}

/** El punto a una fracción de una línea ya repartida en partes iguales. */
const along = (line: readonly Point[], e: number): Point => {
  const x = Math.min(line.length - 1.0001, Math.max(0, e * (line.length - 1)));
  return mid(line[Math.floor(x)], line[Math.floor(x) + 1], x % 1);
};

/** Dos líneas enfrentadas, repartidas igual: la recta va de una vez y la curva en pedazos de `piece` m. */
function pair(front: StadiumCurve, back: StadiumCurve, piece: number): [Point[], Point[]] {
  const [f, b] = [trace(front), trace(back)];
  if ('line' in front && 'line' in back && f.length === b.length) return [f, b];
  const n = Math.max(2, Math.round(lengthOf(f.length > b.length ? f : b) / piece));
  return [split(f, n), split(b, n)];
}

/** El mismo elemento al otro lado de la cancha. */
function flip(curve: StadiumCurve, u: number, v: number): StadiumCurve {
  if ('line' in curve) return { line: curve.line.map(([x, z]): Point => [x * u, z * v]) };
  const [from, to] = curve.arc ?? [0, 360];
  const turn = (e: number): number => (u < 0 ? 180 - e : e) * v;
  return { ...curve, at: [(curve.at?.[0] ?? 0) * u, (curve.at?.[1] ?? 0) * v], arc: [turn(from), turn(to)] };
}

const WAYS: Record<string, Point[]> = { u: [[1, 1], [-1, 1]], v: [[1, 1], [1, -1]], both: [[1, 1], [-1, 1], [1, -1], [-1, -1]] };
const ways = (mirror?: string): Point[] => (mirror ? WAYS[mirror] : [[1, 1]]);

/**
 * Un estadio entero con las medidas de su archivo (config/grounds/structures/<estadio>.json → `stadiums`): graderías,
 * pisos de palcos o de fachada, techos, muros, torres y pantallas. Todo va en su marco: `u` hacia `turn`, `v` a 90° más,
 * con la cancha en el centro, e `y` sobre la cancha. Con `coarse` sale el volumen simple que se ve de lejos.
 */
export function* buildStadium(shapes: Shapes, walk: Walkable, site: StadiumSite, style: StandsStyle, ground: (x: number, z: number) => number, coarse: boolean): Generator<void> {
  const turn = (site.turn * Math.PI) / 180;
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const flat = ([u, v]: Point): Point => [site.at[0] + c * u - s * v, site.at[1] + s * u + c * v];
  const floor = (shapes.floor = ground(...flat([0, 0])));
  const at = (p: Point, y: number): Vec => {
    const [x, z] = flat(p);
    return [x, floor + y, z];
  };
  /** El suelo de afuera bajo un punto, sobre la cancha. */
  const land = (p: Point): number => ground(...flat(p)) - floor;
  const toward = (p: Point, q: Point): Vec => {
    const [a, b] = [flat(p), flat(q)];
    return [b[0] - a[0], 0, b[1] - a[1]];
  };
  const UP: Vec = [0, 1, 0];
  const DOWN: Vec = [0, -1, 0];
  const piece = site.piece * (coarse ? 3 : 1);
  /** Cara parada o inclinada entre dos puntos del plano, con sus alturas en cada uno. */
  const sheet = (p: Point, q: Point, low: Point, high: Point, out: Vec, look: LookName, p1 = p, q1 = q): void => {
    const l = span(p, q);
    shapes.face([at(p, low[0]), at(q, low[1]), at(q1, high[1]), at(p1, high[0])], out, look, [[0, low[0]], [l, low[1]], [l, high[1] + span(q, q1)], [0, high[0] + span(p, p1)]]);
  };
  const block = (ring: readonly Point[], y0: number | null, y1: number, look: LookName, top: LookName): void => {
    shapes.face(ring.map((p) => at(p, y1)), UP, top);
    if (y0 !== null) shapes.face(ring.map((p) => at(p, y0)), DOWN, look);
    const middle: Point = [ring.reduce((sum, p) => sum + p[0] / ring.length, 0), ring.reduce((sum, p) => sum + p[1] / ring.length, 0)];
    ring.forEach((p, k) => {
      const q = ring[(k + 1) % ring.length];
      const low = (e: Point): number => y0 ?? Math.min(land(e), 0) - style.foot;
      const n: Point = [q[1] - p[1], p[0] - q[0]];
      const m = mid(p, q);
      const side = n[0] * (m[0] - middle[0]) + n[1] * (m[1] - middle[1]) < 0 ? -1 : 1;
      sheet(p, q, [low(p), low(q)], [y1, y1], toward([0, 0], [n[0] * side, n[1] * side]), look);
    });
    walk.deck(ring.map(flat), ring.map(() => floor + y1), y0 === null);
    if (y0 !== null) for (let k = 0; k < ring.length; k++) walk.wall(flat(ring[k]), flat(ring[(k + 1) % ring.length]), [floor + y0, floor + y0], y1 - y0);
  };

  const tier = (t: StadiumTier): void => {
    // Por estas filas se camina: el reparto es el mismo de cerca y de lejos.
    const [front, back] = pair(t.front, t.back, site.piece);
    const n = front.length - 1;
    const rows = coarse ? 1 : t.rows;
    const [y0, y1] = t.y;
    const rise = (y1 - y0) / (t.rows - 1);
    const at2 = (e: number, f: number): Point => mid(along(front, e), along(back, e), f);
    const out = (j: number): Vec => toward(back[j], front[j]);
    const depth = span(along(front, 0.5), along(back, 0.5)) / t.rows;
    /** De noche las filas reciben la luz de la cancha a cualquier alto: la de cada una cuenta desde su piso. */
    const seat = (k: number): void => {
      shapes.floor = floor + y0 + rise * k;
    };
    for (let j = 0; j < n; j++) {
      const [a, b, d, e] = [front[j], front[j + 1], back[j + 1], back[j]];
      shapes.floor = floor;
      // El frente: hasta el suelo, o colgado si la gradería vuela.
      const low = (p: Point): number => (t.lip === undefined ? Math.min(0, land(p)) - style.foot : y0 - t.lip);
      sheet(a, b, [low(a), low(b)], [y0, y0], out(j), t.looks.front);
      if (coarse) {
        seat(t.rows - 1);
        shapes.face([at(a, y0), at(b, y0), at(d, y1), at(e, y1)], UP, t.looks.riser);
      } else {
        for (let k = 0; k < rows; k++) {
          const [f0, f1, y] = [k / rows, (k + 1) / rows, y0 + rise * k];
          seat(k);
          const [p, q, q1, p1] = [mid(a, e, f0), mid(b, d, f0), mid(b, d, f1), mid(a, e, f1)];
          const band = t.bands?.find((r) => k >= r.rows[0] && k < r.rows[1]);
          if (k) sheet(p, q, [y - rise, y - rise], [y, y], out(j), band?.look ?? t.looks.riser);
          sheet(p, q, [y, y], [y, y], UP, (t.looks.tread === t.looks.riser && band?.look) || t.looks.tread, p1, q1);
        }
      }
      shapes.floor = floor;
      if (t.lip !== undefined) shapes.face([at(a, y0 - t.lip), at(b, y0 - t.lip), at(d, y1 - t.lip), at(e, y1 - t.lip)], DOWN, t.looks.side);
      sheet(e, d, [t.lip === undefined ? Math.min(0, land(e)) - style.foot : y1 - t.lip, t.lip === undefined ? Math.min(0, land(d)) - style.foot : y1 - t.lip], [y1, y1], toward(front[j], back[j]), t.looks.side);
      walk.rows([a, b, d, e].map(flat), [flat(a), flat(b), flat(d), flat(e)], t.rows, floor + y0, rise, t.lip === undefined);
      if (t.rail) {
        const [h, look] = [y0 + t.rail.height, t.rail.look];
        const inset = (p: Point, q: Point): Point => mid(p, q, 0.15 / span(p, q));
        sheet(a, b, [y0, y0], [h, h], out(j), look);
        sheet(inset(a, e), inset(b, d), [y0, y0], [h, h], toward(front[j], back[j]), look);
        shapes.face([at(a, h), at(b, h), at(inset(b, d), h), at(inset(a, e), h)], UP, look);
      }
    }
    // Los costados, por debajo de cada fila.
    for (const [j, o] of t.closed ? [] : ([[0, 1], [n, n - 1]] as const)) {
      const way = toward(front[o], front[j]);
      for (let k = 0; k < rows; k++) {
        const [p, q] = [mid(front[j], back[j], k / rows), mid(front[j], back[j], (k + 1) / rows)];
        const [yp, yq] = coarse ? [y0, y1] : [y0 + rise * k, y0 + rise * k];
        const under = (e: Point, f: number): number => (t.lip === undefined ? Math.min(0, land(e)) - style.foot : y0 - t.lip + (y1 - y0) * f);
        sheet(p, q, [under(p, k / rows), under(q, (k + 1) / rows)], [yp, yq], way, t.looks.side);
      }
    }
    // Escaleras: media contrahuella delante de cada fila; la primera baja hasta donde empieza la gradería.
    const long = lengthOf(front);
    const count = t.aisles ? Math.max(1, Math.round(long / t.aisles.every)) : 0;
    for (let i = t.closed ? 1 : 0; i <= count; i++) {
      const width = (t.aisles!.width ?? style.aisle.width) / long;
      const e0 = Math.min(1 - width, Math.max(0, i / count - width / 2));
      const [p0, p1, r0, r1] = [along(front, e0), along(front, e0 + width), along(back, e0), along(back, e0 + width)];
      const o = toward(r0, p0);
      const look = t.aisles!.look;
      const step = (f: number, f1: number, low: number, high: number): void => {
        const [a, b] = [mid(p0, r0, f), mid(p1, r1, f)];
        sheet(a, b, [low, low], [high, high], o, look);
        sheet(a, b, [high, high], [high, high], UP, look, mid(p0, r0, f1), mid(p1, r1, f1));
      };
      // Tres peldaños por fila: así se sube de corrido aunque la fila sea alta.
      const { parts } = style;
      if (coarse) {
        const ring = [p0, p1, r1, r0].map(flat);
        walk.rows(ring, ring, t.rows, floor + y0, rise, t.lip === undefined, parts);
      } else {
        const tiny = 0.01 / depth / t.rows;
        for (let k = 1; k < t.rows; k++) {
          for (let m = 1; m <= parts; m++) {
            const e = k - 1 + m / parts;
            const y = y0 + rise * (k - 1);
            seat(k);
            step(e / t.rows - (m === parts ? tiny : 0), (e + 1 / parts) / t.rows - (m === parts - 1 ? tiny : 0), y + (rise * (m - 1)) / parts, y + (rise * m) / parts + (m === parts ? 0.012 : 0));
          }
        }
      }
      // Los peldaños de adelante, desde la pista; o desde las últimas filas de la gradería de abajo, que también sube, y más parados.
      const from = t.stairs;
      if (!from || (i - (from.first ?? 0)) % from.every) continue;
      const steep = from.slope === undefined ? style.step / style.tread : style.steep;
      const reach = (y0 - from.y) / (steep - (from.slope ?? 0));
      shapes.floor = floor + from.y;
      const steps = Math.max(1, Math.ceil((steep * reach) / (from.slope === undefined ? style.step : style.stepOver)) - 1);
      const tread = reach / (steps + 1);
      const edge = (m: number): [Point, Point] => [mid(p0, r0, -m / (depth * t.rows)), mid(p1, r1, -m / (depth * t.rows))];
      const foot = y0 - steep * reach;
      if (coarse) {
        const [a, b] = edge(reach);
        walk.deck([a, b, p1, p0].map(flat), [foot, foot, y0, y0].map((y) => floor + y), true);
        continue;
      }
      for (let k = 0; k < steps; k++) block([...edge((steps - k) * tread), p1, p0], null, lerp(foot, y0, (k + 1) / (steps + 1)), look, look);
    }
    // Letras pintadas en las filas: cada fila, los pedazos que pisa el trazo.
    for (const mark of coarse ? [] : (t.marks ?? [])) {
      const glyphs = [...mark.text].map((g) => STROKES[g]);
      const [k0, k1] = mark.rows;
      const size = (k1 - k0) * depth;
      const wide = mark.wide ?? 1;
      const total = glyphs.reduce((sum, g) => sum + g.width * wide + mark.gap, -mark.gap) * size;
      const middle = along(front, mark.at);
      const o = toward(middle, along(back, mark.at));
      const way = toward(along(front, mark.at - 0.01), along(front, mark.at + 0.01));
      const sense = -o[2] * way[0] + o[0] * way[2] > 0 ? 1 : -1;
      for (let k = k0; k < k1; k++) {
        seat(k);
        const h = (k + 0.5 - k0) / (k1 - k0);
        let x = -total / 2;
        for (const glyph of glyphs) {
          let open = -1;
          const cells = Math.ceil((glyph.width * wide * size + mark.stroke * size) / 0.25);
          for (let i = 0; i <= cells; i++) {
            const g = (i * 0.25 - (mark.stroke * size) / 2) / size;
            const inside = i < cells && glyph.lines.some((line) => line.some((q, m) => m > 0 && near([g, h], [line[m - 1][0] * wide, line[m - 1][1]], [q[0] * wide, q[1]]) < mark.stroke / 2));
            if (inside && open < 0) open = g;
            if (inside || open < 0) continue;
            const [e0, e1] = [x + open * size, x + g * size].map((m) => mark.at + (sense * m) / long);
            open = -1;
            const y = y0 + rise * k + 0.008;
            const [p, q, q1, p1] = [at2(e0, (k - 0.012) / t.rows), at2(e1, (k - 0.012) / t.rows), at2(e1, (k + 1) / t.rows), at2(e0, (k + 1) / t.rows)];
            sheet(p, q, [y - rise, y - rise], [y, y], [-o[0], 0, -o[2]], mark.look);
            sheet(p, q, [y, y], [y, y], UP, mark.look, p1, q1);
          }
          x += (glyph.width * wide + mark.gap) * size;
        }
      }
    }
  };

  for (const t of site.tiers) {
    for (const [u, v] of ways(t.mirror)) {
      tier({ ...t, front: flip(t.front, u, v), back: flip(t.back, u, v), marks: u * v === 1 && u === 1 ? t.marks : u === -1 && v === 1 ? t.marksMirror : undefined });
      shapes.floor = floor;
      yield;
    }
  }

  // Pisos de palcos o de fachada: antepecho, losa, cielo y el fondo oscuro.
  for (const lv of site.levels ?? []) {
    for (const [u, v] of ways(lv.mirror)) {
      const [front, back] = pair(flip(lv.front, u, v), flip(lv.back, u, v), piece);
      const [low, high] = lv.y;
      const foot = (p: Point): number => low ?? land(p) - style.foot;
      for (let j = 1; j < front.length; j++) {
        const [a, b, d, e] = [front[j - 1], front[j], back[j], back[j - 1]];
        const out = toward(e, a);
        const inward: Vec = [-out[0], 0, -out[2]];
        const base = [land(a), land(b)];
        lv.floors.forEach((y, k) => {
          const look = lv.looks.bands[k % lv.looks.bands.length];
          const y1 = y + lv.band;
          // Los antepechos de los palcos miran a la cancha y a sus luces; los de la fachada, a la calle.
          shapes.floor = low === null ? floor : floor + y;
          // Lo que queda bajo tierra no se arma.
          if (low === null && y1 < Math.max(...base)) return;
          sheet(a, b, [y - lv.slab, y - lv.slab], [y1, y1], out, look);
          if (coarse) return;
          sheet(a, b, [y, y], [y1, y1], inward, look);
          shapes.face([at(a, y - lv.slab), at(b, y - lv.slab), at(d, y - lv.slab), at(e, y - lv.slab)], DOWN, lv.looks.slab);
          shapes.face([at(a, y), at(b, y), at(d, y), at(e, y)], UP, lv.looks.slab);
        });
        shapes.floor = floor;
        // De lejos, el fondo va casi a ras: se lee el juego de bandas claras y huecos oscuros.
        const g = coarse ? 0.25 / span(a, e) : 1;
        sheet(mid(a, e, g), mid(b, d, g), [foot(a), foot(b)], [high, high], out, lv.looks.back);
        if (low !== null) walk.wall(flat(a), flat(b), [floor + low, floor + low], high - low);
        else walk.wall(flat(a), flat(b), [floor + base[0] - 1, floor + base[1] - 1], high - Math.min(...base) + 1);
      }
      for (const j of [0, front.length - 1]) {
        const o = j ? j - 1 : 1;
        sheet(front[j], back[j], [foot(front[j]), foot(back[j])], [high, high], toward(front[o], front[j]), lv.looks.end ?? lv.looks.back);
      }
      const { columns } = lv;
      if (columns && !coarse) {
        const n = Math.max(1, Math.round(lengthOf(front) / columns.every));
        for (let k = 0; k <= n; k++) {
          const [p, q] = [along(front, k / n), along(back, k / n)];
          const m = mid(p, q, -columns.out / span(p, q));
          const way = toward(p, q);
          shapes.bar(at(m, foot(m)), at(m, high), columns.size[0], columns.size[1], columns.look, Math.atan2(way[2], way[0]) + Math.PI / 2);
        }
      }
      yield;
    }
  }

  for (const r of site.roofs ?? []) {
    for (const [u, v] of ways(r.mirror)) {
      const [front, back] = pair(flip(r.front, u, v), flip(r.back, u, v), piece);
      const [y0, y1] = r.y;
      const [t0, t1] = typeof r.thick === 'number' ? [r.thick, r.thick] : r.thick;
      const n = front.length - 1;
      for (let j = 0; j < n; j++) {
        const [a, b, d, e] = [front[j], front[j + 1], back[j + 1], back[j]];
        const out = toward(e, a);
        shapes.face([at(a, y0), at(b, y0), at(d, y1), at(e, y1)], UP, r.looks.top);
        shapes.face([at(a, y0 - t0), at(b, y0 - t0), at(d, y1 - t1), at(e, y1 - t1)], DOWN, r.looks.under);
        sheet(a, b, [y0 - t0, y0 - t0], [y0, y0], out, r.looks.edge);
        sheet(e, d, [y1 - t1, y1 - t1], [y1, y1], [-out[0], 0, -out[2]], r.looks.edge);
        walk.deck([a, b, d, e].map(flat), [y0, y0, y1, y1].map((y) => floor + y));
      }
      for (const [j, o] of [[0, 1], [n, n - 1]]) sheet(front[j], back[j], [y0 - t0, y1 - t1], [y0, y1], toward(front[o], front[j]), r.looks.edge);
      if (coarse) continue;
      // Juntas o costillas sobre el techo, y las cerchas de abajo.
      const long = lengthOf(front);
      for (const rib of r.ribs ?? []) {
        const count = Math.max(1, Math.round(long / rib.every));
        for (let k = 0; k <= count; k++) {
          const [p, q] = [along(front, k / count), along(back, k / count)];
          const [h0, h1] = rib.below ? [y0 - t0 - rib.size[1] / 2, y1 - t1 - rib.size[1] / 2] : [y0 + rib.size[1] / 2, y1 + rib.size[1] / 2];
          shapes.bar(at(p, h0), at(q, h1), rib.size[0], rib.size[1], rib.look);
        }
      }
      if (r.lamps) {
        const count = Math.max(1, Math.round(long / r.lamps.every));
        const f = r.lamps.inset / span(along(front, 0.5), along(back, 0.5));
        for (let k = 0; k < count; k++) {
          const e = (k + 0.5) / count;
          const half = r.lamps.size / 2 / long;
          const spot = (g: number): Point => mid(along(front, g), along(back, g), f);
          shapes.bar(at(spot(e - half), lerp(y0 - t0, y1 - t1, f) - 0.2), at(spot(e + half), lerp(y0 - t0, y1 - t1, f) - 0.2), 0.4, 0.3, r.lamps.look);
        }
      }
      yield;
    }
  }

  for (const w of site.walls ?? []) {
    for (const [u, v] of ways(w.mirror)) {
      const line = trace(flip(w.line, u, v));
      const path = 'line' in w.line ? line : split(line, Math.max(2, Math.round(lengthOf(line) / piece)));
      for (let j = 1; j < path.length; j++) {
        const [p, q] = [path[j - 1], path[j]];
        const l = span(p, q);
        const o: Point = [((q[1] - p[1]) / l) * (w.thick / 2), (-(q[0] - p[0]) / l) * (w.thick / 2)];
        const move = (e: Point, k: number): Point => [e[0] + o[0] * k, e[1] + o[1] * k];
        const low = (e: Point): number => w.y[0] ?? land(e) - style.foot;
        const high = (e: Point): number => (w.y[0] === null && w.rise ? land(e) + w.y[1] : w.y[1]);
        for (const k of coarse ? [1] : [1, -1]) sheet(move(p, k), move(q, k), [low(p), low(q)], [high(p), high(q)], toward([0, 0], [o[0] * k, o[1] * k]), w.look);
        if (coarse) sheet(move(p, 1), move(q, 1), [low(p), low(q)], [high(p), high(q)], toward([0, 0], [-o[0], -o[1]]), w.look);
        shapes.face([at(move(p, 1), high(p)), at(move(q, 1), high(q)), at(move(q, -1), high(q)), at(move(p, -1), high(p))], UP, w.look);
        const [x, z] = [low(p), low(q)];
        walk.wall(flat(p), flat(q), [floor + x, floor + z], Math.max(high(p) - x, high(q) - z), w.thick / 2);
      }
    }
  }

  for (const b of site.solids ?? []) {
    for (const [u, v] of ways(b.mirror)) block(b.ring.map(([x, z]): Point => [x * u, z * v]), b.y[0], b.y[1], b.look, b.top ?? b.look);
  }
  // Pistas pintadas en el suelo.
  (site.ribbons ?? []).forEach((r, layer) => {
    const widths = [r.width].flat();
    if (coarse && Math.max(...widths) < 1) return;
    const half = (e: number): number => {
      const x = Math.min(0.9999, e) * (widths.length - 1);
      return lerp(widths[Math.floor(x)], widths[Math.min(widths.length - 1, Math.floor(x) + 1)], x % 1) / 2;
    };
    const path = split(trace(r.line), Math.round(lengthOf(trace(r.line)) / (piece / 2)));
    const last = path.length - 1;
    const shut = span(path[0], path[last]) < 0.01;
    const side = (k: number, way: number): Vec => {
      const [p, q] = [path[k ? k - 1 : shut ? last - 1 : 0], path[k < last ? k + 1 : shut ? 1 : last]];
      const l = span(p, q);
      const e: Point = [path[k][0] + ((q[1] - p[1]) / l) * way * half(k / last), path[k][1] - ((q[0] - p[0]) / l) * way * half(k / last)];
      return at(e, land(e) + 0.04 + layer * 0.006);
    };
    for (let k = 0; k < last; k++) shapes.face([side(k, 1), side(k + 1, 1), side(k + 1, -1), side(k, -1)], UP, r.look);
  });
  yield;
  // Celosías: parantes, travesaños y diagonales entre puntos del plano.
  for (const l of coarse ? [] : (site.lattices ?? [])) {
    for (const [u, v] of ways(l.mirror)) {
      const [line, lean] = [l.line, l.lean ?? l.line].map((curve) => {
        const path = trace(flip(curve, u, v));
        return 'line' in curve ? path : split(path, Math.max(1, Math.round(lengthOf(path) / l.every)));
      });
      const [y0, y1] = l.y;
      for (let j = 1; j < line.length; j++) {
        const n = Math.max(1, Math.round(span(line[j - 1], line[j]) / l.every));
        const p = (k: number, f: number): Vec => at(mid(mid(line[j - 1], line[j], k / n), mid(lean[j - 1], lean[j], k / n), f), lerp(y0, y1, f));
        for (let k = 0; k <= n; k++) shapes.bar(p(k, 0), p(k, 1), l.size, l.size, l.look);
        const rows = l.rows ?? 0;
        for (let r = 0; r <= rows && rows; r++) shapes.bar(p(0, r / rows), p(n, r / rows), l.size, l.size, l.look);
        for (let r = 0; r < rows; r++) for (let k = 0; k < n; k++) shapes.bar((r + k) % 2 ? p(k, r / rows) : p(k + 1, r / rows), (r + k) % 2 ? p(k + 1, (r + 1) / rows) : p(k, (r + 1) / rows), l.size * 0.7, l.size * 0.7, l.look);
      }
    }
  }
}

/** Distancia de un punto a un trazo. */
function near(p: Point, a: Point, b: Point): number {
  const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
  const e = Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(p[0] - a[0] - dx * e, p[1] - a[1] - dz * e);
}

/** Las luces de un estadio para el alumbrado: repartidas a lo largo de sus líneas. */
export function stadiumLights(site: StadiumSite, ground: (x: number, z: number) => number): Light[] {
  const turn = (site.turn * Math.PI) / 180;
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  return (site.lights ?? []).flatMap((l) =>
    ways(l.mirror).flatMap(([u, v]) => {
      const line = trace(flip(l.line, u, v));
      const n = Math.max(1, Math.round(lengthOf(line) / l.every));
      const even = split(line, n * 2);
      return Array.from({ length: n }, (_, k) => {
        const [x, z] = even[k * 2 + 1];
        const [wx, wz] = [site.at[0] + c * x - s * z, site.at[1] + s * x + c * z];
        return { x: wx, z: wz, y: ground(wx, wz), h: l.h, arm: 0, power: l.power, led: true, aimed: l.aimed };
      });
    }),
  );
}
