import type { Pass } from '../vehicles/passage';
import type { AvenueWalls } from '../world/avenueWalls';
import type { Bridges } from '../world/bridges';
import type { Plants } from '../world/grounds/plants/plants';
import type { Grounds } from '../world/grounds/grounds';
import type { Heightmap } from '../world/heightmap';
import type { Monuments } from '../world/monuments';
import type { ParkedCars } from '../world/parkedCars';
import type { Tunnels } from '../world/tunnels/tunnels';

type WallTop = (x: number, z: number, y: number, pass?: Pass | null) => number;

interface Walled {
  tunnels: Tunnels;
  bridges: Bridges | null;
  monuments: Monuments;
  plants: Plants;
  avenueWalls: AvenueWalls;
  grounds: Grounds;
  heightmap: Heightmap;
  /** Los autos estacionados llegan ya jugando. */
  parked: () => ParkedCars | null;
}

/** Tope de lo que corta el paso en (x, z) para alguien a la altura `y`; -Infinity si no hay nada. */
export interface Walls {
  /** Barandas, muros, monumentos y troncos de la ribera, menos lo que `pass` deja atravesar; adentro de un túnel, solo sus paredes. */
  built: WallTop;
  /** Lo mismo, con los autos estacionados. */
  all: WallTop;
}

export function cityWalls({ tunnels, bridges, monuments, plants, avenueWalls, grounds, heightmap, parked }: Walled): Walls {
  const built: WallTop = (x, z, y, pass = null) => {
    if (tunnels.inside(x, z, y)) return tunnels.wallTop(x, z, y);
    return Math.max(
      bridges ? bridges.wallTop(x, z, y, pass) : -Infinity,
      monuments.wallTop(x, z, y, pass),
      tunnels.wallTop(x, z, y),
      plants.wallTop(x, z, y, pass),
      avenueWalls.wallTop(x, z, y),
      // Los muros de las zonas con suelo propio: su piso de arriba no se alcanza de un paso. Las rampas de los túneles ponen los suyos.
      grounds.taken(x, z) && tunnels.curbAt(x, z, y) === null ? heightmap.ground(x, z) : -Infinity,
    );
  };
  return {
    built,
    all: (x, z, y, pass) => {
      const cars = parked();
      return Math.max(built(x, z, y, pass), cars && !tunnels.inside(x, z, y) ? cars.topAt(x, z, pass) : -Infinity);
    },
  };
}
