import blocks from '../../../config/blocks.json';
import buildingsConfig from '../../../config/buildings.json';
import game from '../../../config/game.json';
import monumentsConfig from '../../../config/monuments.json';
import type { GeoFrame } from '../../core/geo';
import type { WorldManifest } from '../../core/types';
import type { Bridges } from '../../world/bridges';
import type { Placement } from '../../world/buildings';
import { cityBlocks } from '../../world/cityBlocks';
import type { Grounds } from '../../world/grounds/grounds';
import { PhotoFacades } from '../../world/photoFacades';
import { clearings, exclusions } from '../../world/places/city';
import type { Roads } from '../../world/roads';

/*
 * Lo que no está en los datos de la ciudad: dónde manda un lugar modelado o un suelo propio, y cómo es cada barrio.
 */

/** Dónde y cómo van las casas. */
export function housePlan(geo: GeoFrame, grounds: Grounds, districts: Placement['districts']): Placement {
  const { zones, facade, relief, waterTanks } = buildingsConfig;
  const { polygon, minHeight, minArea, probability } = facade.portales;
  return {
    zones: zones.map((z) => ({ ...geo.toLocal(z.lat, z.lon), radius: z.radius, palette: z.palette })),
    exclude: exclusions(monumentsConfig, geo),
    excludeAreas: [...clearings(monumentsConfig, geo), ...grounds.emptied],
    seats: grounds.seats,
    quiet: grounds.quiet,
    blocks: cityBlocks(blocks, geo),
    portales: { polygon: polygon.map(([lat, lon]) => geo.toLocal(lat, lon)), minHeight, minArea, probability },
    measured: PhotoFacades.measured(game.facades, geo),
    relief: relief.enabled ? { cfg: relief, tanks: waterTanks, photos: PhotoFacades.walls(game.facades, geo) } : null,
    districts,
  };
}

/** Dónde las calles de los datos van planas o no van. */
export function roadPlan(geo: GeoFrame, grounds: Grounds, bridges: Bridges | null): Parameters<Roads['setDistricts']>[1] {
  const flat = (ring: { x: number; z: number }[]): number[] => ring.flatMap((p) => [p.x, p.z]);
  return {
    circles: exclusions(monumentsConfig, geo),
    polygons: [...clearings(monumentsConfig, geo), ...grounds.outlines(false)].map(flat),
    flush: grounds.outlines(true).map(flat),
    spans: bridges?.footings(2) ?? [],
  };
}

/** Dónde va la vista general: la ciudad entera. */
export const wholeMap = ({ chunks: { size, nx, nz, xmin, zmin } }: WorldManifest): { x0: number; z0: number; width: number; depth: number } => ({
  x0: xmin,
  z0: zmin,
  width: nx * size,
  depth: nz * size,
});
