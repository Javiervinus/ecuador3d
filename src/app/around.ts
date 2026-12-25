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

interface Loads {
  roads: Roads;
  buildings: Buildings;
  terrain: Terrain;
  places: NearFirst;
  wires: OverheadWires | null;
  imagery: Imagery;
  trees: Trees;
  sky: SkyOcclusion;
}

/** Lo que se carga alrededor de un punto al que se viaja. */
export class Around {
  constructor(
    private readonly loads: Loads,
    private readonly cfg: Pick<GameConfig['streaming'], 'prepareRoads' | 'prepareRadius'>,
  ) {}

  /** Todo lo que se pisa y se ve al llegar, en dos vueltas: los cables cuelgan de casas y calles que ya están. */
  bring(x: number, z: number): Promise<unknown> {
    const { roads, buildings, terrain, places, wires } = this.loads;
    const { prepareRoads, prepareRadius } = this.cfg;
    // Primero las calles de donde se llega: sin ellas el suelo se ve liso y sin bordillos.
    const streets = roads.ensure(x, z, prepareRoads);
    const here = [streets, buildings.ensure(x, z, prepareRadius), terrain.ensure(x, z, prepareRadius), places.around(x, z, prepareRadius)];
    return Promise.all(here).then(() => wires?.arrive(x, z));
  }

  /** Ya se llegó: cada carga sigue desde ahí y suelta lo que quedó atrás. */
  settle(x: number, z: number, course: Course): void {
    const { terrain, imagery, trees, roads, sky } = this.loads;
    terrain.update(x, z, course);
    imagery.update(x, z, 0, course);
    trees.update(x, z, course);
    roads.update(x, z, 0, course);
    sky.update(x, z, course);
  }
}
