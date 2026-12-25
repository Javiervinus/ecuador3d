import game from '../../../config/game.json';
import type { GeoFrame } from '../../core/geo';
import type { WorldManifest } from '../../core/types';
import type { WorldQuery } from '../../player/controller';
import { cityGround, type Ground } from '../ground';
import { cityWalls, type Walls } from '../walls';
import type { City } from './city';

/** Por dónde se puede andar en la ciudad. */
export interface Solid {
  ground: Ground;
  /** Los muros sin los autos estacionados. */
  built: Walls['built'];
  world: WorldQuery;
  /** ¿Es calzada? */
  roadway(x: number, z: number): boolean;
}

export function solidCity(city: City, { waterLevel }: WorldManifest, geo: GeoFrame): Solid {
  const ground = cityGround(city);
  const walls = cityWalls({ ...city, parked: () => city.late.parkedCars });
  const paved = new Set<string>(game.roads.drawOrder);
  return {
    ground,
    built: walls.built,
    world: { ...ground, wallTop: walls.all, waterLevel, clampToWorld: (x, z) => geo.clamp(x, z, game.player.worldMargin) },
    roadway: (x, z) => paved.has(city.roads.surfaceAt(x, z) ?? ''),
  };
}
