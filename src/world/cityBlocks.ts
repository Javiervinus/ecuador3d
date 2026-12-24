import type { GeoFrame } from '../core/geo';
import type { GameConfig } from '../core/types';
import { SHOP_FIELDS, SHOP_NAMED_FIELDS } from './buildingFormat';
import { edgeDistance, insideRing, lerp, rand, signedArea } from './rings';

/**
 * Manzanas del centro que los datos traen como una sola planta enorme: por el tamaño salían como galpones.
 * Cada una se miró en la foto aérea (config/game.json, `buildings.blocks`): `lots`, muchos edificios juntos,
 * se parte en lotes; `whole`, un solo edificio (un colegio, una clínica), se queda entero.
 */
export interface CityBlocks {
  /** Un punto adentro de cada una (marco local) y si va en lotes. */
  places: { x: number; z: number; lots: boolean }[];
  /** Frente de un lote a la calle (m), de menos a más. */
  front: number[];
  /** Con más fondo que esto (m) lleva dos hileras de lotes, de espaldas. */
  deep: number;
  /** Ningún lote queda con menos (m²). */
  minArea: number;
  /** Cuánto cambia el alto de un lote a otro (m). */
  step: number;
}

export function cityBlocks({ lots, whole, ...rest }: GameConfig['buildings']['blocks'], geo: GeoFrame): CityBlocks {
  const at = (list: number[][], split: boolean): CityBlocks['places'] => list.map(([lat, lon]) => ({ ...geo.toLocal(lat, lon), lots: split }));
  return { ...rest, places: [...at(lots, true), ...at(whole, false)] };
}

/** Suelo, alto, azar, contorno y patios: como llega cada edificio del tramo. */
type Building = [number, number, number, number[], ...number[][]];

const SALT = { back: 85, height: 86, cut: 300 } as const;
/** Ningún tramo llega más lejos (m) de su primer edificio. */
const REACH = 1000;

/** Un anillo partido por la recta n·p = at, o null si no la cruza justo dos veces (saldrían pedazos sueltos). */
function cut(ring: number[], nx: number, nz: number, at: number): [number[], number[]] | null {
  const below: number[] = [];
  const above: number[] = [];
  let crossings = 0;
  for (let k = 0; k < ring.length; k += 2) {
    const m = (k + 2) % ring.length;
    const a = ring[k] * nx + ring[k + 1] * nz - at;
    const b = ring[m] * nx + ring[m + 1] * nz - at;
    (a < 0 ? below : above).push(ring[k], ring[k + 1]);
    if (a < 0 === b < 0) continue;
    crossings++;
    const t = a / (a - b);
    const point = [lerp(ring[k], ring[m], t), lerp(ring[k + 1], ring[m + 1], t)];
    below.push(...point);
    above.push(...point);
  }
  return crossings === 2 ? [below, above] : null;
}

/** Los lotes de una manzana, derechos con su lado más largo. */
function lotsOf(ring: number[], seed: number, { front, deep, minArea }: CityBlocks): number[][] {
  let [best, tx, tz] = [0, 1, 0];
  for (let k = 0; k < ring.length; k += 2) {
    const m = (k + 2) % ring.length;
    const [dx, dz] = [ring[m] - ring[k], ring[m + 1] - ring[k + 1]];
    const length = Math.hypot(dx, dz);
    if (length > best) [best, tx, tz] = [length, dx / length, dz / length];
  }
  const span = (part: number[], nx: number, nz: number): [number, number] => {
    let [lo, hi] = [Infinity, -Infinity];
    for (let k = 0; k < part.length; k += 2) {
      const at = part[k] * nx + part[k + 1] * nz;
      [lo, hi] = [Math.min(lo, at), Math.max(hi, at)];
    }
    return [lo, hi];
  };
  const large = (parts: number[][]): boolean => parts.every((part) => Math.abs(signedArea(part)) >= minArea);
  const [near, far] = span(ring, -tz, tx);
  const rows = far - near > deep ? cut(ring, -tz, tx, lerp(near, far, 0.44 + rand(seed, SALT.back) * 0.12)) : null;
  return (rows && large(rows) ? rows : [ring]).flatMap((row, r) => {
    const lots: number[][] = [];
    const [from, to] = span(row, tx, tz);
    let rest = row;
    let at = from;
    for (let k = 0; ; k++) {
      at += lerp(front[0], front[1], rand(seed, SALT.cut + r * 60 + k));
      if (at > to - front[0]) break;
      const parts = cut(rest, tx, tz, at);
      if (!parts || !large(parts)) continue;
      lots.push(parts[0]);
      rest = parts[1];
    }
    return [...lots, rest];
  });
}

/**
 * Parte en lotes las manzanas de este tramo. El primer lote queda en el lugar de la manzana y los demás van al
 * final de `raw`, así los índices de las otras listas siguen valiendo. Los negocios con letrero (`shops`) pasan
 * al lote más cercano. Anota en `taken` los lotes y devuelve la lista de negocios.
 */
export function splitBlocks(raw: Building[], shops: number[][], blocks: CityBlocks, taken: Set<number>): number[][] {
  const out = shops.slice();
  const [ox, oz] = raw.length ? raw[0][3] : [0, 0];
  for (const place of blocks.places) {
    if (!place.lots || Math.hypot(place.x - ox, place.z - oz) > REACH) continue;
    const b = raw.findIndex((other) => insideRing(other[3], place.x, place.z));
    if (b < 0 || taken.has(b) || raw[b].length > 4) continue;
    const [y0, y1, seed, ring] = raw[b];
    const lots = lotsOf(ring, seed, blocks);
    const ids = lots.map((lot, k) => {
      const own = k ? (seed + k * 7919) % 1000003 : seed;
      const building: Building = [y0, y1 + (rand(own, SALT.height) - 0.5) * blocks.step, own, lot];
      const id = k ? raw.push(building) - 1 : b;
      raw[id] = building;
      taken.add(id);
      return id;
    });
    const at = out.findIndex((entry) => entry[0] === b);
    if (at < 0) continue;
    const entry = out[at];
    const entries = ids.map((id) => [id, ...entry.slice(1, SHOP_FIELDS)]);
    for (let k = SHOP_FIELDS; k < entry.length; k += SHOP_NAMED_FIELDS) {
      const away = lots.map((lot) => edgeDistance(lot, entry[k], entry[k + 1]));
      entries[away.indexOf(Math.min(...away))].push(...entry.slice(k, k + SHOP_NAMED_FIELDS));
    }
    out.splice(at, 1, ...entries);
  }
  return out;
}
