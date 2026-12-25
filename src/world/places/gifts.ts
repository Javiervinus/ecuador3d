import type { GeoFrame } from '../../core/geo';
import type { Heightmap } from '../heightmap';
import type { ExtraSpots } from '../parkedCars';
import type { StandingPlace } from '../pedestrians';
import { middle } from './footing';
import { placeFrame } from './list';
import { toWorld } from './physics';
import type { PlaceSummary } from './summary';

type Terrain = Pick<Heightmap, 'sample'>;

/*
 * Lo que los lugares le dan a la ciudad y pone ella: se sabe sin sus archivos (world/places/summary.ts), así que está desde
 * el inicio aunque el lugar todavía no haya llegado.
 */

/**
 * Los árboles de sus veredas, en el formato de un tramo de árboles del mundo (x, y, z, alto, radio y color sRGB de la foto
 * por árbol; world/trees.ts → addFixed).
 */
export function treesOf(places: readonly PlaceSummary[], geo: GeoFrame, terrain: Terrain): Float32Array {
  const data: number[] = [];
  for (const { place, trees } of places) {
    const frame = placeFrame(place, geo);
    for (const [lx, lz, lift, height, radius, r, g, b] of trees) {
      const { x, z } = toWorld(frame, lx, lz);
      data.push(x, terrain.sample(x, z) + lift, z, height, radius, r, g, b);
    }
  }
  return Float32Array.from(data);
}

/** Las palmeras de sus retiros: x, z, y (pie), alto y semilla (world/palms.ts). */
export function palmsOf(places: readonly PlaceSummary[], geo: GeoFrame, terrain: Terrain): number[][] {
  const out: number[][] = [];
  for (const { place, palms } of places) {
    const frame = placeFrame(place, geo);
    const ground = (lx: number, lz: number): number => {
      const { x, z } = toWorld(frame, lx, lz);
      return terrain.sample(x, z);
    };
    for (const [lx, lz, lift, height, on] of palms) {
      const { x, z } = toWorld(frame, lx, lz);
      out.push([x, z, (on ? middle(ground, on) : ground(lx, lz)) + lift, height, out.length]);
    }
  }
  return out;
}

/** Los autos estacionados en sus retiros y carriles (world/parkedCars.ts). */
export function carsOf(places: readonly PlaceSummary[], geo: GeoFrame): ExtraSpots {
  const spots = places.flatMap(({ place, cars }) => {
    const frame = placeFrame(place, geo);
    // El rumbo local pasa al mundo restando el giro del marco (como el brazo de un farol).
    return cars.map(([lx, lz, angle, lift]) => ({ ...toWorld(frame, lx, lz), heading: angle - frame.turn, lift }));
  });
  return {
    x: Float32Array.from(spots, (p) => p.x),
    z: Float32Array.from(spots, (p) => p.z),
    heading: Float32Array.from(spots, (p) => p.heading),
    seed: Uint8Array.from(spots, (_, k) => k % 256),
    lift: Float32Array.from(spots, (p) => p.lift),
  };
}

/** Los asientos de sus bancas, para la gente. */
export function seatsOf(places: readonly PlaceSummary[], geo: GeoFrame): StandingPlace[] {
  return places.flatMap(({ place, seats }) => {
    const frame = placeFrame(place, geo);
    return seats.map(([lx, lz, face, seat]): StandingPlace => {
      const { x, z } = toWorld(frame, lx, lz);
      const ahead = toWorld(frame, lx + Math.cos(face), lz + Math.sin(face));
      return { kind: 'seat', x, z, face: Math.atan2(ahead.z - z, ahead.x - x), seat };
    });
  });
}
