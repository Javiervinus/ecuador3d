import type { WorldQuery } from '../../player/controller';
import type { Bridges } from '../../world/bridges';
import type { Buildings } from '../../world/buildings';
import type { Crossing } from '../../world/footbridge';
import type { Heightmap } from '../../world/heightmap';
import type { Monuments } from '../../world/monuments';
import type { PedestrianGround, StandingPlace } from '../../world/pedestrians';
import type { StreetCharacter } from '../../world/streetCharacter';
import type { StreetClutter } from '../../world/streetClutter';
import type { TrafficGround } from '../../world/traffic';
import type { Tunnels } from '../../world/tunnels/tunnels';
import type { Late } from '../play/late';

interface CarParts {
  heightmap: Heightmap;
  bridges: Bridges | null;
  tunnels: Tunnels;
  city: Pick<WorldQuery, 'buildingAt' | 'wallTop'>;
}

/** Por dónde andan los carros. */
export const carGround = ({ heightmap, bridges, tunnels, city }: CarParts): TrafficGround => ({
  heightmap,
  deckAt: (x, z, maxY) => (bridges ? bridges.deckAt(x, z, maxY) : -Infinity),
  walled: (x, z, y) => !!city.buildingAt(x, z, y) || city.wallTop(x, z, y) > y,
  tunnels,
});

interface WalkParts {
  cars: TrafficGround;
  monuments: Monuments;
  buildings: Buildings;
  clutter: StreetClutter;
  character: StreetCharacter | null;
  /** Los autos estacionados llegan después. */
  late: Pick<Late, 'parkedCars'>;
  roadway(x: number, z: number): boolean;
  footbridges: readonly Crossing[];
  /** Las bancas de los lugares. */
  seats: readonly StandingPlace[];
}

/** Por dónde anda la gente. `portal`: el piso de los portales sobre la base de su casa (m). */
export const walkGround = ({ cars, monuments, buildings, clutter, character, late, roadway, footbridges, seats }: WalkParts, portal: number): PedestrianGround => ({
  ...cars,
  // El de los portales y el de las veredas y plazas de los lugares modelados.
  floorAt: (x, z, y) => monuments.deckAt(x, z, y, buildings.index.arcadeBase(x, z, y) + portal),
  solid: (x, z, y) =>
    !!buildings.index.at(x, z, y) || (late.parkedCars?.topAt(x, z) ?? -Infinity) > y || monuments.wallTop(x, z, y) > y || clutter.blocks(x, z) || (character?.blocks(x, z) ?? false),
  roadway,
  footbridges,
  settled: (x, z) => monuments.settled(x, z, 0),
  *places() {
    if (character) yield* character.places();
    yield* seats;
  },
});
