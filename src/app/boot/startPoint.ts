import type { GeoFrame } from '../../core/geo';
import type { LastPlace, Place } from '../../player/lastPlace';

export interface Start {
  x: number;
  z: number;
  /** Donde quedaste la última vez, si se empieza ahí. */
  resume: Place | null;
  /** Lo dice el link con el que se abrió la página. */
  linked: boolean;
}

/**
 * Dónde se empieza: en `?lat=&lon=` del link (uno compartido), o donde quedaste la última vez, o en el de la ciudad
 * (`spawn`), o en el centro.
 */
export function startPoint(link: URLSearchParams, geo: GeoFrame, lastPlace: LastPlace, spawn: { x: number; z: number } | null): Start {
  const here = link.has('lat') && link.has('lon') ? geo.toLocal(Number(link.get('lat')), Number(link.get('lon'))) : null;
  if (here && geo.contains(here.x, here.z)) return { x: here.x, z: here.z, resume: null, linked: true };
  const saved = lastPlace.load();
  const resume = saved && geo.contains(saved.x, saved.z) ? saved : null;
  const { x, z } = resume ?? spawn ?? { x: 0, z: 0 };
  return { x, z, resume, linked: false };
}
