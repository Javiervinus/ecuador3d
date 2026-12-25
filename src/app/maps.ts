import game from '../../config/game.json';
import type { FrameBudget, Line } from '../core/frameBudget';
import type { GeoFrame } from '../core/geo';
import type { WorldManifest } from '../core/types';
import { BigMap, type BigMapHandlers } from '../ui/bigMap';
import { element } from '../ui/element';
import { MapLayers } from '../ui/mapLayers';
import { Minimap, type MinimapSubject } from '../ui/minimap';
import type { placeDirectory } from '../ui/places';

interface Parts {
  manifest: WorldManifest;
  manifestUrl: string;
  geo: GeoFrame;
  budget: FrameBudget;
  /** Los contornos del agua. */
  water: Parameters<MapLayers['setWater']>[0];
  directory: ReturnType<typeof placeDirectory>;
}

interface Handlers extends Omit<BigMapHandlers, 'toLatLon'> {
  /** Abre el mapa grande. */
  open(): void;
}

/**
 * La ciudad dibujada, en el minimapa y en el mapa grande: el agua ya está; los parques y las calles (la red del tráfico) se
 * suman apenas llegan.
 */
export class Maps {
  readonly layers: MapLayers;
  readonly radar: Minimap;
  readonly big: BigMap;
  private readonly tiles: Line;

  constructor({ manifest, manifestUrl, geo, budget, water, directory }: Parts, { open, ...handlers }: Handlers) {
    const { categories, entries } = directory;
    this.layers = new MapLayers(game.map, manifest);
    this.tiles = budget.line('map tiles', 0.5, 3);
    this.layers.setWater(water);
    MapLayers.loadParks(manifestUrl, manifest)
      .then((parks) => {
        if (parks) this.layers.setParks(parks);
      })
      .catch((err: unknown) => console.error('[map]', err));
    this.radar = new Minimap(element('radar'), this.layers, game.minimap, open);
    this.radar.setPlaces(entries);
    this.big = new BigMap(element('bigmap'), this.layers, game.map, game.minimap, { ...handlers, toLatLon: (x, z) => geo.toLatLon(x, z) });
    this.big.setPlaces(categories, entries);
  }

  /** Deja la marca del destino. */
  pin(x: number, z: number): void {
    this.radar.setDestination({ x, z });
    this.big.setDestination({ x, z });
  }

  /** Cada cuadro jugando. */
  update(dt: number, player: MinimapSubject): void {
    this.radar.update(dt, player);
    this.layers.offer(this.tiles);
  }

  /** Cada cuadro en pausa: son 2D y livianos. `open`: se está viendo el mapa grande. */
  paused(player: MinimapSubject, open: boolean): void {
    if (!open) this.radar.update(0, player);
    this.big.update();
    this.layers.pump(game.map.big.tileBudgetMs);
  }
}
