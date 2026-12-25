import type pavement from '../../config/pavement.json';
import type { DistrictSetup, FindDistrict } from './relief/districts';
import { lerp, rand } from './rings';
import { type Patch, packPatch, PATCH, snapPatch } from './streets/patches';

type Config = (typeof pavement)['streets'];
type Fresh = Config['fresh'][number];
/** Calles con sus carriles de estacionamiento en adoquín hexagonal: de qué clase a qué clase, si la calzada es de asfalto aunque el dato diga otra cosa y si va sin líneas de carril. */
type Pavers = { priority: number[]; asphalt?: boolean; plain?: boolean };
/** `earth`: parte de las calles de barrio con la vereda de tierra y hierba seca, sin cemento. */
type Look = { wear: number; walkTiles: number; zebra: number; grid: number; stone?: boolean; paved?: boolean; earth?: number; pavers?: Pavers };

/** Lo que recibe el worker de calles, una vez, para decidir el estado de cada calle. */
export interface WearSetup {
  config: Config;
  districts: DistrictSetup;
}

/** Valor de `patchAt` donde no hay remiendo. */
export const WEAR_REACH = 3;
/**
 * Hasta dónde (m, a lo largo) se guarda el vector a una tapa, y el que va donde no hay ninguna: bien lejos a
 * lo ancho, para que al cambiar de una tapa a otra el filtrado no invente un cero en el medio.
 */
const COVER_REACH = 2.4;
export const NO_COVER = 64;
/** Valor de `patchAt` fuera de la calzada donde la vereda llega hasta las fachadas (el shader corta en WEAR_REACH + 1). */
const PAVED = WEAR_REACH + 2;

/** Punto medio, por lo recorrido, de un pedazo de calle: `xz` son pares y `s` la distancia en cada uno. */
function middle(xz: number[], s: number[]): [number, number] {
  const half = (s[0] + s[s.length - 1]) / 2;
  let k = 0;
  while (k + 2 < s.length && s[k + 1] < half) k++;
  const t = (half - s[k]) / (s[k + 1] - s[k] || 1);
  return [lerp(xz[k * 2], xz[k * 2 + 2], t), lerp(xz[k * 2 + 1], xz[k * 2 + 3], t)];
}

/**
 * Estado de una calle, siempre el mismo para la misma calle: qué tan gastada está, sus remiendos,
 * y las tapas. Se arma con el barrio, la jerarquía
 * de la vía y un azar que sale de sus datos (no cambia entre tramos).
 */
export class StreetWear {
  readonly wear: number;
  readonly stone: boolean;
  /** La avenida recién hecha a la que pertenece, si es de una: su borde lleva bordillo, por angosta que sea la franja de al lado. */
  readonly fresh: Fresh | null;
  /** Paso de peatones que corta el parterre de una avenida así: va en adoquín, sin pintura. */
  readonly paved: boolean;
  /** Sus veredas son de tierra. */
  readonly earth: boolean;
  /** Su estacionamiento va en adoquín hexagonal, y la calzada en el medio. */
  readonly pavers: Pavers | null;
  readonly tone: number;
  readonly seed: number;
  /** Lo que sigue a la vereda: PAVED si ahí también es vereda (barrios sin retiro ni jardín). */
  readonly behind: number;
  /** Parte de las esquinas con paso cebra en este barrio. */
  readonly zebra: number;
  /** Parte de los cruces con semáforo que llevan rombos blancos en este barrio. */
  readonly grid: number;
  private patches: Patch[] = [];
  private readonly patchSizes: Config['patches'];
  private readonly covers: [number, number][] = [];
  /** Los que tocan el pedazo que se está mirando (ver `focus`), seguidos. */
  private patchesHere = new Float64Array(0);
  private coversHere = new Float64Array(0);

  constructor(cfg: Config, find: FindDistrict, header: number[], half: number, xz: number[], s: number[]) {
    const [priority] = header;
    const from = s[0];
    const to = s[s.length - 1];
    this.seed = Math.round(header.reduce((sum, v, k) => sum + v * (k * 7 + 3), 0) * 100) % 9973;
    const seed = this.seed;
    const look = (cfg.districts as Record<string, Look>)[find(xz[0], xz[1], seed).id] ?? { wear: 1, walkTiles: 0, zebra: 0, grid: 0 };
    const byClass = cfg.wearByPriority[Math.min(priority, cfg.wearByPriority.length - 1)];
    this.wear = Math.min(1, Math.max(0, byClass * look.wear + cfg.wearSpread * (rand(seed, 1) - 0.5)));
    this.stone = !!look.stone && priority <= cfg.stone.maxPriority;
    // Por su medio: con el primer punto, una rampa que apenas toca la zona entraba entera y la avenida que entra a ella no.
    const [x, z] = middle(xz, s);
    const zone = cfg.fresh.find(({ box }) => x > box[0] && z > box[1] && x < box[2] && z < box[3]);
    const fresh = zone && priority >= zone.minPriority ? zone : null;
    this.paved = !!zone && priority <= zone.pathPriority;
    this.fresh = fresh;
    const { pavers } = look;
    this.pavers = pavers && !fresh && !this.stone && priority >= pavers.priority[0] && priority <= pavers.priority[1] ? pavers : null;
    if (fresh) this.wear = fresh.wear;
    this.earth = !fresh && priority <= cfg.earth.maxPriority && rand(seed, 17) < (look.earth ?? 0);
    // El tono de la calle sale de la foto; uno recién asfaltado es parejo.
    this.tone = this.stone ? cfg.stone.tone : fresh ? fresh.tone / (header[7] || 1) : 1;
    this.zebra = look.zebra;
    this.grid = look.grid;
    this.behind = look.paved ? PAVED : WEAR_REACH;

    // Remiendos: solo donde pasan carros todo el día, no en senderos ni en vías de servicio.
    const p = cfg.patches;
    this.patchSizes = p;
    for (let c = Math.floor(from / p.every); c <= Math.floor(to / p.every); c++) {
      if (this.stone || priority < p.minPriority || rand(seed + c, 2) > p.share * this.wear * 1.4) continue;
      const hl = lerp(p.halfLength[0], p.halfLength[1], rand(seed + c, 3));
      const hw = Math.min(half, lerp(p.halfWidth[0], p.halfWidth[1], rand(seed + c, 4)));
      const at = (c + 0.5 + (rand(seed + c, 5) - 0.5) * 0.4) * p.every;
      const patch = snapPatch([at, (half - hw) * (rand(seed + c, 6) * 2 - 1), hl, hw], p);
      // Entero o nada: en la punta sigue otra calle, y ahí saldría cortado.
      if (patch[0] - patch[2] >= from && patch[0] + patch[2] <= to) this.patches.push(patch);
    }
    const m = cfg.covers;
    if (half > 2) {
      for (let c = Math.floor(from / m.every); c <= Math.floor(to / m.every); c++) {
        if (rand(seed + c, 7) > m.share) continue;
        const side = rand(seed + c, 8) < 0.5 ? 0 : (rand(seed + c, 9) < 0.5 ? -1 : 1) * half * 0.5;
        this.covers.push([(c + 0.2 + 0.6 * rand(seed + c, 10)) * m.every, side]);
      }
    }
  }

  /** Quita los remiendos que otra calle cortaría (`cuts`: centro y medio largo de cada cruce, ver `cutBy`). */
  clear(cuts: number[]): void {
    this.patches = this.patches.filter(([at, , hl]) => !cuts.some((mid, c) => c % 2 === 0 && Math.abs(at - mid) < cuts[c + 1] + hl));
  }

  /** Antes de preguntar por `patchAt` y `coverAt`: entre qué distancias a lo largo de la calle se va a preguntar. */
  focus(from: number, to: number): void {
    // Con un milímetro de sobra, por los redondeos.
    const touches = (at: number, reach: number): boolean => at + reach + 0.001 >= from && at - reach - 0.001 <= to;
    this.patchesHere = Float64Array.from(this.patches.filter(([at, , hl]) => touches(at, hl + PATCH.margin)).flat());
    this.coversHere = Float64Array.from(this.covers.filter(([at]) => touches(at, COVER_REACH)).flat());
  }

  /** Qué remiendo toca este punto, en un número (streets/patches.ts); WEAR_REACH si ninguno llega. */
  patchAt(along: number, across: number): number {
    let best: number = PATCH.margin;
    let code = WEAR_REACH;
    const { patchesHere: near } = this;
    for (let k = 0; k < near.length; k += 4) {
      const d = Math.max(Math.abs(along - near[k]) - near[k + 2], Math.abs(across - near[k + 1]) - near[k + 3]);
      if (d >= best) continue;
      best = d;
      code = packPatch(near[k], near[k + 1], near[k + 2], near[k + 3], this.patchSizes);
    }
    return code;
  }

  /**
   * Vector desde el centro de la tapa que toca, a lo largo y a lo ancho. Se elige solo por lo largo: los
   * sumideros van en la misma línea, contra los dos bordillos.
   */
  coverAt(along: number, across: number, out: Float32Array, o: number): void {
    let best = COVER_REACH;
    out[o] = NO_COVER;
    out[o + 1] = NO_COVER;
    const { coversHere: near } = this;
    for (let k = 0; k < near.length; k += 2) {
      const u = along - near[k];
      if (Math.abs(u) >= best) continue;
      best = Math.abs(u);
      out[o] = u;
      out[o + 1] = across - near[k + 1];
    }
  }
}

/** Una calle del tramo, como la necesita `paintCorners`. */
export interface Arm {
  priority: number;
  /** Medio ancho con el estacionamiento. */
  half: number;
  xz: number[];
  s: number[];
  /** Centro y medio largo de cada intersección a lo largo, y pasos cebra: se completan aquí. */
  boxes: number[];
  crossings: number[];
  /** Parte de las esquinas con cebra. */
  zebra: number;
  /** Parte de los cruces con semáforo que llevan rombos (streets/grids.ts). */
  grid: number;
  /** De una sola mano, en el sentido de sus puntos. */
  oneway: boolean;
}

/** El vértice de una calle como lo comparten las demás: las esquinas se juntan a 25 cm. */
export const corner = (x: number, z: number): string => `${Math.round(x * 4)},${Math.round(z * 4)}`;

/** Una calle en un punto que comparte con otras: por dónde va y si termina ahí (un brazo) o sigue de largo (dos). */
export interface Meeting {
  road: Arm;
  s: number;
  dx: number;
  dz: number;
  arms: number;
}

/** Las calles que pasan por cada punto de los datos. */
export function meetings(roads: Arm[]): Map<string, Meeting[]> {
  const nodes = new Map<string, Meeting[]>();
  for (const road of roads) {
    const { xz, s } = road;
    for (let k = 0; k < s.length; k++) {
      const [a, b] = [Math.max(0, k - 1), Math.min(s.length - 1, k + 1)];
      const [dx, dz] = [xz[b * 2] - xz[a * 2], xz[b * 2 + 1] - xz[a * 2 + 1]];
      const l = Math.hypot(dx, dz);
      if (l < 0.1) continue;
      const key = corner(xz[k * 2], xz[k * 2 + 1]);
      const list = nodes.get(key) ?? nodes.set(key, []).get(key)!;
      list.push({ road, s: s[k], dx: dx / l, dz: dz / l, arms: a === k || b === k ? 1 : 2 });
    }
  }
  return nodes;
}

/**
 * Dónde otra calle le corta el dibujo a cada una: en el cruce manda la de más jerarquía y, si son iguales, la que
 * tiene el eje más cerca. Centro y medio largo de cada corte, a lo largo de la calle cortada.
 */
export function cutBy(roads: Arm[]): number[][] {
  const cuts = new Map<Arm, number[]>(roads.map((road) => [road, []]));
  for (const meets of meetings(roads).values()) {
    for (const a of meets) {
      for (const b of meets) {
        const sin = Math.abs(a.dx * b.dz - a.dz * b.dx);
        // La que sigue derecho no corta: es la misma calle en otro pedazo.
        if (a.road === b.road || b.road.priority < a.road.priority || sin < 0.25) continue;
        cuts.get(a.road)?.push(a.s, (b.road.half + a.road.half * Math.abs(a.dx * b.dx + a.dz * b.dz)) / sin);
      }
    }
  }
  return roads.map((road) => cuts.get(road) ?? []);
}

/** ¿Se puede seguir derecho al llegar a cada punta de la calle? Al principio y al final. */
export function goesOn(roads: Arm[], minPriority: number): [boolean, boolean][] {
  const ends = new Map<Arm, [boolean, boolean]>(roads.map((road) => [road, [false, false]]));
  for (const meets of meetings(roads).values()) {
    for (const a of meets) {
      if (a.arms === 2) continue;
      const last = a.s > a.road.s[0];
      const way = last ? 1 : -1;
      ends.get(a.road)![last ? 1 : 0] = meets.some((b) => {
        if (b.road === a.road || b.road.priority < minPriority) return false;
        const same = way * (a.dx * b.dx + a.dz * b.dz);
        // De la otra se sale hacia adelante si no termina ahí, y hacia atrás si no empieza ahí y es de dos manos.
        const [ahead, back] = [b.arms === 2 || b.s === b.road.s[0], (b.arms === 2 || b.s > b.road.s[0]) && !b.road.oneway];
        return (ahead && same > 0.85) || (back && same < -0.85);
      });
    }
  }
  return roads.map((road) => ends.get(road)!);
}

/**
 * Pasos cebra que los datos no traen: en las esquinas claras (dos calles de verdad que comparten un punto y
 * se cruzan casi en escuadra), uno por cada brazo. Una esquina los lleva todos o ninguno: siempre si tiene semáforo
 * (`lit`: x, z), y las demás por sorteo, que sale de su posición; en una que se corrió a su sitio, de la que
 * tenía antes (`moved`: x, z, y dónde estaba). Los dos vienen con las calles del cuadro.
 */
export function paintCorners(roads: Arm[], cfg: Config['zebra'], length: number, lit: number[] = [], moved: number[] = []): void {
  const always = new Set<string>();
  for (let k = 0; k < lit.length; k += 2) always.add(corner(lit[k], lit[k + 1]));
  const first = new Map<string, string>();
  for (let k = 0; k < moved.length; k += 4) first.set(corner(moved[k], moved[k + 1]), corner(moved[k + 2], moved[k + 3]));
  const nodes = meetings(roads.filter((road) => road.priority >= cfg.minPriority && road.priority <= cfg.maxPriority && road.half >= cfg.minHalf));
  const added: [Arm, number, number][] = [];
  for (const [key, meets] of nodes) {
    if (meets.length < 2 || meets.reduce((sum, m) => sum + m.arms, 0) < 3) continue;
    const [i, j] = (first.get(key) ?? key).split(',').map(Number);
    if (!always.has(key) && !cfg.shown.some(([x, z]) => Math.hypot(i / 4 - x, j / 4 - z) < 20)) {
      const share = Math.min(...meets.map((m) => m.road.zebra));
      if (rand(i * 3 + j * 7, 13) > share) continue;
    }
    for (const { road, s, dx, dz } of meets) {
      let half = 0;
      for (const other of meets) {
        const sin = Math.abs(dx * other.dz - dz * other.dx);
        if (sin > cfg.square) half = Math.max(half, other.road.half / sin);
      }
      if (half > 0) added.push([road, s, half]);
    }
  }
  const mids = new Map<Arm, [number, number][]>();
  for (const [road, s, half] of added) {
    const list = mids.get(road) ?? mids.set(road, []).get(road)!;
    if (!list.some(([other]) => Math.abs(other - s) < 1)) list.push([s, half]);
  }
  for (const [road, list] of mids) {
    const { boxes, crossings } = road;
    const known = [...crossings];
    const near = (at: number, mid: number): boolean =>
      boxes.some((_, o) => o % 2 === 0 && Math.abs(boxes[o] - mid) > 2 && Math.abs(boxes[o] - at) < boxes[o + 1] + length / 2) ||
      list.some(([o, half]) => o !== mid && Math.abs(o - at) < half + length / 2);
    const fresh: number[] = [];
    for (const [mid, half] of list) {
      for (const way of [-1, 1]) {
        const at = mid + way * (half + cfg.gap + length / 2);
        if (!known.some((k) => Math.abs(k - at) < cfg.clear) && !near(at, mid)) fresh.push(at);
      }
    }
    crossings.push(...fresh);
    for (const [mid, half] of list) if (!boxes.some((_, o) => o % 2 === 0 && Math.abs(boxes[o] - mid) < boxes[o + 1])) boxes.push(mid, half);
  }
}
