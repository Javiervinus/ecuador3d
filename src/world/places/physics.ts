import type { GameConfig } from '../../core/types';
import type { Pass } from '../../vehicles/passage';
import type { Solids } from '../../vehicles/solids';
import type { DeckHit } from '../bridges';
import type { BuildingRecord } from '../buildings';
import type { Heightmap } from '../heightmap';
import { type Shape, inside } from './shapes';

/** El tramo de los macizos de los monumentos en el índice de edificios: ninguno, que no se van (world/buildings.ts → BuildingIndex.keep). */
export const MONUMENT_CHUNK = -1;

/** Un monumento para la física: sus piezas y el círculo que las contiene (descarte rápido). */
export interface Site {
  x: number;
  z: number;
  r: number;
  shapes: Shape[];
  /** Las piezas que tocan cada cuadro de `CELL` m, y cuántas había al repartirlas. */
  cells?: Map<number, Shape[]>;
  shared?: number;
}

/** Lado de los cuadros en que se reparten las piezas de un monumento (m): en cada consulta se prueban unas pocas. */
const CELL = 12;
/** Y el de los cuadros en que se reparten los monumentos (m). */
const SITE_CELL = 100;
const NO_SHAPES: readonly Shape[] = [];
const cellKey = (i: number, j: number): number => (i + 32768) * 65536 + (j + 32768);

/** Dónde está el marco local de un lugar en el mundo, y cuánto gira (rad, alrededor de y). */
export interface Frame {
  x: number;
  z: number;
  turn: number;
}

/** Punto (lx, lz) del marco local en el mundo. */
export function toWorld(f: Frame, lx: number, lz: number): { x: number; z: number } {
  const c = Math.cos(f.turn);
  const s = Math.sin(f.turn);
  return { x: f.x + lx * c + lz * s, z: f.z - lx * s + lz * c };
}

/** ¿Cae (x, z) en el círculo de un pedazo, con un margen (m)? (sin raíz: se prueba en cada consulta por cada pedazo). */
function near(site: Site, x: number, z: number, margin: number): boolean {
  const dx = x - site.x;
  const dz = z - site.z;
  const r = site.r + margin;
  return dx * dx + dz * dz <= r * r;
}

/** ¿Llega el círculo de un pedazo al cuadro (i, j) del mapa? */
function reaches({ x, z, r }: Site, i: number, j: number): boolean {
  const [x0, z0] = [i * SITE_CELL, j * SITE_CELL];
  return Math.hypot(Math.max(x0 - x, 0, x - x0 - SITE_CELL), Math.max(z0 - z, 0, z - z0 - SITE_CELL)) <= r;
}

/** Las piezas del monumento que pueden contener (x, z). */
function around(site: Site, x: number, z: number): readonly Shape[] {
  if (site.shared !== site.shapes.length) {
    const cells = (site.cells = new Map<number, Shape[]>());
    site.shared = site.shapes.length;
    for (const s of site.shapes) {
      const box = s.kind === 'box';
      const u = box ? Math.abs(s.cos) * s.a + Math.abs(s.sin) * s.b : s.a;
      const v = box ? Math.abs(s.sin) * s.a + Math.abs(s.cos) * s.b : s.a;
      for (let i = Math.floor((s.x - u) / CELL); i <= Math.floor((s.x + u) / CELL); i++) {
        for (let j = Math.floor((s.z - v) / CELL); j <= Math.floor((s.z + v) / CELL); j++) {
          const list = cells.get(cellKey(i, j));
          if (list) list.push(s);
          else cells.set(cellKey(i, j), [s]);
        }
      }
    }
  }
  return site.cells!.get(cellKey(Math.floor(x / CELL), Math.floor(z / CELL))) ?? NO_SHAPES;
}

/** Lo sólido de un lugar (world/places/solids.ts). */
interface Solid {
  readonly sites: readonly Site[];
  readonly records: readonly BuildingRecord[];
}

/** La física de los lugares: qué se pisa, qué choca y qué está ocupado. */
export class PlacesPhysics {
  readonly sites: Site[] = [];
  /** Macizos de los lugares que entran como edificios (se trepan y se caminan encima). */
  readonly records: BuildingRecord[] = [];
  /** Los pedazos de cada cuadro del mapa, repartidos la primera vez que se pregunta por él; los que llegan después se suman. */
  private readonly siteCells = new Map<number, Site[]>();

  constructor(
    private readonly cfg: Pick<GameConfig['monuments'], 'surface' | 'clearance'>,
    private readonly heightmap: Heightmap,
  ) {}

  /** Suma lo sólido de un lugar, ya entero: también a los cuadros por los que ya se preguntó. */
  add({ sites, records }: Solid): void {
    this.sites.push(...sites);
    this.records.push(...records);
    for (const [key, list] of this.siteCells) list.push(...sites.filter((site) => reaches(site, Math.floor(key / 65536) - 32768, (key % 65536) - 32768)));
  }

  /** Los monumentos cuyo círculo puede contener (x, z): son cientos y esto se pregunta miles de veces por cuadro. */
  private sitesAt(x: number, z: number): readonly Site[] {
    const key = cellKey(Math.floor(x / SITE_CELL), Math.floor(z / SITE_CELL));
    let list = this.siteCells.get(key);
    if (!list) {
      list = this.sites.filter((site) => reaches(site, Math.floor(x / SITE_CELL), Math.floor(z / SITE_CELL)));
      this.siteCells.set(key, list);
    }
    return list;
  }

  /** Tope de una pieza en (x, z): el suyo, o sobre el terreno (las veredas). */
  private topOf(s: Shape, x: number, z: number): number {
    return s.kind === 'poly' ? this.heightmap.sample(x, z) + s.top : s.top;
  }

  /**
   * Piso de monumento más alto en (x, z) que no pase de `maxY` (la plataforma de La Perla, las
   * gradas de la Rotonda), o `best` si lo encontrado antes (un puente) está más alto. Si gana,
   * lo anota en `hit`.
   */
  deckAt(x: number, z: number, maxY: number, best = -Infinity, hit?: DeckHit): number {
    let y = -Infinity;
    for (const site of this.sitesAt(x, z)) {
      if (!near(site, x, z, 0)) continue;
      for (const s of around(site, x, z)) {
        // Un tope fijo que no cambia la respuesta se descarta antes de la prueba de adentro.
        if (!s.floor || (s.kind !== 'poly' && (s.top > maxY || s.top <= y)) || !inside(s, x, z, 0)) continue;
        const top = this.topOf(s, x, z);
        if (top <= maxY && top > y) y = top;
      }
    }
    if (y <= best) return best;
    if (hit) {
      hit.y = y;
      hit.surface = this.cfg.surface;
    }
    return y;
  }

  /**
   * Tope del monumento en (x, z) para alguien (o la cámara) a la altura y (-Infinity si no hay): lo
   * que queda más alto es muro, salvo lo que arranca por encima de su cabeza (aleros, bóvedas).
   */
  wallTop(x: number, z: number, y: number, pass: Pass | null = null): number {
    let top = -Infinity;
    for (const site of this.sitesAt(x, z)) {
      if (!near(site, x, z, 0)) continue;
      for (const s of around(site, x, z)) {
        // Un tope fijo que no cambia la respuesta se descarta antes de la prueba de adentro.
        if (y + this.cfg.clearance <= s.bottom || (s.kind !== 'poly' && (s.top <= y || s.top <= top)) || !inside(s, x, z, 0) || (pass && s.prop && pass.lets('props', s.x, s.z))) continue;
        const t = this.topOf(s, x, z);
        if (y < t && t > top) top = t;
      }
    }
    return top;
  }

  /** Los postes y troncos cercanos (ver vehicles/passage.ts). */
  solidsNear(x: number, z: number, reach: number, out: Solids): void {
    for (const site of this.sites) {
      if (!near(site, x, z, reach)) continue;
      for (const s of site.shapes) if (s.prop && Math.abs(s.x - x) < reach && Math.abs(s.z - z) < reach) out.round(s.x, s.z, s.a, s.bottom, s.top);
    }
  }

  /**
   * ¿Hay parte de un monumento en (x, z), con un margen (m)? (para no plantar árboles adentro). Los
   * pisos que siguen el terreno (veredas, plazas) no cuentan: un árbol crece en ellos.
   */
  occupied(x: number, z: number, margin = 0): boolean {
    for (const site of margin ? this.sites : this.sitesAt(x, z)) {
      if (!near(site, x, z, margin)) continue;
      for (const s of margin ? site.shapes : around(site, x, z)) if (s.kind !== 'poly' && inside(s, x, z, margin)) return true;
    }
    return false;
  }
}
