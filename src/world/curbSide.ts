import type { BuildingIndex } from './buildings';
import type { Roads } from './roads';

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
  ) {}

  /** ¿Es calzada? */
  road(x: number, z: number): boolean {
    return (this.roads.edgeAt(x, z)?.edge ?? 1) < 0;
  }

  /** Lleva (x, z) a `inset` m del bordillo más cercano, o null si ahí no cabe. */
  stand(x: number, z: number, need: CurbNeeds): CurbSpot | null {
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
    if (at.crossing < this.zebra + need.radius || at.junction < need.radius || this.taken(px, pz)) return null;
    // Libre a su alrededor, y hacia la pared el paso de la gente.
    for (let k = 0; k < 8; k++) if (this.buildings.at(px + Math.cos((k * Math.PI) / 4) * need.radius, pz + Math.sin((k * Math.PI) / 4) * need.radius)) return null;
    for (let d = 0; d <= need.radius + need.free; d += 0.2) if (this.buildings.at(px + nx * d, pz + nz * d)) return null;
    return { x: px, z: pz, arm: Math.atan2(-nz, -nx) };
  }
}
