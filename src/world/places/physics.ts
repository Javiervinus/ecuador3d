import type { GameConfig } from '../../core/types';
import type { Pass } from '../../vehicles/passage';
import type { Solids } from '../../vehicles/solids';
import type { DeckHit } from '../bridges';
import type { BuildingRecord, RoofShape } from '../buildings';
import type { Heightmap } from '../heightmap';
import type { LocalRoof } from '../placeKit';
import { type Shape, inside } from './shapes';

/**
 * Clave de los macizos de los monumentos en el índice de edificios (world/buildings.ts →
 * BuildingIndex): los chunks de datos van de 0 en adelante, así nunca se descargan con ellos.
 */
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

/** Un punto en planta: de un contorno se usan solo x, z. */
type Corner = Readonly<{ x: number; z: number }>;

/** Qué alto ocupa una pieza (m del mundo). */
export interface Span {
  top: number;
  /** También es piso: se puede estar encima. */
  floor?: boolean;
  bottom?: number;
  /** Un poste o un tronco. */
  prop?: boolean;
}

/** ¿Cae (x, z) en el círculo de un pedazo, con un margen (m)? (sin raíz: se prueba en cada consulta por cada pedazo). */
function near(site: Site, x: number, z: number, margin: number): boolean {
  const dx = x - site.x;
  const dz = z - site.z;
  const r = site.r + margin;
  return dx * dx + dz * dz <= r * r;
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

/** Un techo inclinado del marco local de un monumento, en el mundo (world/buildings.ts → roofTop). */
function roofShape(f: Frame, r: LocalRoof): RoofShape {
  const c = toWorld(f, r.x, r.z);
  const cr = Math.cos(f.turn);
  const sr = Math.sin(f.turn);
  const ux = Math.cos(r.angle);
  const uz = Math.sin(r.angle);
  return { hip: r.hip, cx: c.x, cz: c.z, ax: ux * cr + uz * sr, az: -ux * sr + uz * cr, halfWidth: r.halfWidth, halfLength: r.halfLength, slope: r.slope, edge: r.edge };
}

/** La física de los lugares: qué se pisa, qué choca y qué está ocupado. */
export class PlacesPhysics {
  readonly sites: Site[] = [];
  /** Macizos de los lugares que entran como edificios (se trepan y se caminan encima). */
  readonly records: BuildingRecord[] = [];
  /**
   * Los pedazos de cada cuadro del mapa, repartidos la primera vez que se pregunta por él. No se vacía: vale mientras
   * todos los pedazos se agreguen antes de la primera consulta, como hace el constructor de `Monuments`.
   */
  private readonly siteCells = new Map<number, Site[]>();

  constructor(
    private readonly cfg: Pick<GameConfig['monuments'], 'surface' | 'clearance'>,
    private readonly heightmap: Heightmap,
  ) {}

  /** Un pedazo vacío con centro en el mundo. No cuenta hasta que se agrega. */
  site(x: number, z: number): Site {
    return { x, z, r: 0, shapes: [] };
  }

  /** Suma un pedazo, con un círculo que contiene las piezas que ya trae. */
  add(site: Site): void {
    for (const s of site.shapes) {
      const extent = s.kind === 'box' ? Math.hypot(s.a, s.b) : s.a;
      site.r = Math.max(site.r, Math.hypot(s.x - site.x, s.z - site.z) + extent);
    }
    this.sites.push(site);
  }

  /** Obstáculo o piso circular en (x, z) del marco local. */
  circle(site: Site, f: Frame, { x, z, r }: { x: number; z: number; r: number }, { top, floor = false, bottom = -Infinity, prop = false }: Span): void {
    const p = toWorld(f, x, z);
    site.shapes.push({ kind: 'circle', x: p.x, z: p.z, a: r, b: 0, angle: 0, cos: 1, sin: 0, halfArc: 0, top, bottom, floor, prop });
  }

  /**
   * Sector de anillo (ángulos en el marco local, atan2(z, x)), centrado en el lugar o en (x, z) del marco local:
   * hacia dónde mira y su medio arco.
   */
  ring(site: Site, f: Frame, { x = 0, z = 0, inner, outer, angle, halfArc }: { x?: number; z?: number; inner: number; outer: number; angle: number; halfArc: number }, { top, floor = false, bottom = -Infinity }: Span): void {
    const c = toWorld(f, x, z);
    const a = angle - f.turn;
    site.shapes.push({ kind: 'ring', x: c.x, z: c.z, a: outer, b: inner, angle: a, cos: Math.cos(a), sin: Math.sin(a), halfArc, top, bottom, floor, prop: false });
  }

  /**
   * Rectángulo de medio largo `halfU` y medio ancho `halfV`, centrado en (x, z), con el largo en
   * el ángulo `angle` del marco local (0 = eje x).
   */
  box(site: Site, f: Frame, { x, z, halfU, halfV, angle = 0 }: { x: number; z: number; halfU: number; halfV: number; angle?: number }, { top, floor = false, bottom = -Infinity }: Span): void {
    const p = toWorld(f, x, z);
    const a = angle - f.turn;
    site.shapes.push({ kind: 'box', x: p.x, z: p.z, a: halfU, b: halfV, angle: a, cos: Math.cos(a), sin: Math.sin(a), halfArc: 0, top, bottom, floor, prop: false });
  }

  /** Piso a `offset` sobre el terreno dentro de un polígono del marco local (una plaza, un paseo). */
  floorPoly(site: Site, f: Frame, outline: readonly Corner[], offset: number): void {
    const ring = new Float32Array(outline.length * 2);
    let cx = 0;
    let cz = 0;
    outline.forEach((q, k) => {
      const w = toWorld(f, q.x, q.z);
      ring[k * 2] = w.x;
      ring[k * 2 + 1] = w.z;
      cx += w.x / outline.length;
      cz += w.z / outline.length;
    });
    let r = 0;
    for (let k = 0; k < ring.length; k += 2) r = Math.max(r, Math.hypot(ring[k] - cx, ring[k + 1] - cz));
    site.shapes.push({ kind: 'poly', x: cx, z: cz, a: r, b: 0, angle: 0, cos: 1, sin: 0, halfArc: 0, top: offset, bottom: -Infinity, floor: true, prop: false, outline: ring });
  }

  /** Macizo de un monumento como edificio (planta local): se trepa y se camina encima (por sus aguas, si trae techo inclinado). */
  record(f: Frame, outline: readonly Corner[], y0: number, y1: number, roof?: LocalRoof, open?: number): void {
    const ring = new Float32Array(outline.length * 2);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    outline.forEach((q, k) => {
      const w = toWorld(f, q.x, q.z);
      ring[k * 2] = w.x;
      ring[k * 2 + 1] = w.z;
      minX = Math.min(minX, w.x);
      maxX = Math.max(maxX, w.x);
      minZ = Math.min(minZ, w.z);
      maxZ = Math.max(maxZ, w.z);
    });
    this.records.push({ y0, y1, rings: [ring], minX, maxX, minZ, maxZ, chunk: MONUMENT_CHUNK, roof: roof ? roofShape(f, roof) : null, open });
  }

  /** Los monumentos cuyo círculo puede contener (x, z): son cientos y esto se pregunta miles de veces por cuadro. */
  private sitesAt(x: number, z: number): readonly Site[] {
    const key = cellKey(Math.floor(x / SITE_CELL), Math.floor(z / SITE_CELL));
    let list = this.siteCells.get(key);
    if (!list) {
      const [x0, z0] = [Math.floor(x / SITE_CELL) * SITE_CELL, Math.floor(z / SITE_CELL) * SITE_CELL];
      list = this.sites.filter((s) => Math.hypot(Math.max(x0 - s.x, 0, s.x - x0 - SITE_CELL), Math.max(z0 - s.z, 0, s.z - z0 - SITE_CELL)) <= s.r);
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
