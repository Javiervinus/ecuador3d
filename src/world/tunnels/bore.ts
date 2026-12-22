import type config from '../../../config/tunnels.json';
import type { GroundLevel, GroundZoneFile, Point } from '../grounds/format';
import type { Heightmap } from '../heightmap';
import { Line } from './line';

export type TunnelConfig = typeof config;
export type TunnelInfo = TunnelConfig['list'][number];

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
  /** Metros en que empieza y termina lo que va bajo el cerro. */
  readonly from: number;
  readonly to: number;
  readonly length: number;
  private readonly mid: Float32Array;
  private readonly shapes: { s: number; vault: number }[];
  private readonly box: [number, number, number, number];

  constructor(
    readonly info: TunnelInfo,
    readonly cfg: TunnelConfig,
    readonly heightmap: Heightmap,
  ) {
    const { section, line } = cfg;
    this.wide = section.half + section.wall;
    this.line = new Line(info.before, info.axis, info.after, line.round, line.step, this.wide + 1);
    this.length = this.line.length;
    this.shapes = info.profile.map(([s, name]) => ({ s: s as number, vault: name === 'vault' ? 1 : 0 }));
    const rows = this.line.rows;
    const [xs, zs] = [rows.map((r) => r.x), rows.map((r) => r.z)];
    const pad = this.wide + 1;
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
    return x > b[0] && x < b[1] && z > b[2] && z < b[3] && this.line.project(x, z) && Math.abs(this.line.at.side) <= this.wide;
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
    const y = this.middle(s) + (Math.abs(side) > half - sidewalk ? curb : 0);
    if (own >= 1) return y;
    const p = this.line.point(s, side);
    return y * own + this.heightmap.relief(p.x, p.z) * (1 - own);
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

  /** Altura de encima del túnel: la losa del falso túnel. */
  roof(s: number): number {
    return this.middle(s) + this.clear(s, 0) + this.cfg.section.roof;
  }

  /** ¿Va techado ahí? */
  private tube(s: number): boolean {
    return s >= 0 && s <= this.length;
  }

  /** ¿Es de los tramos que quitan el relieve? */
  private open(s: number): boolean {
    return s < this.from || s > this.to;
  }

  /** Alto del muro de la rampa a un lado: el del terreno, con su antepecho donde ya hay caída. */
  side(s: number, side: number): number {
    const p = this.line.point(s, side < 0 ? -this.wide - 0.05 : this.wide + 0.05);
    const ground = this.heightmap.relief(p.x, p.z);
    const { height, from } = this.cfg.parapet;
    const drop = ground - this.floor(s, side);
    return ground + height * smooth((drop - from) / 0.3);
  }

  /** Piso del túnel para quien está en (x, z) a la altura `y`, o NaN si va por fuera o por encima. */
  floorAt(x: number, z: number, y: number): number {
    if (!this.near(x, z)) return NaN;
    const { s, side } = this.line.at;
    if (!this.tube(s) || y >= this.roof(s) - 0.2) return NaN;
    const floor = this.floor(s, side);
    return y > floor - UNDER ? floor : NaN;
  }

  curbAt(x: number, z: number, y: number): number | null {
    if (!this.near(x, z)) return null;
    const { s, side } = this.line.at;
    const { half, sidewalk, curb } = this.cfg.section;
    if (this.tube(s) && y >= this.roof(s) - 0.2) return this.open(s) ? 0 : null;
    return Math.abs(side) > half - sidewalk ? curb * this.own(s) : 0;
  }

  under(x: number, z: number): number {
    return this.near(x, z) && this.tube(this.line.at.s) ? this.floor(this.line.at.s, this.line.at.side) : NaN;
  }

  /** Techo sobre quien va adentro (Infinity afuera). */
  ceilingAt(x: number, z: number, y: number): number {
    return Number.isNaN(this.floorAt(x, z, y)) ? Infinity : this.middle(this.line.at.s) + this.clear(this.line.at.s, this.line.at.side);
  }

  /** La losa del falso túnel, por la que se camina. */
  deckAt(x: number, z: number, maxY: number): number {
    if (!this.near(x, z)) return -Infinity;
    const { s } = this.line.at;
    if (!this.tube(s) || !this.open(s)) return -Infinity;
    const top = this.roof(s);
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
      const top = this.side(s, side);
      return top - this.floor(s, side) > this.cfg.parapet.from ? top : -Infinity;
    }
    const top = this.roof(s);
    if (y < top - 0.2) return off > half || y > this.middle(s) + this.clear(s, side) ? top : -Infinity;
    if (!this.open(s)) return -Infinity;
    const edge = off > this.wide - EDGE ? this.side(s, side) - this.cfg.parapet.height < top - this.cfg.parapet.from : s < EDGE || s > this.length - EDGE;
    return edge ? top + this.cfg.parapet.height : -Infinity;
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

  zone(): GroundZoneFile {
    const { tx, tz } = this.line.rows[0];
    return { heading: Math.atan2(tz, tx), levels: this.levels(), bridges: [], rails: [] };
  }
}
