import * as THREE from 'three/webgpu';
import type { GeoFrame } from '../../core/geo';
import type { SignFace } from '../../render/signAtlas';
import type { Crossing } from '../footbridge';
import type { Heightmap } from '../heightmap';
import type { Point } from '../pavilionFormat';
import type { LanternLights } from '../streetLamps';
import { placeFrame } from './list';
import { toWorld } from './physics';
import { inPolygon } from './shapes';
import type { PlaceSummary } from './summary';

/*
 * Lo que los lugares le piden a la ciudad antes de llegar: sale del índice (world/places/summary.ts), sin sus archivos.
 */

type Places = readonly PlaceSummary[];

/** Un despeje de una calle o un lugar modelado (contorno x, z intercalado) con su caja. */
interface ClearArea {
  ring: Float32Array;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Todos los despejes y la caja que los contiene (lo de afuera se descarta con una sola prueba). */
interface ClearSet {
  areas: ClearArea[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Los letreros de todos los lugares, con los de los edificios de las calles (para armar el atlas). */
export const signFaces = (places: Places): SignFace[] => places.flatMap(({ signs }) => signs);

/** Círculos (marco local) donde los monumentos reemplazan a los edificios de los datos. */
export function exclusions(places: Places, geo: GeoFrame): { x: number; z: number; radius: number }[] {
  return places.filter(({ place }) => place.exclude > 0).map(({ place }) => ({ ...geo.toLocal(place.lat, place.lon), radius: place.exclude }));
}

/**
 * Polígonos (marco local del mundo) donde las calles y los lugares modelados reemplazan a los
 * edificios, árboles y postes de los datos (el `clear` del archivo de cada uno).
 */
export function clearings(places: Places, geo: GeoFrame): { x: number; z: number }[][] {
  return places.flatMap(({ place, clear }) => {
    const frame = placeFrame(place, geo);
    return clear.map((ring) => ring.map(([lx, lz]) => toWorld(frame, lx, lz)));
  });
}

/**
 * Cada puente de los datos que una pasarela modelada reemplaza (world/footbridge.ts): un punto (x, z) de su eje, y
 * cuánto hay que correrlo para caer en el de la modelada (la aérea no siempre está donde el mapa).
 */
export function footbridges(places: Places, geo: GeoFrame): Crossing[] {
  return places.flatMap(({ place, bridges }) => {
    const replaces = bridges?.crosses;
    if (!replaces) return [];
    const at = geo.toLocal(place.lat, place.lon);
    const h = THREE.MathUtils.degToRad(place.headingDeg ?? 0);
    const off = (at.x - replaces[0]) * Math.cos(h) + (at.z - replaces[1]) * Math.sin(h);
    return [{ at: replaces, shift: [off * Math.cos(h), off * Math.sin(h)] }];
  });
}

/** Lo que los lugares dibujan en vez de los puentes de los datos: un punto de cada puente peatonal (`decks`), el pie de cada poste de luz (`posts`) y dónde quedan sin borde (`opens`). */
export function fromBridges(places: Places): { decks: Point[]; posts: number[][]; opens: Point[][] } {
  const own = places.flatMap(({ bridges }) => bridges ?? []);
  return { decks: own.flatMap((b) => b.decks ?? []), posts: own.flatMap((b) => b.posts ?? []), opens: own.flatMap((b) => b.opens ?? []) };
}

/** Las luces de los lugares para el alumbrado, con los faroles de las calles. */
export function lanterns(places: Places, geo: GeoFrame, heightmap: Pick<Heightmap, 'sample'>): LanternLights {
  const lights = places.flatMap(({ place, lights: own }) => {
    const frame = placeFrame(place, geo);
    return own.map((l) => {
      const w = toWorld(frame, l.x, l.z);
      const foot = l.foot ? toWorld(frame, ...l.foot) : w;
      return { ...w, y: heightmap.sample(foot.x, foot.z) + l.lift, h: l.h, arm: l.out - frame.turn, power: l.power, led: l.led };
    });
  });
  return {
    count: lights.length,
    x: Float32Array.from(lights, (l) => l.x),
    z: Float32Array.from(lights, (l) => l.z),
    y: Float32Array.from(lights, (l) => l.y),
    h: Float32Array.from(lights, (l) => l.h),
    arm: Float32Array.from(lights, (l) => l.arm),
    power: Float32Array.from(lights, (l) => l.power),
    led: Uint8Array.from(lights, (l) => (l.led ? 1 : 0)),
  };
}

/** Los despejes con su caja, para consultar rápido. */
function clearAreasOf(places: Places, geo: GeoFrame): ClearSet {
  const areas = clearings(places, geo).map((poly) => ({
    ring: new Float32Array(poly.flatMap((p) => [p.x, p.z])),
    minX: Math.min(...poly.map((p) => p.x)),
    maxX: Math.max(...poly.map((p) => p.x)),
    minZ: Math.min(...poly.map((p) => p.z)),
    maxZ: Math.max(...poly.map((p) => p.z)),
  }));
  return {
    areas,
    minX: Math.min(...areas.map((a) => a.minX)),
    maxX: Math.max(...areas.map((a) => a.maxX)),
    minZ: Math.min(...areas.map((a) => a.minZ)),
    maxZ: Math.max(...areas.map((a) => a.maxZ)),
  };
}

/** ¿Cae (x, z) en un despeje? */
export function clearedTest(places: Places, geo: GeoFrame): (x: number, z: number) => boolean {
  const areas = clearAreasOf(places, geo);
  return (x, z) => inAreas(areas, x, z);
}

function inAreas(set: ClearSet, x: number, z: number): boolean {
  if (x < set.minX || x > set.maxX || z < set.minZ || z > set.maxZ) return false;
  for (const c of set.areas) {
    if (x < c.minX || x > c.maxX || z < c.minZ || z > c.maxZ) continue;
    if (inPolygon(c.ring, x, z)) return true;
  }
  return false;
}
