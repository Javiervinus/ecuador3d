import game from '../../config/game.json';
import { currentPosition } from '../core/deviceLocation';
import type { GeoFrame } from '../core/geo';
import type { WorldManifest } from '../core/types';
import type { PlayerController } from '../player/controller';
import type { Hud } from '../ui/hud';
import { searchLandmarks } from '../ui/places';
import { PlaceSearch } from '../ui/placeSearch';
import { Search } from '../ui/search';
import { SearchBox } from '../ui/searchBox';
import type { Screens } from './screens';
import type { Trips } from './trips';

interface Parts {
  manifest: WorldManifest;
  manifestUrl: string;
  geo: GeoFrame;
  hud: Hud;
  player: PlayerController;
  trips: Trips;
  screens: Screens;
}

/** Ir a un punto buscado: por su nombre, por un link o unas coordenadas, o a donde está quien juega de verdad. */
export function openFinder({ manifest, manifestUrl, geo, hud, player, trips, screens }: Parts): Search {
  const search = new Search(manifest, geo, game.mapLinks, game.locale);
  hud.onSearch(async (query) => {
    const hit = await search.resolve(query);
    screens.set('play');
    await trips.goTo(hit.x, hit.z, hit.label, true);
  });
  /*
   * Buscador local con autocompletado (índice del paso `search`): su worker arranca la primera vez que se enfoca la caja,
   * ordena por cercanía al jugador y cada resultado lleva ahí. Lo que escribes y confirmas sin elegir sigue por `Search`,
   * que también le pregunta primero.
   */
  const url = manifest.search ? new URL(manifest.search.url, manifestUrl).href : null;
  // Destacados: los lugares con ficha y los del panel (ver searchLandmarks en ui/places.ts).
  const places = new PlaceSearch(url, searchLandmarks(manifest), game.search, () => player.position);
  search.useLocal(places);
  const pick = (result: { x: number; z: number; name: string }): Promise<void> => {
    screens.set('play');
    return trips.goTo(result.x, result.z, result.name);
  };
  new SearchBox(game.search, game.mapLinks, game.locale, places, pick, (message) => hud.toast(message));
  if (import.meta.env.DEV) Object.assign(window, { __gyeSearch: places });

  const { timeoutMs, fallbackTimeoutMs, errorToastMs } = game.geolocation;
  const locateMs = timeoutMs + fallbackTimeoutMs;
  hud.onLocate(
    async () => {
      const { coords } = await currentPosition(game.geolocation, () => hud.toast('Acepta el permiso de ubicación que te pide el navegador', locateMs));
      const hit = search.fromDevice(coords.latitude, coords.longitude, coords.accuracy);
      await trips.goTo(hit.x, hit.z, hit.label);
    },
    locateMs,
    errorToastMs,
  );
  return search;
}
