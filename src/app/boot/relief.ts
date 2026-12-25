import type { Grounds } from '../../world/grounds/grounds';
import type { Heightmap } from '../../world/heightmap';
import { Tunnels } from '../../world/tunnels/tunnels';

/** El relieve ya con su forma, y los túneles que lo abren. */
export interface Land {
  heightmap: Heightmap;
  tunnels: Tunnels;
}

/** Le da al relieve de los datos la forma de lo que se hizo a mano: el fondo del río, los suelos propios y los túneles. */
export function carve(heightmap: Heightmap, grounds: Grounds): Land {
  heightmap.sink(grounds.river);
  for (const { file } of grounds.zones) for (const { ring, height, margin } of file.even ?? []) heightmap.even(ring, height, margin);
  // Los túneles quitan el relieve en sus rampas y bocas: sus zonas van antes de armar nada.
  const tunnels = new Tunnels(heightmap);
  grounds.add(tunnels.zones());
  heightmap.grounds = grounds;
  return { heightmap, tunnels };
}
