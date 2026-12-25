import game from '../../config/game.json';
import type { WorldManifest } from '../core/types';
import type { Hud } from '../ui/hud';
import { PlaceGuide } from '../ui/places';
import type { TouchControls } from '../ui/touch';
import type { Heightmap } from '../world/heightmap';
import type { Maps } from './maps';
import type { Sharing } from './sharing';
import type { Trips } from './trips';

interface Parts {
  manifest: WorldManifest;
  manifestUrl: string;
  heightmap: Heightmap;
  trips: Trips;
  touch: TouchControls;
  hud: Hud;
  sharing: Sharing;
  maps: Maps;
}

/** Lugares con historia: título de zona al entrar a un barrio, marcadores y fichas (ya jugando). */
export async function openGuide({ manifest, manifestUrl, heightmap, trips, touch, hud, sharing, maps }: Parts): Promise<PlaceGuide> {
  const guide = await PlaceGuide.load(manifestUrl, manifest, game.places, heightmap, (x, z, label) => void trips.goTo(x, z, label));
  guide.start();
  touch.onEnable(() => guide.setCompact(true));
  // El barrio arriba a la izquierda (y en Compartir), y los nombres de zonas en el mapa grande.
  guide.onZone((zone) => {
    hud.setLocation(zone);
    sharing.place = zone ? [zone.name, ...zone.above].join(' · ') : manifest.name;
  });
  maps.big.setZones(guide.zoneLabels());
  return guide;
}
