import places from 'virtual:places';
import bridgesConfig from '../../../config/bridges.json';
import game from '../../../config/game.json';
import renderConfig from '../../../config/render.json';
import monumentsConfig from '../../../config/monuments.json';
import type { Coming } from '../../core/coming';
import type { GeoFrame } from '../../core/geo';
import { giveWay } from '../../core/pace';
import { avenueLights } from '../../world/avenuePoles';
import { Bridges } from '../../world/bridges';
import type { Crossing } from '../../world/footbridge';
import type { Grounds } from '../../world/grounds/grounds';
import { Structures } from '../../world/grounds/structures/scene';
import type { Heightmap } from '../../world/heightmap';
import { Monuments } from '../../world/monuments';
import { clearedTest, footbridges, fromBridges, lanterns } from '../../world/places/city';
import { fromServer } from '../../world/places/files';
import { fileOf } from '../../world/places/list';
import { StreetLamps } from '../../world/streetLamps';
import type { StreetFit } from '../../world/streets/fit';
import { carve, type Land } from './relief';
import type { Supply } from './supply';

interface Parts extends Pick<Supply, 'manifest' | 'manifestUrl'> {
  geo: GeoFrame;
  /** Zonas con su propio suelo. */
  grounds: Grounds;
  relief: Promise<Heightmap>;
  /** Dónde termina cada calzada. */
  fit: Coming<StreetFit | null>;
}

/** Lo que se arma sobre el relieve apenas baja, mientras llega lo demás. */
export class LandJobs {
  readonly land: Promise<Land>;
  /** Barandas, pasarelas, cubiertas y faroles de las zonas con su propio suelo (config/grounds/structures/). */
  readonly structures: Promise<Structures>;
  /** Puentes: su geometría necesita el relieve (pilas, rampas) y sus postes van al alumbrado. */
  readonly bridges: Promise<Bridges | null>;
  /** Por dónde se cruza a pie lo que dibujan los lugares en vez de los datos. */
  readonly footbridges: readonly Crossing[];
  /** Los lugares, si alcanzaron a armarse mientras bajaban las calles. */
  readonly early: Promise<Monuments | null>;
  private readonly cleared: (x: number, z: number) => boolean;

  constructor(private readonly parts: Parts) {
    const { manifest, manifestUrl, geo, grounds, relief, fit } = parts;
    this.cleared = clearedTest(places, geo);
    this.land = relief.then((heightmap) => carve(heightmap, grounds));
    this.structures = this.land.then(({ heightmap }) => new Structures(heightmap, manifest.waterLevel));
    this.early = this.structures.then(giveWay).then(async () => (fit.here ? null : this.build(await this.land)));
    // Si falla, lo dice quien lo espera.
    this.early.catch(() => {});
    const own = fromBridges(places);
    const crossings = footbridges(places, geo);
    this.footbridges = [...crossings, ...own.decks.map((at): Crossing => ({ at, shift: [0, 0] }))];
    const decks = this.footbridges.map(({ at }) => at);
    this.bridges = this.land.then(({ heightmap }) => Bridges.load(manifestUrl, manifest, bridgesConfig, game.roads, heightmap, decks, own.posts, own.opens));
  }

  /**
   * Lugares icónicos: reemplazan a los edificios de los datos en su huella. Solo necesitan el relieve: con internet lento
   * se arman mientras bajan las calles (`early`); si ya llegaron, después, con los workers trabajando.
   */
  build({ heightmap, tunnels }: Land): Monuments {
    const { geo, manifest } = this.parts;
    tunnels.build(monumentsConfig.signs);
    return new Monuments({ cfg: monumentsConfig, places, fileOf: (place) => fileOf(place, fromServer), geo, heightmap, waterLevel: manifest.waterLevel, fog: renderConfig.fog });
  }

  /**
   * Alumbrado público (necesita el relieve para el pie de cada poste, y los de los puentes). Las calles modeladas ponen
   * sus faroles en lugar de los postes de los datos.
   */
  async lamps(): Promise<StreetLamps | null> {
    const { manifest, manifestUrl, geo, grounds } = this.parts;
    const { streetLights } = renderConfig.lighting;
    const [{ heightmap, tunnels }, deck, edges, built] = await Promise.all([this.land, this.bridges, this.parts.fit.job, this.structures]);
    const modeled = {
      lanterns: avenueLights.lanterns(game.avenuePoles, (x, z) => heightmap.sample(x, z), built.lanterns(lanterns(places, geo, heightmap))),
      cleared: (x: number, z: number, height: number): boolean =>
        this.cleared(x, z) || grounds.lampless(x, z) || avenueLights.cleared(game.avenuePoles, x, z) || !!deck?.pierced(x, z, height),
    };
    const lamps = await StreetLamps.load(manifestUrl, manifest, heightmap, streetLights, renderConfig.fog, tunnels.lamps(deck?.lamps ?? null), modeled, edges);
    // Con los postes ya se sabe cuánto alumbran los tableros: es una cuenta larga, y se hace en un worker.
    if (lamps && deck) lamps.askDecks(deck.nightJob(lamps.data, streetLights));
    return lamps;
  }
}
