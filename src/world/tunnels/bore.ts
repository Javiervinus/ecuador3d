import type config from '../../../config/tunnels.json';
import type { GroundLevel, GroundZoneFile, Point } from '../grounds/format';
import type { Heightmap } from '../heightmap';
import { Line } from './line';

export type TunnelConfig = typeof config;
export interface TunnelInfo {
  id: string;
  open: boolean;
  name: string;
  osm: number;
  /** Calle antes de la boca, eje de boca a boca y calle después. */
  before: number[][];
  axis: number[][];
  after: number[][];
  /** Puntas de las calles que une el tráfico, si no llegan justo a las bocas. */
  nodes?: number[][];
  /** Calles que en los datos cruzan la rampa a otra altura (de punta a punta: x, z, x, z). */
  closed?: number[][];
  /** Metros desde la entrada y altura del piso. */
  floor: number[][];
  profile: (string | number)[][];
  portals: string[];
  /** Césped en vez de losa sobre cada boca (entrada y salida). */
  lawn?: boolean[];
  fans: number[];
  mural?: { width: number; sides: (string | number)[][][] };
  /** Pórtico de celosía delante de cada boca. */
  frame?: boolean;
  /** Ladera con plantas en vez de muro a los lados de cada boca (entrada y salida): ancho máximo a izquierda y derecha, y metros de largo. */
  banks?: number[][];
  bands?: { metres: number; rows: number[][]; color: string };
  /** Postes de alumbrado de las rampas: boca (0 entrada, 1 salida), metros hacia afuera y lado (-1 izquierda, 1 derecha). */
  lamps?: number[][];
  /** Puertas de galería: metros desde la entrada y lado (-1 izquierda, 1 derecha). */
  doors?: number[][];
}

type Place3 = { x: number; y: number; z: number };

const smooth = (t: number): number => {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
};

/** Lo que se pisa o se toca de un túnel hasta esto por debajo de su piso (m). */
const UNDER = 3;
/** Ancho de lo que cierra el borde de la losa (m). */
const EDGE = 0.25;

/**
 * Un túnel: su eje, su piso, su techo y qué parte tapa el cerro. Hay tres tramos: la rampa a cielo abierto,
 * el falso túnel (donde el cerro no alcanza a taparlo, con una losa encima por la que se camina) y el que
 * va bajo el cerro. Los dos primeros quitan el relieve (`zone`); bajo el cerro, el relieve sigue arriba y
 * qué piso toca lo dice la altura de quien pasa.
 */
export class Bore {
  readonly line: Line;
  /** Medio ancho con sus muros. */
  readonly wide: number;
  /** Cuánto se abre la rampa a cada lado al llegar a la boca de entrada (m): ahí van las jardineras. */
  readonly apron: number;
  /** Metros en que empieza y termina lo que va bajo el cerro. */
  readonly from: number;
  readonly to: number;
  readonly length: number;
  /** Hacia dónde corre la vereda la cámara que no cabe detrás: 1 o -1. */
  private leans = 0;
  private readonly mid: Float32Array;
  /** Ancho de la ladera por fila, a izquierda y derecha. */
  private readonly banks: [Float32Array, Float32Array];
  private readonly shapes: { s: number; vault: number }[];
  private readonly box: [number, number, number, number];

  constructor(
    readonly info: TunnelInfo,
    readonly cfg: TunnelConfig,
    readonly heightmap: Heightmap,
  ) {
    const { section, line } = cfg;
    this.wide = section.half + section.wall;
    this.apron = info.portals[0] === 'arrows' ? cfg.apron.width : 0;
    this.line = new Line(info.before, info.axis, info.after, line.round, line.step, this.wide + Math.max(this.apron, ...(info.banks ?? []).flatMap(([l, r]) => [l, r])) + 1);
    this.length = this.line.length;
    this.shapes = info.profile.map(([s, name]) => ({ s: s as number, vault: name === 'vault' ? 1 : 0 }));
    const rows = this.line.rows;
    const [xs, zs] = [rows.map((r) => r.x), rows.map((r) => r.z)];
    const pad = this.wide + Math.max(this.apron, ...(info.banks ?? []).flatMap(([l, r]) => [l, r])) + 1;
    this.box = [Math.min(...xs) - pad, Math.max(...xs) + pad, Math.min(...zs) - pad, Math.max(...zs) + pad];

    // Piso: de punto a punto, con los quiebres suavizados; en las puntas, el terreno.
    const [first, last] = [rows[0], rows[rows.length - 1]];
    const stops = [[first.s, heightmap.relief(first.x, first.z)], ...info.floor, [last.s, heightmap.relief(last.x, last.z)]];
    const raw = (s: number): number => {
      let k = 1;
      while (k < stops.length - 1 && stops[k][0] < s) k++;
      const [[a, ya], [b, yb]] = [stops[k - 1], stops[k]];
      return ya + (yb - ya) * Math.min(1, Math.max(0, (s - a) / (b - a)));
    };
    this.mid = Float32Array.from(rows, ({ s }) => {
      const span = Math.min(line.ease, s - first.s, last.s - s);
      let sum = 0;
      for (let k = -4; k <= 4; k++) sum += raw(s + (span * k) / 4);
      return sum / 9;
    });

    this.banks = [-1, 1].map((d) => Float32Array.from(rows, ({ s }) => this.slopes(s, d))) as [Float32Array, Float32Array];

    const covered = (s: number): boolean => {
      const need = this.roof(s) + line.cover;
      return [-1, -0.5, 0, 0.5, 1].every((k) => {
        const p = this.line.point(s, k * this.wide);
        return heightmap.relief(p.x, p.z) > need;
      });
    };
    const inside = rows.filter((r) => r.s > -0.01 && r.s < this.length + 0.01).map((r) => r.s);
    this.from = inside.find(covered) ?? this.length;
    this.to = [...inside].reverse().find(covered) ?? 0;
  }

  /** ¿Puede tocar (x, z)? Lo primero que se mira: casi siempre es que no. */
  private near(x: number, z: number): boolean {
    const b = this.box;
    return x > b[0] && x < b[1] && z > b[2] && z < b[3] && this.line.project(x, z) && Math.abs(this.line.at.side) <= this.wide + this.flare(this.line.at.s) + this.bank(this.line.at.s, this.line.at.side);
  }

  /** ¿Toca su caja el rectángulo? Afuera de ella no hay nada del túnel. */
  reaches(x0: number, z0: number, x1: number, z1: number): boolean {
    const b = this.box;
    return x1 > b[0] && x0 < b[1] && z1 > b[2] && z0 < b[3];
  }

  /** Lo que se abre la rampa a cada lado en `s`. */
  flare(s: number): number {
    const { metres, ease } = this.cfg.apron;
    return this.apron && s < 0.01 ? this.apron * smooth((s + metres + ease) / ease) : 0;
  }

  /** Cuánto manda la ladera sobre el muro en `s`: entera junto a la boca, nada lejos de ella o adentro. */
  private planted(s: number): number {
    if (!this.info.banks || this.tube(s)) return 0;
    const { ease } = this.cfg.bank;
    return smooth((this.info.banks[s < 0 ? 0 : 1][2] + ease - (s < 0 ? -s : s - this.length)) / ease);
  }

  /** Hasta dónde llega la ladera hacia el lado `d`: donde alcanza el terreno, o su ancho máximo. */
  private slopes(s: number, d: number): number {
    const share = this.planted(s);
    if (share <= 0) return 0;
    const most = this.info.banks![s < 0 ? 0 : 1][d < 0 ? 0 : 1];
    const { low, slope } = this.cfg.bank;
    const base = this.middle(s) + low;
    let w = 0;
    for (; w < most; w += 0.5) {
      const p = this.line.point(s, d * (this.wide + w));
      if (this.heightmap.relief(p.x, p.z) <= base + w * slope) break;
    }
    return Math.min(w, most) * share;
  }

  /** Ancho de la ladera en `s`, del lado `d`. */
  bank(s: number, d: number): number {
    if (!this.info.banks || this.tube(s)) return 0;
    const [k, t] = this.line.row(s);
    const list = this.banks[d < 0 ? 0 : 1];
    // La fila de la boca ya es del tubo: hasta ella llega con el ancho de la anterior.
    const at = (i: number): number => (this.tube(this.line.rows[i].s) ? list[this.line.rows[i].s < this.length / 2 ? i - 1 : i + 1] : list[i]);
    return at(k) + (at(k + 1) - at(k)) * t;
  }

  /** Altura de la ladera a `u` m del muro. */
  bankTop(s: number, d: number, u: number): number {
    const w = this.bank(s, d);
    const foot = this.side(s, d * this.cfg.section.half);
    if (w <= 0) return foot;
    const p = this.line.point(s, d * (this.wide + w));
    const ground = this.heightmap.relief(p.x, p.z);
    const share = this.planted(s);
    const { low, slope } = this.cfg.bank;
    const edge = ground + (Math.min(ground, this.middle(s) + low + w * slope) - ground) * share;
    return foot + (edge - foot) * Math.min(1, u / w);
  }

  /** Piso en el eje. */
  middle(s: number): number {
    const [k, t] = this.line.row(s);
    return this.mid[k] + (this.mid[k + 1] - this.mid[k]) * t;
  }

  /** 0 en las puntas, donde el piso es el de la calle, y 1 donde ya es el del túnel. */
  own(s: number): number {
    const { meet } = this.cfg.line;
    return smooth(Math.min(s - this.line.start, this.line.end - s) / meet);
  }

  /** Piso a `side` m del eje, con sus veredas. */
  floor(s: number, side: number): number {
    const { half, sidewalk, curb } = this.cfg.section;
    const own = this.own(s);
    const planter = Math.abs(side) > half + 0.01 && Math.abs(side) < half + this.flare(s) ? this.cfg.apron.height : 0;
    const y = this.middle(s) + (Math.abs(side) > half - sidewalk ? curb * own : 0) + planter;
    if (own >= 1) return y;
    // En las puntas toma la caída de la calle hacia los lados.
    const [p, c] = [this.line.point(s, side), this.line.point(s, 0)];
    return y + (this.heightmap.relief(p.x, p.z) - this.heightmap.relief(c.x, c.z)) * (1 - own);
  }

  /** 0 = cajón, 1 = bóveda. */
  vault(s: number): number {
    const { blend } = this.cfg.section;
    let v = this.shapes[0].vault;
    for (const next of this.shapes.slice(1)) v += (next.vault - v) * smooth((s - next.s) / blend + 0.5);
    return v;
  }

  /** Alto libre sobre el piso, a `side` m del eje. */
  clear(s: number, side: number): number {
    const { half, box, vault } = this.cfg.section;
    const u = Math.min(1, Math.abs(side) / half);
    const arch = vault.spring + (vault.crown - vault.spring) * Math.sqrt(1 - u * u);
    return box + (arch - box) * this.vault(s);
  }

  /** Lado interior de la pared a `h` m del piso. */
  wallAt(s: number, h: number): number {
    const { half, vault } = this.cfg.section;
    const u = Math.min(1, Math.max(0, (h - vault.spring) / (vault.crown - vault.spring)));
    return half * (1 + (Math.sqrt(1 - u * u) - 1) * this.vault(s));
  }

  /** Altura de encima del túnel: la losa del falso túnel. */
  roof(s: number): number {
    return this.middle(s) + this.clear(s, 0) + this.cfg.section.roof;
  }

  /** La losa: en la punta que toca el cerro sube en rampa hasta él. */
  deck(s: number, side: number): number {
    const top = this.roof(s);
    const climb = (edge: number, open: number, into: number): number => {
      const run = Math.min(this.cfg.slab.climb, open * 0.7);
      if (run < 1) return 0;
      const t = 1 - into / run;
      if (t <= 0) return 0;
      const p = this.line.point(edge, side);
      return Math.max(0, this.heightmap.relief(p.x, p.z) - this.roof(edge)) * Math.min(1, t);
    };
    return top + (s <= this.from ? climb(this.from, this.from, this.from - s) : 0) + (s >= this.to ? climb(this.to, this.length - this.to, s - this.to) : 0);
  }

  /** ¿Va techado ahí? */
  private tube(s: number): boolean {
    return s >= 0 && s <= this.length;
  }

  /** ¿Es de los tramos que quitan el relieve? */
  private open(s: number): boolean {
    return s < this.from || s > this.to;
  }

  /** Alto del muro de la rampa a un lado: el del terreno, o el de la calzada donde va en terraplén, con antepecho donde hay caída. */
  side(s: number, side: number): number {
    const p = this.line.point(s, Math.sign(side) * (this.wide + this.flare(s) + 0.05));
    const ground = this.heightmap.relief(p.x, p.z);
    const { ramp, from } = this.cfg.parapet;
    const floor = this.floor(s, side);
    const wall = Math.max(ground, floor) + ramp * smooth((Math.abs(ground - floor) - from) / 0.3);
    const share = this.planted(s);
    return share > 0 ? wall + (Math.min(wall, this.middle(s) + this.cfg.bank.low) - wall) * share : wall;
  }

  /** Piso del túnel para quien está en (x, z) a la altura `y`, o NaN si va por fuera o por encima. */
  floorAt(x: number, z: number, y: number): number {
    if (!this.near(x, z)) return NaN;
    const { s, side } = this.line.at;
    if (!this.tube(s) || y >= this.roof(s) - 0.2) return NaN;
    const floor = this.floor(s, side);
    return y > floor - UNDER ? floor : NaN;
  }

  /** Lo que pisa quien está en (x, z) a la altura `y`: el piso de adentro o la losa, o NaN si manda el terreno. */
  standAt(x: number, z: number, y: number): number {
    const floor = this.floorAt(x, z, y);
    if (!Number.isNaN(floor) || !this.near(x, z)) return floor;
    const { s, side } = this.line.at;
    return this.tube(s) && this.open(s) && y >= this.roof(s) - 0.2 ? this.deck(s, side) : NaN;
  }

  curbAt(x: number, z: number, y: number): number | null {
    if (!this.near(x, z)) return null;
    const { s, side } = this.line.at;
    const { half, sidewalk, curb } = this.cfg.section;
    if (this.tube(s) && y >= this.roof(s) - 0.2) return this.open(s) ? 0 : null;
    if (Math.abs(side) > this.wide + this.flare(s)) return null;
    return Math.abs(side) > half - sidewalk ? curb * this.own(s) : 0;
  }

  under(x: number, z: number): number {
    return this.near(x, z) && this.tube(this.line.at.s) ? this.floor(this.line.at.s, this.line.at.side) : NaN;
  }

  /**
   * La cámara `at` de quien va adentro no pasa las paredes: se queda en la que cruza su brazo desde `target` y a
   * `camera.room` de ella (junto a la boca, de a poco). Si la pared la deja encima de quien sigue, se corre a lo
   * largo de la vereda hasta quedar a `camera.over`, hacia el lado al que ya iba.
   */
  keepClear(at: Place3, target: Place3): void {
    if (Number.isNaN(this.floorAt(target.x, target.z, target.y))) return;
    const { room, ease, over, near } = this.cfg.camera;
    const from = { ...this.line.at };
    const [dx, dy, dz] = [at.x - target.x, at.y - target.y, at.z - target.z];
    const axis = this.line.point(from.s, 0);
    const heads = dx * axis.tx + dz * axis.tz;
    if (Math.abs(heads) > near || !this.leans) this.leans = heads < 0 ? -1 : 1;
    const steps = Math.ceil(Math.hypot(dx, dz) / near);
    let k = 1;
    for (; k <= steps; k++) {
      const t = k / steps;
      if (!this.line.project(target.x + dx * t, target.z + dz * t)) break;
      const { s, side } = this.line.at;
      if (this.tube(s) && Math.abs(side) > this.wallAt(s, target.y + dy * t - this.middle(s)) + near) break;
    }
    const blocked = k <= steps;
    const t = blocked ? (k - 1) / steps : 1;
    at.x = target.x + dx * t;
    at.y = target.y + dy * t;
    at.z = target.z + dz * t;
    if (!this.line.project(at.x, at.z)) return;
    let { s, side } = this.line.at;
    const into = smooth((Math.min(s, this.length - s) + ease) / ease);
    const past = Math.abs(side) - (this.wallAt(s, at.y - this.middle(s)) - room);
    if (past > 0) side -= Math.sign(side) * past * into;
    const along = Math.sqrt(Math.max(0, over * over - (side - from.side) ** 2));
    if (blocked && Math.abs(s - from.s) < along) s = from.s + this.leans * along;
    else if (past <= 0) return;
    const p = this.line.point(s, side);
    at.x = p.x;
    at.z = p.z;
  }

  /** Techo sobre quien va adentro (Infinity afuera). */
  ceilingAt(x: number, z: number, y: number): number {
    return Number.isNaN(this.floorAt(x, z, y)) ? Infinity : this.middle(this.line.at.s) + this.clear(this.line.at.s, this.line.at.side);
  }

  /** La losa del falso túnel, por la que se camina. */
  deckAt(x: number, z: number, maxY: number): number {
    if (!this.near(x, z)) return -Infinity;
    const { s, side } = this.line.at;
    if (!this.tube(s) || !this.open(s)) return -Infinity;
    const top = this.deck(s, side);
    return top <= maxY ? top : -Infinity;
  }

  /** Muros del túnel, de la rampa y antepechos de la losa. Lo que está dentro del techo también cuenta. */
  wallTop(x: number, z: number, y: number): number {
    if (!this.near(x, z)) return -Infinity;
    const { s, side } = this.line.at;
    const { half } = this.cfg.section;
    const off = Math.abs(side);
    if (!this.tube(s)) {
      if (off < half) return -Infinity;
      // La ladera se camina, salvo contra la cara de la boca.
      if (off > this.wide && off < this.wide + this.bank(s, side)) return Math.min(Math.abs(s), Math.abs(s - this.length)) < EDGE * 2 ? this.roof(s < 0 ? 0 : this.length) + UNDER : -Infinity;
      if (off < half + this.flare(s)) return s > -0.5 ? this.roof(0) : this.floor(s, side);
      const top = this.side(s, Math.sign(side) * half);
      return top - this.floor(s, side) > this.cfg.parapet.from ? top : -Infinity;
    }
    const top = this.roof(s);
    if (y < top - 0.2) return off > half || y > this.middle(s) + this.clear(s, side) ? top : -Infinity;
    if (!this.open(s)) return -Infinity;
    const deck = this.deck(s, side);
    if (off > this.wide - EDGE) {
      // Donde el cerro queda más alto que la losa, su corte es un muro: no se sube de un paso.
      const p = this.line.point(s, Math.sign(side) * (this.wide + 0.05));
      const hill = this.heightmap.relief(p.x, p.z);
      if (hill > deck + this.cfg.parapet.from) return hill;
    }
    const edge = off > this.wide - EDGE ? this.side(s, side) - this.cfg.parapet.ramp < deck - this.cfg.parapet.from : s < EDGE || s > this.length - EDGE;
    return edge ? deck + this.cfg.parapet.height : -Infinity;
  }

  /** Lo que reemplaza al relieve: la rampa y el piso del falso túnel. */
  levels(): GroundLevel[] {
    const { half, sidewalk } = this.cfg.section;
    const cuts = [-this.wide, -(half - sidewalk), half - sidewalk, this.wide];
    const levels: GroundLevel[] = [];
    const rows = this.line.rows;
    for (let k = 0; k + 1 < rows.length; k++) {
      const [a, b] = [rows[k].s, rows[k + 1].s];
      if (a >= this.from - 0.01 && b <= this.to + 0.01) continue;
      if (this.flare(a) + this.flare(b) > 0) {
        levels.push(...this.flared(a, b, k));
        continue;
      }
      for (const d of [-1, 1]) {
        const [wa, wb] = [this.bank(a + 0.001, d), this.bank(b - 0.001, d)];
        if (wa + wb < 0.02) continue;
        for (const [t, u] of [[0, 0.5], [0.5, 1]]) {
          const corner = (s: number, w: number): Point => {
            const p = this.line.point(s, d * (this.wide + w));
            return [p.x, p.z];
          };
          levels.push({
            id: `${this.info.id}-${k}-b${d}-${t}`,
            kind: 'road',
            surface: 'concrete',
            polygon: [corner(a, wa * t), corner(a, wa * u), corner(b, wb * u), corner(b, wb * t)],
            height: [[this.bankTop(a + 0.001, d, wa * t), this.bankTop(a + 0.001, d, wa * u), this.bankTop(b - 0.001, d, wb * u), this.bankTop(b - 0.001, d, wb * t)]],
          });
        }
      }
      for (let c = 0; c < 3; c++) {
        const inner = c === 1 ? 0 : 0.001;
        const corner = (s: number, side: number): Point => {
          const p = this.line.point(s, side);
          return [p.x, p.z];
        };
        const [l, r] = [cuts[c], cuts[c + 1]];
        const [fl, fr] = c === 0 ? [l, r - inner] : c === 2 ? [l + inner, r] : [l, r];
        levels.push({
          id: `${this.info.id}-${k}-${c}`,
          kind: 'road',
          surface: 'concrete',
          polygon: [corner(a, l), corner(a, r), corner(b, r), corner(b, l)],
          height: [[this.floor(a, fl), this.floor(a, fr), this.floor(b, fr), this.floor(b, fl)]],
        });
      }
    }
    return levels;
  }

  /** El piso de la rampa donde se abre: calzada, veredas y jardineras. */
  private flared(a: number, b: number, k: number): GroundLevel[] {
    const { half, sidewalk } = this.cfg.section;
    const edges = (s: number): number[] => {
      const out = this.wide + this.flare(s);
      return [-out, -half, -(half - sidewalk), half - sidewalk, half, out];
    };
    const [ea, eb] = [edges(a), edges(b)];
    return [0, 1, 2, 3, 4].map((c) => {
      const corner = (s: number, side: number): Point => {
        const p = this.line.point(s, side);
        return [p.x, p.z];
      };
      // La altura sale de adentro de cada franja, no de su borde.
      const middle = (e: number[]): number => (c === 0 || c === 4 ? Math.sign(e[c]) * (half + 0.02) : (e[c] + e[c + 1]) / 2);
      const [ya, yb] = [this.floor(a, middle(ea)), this.floor(b, middle(eb))];
      return {
        id: `${this.info.id}-${k}-f${c}`,
        kind: 'road',
        surface: 'concrete',
        polygon: [corner(a, ea[c]), corner(a, ea[c + 1]), corner(b, eb[c + 1]), corner(b, eb[c])],
        height: [[ya, ya, yb, yb]],
      };
    });
  }

  zone(): GroundZoneFile {
    const { tx, tz } = this.line.rows[0];
    return { heading: Math.atan2(tz, tx), levels: this.levels(), bridges: [], rails: [] };
  }
}
