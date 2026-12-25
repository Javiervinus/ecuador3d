import blocks from '../../../config/blocks.json';
import game from '../../../config/game.json';
import type { GeoFrame } from '../../core/geo';
import type { Bridges } from '../../world/bridges';
import type { Placement } from '../../world/buildings';
import { cityBlocks } from '../../world/cityBlocks';
import type { Grounds } from '../../world/grounds/grounds';
import { Monuments } from '../../world/monuments';
import { PhotoFacades } from '../../world/photoFacades';
import type { Roads } from '../../world/roads';

/*
 * Lo que no está en los datos de la ciudad: dónde manda un lugar modelado o un suelo propio, y cómo es cada barrio.
 */

/** Dónde y cómo van las casas. */
export function housePlan(geo: GeoFrame, grounds: Grounds, districts: Placement['districts']): Placement {
  const { zones, facade, relief, waterTanks } = game.buildings;
  const { polygon, minHeight, minArea, probability } = facade.portales;
  return {
    zones: zones.map((z) => ({ ...geo.toLocal(z.lat, z.lon), radius: z.radius, palette: z.palette })),
    exclude: Monuments.exclusions(game.monuments, geo),
    excludeAreas: [...Monuments.clearings(game.monuments, geo), ...grounds.emptied],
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
    circles: Monuments.exclusions(game.monuments, geo),
    polygons: [...Monuments.clearings(game.monuments, geo), ...grounds.outlines(false)].map(flat),
    flush: grounds.outlines(true).map(flat),
    spans: bridges?.footings(2) ?? [],
  };
}
