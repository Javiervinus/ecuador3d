import type { BuildingIndex } from './buildings';
import type { Roads } from './roads';

/** Hasta dónde cuenta lo que hay detrás como «delante de una columna» (m). */
const FRONT = 3;

/** Un sitio junto al bordillo y hacia dónde queda la calzada (rad, desde +x hacia +z). */
export interface CurbSpot {
  x: number;
  z: number;
  arm: number;
}

export interface CurbNeeds {
  /** Del borde de la calzada a su centro (m). */
  inset: number;
  /** Lo que ocupa a su alrededor (m). */
  radius: number;
  /** Paso libre que debe quedar entre lo que ocupa y la pared (m). */
  free: number;
  /** Cuánto se puede correr del punto pedido (m). */
  slack: number;
}

/** La regla común de las veredas (`StreetFit.spot`, world/streets/fit.ts). */
export interface SidewalkRule {
  spot(x: number, z: number, rules?: { inset?: number; body?: number; slide?: number; reach?: number; strip?: number }): { x: number; z: number; toStreet: number } | null;
}

/**
 * Dónde se puede parar algo en una vereda: dentro de ella, a una distancia fija del bordillo, lejos de los
 * pasos cebra y las esquinas, y sin tapar el paso. Todo sale del borde de la calzada que se dibuja; si no
 * cabe, no se pone.
 */
export class CurbSide {
  constructor(
    private readonly roads: Roads,
    private readonly buildings: BuildingIndex,
    private readonly taken: (x: number, z: number) => boolean,
    /** Medio ancho del paso cebra más su margen (m). */
    private readonly zebra: number,
    /** Si está, el lugar lo da ella; si no, sale de las calles dibujadas. */
    private readonly rule: SidewalkRule | null = null,
  ) {}

  /** ¿Es calzada? */
  road(x: number, z: number): boolean {
    return (this.roads.edgeAt(x, z)?.edge ?? 1) < 0;
  }

  /** Lleva (x, z) a `inset` m del bordillo más cercano, o null si ahí no cabe. */
  stand(x: number, z: number, need: CurbNeeds): CurbSpot | null {
    const spot = this.rule ? this.ruled(this.rule, x, z, need) : this.drawn(x, z, need);
    if (!spot || this.taken(spot.x, spot.z)) return null;
    const { x: px, z: pz, arm } = spot;
    const [nx, nz] = [-Math.cos(arm), -Math.sin(arm)];
    // Libre a su alrededor, y hacia la pared el paso de la gente.
    for (let k = 0; k < 8; k++) if (this.buildings.at(px + Math.cos((k * Math.PI) / 4) * need.radius, pz + Math.sin((k * Math.PI) / 4) * need.radius)) return null;
    for (let d = 0; d <= need.radius + need.free; d += 0.2) if (this.buildings.at(px + nx * d, pz + nz * d)) return null;
    return this.columns(px, pz, nx, nz, need.radius) ? null : spot;
  }

  private ruled(rule: SidewalkRule, x: number, z: number, need: CurbNeeds): CurbSpot | null {
    const spot = rule.spot(x, z, { inset: need.inset, body: need.radius, slide: need.slack / 2, reach: need.slack, strip: need.radius + need.free });
    if (!spot) return null;
    // En curvas y esquinas la calzada dibujada puede comerse parte de la vereda.
    const drawn = this.roads.edgeAt(spot.x, spot.z);
    return drawn && drawn.edge < need.inset - 0.25 ? null : { x: spot.x, z: spot.z, arm: spot.toStreet };
  }

  private drawn(x: number, z: number, need: CurbNeeds): CurbSpot | null {
    let [px, pz] = [x, z];
    let [nx, nz] = [0, 0];
    for (let k = 0; k < 4; k++) {
      const here = this.roads.edgeAt(px, pz);
      if (!here) return null;
      const e = 0.4;
      const [xa, xb, za, zb] = [this.roads.edgeAt(px + e, pz), this.roads.edgeAt(px - e, pz), this.roads.edgeAt(px, pz + e), this.roads.edgeAt(px, pz - e)];
      if (!xa || !xb || !za || !zb) return null;
      [nx, nz] = [xa.edge - xb.edge, za.edge - zb.edge];
      const size = Math.hypot(nx, nz);
      if (size < 0.2) return null;
      [nx, nz] = [nx / size, nz / size];
      const move = need.inset - here.edge;
      px += nx * move;
      pz += nz * move;
      if (Math.hypot(px - x, pz - z) > need.slack) return null;
      if (Math.abs(move) < 0.05) break;
    }
    const at = this.roads.edgeAt(px, pz);
    if (!at || Math.abs(at.edge - need.inset) > 0.15 || at.walk < need.inset + need.radius) return null;
    if (at.crossing < this.zebra + need.radius || at.junction < need.radius) return null;
    // Que del otro lado no haya otra calzada: sería un parterre.
    const behind = this.roads.edgeAt(px + nx * (need.radius + need.free), pz + nz * (need.radius + need.free));
    return behind && behind.edge > need.radius ? { x: px, z: pz, arm: Math.atan2(-nz, -nx) } : null;
  }

  /** ¿Queda delante de la columna de un portal? */
  private columns(x: number, z: number, nx: number, nz: number, radius: number): boolean {
    for (let d = 0; d <= FRONT; d += 0.5) {
      const columns = this.buildings.at(x + nx * d, z + nz * d)?.arcade?.columns;
      if (!columns) continue;
      for (let k = 0; k < columns.length; k += 3) {
        const [dx, dz] = [columns[k] - x, columns[k + 1] - z];
        const out = dx * nx + dz * nz;
        if (out > 0 && out < FRONT + 1 && Math.abs(dx * nz - dz * nx) < radius + columns[k + 2]) return true;
      }
      return false;
    }
    return false;
  }
}
