import type pavement from '../../config/pavement.json';
import type { DistrictSetup, FindDistrict } from './relief/districts';
import { lerp, rand } from './rings';

type Config = (typeof pavement)['streets'];
type Look = { wear: number; walkTiles: number; stone?: boolean };

/** Lo que recibe el worker de calles, una vez, para decidir el estado de cada calle. */
export interface WearSetup {
  config: Config;
  districts: DistrictSetup;
}

/** Hasta dónde se guarda la distancia al borde de un parche o de un cambio de acabado (m). */
export const WEAR_REACH = 3;
/** Vector a la tapa más cercana donde no hay ninguna. */
const NO_COVER = 8;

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
  private readonly seed: number;
  private readonly tiles: number;
  private readonly patches: Patch[] = [];
  private readonly covers: [number, number][] = [];

  constructor(cfg: Config, find: FindDistrict, header: number[], half: number, x: number, z: number, from: number, to: number) {
    const [priority] = header;
    this.seed = Math.round(header.reduce((sum, v, k) => sum + v * (k * 7 + 3), 0) * 100) % 9973;
    const seed = this.seed;
    const look = (cfg.districts as Record<string, Look>)[find(x, z, seed).id] ?? { wear: 1, walkTiles: 0 };
    const byClass = cfg.wearByPriority[Math.min(priority, cfg.wearByPriority.length - 1)];
    this.wear = Math.min(1, Math.max(0, byClass * look.wear + cfg.wearSpread * (rand(seed, 1) - 0.5)));
    this.stone = !!look.stone && priority <= cfg.stone.maxPriority;
    this.tone = this.stone ? cfg.stone.tone : 1;
    this.tiles = look.walkTiles;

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

  private tiled(lot: number, side: number): boolean {
    return rand(this.seed + lot, side < 0 ? 11 : 12) < this.tiles;
  }

  /** Distancia con signo al borde del remiendo más cercano (negativa adentro). */
  patchAt(along: number, across: number): number {
    let d = WEAR_REACH;
    for (const [at, side, hl, hw] of this.patches) d = Math.min(d, Math.max(Math.abs(along - at) - hl, Math.abs(across - side) - hw));
    return d;
  }

  /** Vector desde el centro de la tapa más cercana, a lo largo y a lo ancho. */
  coverAt(along: number, across: number, out: Float32Array, o: number): void {
    let best = NO_COVER * NO_COVER;
    out[o] = NO_COVER;
    out[o + 1] = NO_COVER;
    for (const [at, side] of this.covers) {
      const u = along - at;
      const v = across - side;
      if (u * u + v * v >= best) continue;
      best = u * u + v * v;
      out[o] = u;
      out[o + 1] = v;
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
