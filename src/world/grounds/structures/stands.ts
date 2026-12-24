import type { Point } from '../format';
import type { LookName, StandsStyle, StandSite, FloodlightSite, Vec } from './format';
import type { Shapes } from './shapes';
import type { Walkable } from './walk';

/**
 * Una tribuna de estadio con las medidas de su archivo (config/grounds/structures/<zona>.json → `stands`):
 * graderías por bloques, muros, volúmenes laterales, techo con mástiles y celosías. Todo va en el marco de la
 * tribuna: `u` a lo largo de su primera fila, `v` desde la cancha hacia atrás e `y` sobre el suelo.
 */
export function buildStand(shapes: Shapes, walk: Walkable, site: StandSite, style: StandsStyle, ground: (x: number, z: number) => number): void {
  const [a, b] = site.front;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const u: Point = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  const v: Point = site.back === 'right' ? [-u[1], u[0]] : [u[1], -u[0]];
  const middle: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const floor = (shapes.floor = ground(middle[0], middle[1]));
  const at = (s: number, t: number, y: number): Vec => [a[0] + u[0] * s + v[0] * t, floor + y, a[1] + u[1] * s + v[1] * t];
  const flat = (s: number, t: number): Point => [a[0] + u[0] * s + v[0] * t, a[1] + u[1] * s + v[1] * t];
  const dir = (s: number, t: number, y = 0): Vec => [u[0] * s + v[0] * t, y, u[1] * s + v[1] * t];
  const { looks, foot } = style;
  /** Cara a lo largo de la tribuna, entre dos puntos (t, y) de su perfil. */
  const strip = (s0: number, s1: number, p: Point, q: Point, out: Vec, look: LookName): void =>
    shapes.face([at(s0, p[0], p[1]), at(s1, p[0], p[1]), at(s1, q[0], q[1]), at(s0, q[0], q[1])], out, look, [[s0, p[0] + p[1]], [s1, p[0] + p[1]], [s1, q[0] + q[1]], [s0, q[0] + q[1]]]);
  const deck = (s0: number, s1: number, t0: number, t1: number, y: number): void =>
    walk.deck([flat(s0, t0), flat(s1, t0), flat(s1, t1), flat(s0, t1)], [floor + y, floor + y, floor + y], true);
  /** Volumen macizo de contorno convexo. */
  const block = (ring: readonly Point[], height: number, look: LookName): void => {
    shapes.face(ring.map(([s, t]) => at(s, t, height)), [0, 1, 0], look);
    const [cs, ct] = [0, 1].map((c) => ring.reduce((sum, p) => sum + p[c] / ring.length, 0));
    ring.forEach((p, k) => {
      const q = ring[(k + 1) % ring.length];
      let n: Point = [q[1] - p[1], p[0] - q[0]];
      if (n[0] * ((p[0] + q[0]) / 2 - cs) + n[1] * ((p[1] + q[1]) / 2 - ct) < 0) n = [-n[0], -n[1]];
      const l = Math.hypot(...n) || 1;
      const side = Math.hypot(q[0] - p[0], q[1] - p[1]);
      shapes.face([at(p[0], p[1], -foot), at(q[0], q[1], -foot), at(q[0], q[1], height), at(p[0], p[1], height)], dir(n[0] / l, n[1] / l), look, [[0, -foot], [side, -foot], [side, height], [0, height]]);
    });
    walk.deck(ring.map(([s, t]) => flat(s, t)), ring.map(() => floor + height), true);
  };

  const { depth, rise, first } = site.row;
  /** Las escaleras de un tramo: dónde empieza y termina cada una. */
  const aisles = (s0: number, s1: number): Point[] => {
    const n = Math.max(1, Math.round((s1 - s0) / style.aisle.every));
    return Array.from({ length: n + 1 }, (_, i): Point => {
      const s = Math.min(s1 - style.aisle.width, Math.max(s0, s0 + ((s1 - s0) * i) / n - style.aisle.width / 2));
      return [s, s + style.aisle.width];
    });
  };
  for (const part of site.blocks) {
    const { from: s0, to: s1, rows } = part;
    const top = first + rise * (rows - 1);
    for (let k = 0; k < rows; k++) {
      const [t, y] = [k * depth, first + k * rise];
      strip(s0, s1, [t, k ? y - rise : -foot], [t, y], dir(0, -1), looks.riser);
      strip(s0, s1, [t, y], [t + depth, y], [0, 1, 0], looks.tread);
      for (const [s, e] of [[s0, -1], [s1, 1]] as const) shapes.face([at(s, t, -foot), at(s, t + depth, -foot), at(s, t + depth, y), at(s, t, y)], dir(e, 0), looks.wall);
      deck(s0, s1, t, t + depth, y);
      if (!k) continue;
      // Escaleras: media contrahuella delante de cada fila.
      for (const [s, e] of aisles(s0, s1)) {
        strip(s, e, [t - depth / 2, y - rise], [t - depth / 2, y - rise / 2], dir(0, -1), looks.aisle);
        strip(s, e, [t - depth / 2, y - rise / 2], [t - 0.01, y - rise / 2], [0, 1, 0], looks.aisle);
        strip(s, e, [t - 0.01, y - rise / 2], [t - 0.01, y + 0.01], dir(0, -1), looks.aisle);
        strip(s, e, [t - 0.01, y + 0.01], [t + depth / 2, y + 0.01], [0, 1, 0], looks.aisle);
      }
    }
    // La primera fila queda alta: delante de cada escalera sin boca, los peldaños para subir desde el suelo.
    const steps = Math.ceil(first / style.step) - 1;
    const free = aisles(s0, s1).filter(([s, e]) => !site.doors?.some((d) => s < d + style.door[0] / 2 && e > d - style.door[0] / 2));
    for (const [s, e] of free) for (let k = 0; k < steps; k++) block([[s, (k - steps) * 0.32], [e, (k - steps) * 0.32], [e, 0], [s, 0]], (first * (k + 1)) / (steps + 1), looks.aisle);
    // Detrás de la última fila: un pasillo y el muro de atrás, o solo el muro.
    const end = rows * depth;
    const wall = Math.max(part.depth, end + style.wall);
    const inner = wall - style.wall;
    if (inner > end + 0.05) {
      block([[s0, end], [s1, end], [s1, inner], [s0, inner]], top, looks.tread);
      strip(s0, s1, [inner - 0.02, top], [inner - 0.02, part.height], dir(0, -1), looks.back);
    }
    block([[s0, inner], [s1, inner], [s1, wall], [s0, wall]], part.height, looks.wall);
  }
  for (const solid of site.solids ?? []) block(solid.ring, solid.height, looks.wall);

  // Bocas de entrada desde la pista.
  for (const door of site.doors ?? []) {
    const [w, h, d] = style.door;
    block([[door - w / 2, -0.05], [door + w / 2, -0.05], [door + w / 2, d], [door - w / 2, d]], h, looks.wall);
    strip(door - w / 2 + 0.3, door + w / 2 - 0.3, [-0.07, 0], [-0.07, h - 0.35], dir(0, -1), looks.dark);
  }
  // La fachada: paños hundidos con lamas verticales, y el zócalo oscuro.
  const face = Math.max(...site.blocks.map((p) => p.depth));
  for (const p of site.panels ?? []) {
    strip(p.from, p.to, [face + 0.03, p.low], [face + 0.03, p.high], dir(0, 1), looks.dark);
    if (!p.slats) continue;
    const n = Math.round((p.to - p.from) / p.slats);
    for (let k = 0; k <= n; k++) {
      const s = p.from + ((p.to - p.from) * k) / n;
      shapes.bar(at(s, face + 0.1, p.low), at(s, face + 0.1, p.high), 0.12, 0.14, looks.slat, Math.atan2(u[1], u[0]));
    }
  }

  const { roof } = site;
  if (!roof) return;
  const { from: s0, to: s1, front, back, under, over, mast } = roof;
  const [w, h] = [s1 - s0, back - front];
  strip(s0, s1, [front, over[0]], [back, over[1]], [0, 1, 0], looks.roof);
  strip(s0, s1, [front, under[0]], [back, under[1]], [0, -1, 0], looks.under);
  strip(s0, s1, [front, under[0]], [front, over[0]], dir(0, -1), looks.fascia);
  strip(s0, s1, [back, under[1]], [back, over[1]], dir(0, 1), looks.roofBack);
  for (const [s, e] of [[s0, -1], [s1, 1]] as const) shapes.face([at(s, front, under[0]), at(s, back, under[1]), at(s, back, over[1]), at(s, front, over[0])], dir(e, 0), looks.fascia);
  const below = (t: number): number => under[0] + ((under[1] - under[0]) * (t - front)) / h;
  const above = (t: number): number => over[0] + ((over[1] - over[0]) * (t - front)) / h;
  // Cerchas bajo el techo: una por eje y la de la punta, con sus diagonales.
  const { truss } = style;
  const bays = Math.round(w / roof.bay);
  const chord = (s: number, t: number): Vec => at(s, t, below(t) - truss.drop * Math.min(1, (t - front) / truss.taper + 0.3));
  for (let k = 0; k <= bays * 2; k++) {
    const s = s0 + 0.4 + ((w - 0.8) * k) / (bays * 2);
    const n = Math.round(h / truss.every);
    for (let i = 0; i < n; i++) {
      const [t0, t1] = [front + 0.3 + ((h - 0.6) * i) / n, front + 0.3 + ((h - 0.6) * (i + 1)) / n];
      shapes.bar(chord(s, t0), chord(s, t1), truss.size, truss.size, looks.truss);
      shapes.bar(i % 2 ? chord(s, t0) : at(s, t0, below(t0)), i % 2 ? at(s, t1, below(t1)) : chord(s, t1), truss.size * 0.7, truss.size * 0.7, looks.truss);
    }
  }
  for (let i = 0; i <= 4; i++) {
    const t = front + 0.3 + ((h - 0.6) * i) / 4;
    shapes.bar(chord(s0 + 0.4, t), chord(s1 - 0.4, t), truss.size, truss.size, looks.truss);
  }
  for (let k = 0; k <= bays; k++) {
    const s = s0 + roof.edge + ((w - roof.edge * 2) * k) / bays;
    // En los ejes dobles van dos marcos juntos.
    for (const o of roof.double?.includes(k) ? [-0.7, 0.7] : [0]) {
      for (const [t0, y0, t1] of roof.legs) shapes.beam(at(s + o, t0, y0), at(s + o, t1, below(t1)), style.leg[0], style.leg[1], looks.leg);
      const [t0, t1, y] = mast;
      shapes.beam(at(s + o, t0, above(t0)), at(s + o, t1, y), style.mast[0], style.mast[1], looks.mast);
      shapes.tube(at(s + o, t0 + style.mast[2], above(t0 + style.mast[2])), at(s + o, t1, y - 0.4), 0.09, looks.mast);
    }
  }
}

/** Torre de luz de cancha: mástil cónico y un panel de reflectores que mira hacia `toward`. */
export function buildFloodlight(shapes: Shapes, walk: Walkable, site: FloodlightSite, style: StandsStyle['floodlight'], ground: (x: number, z: number) => number): void {
  const [x, z] = site.at;
  const y = (shapes.floor = ground(x, z));
  const l = Math.hypot(site.toward[0] - x, site.toward[1] - z) || 1;
  const d: Point = [(site.toward[0] - x) / l, (site.toward[1] - z) / l];
  const top = y + site.height;
  shapes.turned([x, y - 0.3, z], [x, top, z], [[style.r[0], 0], [style.r[1], site.height + 0.3]], 10, style.look);
  walk.post(site.at, style.r[0] + 0.1, y, site.height, true);
  const [columns, rows, gap] = style.grid;
  const spot = (i: number, j: number, out: number): Vec => {
    const s = (i - (columns - 1) / 2) * gap;
    return [x - d[1] * s + d[0] * out, top - j * gap, z + d[0] * s + d[1] * out];
  };
  for (let j = 0; j < rows; j++) {
    shapes.bar(spot(-0.4, j, 0.3), spot(columns - 0.6, j, 0.3), 0.1, 0.1, style.look);
    for (let i = 0; i < columns; i++) {
      const [p, q] = [spot(i, j, 0.35), spot(i, j, 0.75)];
      shapes.tube(p, [q[0], q[1] - 0.18, q[2]], 0.12, site.light ? style.lit : style.lamp, 0.26);
    }
  }
}
