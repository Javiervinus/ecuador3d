import kit from '../../../../config/grounds/structures/kit.json';
import type { Point } from '../format';
import type { RoofName, RoofStyle, StructuresFile, Vec } from './format';
import type { Shapes } from './shapes';
import type { Walkable } from './walk';

const STYLES = kit.roofs as unknown as Record<RoofName, RoofStyle>;

/** El rectángulo que envuelve un contorno, siguiendo su lado más largo: centro, ejes y medidas. */
function frameOf(ring: readonly Point[]): { at: Point; u: Point; length: number; width: number } {
  let best = 0;
  let u: Point = [1, 0];
  ring.forEach((a, k) => {
    const b = ring[(k + 1) % ring.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l > best) [best, u] = [l, [(b[0] - a[0]) / l, (b[1] - a[1]) / l]];
  });
  const s = ring.map((p) => p[0] * u[0] + p[1] * u[1]);
  const t = ring.map((p) => p[1] * u[0] - p[0] * u[1]);
  const [s0, s1, t0, t1] = [Math.min(...s), Math.max(...s), Math.min(...t), Math.max(...t)];
  const [cs, ct] = [(s0 + s1) / 2, (t0 + t1) / 2];
  return { at: [cs * u[0] - ct * u[1], cs * u[1] + ct * u[0]], u, length: s1 - s0, width: t1 - t0 };
}

/** Una cubierta abierta: techo, costillas y postes. Se pasa por debajo. */
export function buildRoof(shapes: Shapes, walk: Walkable, roof: StructuresFile['roofs'][number], ground: (x: number, z: number) => number): void {
  const style = STYLES[roof.style];
  if (!style) throw new Error(`config/grounds/structures/kit.json no tiene la cubierta "${roof.style}"`);
  const { at, u, length: L, width: W } = frameOf(roof.polygon);
  const eave = roof.base + roof.height;
  /** Punto a `s` m a lo largo y `t` a lo ancho del centro. */
  const spot = (s: number, t: number, y: number): Vec => [at[0] + u[0] * s - u[1] * t, y, at[1] + u[1] * s + u[0] * t];
  const post = (s: number, t: number, top: number): void => {
    if (!style.post) return;
    const p = spot(s, t, 0);
    // Un techo que vuela sobre un borde baja sus postes hasta el piso de abajo.
    const foot = Math.min(ground(p[0], p[2]), roof.base + 1.5);
    shapes.floor = foot;
    shapes.tube([p[0], foot, p[2]], [p[0], top, p[2]], style.post.r, style.post.look);
    shapes.box([p[0], foot, p[2]], [style.post.r * 3.4, 0.04, style.post.r * 3.4], Math.atan2(u[1], u[0]), style.post.look);
    walk.post([p[0], p[2]], style.post.r + 0.05, foot, top - foot);
  };
  shapes.floor = roof.base;
  if (style.shape === 'round') {
    round(shapes, at, Math.min(L, W) / 2, eave, style);
    post(0, 0, eave + style.rise * 0.6);
    return;
  }
  /** Alto de la cara de abajo del techo a `t` m del eje. */
  const rise = (t: number): number => {
    const v = (t / W) * 2;
    if (style.shape === 'vault') return style.rise * (1 - v * v);
    if (style.shape === 'gable') return style.rise * (1 - Math.abs(v));
    return style.shape === 'awning' ? (style.rise * (v + 1)) / 2 : 0;
  };
  const cuts = style.shape === 'vault' ? kit.draw.vault : style.shape === 'gable' ? 2 : 1;
  const T = style.thickness;
  if (style.shape !== 'pergola') {
    for (let k = 0; k < cuts; k++) {
      const [t0, t1] = [-W / 2 + (W * k) / cuts, -W / 2 + (W * (k + 1)) / cuts];
      const [y0, y1] = [eave + rise(t0), eave + rise(t1)];
      const under = [spot(-L / 2, t0, y0), spot(L / 2, t0, y0), spot(L / 2, t1, y1), spot(-L / 2, t1, y1)];
      const metres: Point[] = [[0, t0], [L, t0], [L, t1], [0, t1]];
      shapes.face(under, [0, -1, 0], style.under ?? style.look, metres);
      shapes.face(under.map((p): Vec => [p[0], p[1] + T, p[2]]), [0, 1, 0], style.look, metres);
      for (const e of [-1, 1]) shapes.face([spot((L / 2) * e, t0, y0), spot((L / 2) * e, t1, y1), spot((L / 2) * e, t1, y1 + T), spot((L / 2) * e, t0, y0 + T)], [u[0] * e, 0, u[1] * e], style.look);
    }
  }
  // Vigas de alero, a lo largo de los dos lados.
  const { rib } = style;
  const inset = Math.min(style.post?.inset ?? 0.3, W / 4);
  for (const e of [-1, 1]) {
    const t = (W / 2 - 0.03) * e;
    shapes.beam(spot(-L / 2, t, eave + rise(t) + T / 2), spot(L / 2, t, eave + rise(t) + T / 2), 0.08, T + 0.08, style.frame);
    const p = (W / 2 - inset) * e;
    shapes.beam(spot(-L / 2, p, eave + rise(p) - rib.height * 1.2), spot(L / 2, p, eave + rise(p) - rib.height * 1.2), rib.width * 1.4, rib.height * 1.3, style.frame);
  }
  const [seamWidth, seamHeight] = kit.draw.seam;
  const ribs = Math.max(1, Math.round(L / rib.every));
  for (let k = 0; k <= ribs; k++) {
    const s = -L / 2 + (L * k) / ribs;
    for (let c = 0; c < cuts; c++) {
      const [t0, t1] = [-W / 2 + (W * c) / cuts, -W / 2 + (W * (c + 1)) / cuts];
      shapes.bar(spot(s, t0, eave + rise(t0) - rib.height / 2), spot(s, t1, eave + rise(t1) - rib.height / 2), rib.width, rib.height, style.frame);
      // La junta entre dos paños, por encima.
      if (style.shape !== 'pergola') shapes.bar(spot(s, t0, eave + rise(t0) + T), spot(s, t1, eave + rise(t1) + T), seamWidth, seamHeight, style.look);
    }
  }
  if (style.body) {
    const { inset: e, look, shutter, from, to } = style.body;
    const [l, w] = [L - e * 2, W - e * 2];
    const turn = Math.atan2(u[1], u[0]);
    shapes.box(spot(0, 0, roof.base - 0.1), [l, roof.height + 0.1, w], turn, look);
    const { every, goods } = style.body;
    const bays = every ? Math.max(1, Math.round(l / every)) : 1;
    for (let k = 0; k < bays; k++) {
      const s = -l / 2 + (l * (k + 0.5)) / bays;
      shapes.box(spot(s, 0, roof.base + from), [(l / bays) * (every ? 0.88 : 0.8), to - from, w + 0.06], turn, shutter);
      if (goods && scatter(at[0] + s, at[1]) < goods.share) hang(shapes, goods, (x, y) => spot(s + x, w / 2, roof.base + y), (l / bays) * 0.9, to, [-u[1], 0, u[0]]);
    }
    shapes.box(spot(0, 0, roof.base + from), [l + 0.06, to - from, w * 0.8], turn, shutter);
    const [a, b] = [spot(-l / 2 + w / 2, 0, 0), spot(l / 2 - w / 2, 0, 0)];
    walk.wall([a[0], a[2]], [b[0], b[2]], [roof.base, roof.base], roof.height, w / 2 + 0.1);
  }
  if (!style.post) return;
  const spans = Math.max(1, Math.round((L - inset * 2) / style.post.every));
  for (let k = 0; k <= spans; k++) {
    const s = -L / 2 + inset + ((L - inset * 2) * k) / spans;
    // Angosta: una sola fila de postes al centro.
    if (W < kit.draw.narrow) post(s, 0, eave + rise(0) - 0.02);
    else for (const e of [-1, 1]) post(s, (W / 2 - inset) * e, eave + rise((W / 2 - inset) * e) - rib.height);
  }
}

/** Un número entre 0 y 1 para un lugar, siempre el mismo. */
const scatter = (a: number, b: number): number => {
  const v = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return v - Math.floor(v);
};

/** La mercadería que cuelga delante de un puesto: paños de color sin marca ni letra, en filas algo desparejas. */
function hang(shapes: Shapes, { grid: [columns, rows], looks }: NonNullable<NonNullable<RoofStyle['body']>['goods']>, spot: (x: number, y: number) => Vec, width: number, top: number, out: Vec): void {
  for (let i = 0; i < columns; i++) {
    for (let j = 0; j < rows; j++) {
      const at = spot(0, 0);
      const chance = (n: number): number => scatter(at[0] + i * 1.7 + n * 5.3, at[2] + j * 2.9);
      const [w, h] = [(width / columns) * (0.78 + chance(1) * 0.3), (top / rows) * (0.74 + chance(2) * 0.3)];
      const x = ((i + 0.5) / columns - 0.5) * width;
      const y = 0.15 + ((j + 1) / rows) * top;
      const lift = 0.05 + chance(3) * 0.16;
      const corner = (dx: number, dy: number): Vec => {
        const p = spot(x + (dx * w) / 2, y - dy * h);
        return [p[0] + out[0] * lift, p[1], p[2] + out[2] * lift];
      };
      shapes.face([corner(-1, 1), corner(1, 1), corner(1, 0), corner(-1, 0)], out, looks[Math.floor(chance(4) * looks.length)]);
    }
  }
}

/** Paraguas: paños en abanico alrededor del poste, el borde más bajo que el centro. */
function round(shapes: Shapes, at: Point, r: number, eave: number, style: RoofStyle): void {
  const n = kit.draw.round;
  const edge = (k: number, y: number, d = r): Vec => [at[0] + Math.cos((k / n) * Math.PI * 2) * d, y, at[1] + Math.sin((k / n) * Math.PI * 2) * d];
  const top: Vec = [at[0], eave + style.rise, at[1]];
  for (let k = 0; k < n; k++) {
    for (const s of [0, style.thickness]) shapes.face([[top[0], top[1] + s, top[2]], edge(k, eave + s), edge(k + 1, eave + s)], [0, s ? 1 : -1, 0], style.look);
    shapes.bar([top[0], top[1] - 0.03, top[2]], edge(k, eave - 0.03), style.rib.width, style.rib.height, style.frame);
    shapes.beam(edge(k, eave + style.thickness / 2), edge(k + 1, eave + style.thickness / 2), 0.07, style.thickness + 0.06, style.frame);
    shapes.tube([at[0], eave - 0.6, at[1]], edge(k, eave + style.rise * 0.45, r * 0.55), 0.03, style.frame);
  }
}
