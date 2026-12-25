import type { GeoFrame } from '../core/geo';
import type { ShareInfo } from '../ui/pauseMenu';

/** Dónde estás, para la pestaña Compartir (y el link que abre el juego ahí). */
export class Sharing {
  constructor(
    private readonly geo: GeoFrame,
    /** El mismo punto en Google Maps (config/game.json → hud.mapsUrl). */
    private readonly mapsUrl: string,
    /** Cómo se llama el lugar: cambia al entrar a un barrio. */
    public place: string,
  ) {}

  info({ x, z }: { x: number; z: number }): ShareInfo {
    const ll = this.geo.toLatLon(x, z);
    const [lat, lon] = [ll.lat.toFixed(6), ll.lon.toFixed(6)];
    const url = new URL(window.location.href);
    url.searchParams.set('lat', lat);
    url.searchParams.set('lon', lon);
    // El medidor es de quien mide, no de quien recibe el link.
    url.searchParams.delete('medir');
    return { place: this.place, lat: ll.lat, lon: ll.lon, link: url.toString(), mapsUrl: this.mapsUrl.replace('{lat}', lat).replace('{lon}', lon) };
  }
}
