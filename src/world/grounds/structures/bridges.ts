import kit from '../../../../config/grounds/structures/kit.json';
import { type Point, inRing } from '../format';
import type { BridgeLook, BridgeStyle, Light, LookName, Vec } from './format';
import { distance, heading, lengthOf, pointAt, resampled, rounded, turnAt } from './lines';
import type { Shapes } from './shapes';
import type { Walkable } from './walk';

const STYLES = kit.bridges as unknown as Record<BridgeLook, BridgeStyle>;

/** Un corte atravesado del piso: su orilla izquierda y derecha (vistas hacia adelante), altura y metros andados. */
interface Row {
  left: Point;
  right: Point;
  y: number;
  s: number;
}

export interface DeckInput {
  id: string;
  style: BridgeLook;
  width: number;
  /** Eje: x, y del piso, z. */
  axis: readonly (readonly number[])[];
  round: number;
  /** Cuánto baja respecto del que lo cruza, para que no se peleen dos pisos a la misma altura. */
  sink: number;
  /** Tramos planos alrededor de un punto del eje: [índice, metros]. */
  flat: readonly [number, number][];
  /** Altura del suelo, y la del agua donde la hay (−∞ si no). */
  ground(x: number, z: number): number;
  water(x: number, z: number): number;
}

const at3 = ([x, z]: Point, y: number): Vec => [x, y, z];

/** Un puente o pasarela: piso, vigas, apoyos y mástiles. Sus barandas van aparte (`edges`). */
export class Deck {
  readonly line: Vec[];
  readonly rows: Row[];
  readonly style: BridgeStyle;
  readonly ring: Point[];
  readonly length: number;
  /** Su caja: x mínima y máxima, z mínima y máxima. */
  private readonly box: [number, number, number, number];
  /** Las luces de sus mástiles, puestas al construirlo. */
  readonly lights: Light[] = [];

  constructor(readonly input: DeckInput) {
    this.style = STYLES[input.style];
    if (!this.style) throw new Error(`config/grounds/structures/kit.json no tiene el puente "${input.style}"`);
    this.line = this.settle(input.axis.map(([x, y, z]): Vec => [x, y, z]));
    this.rows = this.cut();
    this.ring = [...this.rows.map((r) => r.left), ...this.rows.map((r) => r.right).reverse()];
    this.length = lengthOf(this.line);
    const [xs, zs] = [this.ring.map((p) => p[0]), this.ring.map((p) => p[1])];
    this.box = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  }

  /** El eje con esquinas redondas, las puntas a la altura del suelo y el piso siempre sobre él. */
  private settle(axis: Vec[]): Vec[] {
    const { round, ground, sink, flat, width } = this.input;
    const lip = kit.draw.lip3;
    const line = [...axis];
    for (const [k, reach] of flat) {
      // Descanso: la misma altura hasta `reach` m antes y después de la esquina.
      const i = line.indexOf(axis[k]);
      const before = pointAt([axis[k], axis[k - 1]], reach).at;
      const after = pointAt([axis[k], axis[k + 1]], reach).at;
      line.splice(i, 1, [before[0], axis[k][1], before[2]], axis[k], [after[0], axis[k][1], after[2]]);
    }
    const out = round ? rounded(line, round, kit.draw.arc) : line;
    const fine = resampled(out, kit.draw.row);
    return fine.map((p, k): Vec => {
      const dir = k + 1 < fine.length ? heading(p, fine[k + 1]) : heading(fine[k - 1], p);
      // El suelo bajo todo el ancho: un entarimado apoyado no deja asomar el césped.
      let top = -Infinity;
      for (const o of [-0.5, 0, 0.5]) top = Math.max(top, ground(p[0] - dir[1] * o * width, p[2] + dir[0] * o * width));
      const end = k === 0 || k === fine.length - 1;
      const y = end && Math.abs(top - p[1]) < kit.draw.reach ? top + lip : p[1];
      return [p[0], (top > y - lip && top < y + kit.draw.reach ? top + lip : y) - sink, p[2]];
    });
  }

  /** Los cortes: a inglete en las curvas suaves y, en una esquina cerrada, en abanico alrededor de su lado de adentro. */
  private cut(): Row[] {
    const { line } = this;
    const half = this.input.width / 2;
    const rows: Row[] = [];
    const side = (p: Vec, d: Point, o: number): Point => [p[0] + d[1] * o, p[2] - d[0] * o];
    let s = 0;
    /** Hasta dónde llega la última esquina cerrada: lo de adentro ya está puesto. */
    let done = -Infinity;
    line.forEach((p, k) => {
      if (k) s += distance(line[k - 1], p);
      if (s < done) return;
      const u = k ? heading(line[k - 1], p) : heading(p, line[1]);
      const v = k + 1 < line.length ? heading(p, line[k + 1]) : u;
      const turn = turnAt(line, k);
      if (Math.abs(turn) < 1.2) {
        const m: Point = [u[0] + v[0], u[1] + v[1]];
        const l = Math.hypot(...m);
        const d: Point = [m[0] / l, m[1] / l];
        const o = half / Math.cos(turn / 2);
        rows.push({ left: side(p, d, o), right: side(p, d, -o), y: p[1], s });
        return;
      }
      // Hacia adentro de la curva: el pivote donde se cruzan las dos orillas.
      const inner = turn > 0 ? -1 : 1;
      const reach = half * Math.tan(Math.abs(turn) / 2);
      const pivotAt: Vec = [p[0] - u[0] * reach, p[1], p[2] - u[1] * reach];
      const pivot = side(pivotAt, u, half * inner);
      while (rows.length && s - rows[rows.length - 1].s < reach) rows.pop();
      const from = Math.atan2(side(pivotAt, u, -half * inner)[1] - pivot[1], side(pivotAt, u, -half * inner)[0] - pivot[0]);
      const n = Math.ceil(Math.abs(turn) / 0.35);
      for (let i = 0; i <= n; i++) {
        const a = from + (turn * i) / n;
        const outer: Point = [pivot[0] + Math.cos(a) * half * 2, pivot[1] + Math.sin(a) * half * 2];
        rows.push({ left: inner > 0 ? pivot : outer, right: inner > 0 ? outer : pivot, y: p[1], s: s - reach + (reach * 2 * i) / n });
      }
      done = s + reach + 0.01;
    });
    return rows;
  }

  /** ¿Cae el punto sobre el piso, a su altura? */
  covers(x: number, y: number, z: number, margin = 0): boolean {
    const [x0, x1, z0, z1] = this.box;
    if (x < x0 - margin || x > x1 + margin || z < z0 - margin || z > z1 + margin) return false;
    if (!inRing(this.ring, x, z) && !(margin && this.near(x, z, margin))) return false;
    return Math.abs(this.yAt(x, z) - y) < kit.draw.level;
  }

  private near(x: number, z: number, margin: number): boolean {
    return [[margin, 0], [-margin, 0], [0, margin], [0, -margin]].some(([a, b]) => inRing(this.ring, x + a, z + b));
  }

  /** Altura del piso en el punto del eje más cercano. */
  yAt(x: number, z: number): number {
    let best = Infinity;
    let y = 0;
    for (const p of this.line) {
      const d = (p[0] - x) ** 2 + (p[2] - z) ** 2;
      if (d < best) [best, y] = [d, p[1]];
    }
    return y;
  }

  /** Las orillas donde va la baranda, metidas `inset` m. */
  edges(inset: number): [Vec[], Vec[]] {
    const w = this.input.width;
    const pull = (a: Point, b: Point): Point => {
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [a[0] + ((b[0] - a[0]) / l) * inset * Math.min(1, l / w + 0.2), a[1] + ((b[1] - a[1]) / l) * inset * Math.min(1, l / w + 0.2)];
    };
    const clean = (line: Vec[]): Vec[] => line.filter((p, k) => !k || distance(line[k - 1], p) > 0.02);
    return [clean(this.rows.map((r) => at3(pull(r.left, r.right), r.y))), clean(this.rows.map((r) => at3(pull(r.right, r.left), r.y)))];
  }

  build(shapes: Shapes, walk: Walkable): void {
    const { style, rows, input } = this;
    const { width, ground } = input;
    const T = style.thickness;
    const down: Vec = [0, -1, 0];
    const solid = style.support?.type === 'skirt';
    for (let k = 0; k + 1 < rows.length; k++) {
      const [a, b] = [rows[k], rows[k + 1]];
      const seat = ground((a.left[0] + a.right[0]) / 2, (a.left[1] + a.right[1]) / 2);
      shapes.floor = a.y;
      const top = [at3(a.left, a.y), at3(a.right, a.y), at3(b.right, b.y), at3(b.left, b.y)];
      const metres: Point[] = [[a.s, -width / 2], [a.s, width / 2], [b.s, width / 2], [b.s, -width / 2]];
      shapes.face(top, [0, 1, 0], style.deck, metres);
      walk.deck([a.left, a.right, b.right], [a.y, a.y, b.y], solid);
      walk.deck([a.left, b.right, b.left], [a.y, b.y, b.y], solid);
      if (!solid) shapes.face(top.map((p): Vec => [p[0], p[1] - T, p[2]]), down, style.deck, metres);
      // El canto: las puntas de los tablones.
      const out: Vec = [a.left[0] - a.right[0], 0, a.left[1] - a.right[1]];
      for (const [p, q, sign] of [[a.left, b.left, 1], [a.right, b.right, -1]] as const) {
        const o: Vec = [out[0] * sign, 0, out[2] * sign];
        const low = (at: Point, y: number): number => (solid ? Math.min(ground(at[0] + o[0] * 0.02, at[1] + o[2] * 0.02), y - T) - 0.3 : y - T);
        shapes.face([at3(p, a.y), at3(q, b.y), at3(q, b.y - T), at3(p, a.y - T)], o, style.deck, [[a.s, 0], [b.s, 0], [b.s, T], [a.s, T]]);
        if (solid && style.support?.type === 'skirt') {
          shapes.floor = seat;
          shapes.face([at3(p, a.y - T), at3(q, b.y - T), at3(q, low(q, b.y)), at3(p, low(p, a.y))], o, style.support.look, [[a.s, 0], [b.s, 0], [b.s, b.y - T - low(q, b.y)], [a.s, a.y - T - low(p, a.y)]]);
        }
      }
    }
    // Los dos remates de punta.
    for (const [r, n] of [[rows[0], rows[1]], [rows[rows.length - 1], rows[rows.length - 2]]]) {
      const o: Vec = [r.left[0] - n.left[0], 0, r.left[1] - n.left[1]];
      shapes.floor = r.y;
      shapes.face([at3(r.left, r.y), at3(r.right, r.y), at3(r.right, r.y - T - 0.25), at3(r.left, r.y - T - 0.25)], o, style.deck, [[0, 0], [0, width], [0.1, width], [0.1, 0]]);
    }
    this.bones(shapes, walk);
    if (style.block) {
      const { size, height, look } = style.block;
      for (const edge of this.edges(-size / 2)) {
        for (const p of [edge[0], edge[edge.length - 1]]) {
          const foot = ground(p[0], p[2]);
          shapes.box([p[0], foot - 0.3, p[2]], [size, height + 0.3, size], Math.atan2(rows[1].left[1] - rows[0].left[1], rows[1].left[0] - rows[0].left[0]), look);
          walk.post([p[0], p[2]], size / 2, foot, height);
        }
      }
    }
    if (style.edge) this.swept(shapes, 0.02 - style.edge.width / 2, style.edge.height / 2, style.edge.width, style.edge.height, style.edge.look);
    if (style.parapet) {
      const { width: w, height, look } = style.parapet;
      this.swept(shapes, w / 2, height / 2, w, height, look);
    }
  }

  /** Una pieza corrida por las dos orillas: su centro metido `inset` y a `lift` m del piso. */
  private swept(shapes: Shapes, inset: number, lift: number, width: number, height: number, look: LookName): void {
    for (const line of this.edges(inset)) {
      for (let k = 0; k + 1 < line.length; k++) {
        const [a, b] = [line[k], line[k + 1]];
        shapes.floor = a[1];
        shapes.beam([a[0], a[1] + lift, a[2]], [b[0], b[1] + lift, b[2]], width, height, look);
      }
    }
  }

  /** ¿Hay aire bajo el piso? */
  private airAt(p: Vec): number {
    return p[1] - this.style.thickness - this.input.ground(p[0], p[2]);
  }

  private bones(shapes: Shapes, walk: Walkable): void {
    const { style, line } = this;
    const { width, ground, water } = this.input;
    const { beam, joist, support, masts, thickness: T } = style;
    const drop = beam ? beam.height : 0;
    if (beam) {
      for (const edge of this.edges(beam.inset)) {
        for (let k = 0; k + 1 < edge.length; k++) {
          const [a, b] = [edge[k], edge[k + 1]];
          if (this.airAt(a) < -0.02 && this.airAt(b) < -0.02) continue;
          shapes.floor = a[1] - 1;
          const y = -T - beam.height / 2;
          shapes.beam([a[0], a[1] + y, a[2]], [b[0], b[1] + y, b[2]], beam.width, beam.height, beam.look);
        }
      }
    }
    const each = (every: number, put: (p: Vec, dir: Point, air: number, k: number) => void, inset = 0.5): void => {
      const n = Math.max(1, Math.round(this.length / every));
      for (let k = 0; k < n; k++) {
        const { at, dir } = pointAt(line, ((k + inset) * this.length) / n);
        put(at, dir, this.airAt(at), k);
      }
    };
    if (joist) {
      each(joist.every, (p, dir, air) => {
        if (air < joist.height) return;
        const o = width / 2 - (beam?.inset ?? 0);
        const y = p[1] - T - joist.height / 2;
        shapes.bar([p[0] + dir[1] * o, y, p[2] - dir[0] * o], [p[0] - dir[1] * o, y, p[2] + dir[0] * o], joist.width, joist.height, joist.look);
      });
    }
    if (support?.type === 'v') {
      each(support.every, (p, dir, air) => {
        if (air < drop + 0.5) return;
        const foot = ground(p[0], p[2]);
        shapes.floor = foot;
        const { size, look } = support.foot;
        const o = width / 2 - (beam?.inset ?? 0);
        const top = p[1] - T - drop + 0.02;
        const turn = Math.atan2(dir[1], dir[0]);
        // En el agua el dado sube hasta asomarse.
        const block = Math.max(0.18, kit.draw.plinth[water(p[0], p[2]) > foot ? 1 : 0]);
        shapes.box([p[0], foot - 0.4, p[2]], [size, block + 0.4, size], turn, look);
        for (const s of [-1, 1]) {
          for (const e of [-1, 1]) {
            const lean = support.spread * e;
            shapes.tube(
              [p[0] + dir[0] * e * 0.08 + dir[1] * s * 0.1, foot + block - 0.03, p[2] + dir[1] * e * 0.08 - dir[0] * s * 0.1],
              [p[0] + dir[0] * lean + dir[1] * o * s, top, p[2] + dir[1] * lean - dir[0] * o * s],
              support.r,
              support.look,
            );
          }
          shapes.bar([p[0] + dir[1] * o * s, top + 0.01, p[2] - dir[0] * o * s], [p[0] + dir[1] * o * s, top + 0.1, p[2] - dir[0] * o * s], 0.24, 0.24, support.look, turn);
        }
        walk.post([p[0], p[2]], size / 2, foot - 1, block + 1.4);
      });
    }
    const pile = support?.type === 'piles' ? support : null;
    const column = (p: Vec, top: number, r: number, look: LookName): void => {
      const foot = ground(p[0], p[2]);
      if (top - foot < 0.3) return;
      shapes.floor = foot;
      shapes.turned([p[0], foot - 0.5, p[2]], [p[0], top, p[2]], [[r, 0], [r, top - foot + 0.5]], kit.draw.pileSides, look);
      walk.post([p[0], p[2]], r, foot - 1, top - foot + 1);
    };
    if (pile && !masts) {
      each(pile.every, (p, dir, air) => {
        if (air < 0.4) return;
        const o = width / 2 - pile.inset;
        const top = p[1] - T - drop - (pile.cap?.height ?? 0);
        for (const s of [-1, 1]) column([p[0] + dir[1] * o * s, 0, p[2] - dir[0] * o * s], top, pile.r, pile.look);
        if (pile.cap) {
          const e = o + pile.r;
          const y = top + pile.cap.height / 2;
          shapes.beam([p[0] + dir[1] * e, y, p[2] - dir[0] * e], [p[0] - dir[1] * e, y, p[2] + dir[0] * e], pile.cap.width, pile.cap.height, pile.cap.look);
        }
      });
    }
    if (masts) this.rig(shapes, walk, masts, pile, column);
  }

  /** Mástiles sobre sus pilotes en las dos orillas; entre ellos, aletas que se abren hacia afuera, y los tensores. */
  private rig(shapes: Shapes, walk: Walkable, m: NonNullable<BridgeStyle['masts']>, pile: { r: number; look: LookName } | null, column: (p: Vec, top: number, r: number, look: LookName) => void): void {
    const n = Math.max(2, Math.round(this.length / m.every));
    const { width } = this.input;
    const T = this.style.thickness;
    const drop = this.style.beam?.height ?? 0;
    for (const side of [-1, 1]) {
      const spot = (s: number, out: number, y: number): Vec => {
        const { at, dir } = pointAt(this.line, s);
        const o = (width / 2 + out) * side;
        return [at[0] - dir[1] * o, at[1] + y, at[2] + dir[0] * o];
      };
      const places = Array.from({ length: n }, (_, k) => ((k + 0.5) * this.length) / n);
      const heads: Vec[] = [];
      places.forEach((s, k) => {
        const foot = spot(s, m.out, -T - drop);
        const top = spot(s, m.out, m.height);
        const { dir } = pointAt(this.line, s);
        shapes.floor = foot[1] + T + drop;
        shapes.turned(foot, top, [[m.r0, 0], [m.r0, T + drop + 0.1], [m.r1, m.height + T + drop], [m.r1 * 0.4, m.height + T + drop + 0.05]], kit.draw.mastSides, m.look);
        walk.post([foot[0], foot[2]], m.r0, foot[1], m.height + T + drop);
        if (pile) column(foot, foot[1], pile.r, pile.look);
        // La ménsula que une el mástil al canto del piso.
        const inner = spot(s, -0.4, -T - drop / 2);
        shapes.beam(inner, [foot[0], inner[1], foot[2]], 0.3, drop || 0.3, this.style.beam?.look ?? m.look);
        // Veleta: un triángulo de tubo en la punta.
        const y = top[1];
        const v = m.vane;
        const tip: Vec = [top[0] + dir[0] * v.length, y + 0.62, top[2] + dir[1] * v.length];
        shapes.tube([top[0], y - 0.05, top[2]], [top[0], y + 0.8, top[2]], 0.03, v.look);
        shapes.tube([top[0], y + 0.72, top[2]], tip, 0.018, v.look);
        shapes.tube([top[0], y + 0.72 - v.height, top[2]], tip, 0.018, v.look);
        // La caja de luz a media altura.
        const box = spot(s, m.out - m.r0 * 0.9, m.lamp.height);
        shapes.box(box, [m.lamp.size, m.lamp.size * 1.3, m.lamp.size], Math.atan2(dir[1], dir[0]), m.lamp.look, true);
        this.lights.push({ x: box[0], z: box[2], y: box[1] - m.lamp.height, h: m.lamp.height, arm: Math.atan2(-dir[0] * side, dir[1] * side), power: m.lamp.power, led: true });
        heads.push(spot(s, m.out - m.r0 * 0.7, m.stay.at));
        const pin = spot(s, -0.05, 0.05);
        shapes.tube(heads[k], [pin[0] + dir[0] * 1.6, pin[1], pin[2] + dir[1] * 1.6], m.stay.r, m.stay.look);
        shapes.tube(heads[k], [pin[0] - dir[0] * 1.6, pin[1], pin[2] - dir[1] * 1.6], m.stay.r, m.stay.look);
      });
      for (let k = 0; k + 1 < places.length; k++) {
        const s = (places[k] + places[k + 1]) / 2;
        const f = m.fin;
        const { dir } = pointAt(this.line, s);
        const tip = spot(s, f.lean, f.height);
        shapes.floor = tip[1] - f.height;
        // Aleta: una cuchilla que nace fina en el canto, se ensancha y termina en punta.
        const body = (h: number, w: number): [Vec, Vec, Vec, Vec] => {
          const c = spot(s, 0.12 + (f.lean - 0.12) * (h / f.height), h);
          const [a, t] = [w / 2, 0.05];
          const nrm: Point = [-dir[1] * side, dir[0] * side];
          return [
            [c[0] - dir[0] * a, c[1], c[2] - dir[1] * a],
            [c[0] + nrm[0] * t, c[1], c[2] + nrm[1] * t],
            [c[0] + dir[0] * a, c[1], c[2] + dir[1] * a],
            [c[0] - nrm[0] * t, c[1], c[2] - nrm[1] * t],
          ];
        };
        const cuts = [body(-0.3, f.width * 0.5), body(f.height * 0.28, f.width), body(f.height, 0.04)];
        for (let c = 0; c + 1 < cuts.length; c++) {
          for (let i = 0; i < 4; i++) {
            const j = (i + 1) % 4;
            const [p, q] = [cuts[c][i], cuts[c][j]];
            shapes.face([p, q, cuts[c + 1][j], cuts[c + 1][i]], [(p[0] + q[0]) / 2 - (cuts[c][0][0] + cuts[c][2][0]) / 2, 0, (p[2] + q[2]) / 2 - (cuts[c][0][2] + cuts[c][2][2]) / 2], f.look);
          }
        }
        shapes.tube(heads[k], tip, m.stay.r, m.stay.look);
        shapes.tube(tip, heads[k + 1], m.stay.r, m.stay.look);
      }
    }
  }
}

/** Un mirador pegado a un puente: el mismo piso sobre un contorno cualquiera, a la altura que el puente tiene al lado. */
export function buildTerrace(shapes: Shapes, walk: Walkable, name: BridgeLook, polygon: readonly Point[], deck: Deck, sink: number): Vec[] {
  const style = STYLES[name];
  const ring = polygon.map((p): Vec => [p[0], deck.yAt(p[0], p[1]) - sink, p[1]]);
  const T = style.thickness;
  const { ground } = deck.input;
  const u = heading(ring[0], ring[1]);
  const metres = (p: Vec): Point => [p[0] * u[0] + p[2] * u[1], p[2] * u[0] - p[0] * u[1]];
  for (let k = 1; k + 1 < ring.length; k++) {
    const tri = [ring[0], ring[k], ring[k + 1]];
    shapes.floor = ring[0][1];
    shapes.face(tri, [0, 1, 0], style.deck, tri.map(metres));
    shapes.face(tri.map((p): Vec => [p[0], p[1] - T, p[2]]), [0, -1, 0], style.deck, tri.map(metres));
    walk.deck(tri.map((p): Point => [p[0], p[2]]), tri.map((p) => p[1]));
  }
  const [cx, cz] = [0, 2].map((c) => ring.reduce((sum, p) => sum + p[c] / ring.length, 0));
  ring.forEach((a, k) => {
    const b = ring[(k + 1) % ring.length];
    const out: Vec = [(a[0] + b[0]) / 2 - cx, 0, (a[2] + b[2]) / 2 - cz];
    const l = distance(a, b);
    shapes.face([a, b, [b[0], b[1] - T, b[2]], [a[0], a[1] - T, a[2]]], out, style.deck, [[0, 0], [l, 0], [l, T], [0, T]]);
    const { beam, support } = style;
    if (beam) shapes.beam([a[0] + (cx - a[0]) * 0.04, a[1] - T - beam.height / 2, a[2] + (cz - a[2]) * 0.04], [b[0] + (cx - b[0]) * 0.04, b[1] - T - beam.height / 2, b[2] + (cz - b[2]) * 0.04], beam.width, beam.height, beam.look);
    const p: Vec = [a[0] + (cx - a[0]) * 0.12, a[1] - T, a[2] + (cz - a[2]) * 0.12];
    const foot = ground(p[0], p[2]);
    if (support?.type === 'v' && p[1] - foot > 0.6) {
      shapes.floor = foot;
      shapes.box([p[0], foot - 0.3, p[2]], [0.4, 0.45, 0.4], 0, support.foot.look);
      shapes.tube([p[0], foot + 0.1, p[2]], p, support.r * 1.15, support.look);
      walk.post([p[0], p[2]], 0.2, foot - 1, p[1] - foot + 1);
    }
  });
  return ring;
}
