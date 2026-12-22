import type pavement from '../../config/pavement.json';
import type { DistrictSetup, FindDistrict } from './relief/districts';
import { lerp, rand } from './rings';

type Config = (typeof pavement)['streets'];
type Look = { wear: number; walkTiles: number; zebra: number; stone?: boolean; paved?: boolean };

/** Lo que recibe el worker de calles, una vez, para decidir el estado de cada calle. */
export interface WearSetup {
  config: Config;
  districts: DistrictSetup;
}

/** Hasta dónde se guarda la distancia al borde de un parche o de un cambio de acabado (m). */
export const WEAR_REACH = 3;
/**
 * Hasta dónde (m, a lo largo) se guarda el vector a una tapa, y el que va donde no hay ninguna: bien lejos a
 * lo ancho, para que al cambiar de una tapa a otra el filtrado no invente un cero en el medio.
 */
const COVER_REACH = 2.4;
export const NO_COVER = 64;
/** Valor de `patchAt` fuera de la calzada donde la vereda llega hasta las fachadas (el shader corta en WEAR_REACH + 1). */
const PAVED = WEAR_REACH + 2;

/** Un remiendo: centro y medio tamaño, a lo largo y a lo ancho de la calle. */
type Patch = [number, number, number, number];

/**
 * Estado de una calle, siempre el mismo para la misma calle: qué tan gastada está, sus remiendos,
 * las tapas y con qué se terminó la vereda frente a cada lote. Se arma con el barrio, la jerarquía
 * de la vía y un azar que sale de sus datos (no cambia entre tramos).
 */
export class StreetWear {
  readonly wear: number;
  readonly stone: boolean;
  readonly tone: number;
  readonly seed: number;
  private readonly tiles: number;
  private readonly oneway: boolean;
  private readonly paved: boolean;
  /** Parte de las esquinas con paso cebra en este barrio. */
  readonly zebra: number;
  private readonly patches: Patch[] = [];
  private readonly covers: [number, number][] = [];

  constructor(cfg: Config, find: FindDistrict, header: number[], half: number, x: number, z: number, from: number, to: number) {
    const [priority] = header;
    this.seed = Math.round(header.reduce((sum, v, k) => sum + v * (k * 7 + 3), 0) * 100) % 9973;
    const seed = this.seed;
    const look = (cfg.districts as Record<string, Look>)[find(x, z, seed).id] ?? { wear: 1, walkTiles: 0, zebra: 0 };
    const byClass = cfg.wearByPriority[Math.min(priority, cfg.wearByPriority.length - 1)];
    this.wear = Math.min(1, Math.max(0, byClass * look.wear + cfg.wearSpread * (rand(seed, 1) - 0.5)));
    this.stone = !!look.stone && priority <= cfg.stone.maxPriority;
    this.tone = this.stone ? cfg.stone.tone : 1;
    this.tiles = look.walkTiles;
    this.oneway = header[6] === 1;
    this.zebra = look.zebra;
    this.paved = !!look.paved;

    const p = cfg.patches;
    for (let c = Math.floor(from / p.every); c <= Math.floor(to / p.every); c++) {
      if (this.stone || rand(seed + c, 2) > p.share * this.wear * 1.4) continue;
      const hl = lerp(p.halfLength[0], p.halfLength[1], rand(seed + c, 3));
      const hw = Math.min(half, lerp(p.halfWidth[0], p.halfWidth[1], rand(seed + c, 4)));
      const at = (c + 0.5 + (rand(seed + c, 5) - 0.5) * 0.4) * p.every;
      this.patches.push([at, (half - hw) * (rand(seed + c, 6) * 2 - 1), hl, hw]);
    }
    const m = cfg.covers;
    if (half > 2) {
      for (let c = Math.floor(from / m.every); c <= Math.floor(to / m.every); c++) {
        if (rand(seed + c, 7) > m.share) continue;
        const side = rand(seed + c, 8) < 0.5 ? 0 : (rand(seed + c, 9) < 0.5 ? -1 : 1) * half * 0.5;
        this.covers.push([(c + 0.2 + 0.6 * rand(seed + c, 10)) * m.every, side]);
      }
    }
    this.lot = cfg.lot;
  }

  private readonly lot: number;

  /** A la izquierda de una vía de un solo sentido suele ir el parterre, salvo en el centro. */
  private median(side: number): boolean {
    return this.oneway && side < 0 && this.tiles < 0.5;
  }

  /** Lo que sigue a la vereda: PAVED si ahí también es vereda (barrios sin retiro ni jardín). */
  behind(side: number): number {
    return this.paved && !this.median(side) ? PAVED : WEAR_REACH;
  }

  private tiled(lot: number, side: number): boolean {
    if (this.median(side)) return false;
    return rand(this.seed + lot, side < 0 ? 11 : 12) < this.tiles;
  }

  /** Distancia con signo al borde del remiendo más cercano (negativa adentro). */
  patchAt(along: number, across: number): number {
    let d = WEAR_REACH;
    for (const [at, side, hl, hw] of this.patches) d = Math.min(d, Math.max(Math.abs(along - at) - hl, Math.abs(across - side) - hw));
    return d;
  }

  /**
   * Vector desde el centro de la tapa que toca, a lo largo y a lo ancho. Se elige solo por lo largo: los
   * sumideros van en la misma línea, contra los dos bordillos.
   */
  coverAt(along: number, across: number, out: Float32Array, o: number): void {
    let best = COVER_REACH;
    out[o] = NO_COVER;
    out[o + 1] = NO_COVER;
    for (const [at, side] of this.covers) {
      const u = along - at;
      if (Math.abs(u) >= best) continue;
      best = Math.abs(u);
      out[o] = u;
      out[o + 1] = across - side;
    }
  }

  /** Acabado de la vereda: positivo = baldosa, negativo = cemento; el valor es la distancia al cambio. */
  finishAt(along: number, side: number): number {
    const lot = Math.floor(along / this.lot);
    const tiled = this.tiled(lot, side);
    const at = along - lot * this.lot;
    let d = WEAR_REACH;
    if (this.tiled(lot - 1, side) !== tiled) d = Math.min(d, at);
    if (this.tiled(lot + 1, side) !== tiled) d = Math.min(d, this.lot - at);
    return tiled ? d : -d;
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
}

/**
 * Pasos cebra que los datos no traen: en las esquinas claras (dos calles de verdad que comparten un punto y
 * se cruzan casi en escuadra), uno por cada brazo. Una esquina los lleva todos o ninguno.
 */
export function paintCorners(roads: Arm[], cfg: Config['zebra'], length: number): void {
  const nodes = new Map<string, { road: Arm; s: number; dx: number; dz: number; arms: number }[]>();
  for (const road of roads) {
    if (road.priority < cfg.minPriority || road.priority > cfg.maxPriority || road.half < cfg.minHalf) continue;
    const { xz, s } = road;
    for (let k = 0; k < s.length; k++) {
      const [a, b] = [Math.max(0, k - 1), Math.min(s.length - 1, k + 1)];
      const [dx, dz] = [xz[b * 2] - xz[a * 2], xz[b * 2 + 1] - xz[a * 2 + 1]];
      const l = Math.hypot(dx, dz);
      if (l < 0.1) continue;
      const key = `${Math.round(xz[k * 2] * 4)},${Math.round(xz[k * 2 + 1] * 4)}`;
      const list = nodes.get(key) ?? nodes.set(key, []).get(key)!;
      list.push({ road, s: s[k], dx: dx / l, dz: dz / l, arms: a === k || b === k ? 1 : 2 });
    }
  }
  const added: [Arm, number, number][] = [];
  for (const [key, meets] of nodes) {
    if (meets.length < 2 || meets.reduce((sum, m) => sum + m.arms, 0) < 3) continue;
    const [i, j] = key.split(',').map(Number);
    const share = Math.min(...meets.map((m) => m.road.zebra));
    if (rand(i * 3 + j * 7, 13) > share) continue;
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
