import type { WorldQuery } from '../player/controller';
import { type Buildings, roofTop } from '../world/buildings';
import type { Bridges } from '../world/bridges';
import type { Heightmap } from '../world/heightmap';
import type { Monuments } from '../world/monuments';
import type { Roads } from '../world/roads';
import type { Tunnels } from '../world/tunnels/tunnels';
import type { Water } from '../world/water';

interface Floors {
  tunnels: Tunnels;
  heightmap: Heightmap;
  buildings: Buildings;
  roads: Roads;
  monuments: Monuments;
  bridges: Bridges | null;
  water: Water;
}

export interface Ground extends Omit<WorldQuery, 'wallTop' | 'waterLevel' | 'clampToWorld'> {
  /** Superficie visible en (x, z): techo, terreno o agua, lo que esté más alto. */
  topAt(x: number, z: number, y?: number): number;
  /** Tope de lo que taparía la cámara en (x, z) a la altura `y`: casas, monumentos y túneles. */
  screenAt(x: number, z: number, y: number): number;
}

/** Dónde se pisa en la ciudad y qué hay ahí. */
export function cityGround({ tunnels, heightmap, buildings, roads, monuments, bridges, water }: Floors): Ground {
  return {
    terrainAt: (x, z, y) => {
      // Donde hay un túnel hay dos suelos: el de adentro, para quien va a su altura, y el de arriba.
      const floor = y === undefined ? NaN : tunnels.standAt(x, z, y);
      return Number.isNaN(floor) ? heightmap.ground(x, z) : floor;
    },
    curbAt: (x, z, y) => tunnels.curbAt(x, z, y) ?? heightmap.rise(x, z),
    buildingAt: (x, z, y) => (y !== undefined && tunnels.inside(x, z, y) ? null : buildings.index.at(x, z, y)),
    ceilingAt: (x, z, y) => Math.min(tunnels.ceilingAt(x, z, y), buildings.index.ceilingAt(x, z, y)),
    surfaceAt: (x, z, y) => (y !== undefined && tunnels.inside(x, z, y) ? 'concrete' : roads.surfaceAt(x, z)),
    deckAt: (x, z, maxY, hit) => {
      const other = monuments.deckAt(x, z, maxY, bridges ? bridges.deckAt(x, z, maxY, hit) : -Infinity, hit);
      const slab = tunnels.deckAt(x, z, maxY);
      if (slab <= other) return other;
      if (hit) hit.surface = 'concrete';
      return slab;
    },
    waterAt: (x, z) => water.levelAt(x, z),
    topAt: (x, z, y = Infinity) => {
      const floor = tunnels.floorAt(x, z, y);
      if (!Number.isNaN(floor)) return floor;
      const b = buildings.index.at(x, z, y);
      return Math.max(heightmap.ground(x, z), tunnels.deckAt(x, z, y), water.levelAt(x, z), b ? roofTop(b, x, z) : -Infinity);
    },
    screenAt: (x, z, y) => {
      const b = tunnels.inside(x, z, y) ? null : buildings.index.at(x, z, y);
      return Math.max(b ? roofTop(b, x, z) : -Infinity, monuments.wallTop(x, z, y), tunnels.wallTop(x, z, y));
    },
  };
}
