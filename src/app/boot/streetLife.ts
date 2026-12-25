import type { WebGPURenderer } from 'three/webgpu';
import places from 'virtual:places';
import game from '../../../config/game.json';
import type { Crossing } from '../../world/footbridge';
import { ParkedCars } from '../../world/parkedCars';
import { Pedestrians } from '../../world/pedestrians';
import { carsOf, seatsOf } from '../../world/places/gifts';
import type { StreetFit } from '../../world/streets/fit';
import { Traffic, type TrafficGround } from '../../world/traffic';
import type { City } from './city';
import type { Solid } from './solid';
import { carGround, walkGround } from './streetGround';
import type { Tools } from './tools';

interface Parts {
  renderer: WebGPURenderer;
  tools: Tools;
  city: City;
  solid: Solid;
  fit: StreetFit | null;
  /** Por dónde se cruza a pie lo que dibujan los lugares en vez de los datos. */
  footbridges: readonly Crossing[];
}

/** Cuánto se puede ocupar de cada cuadro para subir lo que llega (ms). */
const { uploadBudgetMs } = game.streaming;

/** Quién anda por las calles. Cada uno se baja al pedirlo. */
export class StreetLife {
  /** La red de calles, que también se ve en los mapas. */
  readonly streets: ReturnType<typeof Traffic.streets>;
  private readonly cars: TrafficGround;

  /** `turn`: cuándo se pide la red de calles. */
  constructor(
    private readonly parts: Parts,
    turn: Promise<void> | null,
  ) {
    const { tools, city, solid } = parts;
    const { manifest, manifestUrl } = tools;
    this.cars = carGround({ ...city, city: solid.world });
    const ask = (): ReturnType<typeof Traffic.streets> => Traffic.streets(manifestUrl, manifest, game.traffic, this.cars, uploadBudgetMs);
    this.streets = turn ? turn.then(ask) : ask();
  }

  readonly traffic = (): Promise<Traffic | null> => Traffic.load(this.streets, game.traffic, this.cars, game.render.fog, this.parts.fit, uploadBudgetMs);

  readonly parked = (): Promise<ParkedCars | null> => {
    const { tools, city, fit } = this.parts;
    const { heightmap, structures } = city;
    const spots = structures.parkingSpots(carsOf(places, tools.geo));
    return ParkedCars.load(tools.manifestUrl, tools.manifest, game.parking, game.traffic, heightmap, spots, fit, uploadBudgetMs);
  };

  readonly people = (): Promise<Pedestrians | null> => {
    const { renderer, tools, city, solid, fit, footbridges } = this.parts;
    const { sink, arcade } = game.buildings.relief;
    const ground = walkGround({ ...city, cars: this.cars, roadway: solid.roadway, footbridges, seats: seatsOf(places, tools.geo) }, sink + arcade.floorLift);
    return Pedestrians.load(tools.manifestUrl, tools.manifest, game.pedestrians, ground, renderer, tools.uploads, fit, uploadBudgetMs);
  };
}
