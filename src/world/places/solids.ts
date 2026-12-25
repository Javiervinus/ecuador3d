import type { BuildingRecord, RoofShape } from '../buildings';
import type { LocalRoof, PlaceSite } from '../placeKit';
import { type Frame, MONUMENT_CHUNK, type Site, toWorld } from './physics';
import type { Shape } from './shapes';

/** Lo que hace la física de un pedazo de lugar. */
export type SolidSite = Omit<PlaceSite, 'near' | 'far'>;

/** Una pieza sin lo que casi ninguna usa. */
type Piece = Pick<Shape, 'kind' | 'x' | 'z' | 'a' | 'top'> & Partial<Shape>;

/** Todas con lo mismo y en el mismo orden: se recorren por miles en cada cuadro, y así el motor las trata como una sola clase. */
const shapeOf = ({ kind, x, z, a, b = 0, angle = 0, cos = 1, sin = 0, halfArc = 0, top, bottom = -Infinity, floor = false, prop = false, outline }: Piece): Shape => {
  const shape: Shape = { kind, x, z, a, b, angle, cos, sin, halfArc, top, bottom, floor, prop };
  if (outline) shape.outline = outline;
  return shape;
};

type Corner = Readonly<{ x: number; z: number }>;

/** Un contorno del mundo como x, z intercalados. */
const flat = (corners: readonly Corner[]): Float32Array => Float32Array.from(corners.flatMap(({ x, z }) => [x, z]));

/** El contorno de un macizo y la caja que lo contiene. */
function boundsOf(corners: readonly Corner[]): Pick<BuildingRecord, 'rings' | 'minX' | 'maxX' | 'minZ' | 'maxZ'> {
  const [xs, zs] = [corners.map((q) => q.x), corners.map((q) => q.z)];
  return { rings: [flat(corners)], minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
}

/** El círculo que contiene un contorno, con centro en el medio de sus esquinas. */
function circleOf(corners: readonly Corner[]): Pick<Shape, 'x' | 'z' | 'a'> {
  let [x, z] = [0, 0];
  for (const q of corners) {
    x += q.x / corners.length;
    z += q.z / corners.length;
  }
  return { x, z, a: Math.max(0, ...corners.map((q) => Math.hypot(Math.fround(q.x) - x, Math.fround(q.z) - z))) };
}

/** Un techo inclinado del marco local de un lugar, en el mundo (world/buildings.ts → roofTop). */
function roofShape(f: Frame, r: LocalRoof): RoofShape {
  const c = toWorld(f, r.x, r.z);
  const cr = Math.cos(f.turn);
  const sr = Math.sin(f.turn);
  const ux = Math.cos(r.angle);
  const uz = Math.sin(r.angle);
  return { hip: r.hip, cx: c.x, cz: c.z, ax: ux * cr + uz * sr, az: -ux * sr + uz * cr, halfWidth: r.halfWidth, halfLength: r.halfLength, slope: r.slope, edge: r.edge };
}

/**
 * Lo sólido de un lugar, del marco local al mundo: con qué se choca, qué se pisa y qué se trepa. Cada pedazo lleva el
 * círculo que lo contiene, que crece con sus piezas.
 */
export class PlaceSolids {
  /** Los pedazos en que se partió, y al final el lugar entero. */
  readonly sites: Site[];
  /** Los macizos que entran como edificios (se trepan y se caminan encima). */
  readonly records: BuildingRecord[] = [];
  /** El lugar entero, con centro en su origen. */
  readonly whole: SolidSite;

  constructor(private readonly frame: Frame) {
    const site: Site = { x: frame.x, z: frame.z, r: 0, shapes: [] };
    this.sites = [site];
    this.whole = this.piecesOf(site);
  }

  /** Un pedazo nuevo con centro (lx, lz) del marco local. */
  part(lx: number, lz: number): SolidSite {
    const { x, z } = toWorld(this.frame, lx, lz);
    const site: Site = { x, z, r: 0, shapes: [] };
    this.sites.splice(-1, 0, site);
    return this.piecesOf(site);
  }

  private piecesOf(site: Site): SolidSite {
    const { frame } = this;
    const grow = (x: number, z: number, extent: number): void => {
      site.r = Math.max(site.r, Math.hypot(x - site.x, z - site.z) + extent);
    };
    const add = (piece: Piece, extent = piece.a): void => {
      site.shapes.push(shapeOf(piece));
      grow(piece.x, piece.z, extent);
    };
    const turned = (local: number): Pick<Shape, 'angle' | 'cos' | 'sin'> => {
      const angle = local - frame.turn;
      return { angle, cos: Math.cos(angle), sin: Math.sin(angle) };
    };
    return {
      block: (outline, y0, y1, roof, open) => {
        const corners = outline.map((q) => toWorld(frame, q.x, q.z));
        this.records.push({ y0, y1, ...boundsOf(corners), chunk: MONUMENT_CHUNK, roof: roof ? roofShape(frame, roof) : null, open });
        for (const { x, z } of corners) grow(x, z, 0);
      },
      box: (lx, lz, a, b, angle, top, floor, bottom) => add({ kind: 'box', ...toWorld(frame, lx, lz), a, b, ...turned(angle), top, bottom, floor }, Math.hypot(a, b)),
      circle: (lx, lz, a, top, floor, bottom) => add({ kind: 'circle', ...toWorld(frame, lx, lz), a, top, bottom, floor }),
      ring: (cx, cz, inner, outer, angle, halfArc, top, floor, bottom) =>
        add({ kind: 'ring', ...toWorld(frame, cx, cz), a: outer, b: inner, ...turned(angle), halfArc, top, bottom, floor }),
      post: (lx, lz, a, top) => add({ kind: 'circle', ...toWorld(frame, lx, lz), a, top, prop: true }),
      ground: (outline, offset) => {
        const corners = outline.map((q) => toWorld(frame, q.x, q.z));
        add({ kind: 'poly', ...circleOf(corners), top: offset, floor: true, outline: flat(corners) });
      },
    };
  }
}
