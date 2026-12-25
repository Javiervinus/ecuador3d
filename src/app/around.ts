import type { Course } from '../core/course';
import type { NearFirst } from '../core/nearFirst';
import type { GameConfig } from '../core/types';
import type { Buildings } from '../world/buildings';
import type { Imagery } from '../world/imagery';
import type { OverheadWires } from '../world/overheadWires';
import type { Roads } from '../world/roads';
import type { SkyOcclusion } from '../world/skyOcclusion';
import type { Terrain } from '../world/terrain';
import type { Trees } from '../world/trees';

interface Needed {
  roads: Roads;
  buildings: Buildings;
  terrain: Terrain;
  places: NearFirst;
  wires: OverheadWires | null;
}

interface Followed {
  terrain: Terrain;
  imagery: Imagery;
  trees: Trees;
  roads: Roads;
  sky: SkyOcclusion;
}

/** Todo lo que se pisa y se ve al llegar a un punto, en dos vueltas: los cables cuelgan de casas y calles que ya están. */
export function bringAround({ roads, buildings, terrain, places, wires }: Needed, { prepareRoads, prepareRadius }: Pick<GameConfig['streaming'], 'prepareRoads' | 'prepareRadius'>) {
  return (x: number, z: number): Promise<unknown> => {
    // Primero las calles de donde se llega: sin ellas el suelo se ve liso y sin bordillos.
    const streets = roads.ensure(x, z, prepareRoads);
    const here = [streets, buildings.ensure(x, z, prepareRadius), terrain.ensure(x, z, prepareRadius), places.around(x, z, prepareRadius)];
    return Promise.all(here).then(() => wires?.arrive(x, z));
  };
}

/** Ya se llegó: cada carga sigue desde ahí y suelta lo que quedó atrás. */
export function settleAround({ terrain, imagery, trees, roads, sky }: Followed, course: Course) {
  return (x: number, z: number): void => {
    course.stop();
    terrain.update(x, z, course);
    imagery.update(x, z, 0, course);
    trees.update(x, z, course);
    roads.update(x, z, 0, course);
    sky.update(x, z, course);
  };
}
